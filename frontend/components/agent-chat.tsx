"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { ArrowUp, Check as CheckIcon, ChevronDown, Code2, Copy, FileText, Plus, X } from "lucide-react";
import { Markdown, Suggestions } from "@/components/chat";
import {
  chatApi,
  isRunning,
  load,
  PROJECT_KEY,
  readMeta,
  saveMeta,
  seconds,
  sessionKey,
  store,
  usd,
  type Check,
  type Job,
  type JobReport,
  type Session,
  type Source,
  type StoredMessage,
  type TurnMeta,
} from "@/lib/chat";
import { mono } from "@/lib/ui";
import { api } from "@/lib/auth-client";
import { ShareButton } from "@/components/share-button";
import { useProjects } from "@/lib/projects";

// The agent chat as a test bench: one conversation per session with the project's steward (fast
// model) and the background research it starts (slower model). Replies are shown as rendered
// markdown with the raw text one click away, and each reply says which model wrote it, how long
// it took and what it cost, so the agent's answers and formatting can be judged as they are.

type Msg = {
  key: string;
  seq?: number;
  role: "user" | "assistant" | "event";
  text: string;
  sources?: Source[] | null;
  check?: Check | null;
  model?: string | null;
  createdAt?: string;
  meta?: TurnMeta;
};

const SUGGESTIONS = [
  "What happened in the last 24 hours, and why does it matter?",
  "Which stories are growing fastest right now?",
  "Research how coverage of tanker attacks changed over the last two weeks.",
];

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
});

/** Picks the project (?project=, the last one used, or the first live one) and hosts the bench. */
export function ChatPage({ projectParam }: { projectParam: string | null }) {
  const router = useRouter();
  const { orgId, projects } = useProjects();
  const live = (projects ?? []).filter((p) => p.launchedAt);
  const current = [projectParam, load(PROJECT_KEY)].map((id) => live.find((p) => p.id === id)).find(Boolean) ?? live[0];
  if (!orgId || projects === null)
    return (
      <p className={`${mono} p-8`} aria-live="polite">
        Loading…
      </p>
    );
  if (!current)
    return (
      <div className="p-8 text-[14px] text-fg-2">
        No launched project yet. The agent answers about one project&rsquo;s data; launch one first.
      </div>
    );
  const pick = (id: string) => {
    store(PROJECT_KEY, id);
    router.replace(`/chat?project=${id}`);
  };
  return <Bench key={current.id} orgId={orgId} projectId={current.id} projectName={current.name} projects={live.map((p) => ({ id: p.id, name: p.name }))} onProject={pick} />;
}

