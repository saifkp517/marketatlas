"use client";

import { setDock } from "@/components/chat-dock";

import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { ArrowUp, Check as CheckIcon, Copy, FileText, Loader2, SquarePen, X } from "lucide-react";
import { Logo } from "@/components/logo";
import { authClient } from "@/lib/auth-client";
import { Markdown } from "@/components/chat";
import {
  CHAT_CHANGED,
  CHAT_DELETED,
  CHAT_OPEN,
  type ChatChanged,
  isRunning,
  load,
  readMeta,
  saveMeta,
  seconds,
  store,
  workspaceChatApi,
  usd,
  isTable,
  openChatKey,
  type ChartSpec,
  type Check,
  type Job,
  type JobReport,
  type Session,
  type Source,
  type StoredMessage,
  type TurnMeta,
  jobLabel,
} from "@/lib/chat";
import { mono } from "@/lib/ui";
import { api } from "@/lib/auth-client";
import { HeadlineTable } from "@/components/headline-table";

// The chat: each message searches the shared headline corpus, and the reply is a short cited
// summary with the headlines it found in a table (CSV export). SharedChat and SharedReport are
// the read-only views behind older share links.

type Msg = {
  key: string;
  seq?: number;
  role: "user" | "assistant";
  text: string;
  sources?: Source[] | null;
  check?: Check | null;
  model?: string | null;
  createdAt?: string;
  meta?: TurnMeta;
  /** Still being written: no footer yet. */
  streaming?: boolean;
  /** Result tables shown under the text. */
  charts?: ChartSpec[] | null;
};

const SUGGESTIONS = ["Tanker attacks in the last 3 days", "Semiconductor export controls this week", "Lithium mining in Chile"];

const toMsg = (m: StoredMessage, meta: Record<number, TurnMeta>): Msg => ({
  key: `s${m.seq}`,
  seq: m.seq,
  role: m.role,
  text: m.text,
  sources: m.sources,
  check: m.check,
  model: m.model,
  createdAt: m.createdAt,
  meta: meta[m.seq],
  charts: m.charts ?? null,
});

/** The workspace's chat: the last conversation reopens. */
export function ChatPage({ docked }: { docked?: boolean }) {
  const { data: org } = authClient.useActiveOrganization();
  if (!org)
    return (
      <p className={`${mono} p-8`} aria-live="polite">
        Loading…
      </p>
    );
  return <Conversation key={org.id} orgId={org.id} docked={docked} />;
}

type Busy = { since: number; text?: string; charts?: ChartSpec[] };

