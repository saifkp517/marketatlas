"use client";

import { useEffect, useState } from "react";
import { ChatInput, ChatLog, Suggestions, type ChatMessage } from "@/components/chat";
import { api } from "@/lib/auth-client";
import { nextColor, uid, type EditorState, type Zone } from "@/lib/editor";
import { mono } from "@/lib/ui";

// The setup guide (backend setup/agent.ts) inside the project editor. Each turn sends the
// editor's current project as the guide's draft, and the guide's draft comes back into the
// editor: zones appear on the map, signals in the outline, and autosave keeps them.

type AgentDraft = {
  name: string;
  description: string;
  areas: { id: string; label: string; lat: number; lon: number; radiusKm: number; names: string[] }[];
  countries: string[];
  topics: { id: string; label: string; themes: string[]; orgs: string[]; keywords: string[] }[];
  backfillDays: number;
  assumptions: string[];
};
type AgentState = { turns: { role: "user" | "agent"; text: string }[]; draft: AgentDraft };
type TurnReply = { state: AgentState; reply: string; ready: boolean };

const slug = (s: string, fallback: string) =>
  s.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "").replace(/^(\d)/, "z_$1") || fallback;

function toAgent(name: string, description: string, s: EditorState, assumptions: string[]): AgentDraft {
  return {
    name,
    description,
    areas: s.zones.map((z, i) => ({
      id: slug(z.label, `area_${i + 1}`),
      label: z.label,
      lat: z.lat,
      lon: z.lon,
      radiusKm: z.radiusKm,
      names: z.names,
    })),
    countries: [],
    topics: s.buckets.map((b, i) => ({
      id: slug(b.name, `topic_${i + 1}`),
      label: b.name,
      themes: b.themes,
      orgs: [],
      keywords: b.keywords,
    })),
    backfillDays: s.backfillDays,
    assumptions,
  };
}

/** Guide's draft -> editor state. Zones/signals with the same name keep their id and colour. */
function fromAgent(d: AgentDraft, prev: EditorState): EditorState {
  const zones: Zone[] = [];
  for (const a of d.areas) {
    const old = prev.zones.find((z) => z.label.toLowerCase() === a.label.toLowerCase());
    const moved = !old || old.lat !== a.lat || old.lon !== a.lon || old.radiusKm !== a.radiusKm;
    zones.push({
      id: old?.id ?? uid(),
      label: a.label,
      lat: a.lat,
      lon: a.lon,
      radiusKm: a.radiusKm,
      names: a.names,
      color: old?.color ?? nextColor(zones),
      countries: moved ? [] : old.countries,
    });
  }
  const buckets = d.topics.map((t) => {
    const old = prev.buckets.find((b) => b.name.toLowerCase() === t.label.toLowerCase());
    // the editor has no organisation field: organisations go in as keywords
    const keywords = [...new Set([...t.keywords, ...t.orgs])];
    return { id: old?.id ?? uid(), name: t.label, themes: t.themes, keywords };
  });
  return { zones, buckets, backfillDays: d.backfillDays || prev.backfillDays };
}

function changes(a: EditorState, b: EditorState): string {
  const out: string[] = [];
  const dz = b.zones.length - a.zones.length;
  const db = b.buckets.length - a.buckets.length;
  if (dz) out.push(`${dz > 0 ? "+" : ""}${dz} zone${Math.abs(dz) === 1 ? "" : "s"}`);
  if (db) out.push(`${db > 0 ? "+" : ""}${db} signal${Math.abs(db) === 1 ? "" : "s"}`);
  if (!out.length && JSON.stringify(a) !== JSON.stringify(b)) out.push("project updated");
  return out.join(" · ");
}

const STARTERS = [
  "I want to monitor what's happening in the Middle East",
  "Shipping disruptions that could move oil prices",
  "I'm not sure, show me what matters right now",
];

type Saved = { turns: AgentState["turns"]; assumptions: string[]; messages: { role: "user" | "agent"; text: string; note?: string }[] };

// The conversation is kept in this browser per project, so switching tabs or reloading keeps it.
const storeKey = (projectId: string) => `marketatlas:guide:${projectId}`;
function load(projectId: string): Saved | null {
  try {
    return JSON.parse(localStorage.getItem(storeKey(projectId)) ?? "null");
  } catch {
    return null;
  }
}

const noteLine = (note?: string) => note && <p className={`${mono} mt-3`}>{note}</p>;

export function GuidePanel({
  hidden,
  projectId,
  orgId,
  name,
  description,
  state,
  onApply,
}: {
  hidden?: boolean;
  projectId: string;
  orgId: string;
  name: string;
  description: string;
  state: EditorState;
  onApply: (next: { name: string; description: string; state: EditorState }) => void;
}) {
  const [saved] = useState(() => load(projectId));
  const [turns, setTurns] = useState<AgentState["turns"]>(saved?.turns ?? []);
  const [assumptions, setAssumptions] = useState<string[]>(saved?.assumptions ?? []);
  const [messages, setMessages] = useState<(ChatMessage & { note?: string })[]>(
    (saved?.messages ?? []).map((m) => ({ ...m, extra: noteLine(m.note) })),
  );
  useEffect(() => {
    const out: Saved = { turns, assumptions, messages: messages.map(({ role, text, note }) => ({ role, text, note })) };
    try {
      localStorage.setItem(storeKey(projectId), JSON.stringify(out));
    } catch {
      // storage full or blocked: the chat still works, it just won't survive a reload
    }
  }, [projectId, turns, assumptions, messages]);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);

  async function send(raw: string) {
    const message = raw.trim();
    if (!message || busy) return;
    setMessages((m) => [...m, { role: "user", text: message }]);
    setText("");
    setBusy(true);
    const { data, error } = await api<TurnReply>(`/api/workspaces/${orgId}/setup/turn`, {
      method: "POST",
      body: { state: { turns, draft: toAgent(name, description, state, assumptions) }, message },
    });
    setBusy(false);
    if (!data) return setMessages((m) => [...m, { role: "agent", text: error?.message ?? "That didn't work." }]);
    const next = fromAgent(data.state.draft, state);
    const what = changes(state, next);
    setTurns(data.state.turns);
    setAssumptions(data.state.draft.assumptions ?? []);
    onApply({
      name: data.state.draft.name || name,
      description: data.state.draft.description || description,
      state: next,
    });
    const note = [what, data.ready && "ready to launch"].filter(Boolean).join(" · ") || undefined;
    setMessages((m) => [...m, { role: "agent", text: data.reply, note, extra: noteLine(note) }]);
  }

  return (
    <div className={`min-h-0 flex-1 flex-col ${hidden ? "hidden" : "flex"}`}>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
        {!messages.length && (
          <div className="space-y-4">
            <p className="text-[13.5px] leading-[1.55] text-fg-3">
              Tell the guide what you want to keep an eye on. It checks current news, adds zones and signals here, and
              explains why. You can still edit everything by hand.
            </p>
            <Suggestions items={STARTERS} onPick={send} />
          </div>
        )}
        <ChatLog messages={messages} busy={busy} busyText="Checking current news, places and topics · usually 1–2 minutes" />
      </div>
      <div className="px-4 [&>form]:mt-0 [&>form]:border-line/60 [&>form]:bg-transparent">
        <ChatInput value={text} onChange={setText} onSend={() => send(text)} busy={busy} placeholder="Ask the guide" />
      </div>
    </div>
  );
}