function Bench({
  orgId,
  projectId,
  projectName,
  projects,
  onProject,
}: {
  orgId: string;
  projectId: string;
  projectName: string;
  projects: { id: string; name: string }[];
  onProject: (id: string) => void;
}) {
  const chat = useMemo(() => chatApi(orgId, projectId), [orgId, projectId]);
  const [session, setSession] = useState<string | null>(null);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [busy, setBusy] = useState<{ since: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [rawAll, setRawAll] = useState(false);
  const [report, setReport] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const known = useRef(new Map<string, Job["status"]>());

  const listSessions = useCallback(async () => {
    const { data } = await chat.sessions();
    if (data) setSessions(data);
  }, [chat]);

  const open = useCallback(
    async (id: string | null) => {
      setError(null);
      setReport(null);
      store(sessionKey(projectId), id);
      setSession(id);
      if (!id) {
        setMsgs([]);
        setJobs([]);
        known.current = new Map();
        setLoading(false);
        return;
      }
      setLoading(true);
      const { data } = await chat.detail(id);
      setLoading(false);
      if (!data) {
        store(sessionKey(projectId), null);
        setSession(null);
        setMsgs([]);
        setJobs([]);
        return;
      }
      const meta = readMeta(id);
      setMsgs(data.messages.map((m) => toMsg(m, meta)));
      setJobs(data.jobs);
      known.current = new Map(data.jobs.map((j) => [j.id, j.status]));
    },
    [chat, projectId],
  );

  useEffect(() => {
    store(PROJECT_KEY, projectId);
    queueMicrotask(() => {
      void open(load(sessionKey(projectId)));
      void listSessions();
    });
  }, [projectId, open, listSessions]);

  // Background research: poll while anything is queued or running; a job that ends gets a line in
  // the conversation (the steward also mentions it on the next turn).
  const running = jobs.some(isRunning);
  useEffect(() => {
    if (!session || !running) return;
    const t = setInterval(async () => {
      const { data } = await chat.jobs(session);
      if (!data) return;
      const ended = data.filter((j) => !isRunning(j) && known.current.get(j.id) !== undefined && isRunning({ status: known.current.get(j.id)! }));
      known.current = new Map(data.map((j) => [j.id, j.status]));
      setJobs(data);
      if (ended.length)
        setMsgs((m) => [
          ...m,
          ...ended.map((j) => ({
            key: `e-${j.id}-${j.status}`,
            role: "event" as const,
            text: `${j.kind === "project" ? "Project draft" : "Research"} ${j.status === "done" ? "finished" : j.status}: “${j.question}”.${j.status === "done" ? " Ask for it here, or open the report." : j.error ? ` ${j.error}` : ""}`,
          })),
        ]);
    }, 3000);
    return () => clearInterval(t);
  }, [chat, session, running]);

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
      store(sessionKey(projectId), id);
    }
    const { data, error } = await chat.send(id, q);
    const ms = performance.now() - since;
    setBusy(null);
    if (!data) return setError(error?.message ?? "No reply. Try again.");
    const meta: TurnMeta = { ms, costUsd: data.costUsd, attempts: data.attempts, trace: data.trace };
    setMsgs((m) => [...m, { key: `a-${Date.now()}`, role: "assistant", text: data.text, sources: data.sources, check: data.check, model: data.model, meta }]);
    // line the reply up with its stored row, so the timing survives a reload
    const fresh = await chat.detail(id);
    if (fresh.data) {
      const last = [...fresh.data.messages].reverse().find((x) => x.role === "assistant");
      if (last) saveMeta(id, last.seq, meta);
      const metas = readMeta(id);
      setMsgs((cur) => [...fresh.data!.messages.map((x) => toMsg(x, metas)), ...cur.filter((x) => x.role === "event")]);
      setJobs(fresh.data.jobs);
      fresh.data.jobs.forEach((j) => !known.current.has(j.id) && known.current.set(j.id, j.status));
    }
    void listSessions();
    if (data.switchTo) setTimeout(() => onProject(data.switchTo!.id), 900);
  }

  async function cancel(jobId: string) {
    if (!session) return;
    await chat.cancel(session, jobId);
    const { data } = await chat.jobs(session);
    if (data) setJobs(data);
  }

  const sessionTitle = sessions.find((s) => s.id === session)?.title;
  const loadReport = useCallback<LoadReport>((jobId) => (session ? chat.job(session, jobId) : Promise.resolve({ data: null, error: { message: "No conversation." } })), [chat, session]);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-line px-4 py-3 sm:px-6">
        <h1 className="text-[17px] tracking-[-0.01em] text-fg">Chat</h1>
        <Picker label="Project" value={projectId} onChange={onProject} options={projects.map((p) => ({ id: p.id, label: p.name }))} />
        <Picker
          label="Conversation"
          value={session ?? ""}
          onChange={(v) => void open(v || null)}
          options={[
            { id: "", label: session ? "New conversation" : "New conversation (not started)" },
            ...sessions.map((s) => ({ id: s.id, label: `${s.title ?? "Untitled"} · ${new Date(s.updatedAt).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "UTC" })} UTC` })),
          ]}
        />
        <div className="ml-auto flex items-center gap-2">
          {session && msgs.some((m) => m.role === "assistant") && (
            <ShareButton orgId={orgId} projectId={projectId} what="this conversation" target={{ type: "chat", id: session }} />
          )}
          <button
            type="button"
            onClick={() => setRawAll((r) => !r)}
            aria-pressed={rawAll}
            className={`inline-flex h-8 items-center gap-1.5 border px-2.5 text-[12.5px] transition-colors ${rawAll ? "border-line-strong bg-surface-2 text-fg" : "border-line text-fg-3 hover:text-fg"}`}
          >
            <Code2 size={14} strokeWidth={1.75} /> Raw
          </button>
          <button
            type="button"
            onClick={() => void open(null)}
            disabled={!!busy || (!session && !msgs.length)}
            className="inline-flex h-8 items-center gap-1.5 border border-line px-2.5 text-[12.5px] text-fg-2 transition-colors hover:border-line-strong hover:text-fg disabled:opacity-50"
          >
            <Plus size={14} strokeWidth={1.75} /> New conversation
          </button>
        </div>
      </header>

      <div className="flex min-h-0 flex-1">
        <section aria-label="Conversation" className="flex min-w-0 flex-1 flex-col">
          <JobStrip jobs={jobs} onOpen={setReport} onCancel={cancel} />
          <Messages msgs={msgs} busy={busy} rawAll={rawAll} loading={loading} projectName={projectName} sessionTitle={sessionTitle} onPick={(s) => void send(s)} error={error} />
          <Composer busy={!!busy} onSend={send} />
        </section>
        <aside aria-label="Background research" className="hidden w-[340px] shrink-0 flex-col border-l border-line lg:flex">
          <JobsPanel
            jobs={jobs}
            loadReport={loadReport}
            report={report}
            setReport={setReport}
            onCancel={cancel}
            share={{ orgId, projectId }}
          />
        </aside>
      </div>
    </div>
  );
}