function Conversation({ orgId, docked }: { orgId: string; docked?: boolean }) {
  const chat = useMemo(() => workspaceChatApi(orgId), [orgId]);
  const [session, setSession] = useState<string | null>(null);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [busy, setBusy] = useState<Busy | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const { data: auth } = authClient.useSession();
  const firstName = auth?.user.name?.trim().split(/\s+/)[0];

  const listSessions = useCallback(async () => {
    const { data } = await chat.sessions();
    if (data) setSessions(data);
  }, [chat]);

  // tell the sidebar's conversation list what exists and which one is open
  useEffect(() => {
    window.dispatchEvent(new CustomEvent<ChatChanged>(CHAT_CHANGED, { detail: { sessions, current: session } }));
  }, [sessions, session]);

  const open = useCallback(
    async (id: string | null) => {
      setError(null);
      store(openChatKey(orgId), id);
      setSession(id);
      if (!id) {
        setMsgs([]);
        setLoading(false);
        return;
      }
      setLoading(true);
      const { data } = await chat.detail(id);
      setLoading(false);
      if (!data) {
        store(openChatKey(orgId), null);
        setSession(null);
        setMsgs([]);
        return;
      }
      const meta = readMeta(id);
      setMsgs(data.messages.map((m) => toMsg(m, meta)));
    },
    [chat, orgId],
  );

  useEffect(() => {
    queueMicrotask(() => {
      void open(load(openChatKey(orgId)));
      void listSessions();
    });
  }, [orgId, open, listSessions]);

  async function send(text: string) {
    const q = text.trim();
    if (!q || busy) return;
    setError(null);
    setMsgs((m) => [...m, { key: `u-${Date.now()}`, role: "user", text: q }]);
    const since = performance.now();
    setBusy({ since: Date.now() });
    let id = session;
    if (!id) {
      const { data, error } = await chat.newSession();
      if (!data) {
        setBusy(null);
        return setError(error?.message ?? "Couldn't start a conversation.");
      }
      id = data.id;
      setSession(id);
      store(openChatKey(orgId), id);
    }
    const { data, error } = await chat.sendStream(
      id,
      q,
      (text) => setBusy((b) => (b ? { ...b, text } : b)),
      (c) => setBusy((b) => (b ? { ...b, charts: [...(b.charts ?? []), c] } : b)),
    );
    const ms = performance.now() - since;
    setBusy(null);
    if (!data) return setError(error?.message ?? "No reply. Try again.");
    const meta: TurnMeta = { ms, costUsd: data.costUsd, attempts: data.attempts, trace: data.trace };
    setMsgs((m) => [...m, { key: `a-${Date.now()}`, role: "assistant", text: data.text, sources: data.sources, check: data.check, model: data.model, meta, charts: data.charts ?? null }]);
    // line the reply up with its stored row, so the timing survives a reload
    const fresh = await chat.detail(id);
    if (fresh.data) {
      const last = [...fresh.data.messages].reverse().find((x) => x.role === "assistant");
      if (last) saveMeta(id, last.seq, meta);
      const metas = readMeta(id);
      setMsgs(fresh.data.messages.map((x) => toMsg(x, metas)));
    }
    void listSessions();
  }

  async function rerun(seq: number, index: number, limit: number): Promise<string | null> {
    if (!session) return "Open the conversation first.";
    const { data, error } = await chat.rerun(session, seq, index, limit);
    if (!data) return error?.message ?? "The search didn't run. Try again.";
    setMsgs((cur) => cur.map((m) => (m.seq === seq ? { ...m, charts: m.charts?.map((c, i) => (i === index ? data : c)) } : m)));
    return null;
  }

  const sessionTitle = sessions.find((s) => s.id === session)?.title;

  const empty = !loading && !msgs.length && !busy;
  const composer = <Composer busy={!!busy} onSend={send} autoFocus={empty} />;
  // the sidebar opens a conversation (or a new one, null) through an event
  useEffect(() => {
    const on = (e: Event) => void open((e as CustomEvent<string | null>).detail);
    window.addEventListener(CHAT_OPEN, on);
    return () => window.removeEventListener(CHAT_OPEN, on);
  }, [open]);
  useEffect(() => {
    const on = (e: Event) => {
      const id = (e as CustomEvent<string>).detail;
      setSessions((cur) => cur.filter((s) => s.id !== id));
      if (id === session) void open(null);
    };
    window.addEventListener(CHAT_DELETED, on);
    return () => window.removeEventListener(CHAT_DELETED, on);
  }, [open, session]);

  return (
    <div className="relative flex h-full min-h-0">
      <section aria-label="Conversation" className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-12 shrink-0 items-center gap-2 px-3 sm:px-4">
          <h1 className="min-w-0 truncate text-[13.5px] font-medium text-fg">{session ? (sessionTitle ?? "Untitled") : "New chat"}</h1>
          <div className="ml-auto flex items-center gap-1.5">
            {session && (
              <button
                type="button"
                onClick={() => void open(null)}
                disabled={!!busy}
                aria-label="New chat"
                title="New chat"
                className="grid size-8 place-items-center rounded-md text-fg-3 transition-colors hover:bg-surface-3 hover:text-fg disabled:opacity-40"
              >
                <SquarePen size={15} strokeWidth={1.75} />
              </button>
            )}
            {docked && (
              <button
                type="button"
                onClick={() => setDock(false)}
                aria-label="Close chat panel"
                title="Close chat"
                className="grid size-8 place-items-center rounded-md text-fg-3 transition-colors hover:bg-surface-3 hover:text-fg"
              >
                <X size={15} strokeWidth={1.75} />
              </button>
            )}
          </div>
        </header>

        {empty ? (
          <div className="min-h-0 flex-1 overflow-y-auto">
            <div className="mx-auto flex min-h-full w-full max-w-[760px] flex-col justify-center px-4 pt-6 pb-[12vh] sm:px-6">
              <h2 className="rise mb-6 text-center text-[24px] leading-tight font-medium tracking-[-0.02em] text-fg">
                {firstName ? `What are you looking for, ${firstName}?` : "What are you looking for?"}
              </h2>
              <p className="rise -mt-3 mb-6 text-center text-[13.5px] text-fg-3">Search 15 days of headlines worldwide, and export what you find.</p>
              <div className="rise" style={{ ["--d" as string]: "60ms" }}>
                {composer}
              </div>
              {error && (
                <p role="alert" className="mt-3 text-[13px] text-danger">
                  {error}
                </p>
              )}
              <ul className="rise mt-5 flex flex-col items-center gap-1.5" style={{ ["--d" as string]: "120ms" }}>
                {SUGGESTIONS.map((s) => (
                  <li key={s}>
                    <button type="button" onClick={() => void send(s)} className="rounded px-1 text-[13px] text-fg-4 transition-colors hover:text-fg focus-visible:text-fg focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-amber/50">
                      {s}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        ) : (
          <>
            <Messages msgs={msgs} busy={busy} loading={loading} error={error} onChoose={(c) => void send(c)} onRerun={rerun} />
            <div className="shrink-0 px-4 pb-4 sm:px-6">
              <div className="mx-auto max-w-[920px]">{composer}</div>
            </div>
          </>
        )}
      </section>

    </div>
  );
}

function Messages({
  msgs,
  busy,
  loading,
  error,
  onChoose,
  onRerun,
}: {
  msgs: Msg[];
  busy: Busy | null;
  loading: boolean;
  error: string | null;
  /** A choice chip was clicked: send it as the user's reply. */
  onChoose: (choice: string) => void;
  onRerun: Rerun;
}) {
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    end.current?.scrollIntoView({ block: "end" });
  }, [msgs.length, busy?.since, busy?.text, busy?.charts?.length]);
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto flex max-w-[920px] flex-col gap-8 px-4 pt-6 pb-10 sm:px-6">
        {loading && <p className="animate-pulse text-[13px] text-fg-4">Loading conversation…</p>}
        {msgs.map((m, i) => (
          <Message key={m.key} m={m} onChoose={!busy && i === msgs.length - 1 ? onChoose : undefined} onRerun={onRerun} />
        ))}
        {busy && (busy.text || busy.charts?.length) && <Message m={{ key: "streaming", role: "assistant", text: busy.text ?? "", streaming: true, charts: busy.charts }} />}
        {busy && !busy.text && <Waiting since={busy.since} status={busy.charts?.length ? "Reading the results" : "Searching"} />}
        {error && (
          <p role="alert" className="rounded-lg border border-danger/40 px-4 py-3 text-[13px] text-danger">
            {error}
          </p>
        )}
        <div ref={end} />
      </div>
    </div>
  );
}

