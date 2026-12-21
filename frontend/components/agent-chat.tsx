"use client";

import { setDock } from "@/components/chat-dock";

import { memo, useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { ArrowUp, Check as CheckIcon, Copy, Loader2, SquarePen, X } from "lucide-react";
import Link from "next/link";
import { Logo } from "@/components/logo";
import { GuestView } from "@/components/guest-view";
import { captureTurn } from "@/lib/analytics";
import { authClient } from "@/lib/auth-client";
import { Markdown } from "@/components/chat";
import {
  CHAT_CHANGED,
  CHAT_DELETED,
  CHAT_OPEN,
  type ChatChanged,
  guestSend,
  load,
  readMeta,
  saveMeta,
  seconds,
  store,
  workspaceChatApi,
  isTable,
  openChatKey,
  type ChartSpec,
  type Check,
  type Session,
  type Source,
  type Steps,
  type StoredMessage,
  type TurnMeta,
} from "@/lib/chat";
import { createReveal } from "@/lib/reveal";
import { mono } from "@/lib/ui";
import { HeadlineTable } from "@/components/headline-table";

// The chat: each message searches the shared headline corpus, and the reply is a short cited
// summary with the headlines it found in a table (CSV export).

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
  streaming?: Busy;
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

/** The workspace's chat: the last conversation reopens. A guest's chat lives only on this page. */
export function ChatPage({ docked, guest }: { docked?: boolean; guest?: boolean }) {
  return guest ? <Conversation orgId={null} /> : <WorkspaceChat docked={docked} />;
}

function WorkspaceChat({ docked }: { docked?: boolean }) {
  const { data: org } = authClient.useActiveOrganization();
  if (!org)
    return (
      <p className={`${mono} p-8`} aria-live="polite">
        Loading…
      </p>
    );
  return <Conversation key={org.id} orgId={org.id} docked={docked} />;
}

/** The reply being made. The search ends at `searchedAt`; what follows is writing, until `writtenAt`. */
type Busy = { key: string; since: number; text?: string; charts?: ChartSpec[]; searchedAt?: number; writtenAt?: number };

/** Headlines found, counting one that two searches returned once. */
const foundIn = (charts: ChartSpec[] = []) => new Set(charts.filter(isTable).flatMap((c) => c.rows.map((r) => r.n))).size;

/** `orgId` null is a guest: no saved chats, and each turn goes to the limited guest endpoint. */
function Conversation({ orgId, docked }: { orgId: string | null; docked?: boolean }) {
  const chat = useMemo(() => (orgId ? workspaceChatApi(orgId) : null), [orgId]);
  const [session, setSession] = useState<string | null>(null);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [busy, setBusy] = useState<Busy | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** The guest's daily messages ran out: offer sign-in beside the error. */
  const [limited, setLimited] = useState(false);
  const [loading, setLoading] = useState(!!orgId);
  const { data: auth } = authClient.useSession();
  const firstName = auth?.user.name?.trim().split(/\s+/)[0];

  const listSessions = useCallback(async () => {
    if (!chat) return;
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
      setLimited(false);
      if (orgId) store(openChatKey(orgId), id);
      setSession(id);
      if (!id || !chat) {
        setMsgs([]);
        setLoading(false);
        return;
      }
      setLoading(true);
      const { data } = await chat.detail(id);
      setLoading(false);
      if (!data) {
        if (orgId) store(openChatKey(orgId), null);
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
    if (!orgId) return;
    queueMicrotask(() => {
      void open(load(openChatKey(orgId)));
      void listSessions();
    });
  }, [orgId, open, listSessions]);

  async function send(text: string) {
    const q = text.trim();
    if (!q || busy) return;
    setError(null);
    setLimited(false);
    setMsgs((m) => [...m, { key: `u-${Date.now()}`, role: "user", text: q }]);
    const since = performance.now();
    const key = `a-${Date.now()}`;
    setBusy({ key, since: Date.now() });
    let id = session;
    if (!chat) setSession((id ??= "guest"));
    else if (!id) {
      const { data, error } = await chat.newSession();
      if (!data) {
        setBusy(null);
        return setError(error?.message ?? "Couldn't start a conversation.");
      }
      id = data.id;
      setSession(id);
      if (orgId) store(openChatKey(orgId), id);
    }
    const patch = (f: (b: Busy) => Partial<Busy>) => setBusy((b) => (b ? { ...b, ...f(b) } : b));
    const reveal = createReveal((text) => patch(() => ({ text })), { instant: matchMedia("(prefers-reduced-motion: reduce)").matches });
    let searched = 0;
    let starts = 0;
    const searchEnded = () => {
      searched = performance.now();
      patch(() => ({ searchedAt: Date.now() }));
    };
    const reply: [onText: (soFar: string) => void, onChart: (c: ChartSpec) => void] = [
      (text) => {
        // "" = the model starts a message. A second one without a table: the search found nothing.
        if (!text && ++starts > 1 && !searched) searchEnded();
        reveal.set(text);
      },
      (c) => {
        searchEnded();
        patch((b) => ({ charts: [...(b.charts ?? []), c] }));
      },
    ];
    const { data, error } = chat ? await chat.sendStream(id, q, ...reply) : await guestSend(q, msgs.map(({ role, text }) => ({ role, text })), ...reply);
    const now = performance.now();
    const ms = now - since;
    captureTurn({ message: q, turn: data, error: error?.message, ms, chatId: chat ? id : null, guest: !chat });
    if (!data) {
      reveal.stop();
      setBusy(null);
      setLimited(error?.status === 429);
      return setError(error?.message ?? "No reply. Try again.");
    }
    patch(() => ({ writtenAt: Date.now() }));
    await reveal.finish(data.text);
    setBusy(null);
    const steps = searched ? { searchMs: searched - since, found: foundIn(data.charts), writeMs: now - searched } : undefined;
    const meta: TurnMeta = { ms, costUsd: data.costUsd, attempts: data.attempts, trace: data.trace, steps };
    setMsgs((m) => [...m, { key, role: "assistant", text: data.text, sources: data.sources, check: data.check, model: data.model, meta, charts: data.charts ?? null }]);
    if (!chat) return;
    // line the reply up with its stored row, so the timing survives a reload
    const fresh = await chat.detail(id);
    if (fresh.data) {
      const last = [...fresh.data.messages].reverse().find((x) => x.role === "assistant");
      if (last) saveMeta(id, last.seq, meta);
      const metas = readMeta(id);
      // same keys as on screen: the rows take their stored form without being redrawn
      setMsgs((cur) =>
        fresh.data.messages.map((x, i) => {
          const m = toMsg(x, metas);
          return cur[i]?.role === m.role && cur[i].text === m.text ? { ...m, key: cur[i].key } : m;
        }),
      );
    }
    void listSessions();
  }

  const rerun = useCallback<Rerun>(async (seq, index, limit) => {
    if (!session || !chat) return "Open the conversation first.";
    const { data, error } = await chat.rerun(session, seq, index, limit);
    if (!data) return error?.message ?? "The search didn't run. Try again.";
    setMsgs((cur) => cur.map((m) => (m.seq === seq ? { ...m, charts: m.charts?.map((c, i) => (i === index ? data : c)) } : m)));
    return null;
  }, [chat, session]);

  const sessionTitle = sessions.find((s) => s.id === session)?.title;
  const signIn = limited && (
    <>
      {" "}
      <Link href="/auth/sign-in" className="underline underline-offset-2 hover:text-fg">
        Sign in to keep going
      </Link>
    </>
  );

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

  const problem = error && (
    <>
      {error}
      {signIn}
    </>
  );
  const messages = <Messages msgs={msgs} busy={busy} loading={loading} error={problem} onChoose={(c) => void send(c)} onRerun={chat ? rerun : undefined} />;

  if (!chat)
    return <GuestView composer={composer} conversation={empty ? null : messages} suggestions={SUGGESTIONS} onPick={(s) => void send(s)} onReset={() => void open(null)} busy={!!busy} error={problem} />;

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
            {messages}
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
  error: ReactNode;
  /** A choice chip was clicked: send it as the user's reply. */
  onChoose: (choice: string) => void;
  onRerun?: Rerun;
}) {
  const end = useRef<HTMLDivElement>(null);
  /** The last written line of the reply in progress. */
  const tail = useRef<HTMLDivElement>(null);
  /** Off once the reader scrolls up, until the next message. */
  const follow = useRef(true);
  const before = useRef({ count: 0, busy: false });
  const since = busy?.since;
  useEffect(() => {
    const was = before.current;
    before.current = { count: msgs.length, busy: !!since };
    // the finished reply takes the place of the one being written: stay where the reader is
    if (was.busy && !since && msgs.length > was.count) return;
    follow.current = true;
    end.current?.scrollIntoView({ block: "end" });
  }, [msgs.length, since, error]);
  useEffect(() => {
    if (follow.current) tail.current?.scrollIntoView({ block: "nearest" });
  }, [busy?.text, busy?.searchedAt]);
  const shown: Msg[] = busy ? [...msgs, { key: busy.key, role: "assistant", text: busy.text ?? "", charts: busy.charts, streaming: busy }] : msgs;
  return (
    <div
      className="min-h-0 flex-1 overflow-y-auto"
      onWheel={(e) => {
        if (e.deltaY < 0) follow.current = false;
      }}
      onTouchMove={() => {
        follow.current = false;
      }}
    >
      <div className="mx-auto flex max-w-[920px] flex-col gap-8 px-4 pt-6 pb-10 sm:px-6">
        {loading && <p className="animate-pulse text-[13px] text-fg-4">Loading conversation…</p>}
        {shown.map((m, i) => (
          <Message key={m.key} m={m} tail={m.streaming ? tail : undefined} onChoose={!busy && i === msgs.length - 1 ? onChoose : undefined} onRerun={onRerun} />
        ))}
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

/** The two steps of a reply, with how long each took: the search, then writing the summary. */
function StepList({ busy, steps }: { busy?: Busy; steps?: Steps }) {
  const [now, setNow] = useState(busy?.since ?? 0);
  const running = !!busy;
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => setNow(Date.now()), 100);
    return () => clearInterval(t);
  }, [running]);
  if (!busy && !steps) return null;
  // answered without searching: nothing to show
  if (busy && !busy.searchedAt && busy.text) return null;
  const searched = !busy || !!busy.searchedAt;
  const found = busy ? foundIn(busy.charts) : steps!.found;
  const searchMs = busy ? (busy.searchedAt ?? now) - busy.since : steps!.searchMs;
  const writeMs = busy ? (busy.writtenAt ?? now) - (busy.searchedAt ?? now) : steps!.writeMs;
  return (
    <ol className="mb-3 space-y-1 pt-1 text-[13px] leading-normal" aria-live="polite">
      <Step done={searched} ms={searchMs} label={!searched ? "Searching headlines" : found ? `Found ${found} ${found === 1 ? "headline" : "headlines"}` : "No headlines found"} />
      {searched && <Step done={!busy} ms={writeMs} label={busy ? "Writing the summary" : "Summary written"} />}
    </ol>
  );
}