function Picker({ label, value, onChange, options }: { label: string; value: string; onChange: (v: string) => void; options: { id: string; label: string }[] }) {
  return (
    <label className="relative flex min-w-0 items-center gap-2 text-[12.5px] text-fg-3">
      <span className={mono}>{label}</span>
      <span className="relative min-w-0 max-w-full">
        <select
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className="h-8 max-w-[min(300px,calc(100vw-9rem))] min-w-0 cursor-pointer appearance-none truncate border border-line bg-surface-3 pr-7 pl-2.5 text-[13px] text-fg outline-none hover:border-line-strong focus:border-line-strong"
        >
          {options.map((o) => (
            <option key={o.id} value={o.id} className="bg-surface text-fg">
              {o.label}
            </option>
          ))}
        </select>
        <ChevronDown size={13} className="pointer-events-none absolute top-1/2 right-2 -translate-y-1/2 text-fg-4" />
      </span>
    </label>
  );
}

function Messages({
  msgs,
  busy,
  rawAll,
  loading,
  projectName,
  sessionTitle,
  onPick,
  error,
}: {
  msgs: Msg[];
  busy: { since: number } | null;
  rawAll: boolean;
  loading: boolean;
  projectName: string;
  sessionTitle?: string | null;
  onPick: (s: string) => void;
  error: string | null;
}) {
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    end.current?.scrollIntoView({ block: "end" });
  }, [msgs.length, busy]);
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto flex max-w-[860px] flex-col gap-7 px-4 py-8 sm:px-8">
        {loading ? (
          <p className={mono}>Loading conversation…</p>
        ) : !msgs.length && !busy ? (
          <div className="flex flex-col gap-4 pt-[8vh]">
            <p className={mono}>{projectName}</p>
            <p className="max-w-[60ch] text-[20px] leading-snug tracking-[-0.01em] text-fg">Ask the agent about this project&rsquo;s news.</p>
            <p className="max-w-[64ch] text-[13.5px] leading-relaxed text-fg-3">
              The front agent answers right away from the project&rsquo;s data and hands longer questions to background research, which keeps
              running while you chat (right panel). Every reply shows its model, time and cost; switch on Raw to see the text exactly as returned.
            </p>
            <Suggestions items={SUGGESTIONS} onPick={onPick} />
          </div>
        ) : (
          sessionTitle && <p className={`${mono} -mb-3`}>{sessionTitle}</p>
        )}
        {msgs.map((m) => (
          <Message key={m.key} m={m} rawAll={rawAll} />
        ))}
        {busy && <Waiting since={busy.since} />}
        {error && (
          <p role="alert" className="border border-danger/40 px-4 py-3 text-[13px] text-danger">
            {error}
          </p>
        )}
        <div ref={end} />
      </div>
    </div>
  );
}