function Waiting({ since, status }: { since: number; status: string }) {
  const [now, setNow] = useState(since);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(t);
  }, []);
  return (
    <p className="flex items-center gap-3 text-[13.5px] text-fg-3" aria-live="polite">
      <Mark />
      <span className="flex gap-1" aria-hidden>
        {[0, 150, 300].map((d) => (
          <span key={d} className="size-1.5 animate-pulse rounded-full bg-amber" style={{ animationDelay: `${d}ms` }} />
        ))}
      </span>
      <span className="min-w-0 truncate">{status}</span> <span className="font-mono text-[11.5px] text-fg-4 tabular-nums">{seconds(Math.max(0, now - since))}</span>
    </p>
  );
}

/** Runs a stored table's search again with another size; resolves to an error message, or null. */
type Rerun = (seq: number, index: number, limit: number) => Promise<string | null>;

function Message({ m, onChoose, onRerun }: { m: Msg; onChoose?: (choice: string) => void; onRerun?: Rerun }) {
  const [copied, setCopied] = useState(false);
  const { body, choices } = splitChoices(m.text);
  if (m.role === "user")
    return <div className="ml-auto max-w-[85%] rounded-2xl rounded-br-md border border-amber/15 bg-[color-mix(in_oklab,var(--surface-4)_88%,var(--amber))] px-4 py-2.5 text-[14.5px] leading-relaxed whitespace-pre-wrap text-fg sm:max-w-[75%]">{m.text}</div>;
  const cite = (n: number) => m.sources?.find((s) => s.n === n)?.url;
  return (
    <div className="flex min-w-0 gap-3">
    <Mark />
    <article className="group/msg min-w-0 flex-1 text-[15px] leading-[1.7] [&_a]:text-amber/90 [&_a]:decoration-amber/40 hover:[&_a]:text-amber">
      <Markdown text={body} cite={cite} />
      {m.charts?.map((c, i) => {
        const seq = m.seq;
        return isTable(c) && <HeadlineTable key={i} t={c} onRerun={onRerun && seq !== undefined ? (limit) => onRerun(seq, i, limit) : undefined} />;
      })}
      {onChoose && choices.length > 0 && <Choices choices={choices} onChoose={onChoose} />}
      {!m.streaming && <Details m={m} />}
      {!m.streaming && <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] text-fg-4 opacity-60 transition-opacity group-hover/msg:opacity-100 focus-within:opacity-100">
        <span className="font-mono text-fg-3">{m.model ?? "model not recorded"}</span>
        {m.meta ? <span className="font-mono tabular-nums">{seconds(m.meta.ms)}</span> : <span title="Timing is measured in this browser when the reply arrives">time not recorded</span>}
        {m.meta && <span className="font-mono tabular-nums">{usd(m.meta.costUsd)}</span>}
        {m.meta && m.meta.attempts > 1 && <span>{m.meta.attempts} attempts</span>}
        <CheckLine check={m.check} />
        <span className="ml-auto flex items-center gap-1">
          <button
            type="button"
            onClick={() => {
              void navigator.clipboard?.writeText(body);
              setCopied(true);
              setTimeout(() => setCopied(false), 1200);
            }}
            className="inline-flex h-6 items-center gap-1 px-1.5 text-fg-4 transition-colors hover:text-fg"
            aria-label="Copy the reply"
          >
            {copied ? <CheckIcon size={13} /> : <Copy size={13} />}
          </button>
        </span>
      </div>}
    </article>
    </div>
  );
}