function Step({ done, label, ms }: { done: boolean; label: string; ms: number }) {
  return (
    <li className={`flex items-center gap-2 ${done ? "text-fg-4" : "text-fg-2"}`}>
      <span className="grid size-4 shrink-0 place-items-center" aria-hidden>
        {done ? <CheckIcon size={13} /> : <Loader2 size={13} className="animate-spin text-amber" />}
      </span>
      <span>{label}</span>
      <span className="font-mono text-[11.5px] text-fg-4 tabular-nums" aria-hidden>
        {seconds(Math.max(0, ms))}
      </span>
    </li>
  );
}

/** Runs a stored table's search again with another size; resolves to an error message, or null. */
type Rerun = (seq: number, index: number, limit: number) => Promise<string | null>;

const Message = memo(function Message({ m, tail, onChoose, onRerun }: { m: Msg; tail?: RefObject<HTMLDivElement | null>; onChoose?: (choice: string) => void; onRerun?: Rerun }) {
  const [copied, setCopied] = useState(false);
  const { body, choices } = splitChoices(m.text);
  if (m.role === "user")
    return <div className="ml-auto max-w-[85%] rounded-2xl rounded-br-md border border-amber/15 bg-[color-mix(in_oklab,var(--surface-4)_88%,var(--amber))] px-4 py-2.5 text-[14.5px] leading-relaxed whitespace-pre-wrap text-fg sm:max-w-[75%]">{m.text}</div>;
  const cite = (n: number) => m.sources?.find((s) => s.n === n)?.url;
  return (
    <div className="flex min-w-0 gap-3">
    <Mark />
    <article className="group/msg min-w-0 flex-1 text-[15px] leading-[1.7] [&_a]:text-amber/90 [&_a]:decoration-amber/40 hover:[&_a]:text-amber">
      <StepList busy={m.streaming} steps={m.meta?.steps} />
      <Markdown text={body} cite={cite} />
      {tail && <div ref={tail} className="scroll-mb-24" />}
      {m.charts?.map((c, i) => {
        const seq = m.seq;
        return isTable(c) && (
          <div key={i} className={m.streaming ? "rise" : undefined}>
            <HeadlineTable t={c} onRerun={onRerun && seq !== undefined ? (limit) => onRerun(seq, i, limit) : undefined} />
          </div>
        );
      })}
      {onChoose && choices.length > 0 && <Choices choices={choices} onChoose={onChoose} />}
      {!m.streaming && <Details m={m} />}
      {!m.streaming && <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] text-fg-4 opacity-60 transition-opacity group-hover/msg:opacity-100 focus-within:opacity-100">
        {m.meta ? <span className="font-mono tabular-nums">{seconds(m.meta.ms)}</span> : <span title="Timing is measured in this browser when the reply arrives">time not recorded</span>}
        {m.meta && m.meta.attempts > 1 && <span>{m.meta.attempts} attempts</span>}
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
});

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
        data-record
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