function Waiting({ since }: { since: number }) {
  const [now, setNow] = useState(since);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(t);
  }, []);
  return (
    <p className={`${mono} animate-pulse`} aria-live="polite">
      Waiting for the reply · {seconds(Math.max(0, now - since))}
    </p>
  );
}

function Message({ m, rawAll }: { m: Msg; rawAll: boolean }) {
  const [raw, setRaw] = useState(false);
  const [copied, setCopied] = useState(false);
  if (m.role === "event")
    return (
      <p role="status" className="flex items-center gap-2 border-l-2 border-amber pl-3 text-[12.5px] text-fg-3">
        {m.text}
      </p>
    );
  if (m.role === "user")
    return <div className="ml-auto max-w-[80%] border border-line bg-surface-2 px-4 py-2.5 text-[14px] whitespace-pre-wrap text-fg">{m.text}</div>;
  const showRaw = raw || rawAll;
  const cite = (n: number) => m.sources?.find((s) => s.n === n)?.url;
  return (
    <article className="min-w-0">
      <div className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] text-fg-4">
        <span className="font-mono text-fg-3">{m.model ?? "model not recorded"}</span>
        {m.meta ? <span className="font-mono tabular-nums">{seconds(m.meta.ms)}</span> : <span title="Timing is measured in this browser when the reply arrives">time not recorded</span>}
        {m.meta && <span className="font-mono tabular-nums">{usd(m.meta.costUsd)}</span>}
        {m.meta && m.meta.attempts > 1 && <span>{m.meta.attempts} attempts</span>}
        <CheckLine check={m.check} />
        <span className="ml-auto flex items-center gap-1">
          <button
            type="button"
            onClick={() => {
              void navigator.clipboard?.writeText(m.text);
              setCopied(true);
              setTimeout(() => setCopied(false), 1200);
            }}
            className="inline-flex h-6 items-center gap-1 px-1.5 text-fg-4 transition-colors hover:text-fg"
            aria-label="Copy the raw reply"
          >
            {copied ? <CheckIcon size={13} /> : <Copy size={13} />}
          </button>
          <button
            type="button"
            onClick={() => setRaw((r) => !r)}
            aria-pressed={showRaw}
            disabled={rawAll}
            className={`inline-flex h-6 items-center gap-1 border px-1.5 transition-colors ${showRaw ? "border-line-strong text-fg" : "border-line text-fg-4 hover:text-fg"}`}
          >
            <Code2 size={12} /> Raw
          </button>
        </span>
      </div>
      {showRaw ? (
        <pre className="overflow-x-auto border border-line bg-surface px-3.5 py-3 font-mono text-[12.5px] leading-[1.55] whitespace-pre-wrap text-fg-2">{m.text}</pre>
      ) : (
        <Markdown text={m.text} cite={cite} />
      )}
      <Details m={m} />
    </article>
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
    <details className="group mt-3 border-t border-line pt-2 text-[12.5px] text-fg-3">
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

function Composer({ busy, onSend }: { busy: boolean; onSend: (text: string) => void }) {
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
    <div className="border-t border-line bg-bg px-4 py-3 sm:px-8">
      <div className="mx-auto flex max-w-[860px] items-end gap-2">
        <textarea
          ref={ref}
          rows={1}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={onKey}
          placeholder={busy ? "Waiting for the reply…" : "Message the agent (Enter to send, Shift+Enter for a new line)"}
          aria-label="Message"
          className="min-h-[40px] flex-1 resize-none border border-line bg-surface-3 px-3 py-2.5 text-[14px] leading-[1.45] text-fg outline-none placeholder:text-fg-4 focus:border-line-strong"
        />
        <button
          type="button"
          onClick={submit}
          disabled={busy || !draft.trim()}
          aria-label="Send"
          className="grid size-10 shrink-0 place-items-center bg-solid text-solid-fg transition-colors hover:bg-white disabled:opacity-40 disabled:hover:bg-solid"
        >
          <ArrowUp size={16} strokeWidth={2} />
        </button>
      </div>
      <p className="mx-auto mt-1.5 max-w-[860px] text-[11.5px] text-fg-4">
        One message at a time per conversation; background research never blocks the chat.
      </p>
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

/** Running jobs above the conversation on screens without the side panel. */
function JobStrip({ jobs, onOpen, onCancel }: { jobs: Job[]; onOpen: (id: string) => void; onCancel: (id: string) => void }) {
  const run = jobs.filter(isRunning);
  const now = useNow(run.length > 0);
  if (!run.length) return null;
  return (
    <div className="border-b border-line lg:hidden">
      {run.map((j) => (
        <div key={j.id} className="flex items-center gap-3 px-4 py-2 text-[12.5px]">
          <span className={`${mono} ${STATUS_TONE[j.status]}`}>{j.status}</span>
          <button type="button" onClick={() => onOpen(j.id)} className="min-w-0 flex-1 truncate text-left text-fg-2">
            {j.question}
          </button>
          <span className="font-mono text-fg-4 tabular-nums">{elapsed(j, now)}</span>
          <button type="button" onClick={() => onCancel(j.id)} className="text-fg-4 hover:text-fg" aria-label={`Cancel: ${j.question}`}>
            <X size={14} />
          </button>
        </div>
      ))}
    </div>
  );
}

type LoadReport = (jobId: string) => Promise<{ data: JobReport | null; error: { message: string } | null }>;

function JobsPanel({
  jobs,
  loadReport,
  report,
  setReport,
  onCancel,
  share,
}: {
  jobs: Job[];
  loadReport: LoadReport | null;
  report: string | null;
  setReport: (id: string | null) => void;
  /** Absent on a shared page: nothing can be changed there. */
  onCancel?: (id: string) => void;
  share?: { orgId: string; projectId: string };
}) {
  const now = useNow(jobs.some(isRunning));
  const list = [...jobs].reverse();
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="border-b border-line px-4 py-3">
        <p className="text-[13.5px] text-fg">Background research</p>
        <p className="mt-0.5 text-[12px] text-fg-4">Jobs the agent started in this conversation.{onCancel ? " They run while you keep chatting." : ""}</p>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {!list.length ? (
          <p className="px-4 py-4 text-[12.5px] text-fg-4">None yet. Ask for something that needs digging and the agent hands it off here.</p>
        ) : (
          <ul className="divide-y divide-line">
            {list.map((j) => (
              <li key={j.id} className={`px-4 py-3 ${report === j.id ? "bg-surface-2" : ""}`}>
                <p className="flex items-center justify-between gap-2">
                  <span className={`${mono} ${STATUS_TONE[j.status]}`}>
                    {j.kind === "project" ? "project draft" : "research"} · {j.status}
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
                  {isRunning(j) && onCancel && (
                    <button type="button" onClick={() => onCancel(j.id)} className="inline-flex h-7 items-center gap-1 border border-line px-2 text-[12px] text-fg-2 hover:border-line-strong hover:text-fg">
                      <X size={12} /> Cancel
                    </button>
                  )}
                  {j.status === "done" && (
                    <button
                      type="button"
                      onClick={() => setReport(report === j.id ? null : j.id)}
                      className="inline-flex h-7 items-center gap-1 border border-line px-2 text-[12px] text-fg-2 hover:border-line-strong hover:text-fg"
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
      {report && loadReport && <Report key={report} load={loadReport} jobId={report} share={share} onClose={() => setReport(null)} />}
    </div>
  );
}

function Report({ load, jobId, share, onClose }: { load: LoadReport; jobId: string; share?: { orgId: string; projectId: string }; onClose: () => void }) {
  const [r, setR] = useState<{ data?: JobReport; error?: string } | null>(null);
  const [raw, setRaw] = useState(false);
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
  ) : raw ? (
    <pre className="font-mono text-[12px] leading-[1.55] whitespace-pre-wrap text-fg-2">{r.data.text}</pre>
  ) : (
    <Markdown text={r.data.text} cite={(n) => r.data?.sources?.find((s) => s.n === n)?.url} />
  );
  return (
    <div className="flex max-h-[60%] min-h-[40%] flex-col border-t border-line-strong">
      <div className="flex items-center gap-2 border-b border-line px-4 py-2">
        <span className={mono}>Report</span>
        {r?.data && <span className="truncate font-mono text-[11.5px] text-fg-4">{r.data.model}</span>}
        <span className="ml-auto flex items-center gap-1">
          {share && r?.data?.text && <ShareButton orgId={share.orgId} projectId={share.projectId} what="this report" target={{ type: "report", id: jobId }} />}
          <button
            type="button"
            onClick={() => setRaw((x) => !x)}
            aria-pressed={raw}
            className={`inline-flex h-6 items-center gap-1 border px-1.5 text-[11.5px] ${raw ? "border-line-strong text-fg" : "border-line text-fg-4 hover:text-fg"}`}
          >
            <Code2 size={12} /> Raw
          </button>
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
  const [rawAll, setRawAll] = useState(false);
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
        <div className="mb-6 flex items-center justify-between gap-3">
          <p className={mono}>{state.data.session.title ?? "Conversation"}</p>
          <button
            type="button"
            onClick={() => setRawAll((r) => !r)}
            aria-pressed={rawAll}
            className={`inline-flex h-8 items-center gap-1.5 border px-2.5 text-[12.5px] transition-colors ${rawAll ? "border-line-strong bg-surface-2 text-fg" : "border-line text-fg-3 hover:text-fg"}`}
          >
            <Code2 size={14} strokeWidth={1.75} /> Raw
          </button>
        </div>
        <div className="flex flex-col gap-7">
          {msgs.map((m) => (
            <Message key={m.key} m={m} rawAll={rawAll} />
          ))}
        </div>
      </div>
      {state.data.jobs.length > 0 && (
        <aside aria-label="Background research" className="flex max-h-[80vh] flex-col border border-line">
          <JobsPanel jobs={state.data.jobs} loadReport={loadReport} report={report} setReport={setReport} />
        </aside>
      )}
    </div>
  );
}

/** A shared research report, read-only. */
export function SharedReport({ token }: { token: string }) {
  const [r, setR] = useState<{ data?: JobReport; error?: string } | null>(null);
  const [raw, setRaw] = useState(false);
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
        <button
          type="button"
          onClick={() => setRaw((x) => !x)}
          aria-pressed={raw}
          className={`ml-auto inline-flex h-6 items-center gap-1 border px-1.5 ${raw ? "border-line-strong text-fg" : "border-line text-fg-4 hover:text-fg"}`}
        >
          <Code2 size={12} /> Raw
        </button>
      </p>
      <div className="mt-5">
        {raw ? (
          <pre className="overflow-x-auto border border-line bg-surface px-3.5 py-3 font-mono text-[12.5px] leading-[1.55] whitespace-pre-wrap text-fg-2">{d.text}</pre>
        ) : (
          <Markdown text={d.text ?? ""} cite={(n) => d.sources?.find((s) => s.n === n)?.url} />
        )}
      </div>
      <Details m={{ key: "r", role: "assistant", text: d.text ?? "", sources: d.sources, check: d.check }} />
    </article>
  );
}