/**
 * The steward ends an offer with a <choices> block, one option per line (backend prompt.ts).
 * The block is cut from the text (while streaming too, from its first "<") and shown as chips;
 * anything after it (the web search's Sources) stays in the text.
 */
function splitChoices(text: string): { body: string; choices: string[] } {
  const at = text.search(/<c(h(o(i(c(e(s>?)?)?)?)?)?)?$|<choices>/);
  if (at < 0) return { body: text, choices: [] };
  const block = /<choices>([\s\S]*?)(<\/choices>|$)/.exec(text.slice(at));
  const choices = (block?.[1] ?? "")
    .split("\n")
    .map((l) => l.replace(/^[-*\d.)\s]+/, "").trim())
    .filter(Boolean)
    .slice(0, 5);
  const after = block?.[2] ? text.slice(at + block.index + block[0].length).trim() : "";
  return { body: [text.slice(0, at).trimEnd(), after].filter(Boolean).join("\n\n"), choices };
}

/** The steward's options as buttons; a click answers with that option. "Something else" goes to the composer. */
function Choices({ choices, onChoose }: { choices: string[]; onChoose: (choice: string) => void }) {
  return (
    <div className="mt-4 flex flex-wrap gap-2" role="group" aria-label="Suggested replies">
      {choices.map((c) => (
        <button
          key={c}
          type="button"
          onClick={() => onChoose(c)}
          className="rounded-full border border-amber/30 bg-amber-dim/40 px-3.5 py-1.5 text-left text-[13.5px] leading-snug text-fg transition-colors hover:border-amber/60 hover:bg-amber-dim/70"
        >
          {c}
        </button>
      ))}
      <button
        type="button"
        onClick={() => document.querySelector<HTMLTextAreaElement>("textarea")?.focus()}
        className="rounded-full border border-line px-3.5 py-1.5 text-[13.5px] leading-snug text-fg-3 transition-colors hover:border-line-strong hover:text-fg"
      >
        Something else…
      </button>
    </div>
  );
}

/** The assistant's mark beside its replies. */
function Mark() {
  return (
    <span aria-hidden className="mt-0.5 grid size-7 shrink-0 place-items-center rounded-lg border border-amber/20 bg-amber-dim/50 text-amber">
      <Logo size={14} />
    </span>
  );
}

function CheckLine({ check }: { check?: Check | null }) {
  if (!check || !check.checked) return <span title="Conversation replies are not checked">not checked</span>;
  if (check.ok)
    return (
      <span className="text-fg-3" title="Numbers and cited headlines were checked against the tools' results">
        check passed
      </span>
    );
  return (
    <span className="text-danger" title={check.problems.join("\n")}>
      check failed · {check.problems.length} {check.problems.length === 1 ? "problem" : "problems"}
    </span>
  );
}

function Details({ m }: { m: Msg }) {
  const sources = m.sources ?? [];
  const trace = m.meta?.trace ?? [];
  const problems = m.check && !m.check.ok ? m.check.problems : [];
  if (!sources.length && !trace.length && !problems.length) return null;
  return (
    <details className="group mt-3 text-[12.5px] leading-normal text-fg-3">
      <summary className="cursor-pointer list-none text-fg-4 transition-colors select-none hover:text-fg">
        <span className="group-open:hidden">▸</span>
        <span className="hidden group-open:inline">▾</span> {sources.length} {sources.length === 1 ? "source" : "sources"}
        {trace.length > 0 && ` · ${trace.length} tool ${trace.length === 1 ? "call" : "calls"}`}
        {problems.length > 0 && ` · ${problems.length} check ${problems.length === 1 ? "problem" : "problems"}`}
      </summary>
      <div className="mt-2 space-y-3">
        {problems.length > 0 && (
          <ul className="space-y-1 text-danger">
            {problems.map((p, i) => (
              <li key={i}>{p}</li>
            ))}
          </ul>
        )}
        {trace.length > 0 && (
          <p className="font-mono text-[11.5px] leading-relaxed">
            {trace.map((t, i) => (
              <span key={i} className={t.error ? "text-danger" : undefined}>
                {i > 0 && " · "}
                {t.tool} {Math.round(t.ms)} ms{t.error ? ` (${t.error})` : ""}
              </span>
            ))}
          </p>
        )}
        {sources.length > 0 && (
          <ol className="space-y-1">
            {sources.map((s) => (
              <li key={s.n} className="flex gap-2">
                <span className="w-7 shrink-0 font-mono text-fg-4">[{s.n}]</span>
                <span className="min-w-0">
                  <a href={s.url} target="_blank" rel="noreferrer" className="text-fg-2 hover:text-fg hover:underline">
                    {s.title}
                  </a>
                  <span className="text-fg-4">
                    {" "}
                    · {s.outlet ?? "unknown outlet"} · {s.date}
                  </span>
                </span>
              </li>
            ))}
          </ol>
        )}
      </div>
    </details>
  );
}

function Composer({ busy, onSend, autoFocus }: { busy: boolean; onSend: (text: string) => void; autoFocus?: boolean }) {
  const [draft, setDraft] = useState("");
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(220, el.scrollHeight)}px`;
  }, [draft]);
  const submit = () => {
    if (busy || !draft.trim()) return;
    onSend(draft);
    setDraft("");
  };
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      submit();
    }
  };
  return (
    <div
      onClick={() => ref.current?.focus()}
      className="cursor-text rounded-2xl border border-line bg-surface-2 shadow-[inset_0_1px_0_rgb(255_255_255/0.04),0_16px_40px_-16px_rgb(0_0_0/0.8)] transition-[border-color,box-shadow] duration-200 focus-within:border-amber/45 focus-within:shadow-[inset_0_1px_0_rgb(255_255_255/0.04),0_0_0_3px_rgb(224_160_48/0.06),0_16px_40px_-16px_rgb(0_0_0/0.8)]"
    >
      <textarea
        ref={ref}
        rows={2}
        autoFocus={autoFocus}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={onKey}
        placeholder={busy ? "Waiting for the reply…" : "Ask for news on anything"}
        aria-label="Message"
        className="block min-h-[48px] w-full resize-none bg-transparent px-4 pt-3 pb-1 text-[15px] leading-[1.5] text-fg outline-none placeholder:text-fg-4"
      />
      <div className="flex items-center gap-2 px-2.5 pb-2.5" onClick={(e) => e.stopPropagation()}>
        <button
          type="button"
          onClick={submit}
          disabled={busy || !draft.trim()}
          aria-label={busy ? "Waiting for the reply" : "Send"}
          className="ml-auto grid size-8 shrink-0 place-items-center rounded-full bg-amber text-solid-fg transition-colors hover:bg-[#ebb24a] focus-visible:ring-2 focus-visible:ring-amber/50 focus-visible:outline-none disabled:bg-surface-2 disabled:text-fg-4"
        >
          {busy ? <Loader2 size={15} className="animate-spin" /> : <ArrowUp size={16} strokeWidth={2.25} />}
        </button>
      </div>
    </div>
  );
}

const STATUS_TONE: Record<Job["status"], string> = {
  queued: "text-fg-3",
  running: "text-amber",
  done: "text-fg",
  failed: "text-danger",
  cancelled: "text-fg-4",
};

function useNow(active: boolean) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [active]);
  return now;
}

const elapsed = (j: Job, now: number) => {
  const a = Date.parse(j.startedAt ?? j.createdAt);
  const b = j.finishedAt ? Date.parse(j.finishedAt) : now;
  return seconds(Math.max(0, b - a));
};

type LoadReport = (jobId: string) => Promise<{ data: JobReport | null; error: { message: string } | null }>;

function JobsPanel({
  jobs,
  loadReport,
  report,
  setReport,
}: {
  jobs: Job[];
  loadReport: LoadReport | null;
  report: string | null;
  setReport: (id: string | null) => void;
}) {
  const now = useNow(jobs.some(isRunning));
  const list = [...jobs].reverse();
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="border-b border-line/60 py-3 pr-12 pl-4">
        <p className="text-[13.5px] text-fg">Background research</p>
        <p className="mt-0.5 text-[12px] text-fg-4">Jobs the agent started in this conversation.</p>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {!list.length ? (
          <p className="px-4 py-4 text-[12.5px] text-fg-4">None.</p>
        ) : (
          <ul className="divide-y divide-line/60">
            {list.map((j) => (
              <li key={j.id} className={`px-4 py-3 ${report === j.id ? "bg-surface-3" : ""}`}>
                <p className="flex items-center justify-between gap-2">
                  <span className={`${mono} ${STATUS_TONE[j.status]}`}>
                    {jobLabel(j).toLowerCase()} · {j.status}
                  </span>
                  <span className="font-mono text-[11.5px] text-fg-4 tabular-nums">{elapsed(j, now)}</span>
                </p>
                <p className="mt-1.5 text-[13px] leading-snug text-fg-2">{j.question}</p>
                <p className="mt-1.5 flex flex-wrap items-center gap-x-2 text-[11.5px] text-fg-4">
                  <span className="font-mono">{j.model}</span>
                  {j.costUsd !== null && <span className="font-mono">· {usd(j.costUsd)}</span>}
                  {j.error && <span className="text-danger">· {j.error}</span>}
                </p>
                <p className="mt-2 flex gap-2">
                  {j.status === "done" && (
                    <button
                      type="button"
                      onClick={() => setReport(report === j.id ? null : j.id)}
                      className="inline-flex h-7 items-center gap-1 rounded-md border border-line px-2 text-[12px] text-fg-2 hover:border-line-strong hover:text-fg"
                    >
                      <FileText size={12} /> {report === j.id ? "Hide report" : "Open report"}
                    </button>
                  )}
                </p>
              </li>
            ))}
          </ul>
        )}
      </div>
      {report && loadReport && <Report key={report} load={loadReport} jobId={report} onClose={() => setReport(null)} />}
    </div>
  );
}

function Report({ load, jobId, onClose }: { load: LoadReport; jobId: string; onClose: () => void }) {
  const [r, setR] = useState<{ data?: JobReport; error?: string } | null>(null);
  useEffect(() => {
    let live = true;
    void load(jobId).then(({ data, error }) => live && setR({ data: data ?? undefined, error: error?.message }));
    return () => {
      live = false;
    };
  }, [load, jobId]);
  const body: ReactNode = !r ? (
    <p className={mono}>Loading report…</p>
  ) : r.error || !r.data ? (
    <p className="text-[12.5px] text-danger">{r.error ?? "No report."}</p>
  ) : !r.data.text ? (
    <p className="text-[12.5px] text-fg-4">This job left no report.</p>
  ) : (
    <Markdown text={r.data.text} cite={(n) => r.data?.sources?.find((s) => s.n === n)?.url} />
  );
  return (
    <div className="flex min-h-[40%] flex-1 flex-col border-t border-line first:border-t-0">
      <div className="flex items-center gap-2 border-b border-line/60 px-4 py-2.5">
        <span className={mono}>Report</span>
        {r?.data && <span className="truncate font-mono text-[11.5px] text-fg-4">{r.data.model}</span>}
        <span className="ml-auto flex items-center gap-1">
          <button type="button" onClick={onClose} aria-label="Close report" className="grid size-6 place-items-center text-fg-4 hover:text-fg">
            <X size={14} />
          </button>
        </span>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3 [&_.space-y-3]:text-[13px]">{body}</div>
    </div>
  );
}

/** A shared conversation: the messages up to the moment it was shared, read-only. */
export function SharedChat({ token }: { token: string }) {
  const [state, setState] = useState<{ data?: { session: { title: string | null }; messages: StoredMessage[]; jobs: Job[] }; error?: string } | null>(null);
  const [report, setReport] = useState<string | null>(null);
  useEffect(() => {
    void api<{ session: { title: string | null }; messages: StoredMessage[]; jobs: Job[] }>(`/api/shares/${token}/chat`).then(({ data, error }) =>
      setState({ data: data ?? undefined, error: error?.message }),
    );
  }, [token]);
  const loadReport = useCallback<LoadReport>((jobId) => api<JobReport>(`/api/shares/${token}/report?job=${jobId}`), [token]);
  if (!state) return <p className={mono}>Loading conversation…</p>;
  if (!state.data) return <p className="text-[13px] text-danger">{state.error ?? "Couldn't load the conversation."}</p>;
  const msgs = state.data.messages.map((m) => toMsg(m, {}));
  return (
    <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_320px]">
      <div className="min-w-0">
        <div className="mb-6">
          <p className={mono}>{state.data.session.title ?? "Conversation"}</p>
        </div>
        <div className="flex flex-col gap-7">
          {msgs.map((m) => (
            <Message key={m.key} m={m} />
          ))}
        </div>
      </div>
      {state.data.jobs.length > 0 && (
        <aside aria-label="Background research" className="flex max-h-[80vh] flex-col rounded-xl border border-line bg-surface-2">
          <JobsPanel jobs={state.data.jobs} loadReport={loadReport} report={report} setReport={setReport} />
        </aside>
      )}
    </div>
  );
}

/** A shared research report, read-only. */
export function SharedReport({ token }: { token: string }) {
  const [r, setR] = useState<{ data?: JobReport; error?: string } | null>(null);
  useEffect(() => {
    void api<JobReport>(`/api/shares/${token}/report`).then(({ data, error }) => setR({ data: data ?? undefined, error: error?.message }));
  }, [token]);
  if (!r) return <p className={mono}>Loading report…</p>;
  if (!r.data) return <p className="text-[13px] text-danger">{r.error ?? "Couldn't load the report."}</p>;
  const d = r.data;
  return (
    <article className="max-w-[860px]">
      <p className={mono}>{d.kind === "project" ? "Project draft" : "Research report"}</p>
      <h2 className="mt-2 text-[18px] leading-snug text-fg">{d.question}</h2>
      <p className="mt-2 flex flex-wrap items-center gap-x-3 text-[11.5px] text-fg-4">
        <span className="font-mono text-fg-3">{d.model}</span>
        {d.startedAt && d.finishedAt && <span className="font-mono">{seconds(Date.parse(d.finishedAt) - Date.parse(d.startedAt))}</span>}
        {d.costUsd !== null && <span className="font-mono">{usd(d.costUsd)}</span>}
        <CheckLine check={d.check} />
      </p>
      <div className="mt-5">
        <Markdown text={d.text ?? ""} cite={(n) => d.sources?.find((s) => s.n === n)?.url} />
      </div>
      <Details m={{ key: "r", role: "assistant", text: d.text ?? "", sources: d.sources, check: d.check }} />
    </article>
  );
}
