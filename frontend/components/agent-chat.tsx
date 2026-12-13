"use client";

import { setDock } from "@/components/chat-dock";

import Link from "next/link";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { ArrowUp, ArrowUpRight, Check as CheckIcon, ChevronDown, Circle, Copy, FileText, FlaskConical, Globe, Loader2, SquarePen, X } from "lucide-react";
import { Logo } from "@/components/logo";
import { authClient } from "@/lib/auth-client";
import { Markdown } from "@/components/chat";
import {
  isRunning,
  load,
  readMeta,
  saveMeta,
  seconds,
  store,
  workspaceChatApi,
  usd,
  type ChartSpec,
  type Check,
  type Job,
  type JobReport,
  type Session,
  type Source,
  type StoredMessage,
  type TurnMeta,
  type WebLink,
  jobLabel,
  type JobProgress,
} from "@/lib/chat";
import { mono } from "@/lib/ui";
import { api } from "@/lib/auth-client";
import { ShareButton } from "@/components/share-button";
import { refreshProjects, useProjects } from "@/lib/projects";
import { ChatChart } from "@/components/chat-chart";

// The agent chat as a test bench: one conversation per session with the project's steward (fast
// model) and the background research it starts (slower model). Replies are shown as rendered
// markdown, and each reply says which model wrote it, how long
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
  /** Still being written: no footer yet. */
  streaming?: boolean;
  /** Charts shown under the text (the steward's chart tools). */
  charts?: ChartSpec[] | null;
  /** Written by the app, not a turn (the opening, burst alerts): no footer. */
  system?: boolean;
  /** Suggested questions shown as chips under it (the opening). */
  questions?: string[];
  /** A line kept apart from the cited facts (the opening's "why it matters"). */
  why?: string;
};

/** Chat-wide context the messages need: where charts load from and where citations go. */
const ChatCtx = createContext<{ orgId: string; projectId: string | null }>({ orgId: "", projectId: null });

const SUGGESTIONS = ["What happened in the last 24 hours?", "Which stories are growing fastest?", "Research how tanker-attack coverage changed over two weeks."];

/** Before any project is picked: the agent can list or switch to projects. */
const WORKSPACE_SUGGESTIONS = ["What projects do I have?", "Switch to the Hormuz project."];

/** The sidebar's conversation list (in AppShell) and this page talk through window events. */
export const CHAT_OPEN = "ma-chat:open";
export const CHAT_CHANGED = "ma-chat:changed";
export type ChatChanged = { sessions: Session[]; current: string | null };

/** Project names by id, for labelling jobs (empty on shared pages). */
const ProjectNames = createContext<Map<string, string>>(new Map());

/** The workspace's remembered conversation. */
const wsKey = (orgId: string) => `ma-chat:ws:${orgId}`;

const toMsg =(m: StoredMessage, meta: Record<number, TurnMeta>): Msg => ({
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

/** The workspace's chat. ?project= starts a new conversation on that project; without it the
 * last conversation reopens. Works with no projects at all: the agent can set one up. */
export function ChatPage({ projectParam, docked }: { projectParam: string | null; docked?: boolean }) {
  const { orgId, projects } = useProjects();
  if (!orgId || projects === null)
    return (
      <p className={`${mono} p-8`} aria-live="polite">
        Loading…
      </p>
    );
  const live = projects.filter((p) => p.launchedAt).map((p) => ({ id: p.id, name: p.name }));
  const names = new Map(projects.map((p) => [p.id, p.name]));
  const start = live.some((p) => p.id === projectParam) ? projectParam : null;
  return (
    <ProjectNames.Provider value={names}>
      <Bench key={`${orgId}:${start ?? ""}`} orgId={orgId} startProject={start} projects={live} docked={docked} />
    </ProjectNames.Provider>
  );
}

function Bench({ orgId, startProject, projects, docked }: { orgId: string; startProject: string | null; projects: { id: string; name: string }[]; docked?: boolean }) {
  const chat = useMemo(() => workspaceChatApi(orgId), [orgId]);
  const names = useContext(ProjectNames);
  /** The conversation's project (null: the whole workspace). */
  const [projectId, setProjectId] = useState<string | null>(startProject);
  const projectName = projectId ? (names.get(projectId) ?? "this project") : null;
  const [session, setSession] = useState<string | null>(null);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [busy, setBusy] = useState<{ since: number; text?: string; query?: string; links?: WebLink[]; charts?: ChartSpec[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [report, setReport] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [panel, setPanel] = useState(false);
  const known = useRef(new Map<string, Job["status"]>());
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
      setReport(null);
      store(wsKey(orgId), id);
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
        store(wsKey(orgId), null);
        setSession(null);
        setMsgs([]);
        setJobs([]);
        return;
      }
      setProjectId(data.session.projectId);
      const meta = readMeta(id);
      setMsgs(data.messages.map((m) => toMsg(m, meta)));
      setJobs(data.jobs);
      known.current = new Map(data.jobs.map((j) => [j.id, j.status]));
    },
    [chat, orgId],
  );

  // A ?project= link starts a fresh conversation there; otherwise the last one reopens.
  // The docked panel always reopens the last one: it remounts on every page change.
  useEffect(() => {
    queueMicrotask(() => {
      void open(startProject && !docked ? null : load(wsKey(orgId)));
      void listSessions();
    });
  }, [orgId, startProject, docked, open, listSessions]);

  /** Picking a project in the pill starts a new conversation on it. */
  const pickProject = (id: string | null) => {
    if (id === projectId) return;
    if (session) void open(null);
    setProjectId(id);
  };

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
            text:
              j.kind === "plan_watcher"
                ? `Planning ${j.status === "done" ? "finished" : j.status}.${j.error ? ` ${j.error}` : ""}`
                : `${jobLabel(j)} ${j.status === "done" ? "finished" : j.status}: “${j.question}”.${j.status === "done" ? " Ask for it here, or open the report." : j.error ? ` ${j.error}` : ""}`,
          })),
        ]);
      // a finished project draft is shown right away: the steward presents it and asks to launch
      if (ended.some((j) => j.kind === "project")) refreshProjects(); // the new draft joins the sidebar
      if (ended.some((j) => j.kind === "project" && j.status === "done")) void sendRef.current("Show me the draft.");
      // a finished plan is shown right away: the steward relays its message and asks to set it up
      else if (ended.some((j) => j.kind === "plan_watcher" && j.status === "done")) void sendRef.current("Show me what you found.");
    }, 1500);
    return () => clearInterval(t);
  }, [chat, session, running]);

  // A project's chat opens with its pre-written brief (GET opening) and 3 suggested questions.
  const opening = useOpening(orgId, projectId);
  // Burst alerts arrive as messages: those of the last 24 hours on open, then each new one.
  useBursts(orgId, projectId, (b) => setMsgs((m) => (m.some((x) => x.key === b.key) ? m : [...m, b])));

  const sendRef = useRef<(text: string) => Promise<void>>(async () => {});
  useEffect(() => {
    sendRef.current = send;
  });

  async function send(text: string) {
    const q = text.trim();
    if (!q || busy) return;
    setError(null);
    setMsgs((m) => [...m, { key: `u-${Date.now()}`, role: "user", text: q }]);
    const since = performance.now();
    setBusy({ since: Date.now() });
    let id = session;
    if (!id) {
      const { data, error } = await chat.newSession(projectId);
      if (!data) {
        setBusy(null);
        return setError(error?.message ?? "Couldn't start a conversation.");
      }
      id = data.id;
      setSession(id);
      store(wsKey(orgId), id);
    }
    const { data, error } = await chat.sendStream(id, q, (text) => setBusy((b) => (b ? { ...b, text } : b)), (e) =>
      setBusy((b) => {
        if (!b) return b;
        if ("query" in e) return { ...b, query: e.query };
        const seen = new Set((b.links ?? []).map((l) => l.url));
        return { ...b, links: [...(b.links ?? []), ...e.links.filter((l) => !seen.has(l.url) && seen.add(l.url))] };
      }),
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
      setMsgs((cur) => [
        // app-written messages (burst alerts) keep their place in time; job lines stay at the end
        ...[...fresh.data!.messages.map((x) => toMsg(x, metas)), ...cur.filter((x) => x.system && x.createdAt)].sort((a, b) => Date.parse(a.createdAt!) - Date.parse(b.createdAt!)),
        ...cur.filter((x) => x.role === "event" || (x.system && !x.createdAt)),
      ]);
      setJobs(fresh.data.jobs);
      fresh.data.jobs.forEach((j) => !known.current.has(j.id) && known.current.set(j.id, j.status));
      // the agent's switchProject moves this same conversation; the session already points there
      setProjectId(fresh.data.session.projectId);
    } else if (data.switchTo) setProjectId(data.switchTo.id);
    void listSessions();
    // a turn can launch a draft: the sidebar's dot and status change
    if (data.trace.some((c) => c.tool === "launchProject")) refreshProjects();
  }

  async function cancel(jobId: string) {
    if (!session) return;
    await chat.cancel(session, jobId);
    const { data } = await chat.jobs(session);
    if (data) setJobs(data);
  }

  const sessionTitle = sessions.find((s) => s.id === session)?.title;
  const loadReport = useCallback<LoadReport>((jobId) => (session ? chat.job(session, jobId) : Promise.resolve({ data: null, error: { message: "No conversation." } })), [chat, session]);

  const empty = !loading && !msgs.length && !busy && !projectId;
  const picker = <ProjectPill value={projectId} onChange={pickProject} options={projects} disabled={!!busy} />;
  const reportProject = jobs.find((j) => j.id === report)?.projectId ?? projectId;
  const composer = <Composer busy={!!busy} onSend={send} picker={picker} autoFocus={empty} hint={projectName ? `Ask anything about ${projectName}` : "Ask about your projects"} />;
  // the sidebar opens a conversation (or a new one, null) through an event
  useEffect(() => {
    const on = (e: Event) => void open((e as CustomEvent<string | null>).detail);
    window.addEventListener(CHAT_OPEN, on);
    return () => window.removeEventListener(CHAT_OPEN, on);
  }, [open]);

  return (
    <div className="relative flex h-full min-h-0">
      {panel && <button type="button" aria-label="Close background research" onClick={() => setPanel(false)} className={docked ? "absolute inset-0 z-30 bg-black/50" : "fixed inset-0 z-30 bg-black/50 md:hidden"} />}
      {panel && (
        <aside aria-label="Background research" className={`absolute inset-y-0 left-0 z-40 flex w-[300px] max-w-[85%] shrink-0 flex-col border-r border-line/60 bg-surface ${docked ? "" : "md:static md:z-auto"}`}>
          <JobsPanel jobs={jobs} loadReport={null} report={null} setReport={setReport} onCancel={cancel} />
        </aside>
      )}
      <section aria-label="Conversation" className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-12 shrink-0 items-center gap-2 px-3 sm:px-4">
          <button
            type="button"
            onClick={() => setPanel((v) => !v)}
            aria-pressed={panel}
            aria-label={panel ? "Hide background research" : `Show background research${running ? " (running)" : ""}`}
            title="Background research"
            className={`relative grid size-8 shrink-0 place-items-center rounded-md transition-colors ${panel ? "bg-surface-3 text-fg" : "text-fg-3 hover:bg-surface-3 hover:text-fg"}`}
          >
            <FlaskConical size={15} strokeWidth={1.75} />
            {running && <span aria-hidden className="absolute top-1.5 right-1.5 size-1.5 animate-pulse rounded-full bg-amber" />}
          </button>
          <h1 className="min-w-0 truncate text-[13.5px] font-medium text-fg">{session ? (sessionTitle ?? "Untitled") : "New chat"}</h1>
          <div className="ml-auto flex items-center gap-1.5">
            {session && projectId && msgs.some((m) => m.role === "assistant") && (
              <ShareButton orgId={orgId} projectId={projectId} what="this conversation" target={{ type: "chat", id: session }} />
            )}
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
                {projectName ? `What do you want to know about ${projectName}?` : firstName ? `What are we watching, ${firstName}?` : "What are we watching?"}
              </h2>
              <div className="rise" style={{ ["--d" as string]: "60ms" }}>
                {composer}
              </div>
              {error && (
                <p role="alert" className="mt-3 text-[13px] text-danger">
                  {error}
                </p>
              )}
              <ul className="rise mt-5 flex flex-col items-center gap-1.5" style={{ ["--d" as string]: "120ms" }}>
                {(projectId ? SUGGESTIONS : WORKSPACE_SUGGESTIONS).map((s) => (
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
            <ChatCtx.Provider value={{ orgId, projectId }}>
              <Messages
                msgs={projectId ? [opening, ...msgs] : msgs}
                jobs={jobs}
                busy={busy}
                loading={loading}
                error={error}
                onOpenReport={setReport}
                onCancel={cancel}
                onChoose={(c) => void send(c)}
              />
            </ChatCtx.Provider>
            <div className="shrink-0 px-4 pb-4 sm:px-6">
              <div className="mx-auto max-w-[920px]">{composer}</div>
            </div>
          </>
        )}
      </section>

      {report && (
        <Sheet label="Report" wide onClose={() => setReport(null)}>
          <Report key={report} load={loadReport} jobId={report} share={reportProject ? { orgId, projectId: reportProject } : undefined} onClose={() => setReport(null)} />
        </Sheet>
      )}
    </div>
  );
}

function Sheet({ label, wide, onClose, children }: { label: string; wide?: boolean; onClose: () => void; children: ReactNode }) {
  useEffect(() => {
    const k = (e: globalThis.KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onClose]);
  return (
    <>
      <button type="button" aria-label={`Close ${label.toLowerCase()}`} onClick={onClose} className="fixed inset-0 z-40 bg-black/50" />
      <aside
        role="dialog"
        aria-label={label}
        className={`fixed inset-y-0 right-0 z-50 flex w-full flex-col border-l border-line bg-surface-2 shadow-2xl ${wide ? "sm:w-[min(720px,92vw)]" : "sm:w-[400px]"}`}
      >
        {!wide && (
          <button type="button" onClick={onClose} aria-label={`Close ${label.toLowerCase()}`} className="absolute top-3 right-3 grid size-7 place-items-center rounded-md text-fg-4 hover:bg-surface-3 hover:text-fg">
            <X size={15} />
          </button>
        )}
        {children}
      </aside>
    </>
  );
}

function ProjectPill({
  value,
  onChange,
  options,
  disabled,
}: {
  value: string | null;
  onChange: (v: string | null) => void;
  options: { id: string; name: string }[];
  disabled?: boolean;
}) {
  return (
    <label className="relative inline-flex min-w-0 items-center">
      <span className="sr-only">Project</span>
      {value ? (
        <span className="pointer-events-none absolute left-3 size-1.5 rounded-full bg-success" aria-hidden />
      ) : (
        <Globe size={13} strokeWidth={1.75} className="pointer-events-none absolute left-2.5 text-fg-3" aria-hidden />
      )}
      <select
        value={value ?? ""}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value || null)}
        className="h-8 max-w-[220px] min-w-0 cursor-pointer appearance-none truncate rounded-full border border-line bg-surface-3 pr-7 pl-7 text-[12.5px] text-fg-2 outline-none transition-colors hover:border-line-strong hover:text-fg focus-visible:border-amber/60"
      >
        <option value="" className="bg-surface text-fg">
          Whole workspace
        </option>
        {options.map((o) => (
          <option key={o.id} value={o.id} className="bg-surface text-fg">
            {o.name}
          </option>
        ))}
      </select>
      <ChevronDown size={13} className="pointer-events-none absolute top-1/2 right-2.5 -translate-y-1/2 text-fg-4" />
    </label>
  );
}

function Messages({
  msgs,
  jobs,
  busy,
  loading,
  error,
  onOpenReport,
  onCancel,
  onChoose,
}: {
  msgs: Msg[];
  jobs: Job[];
  busy: { since: number; text?: string; query?: string; links?: WebLink[]; charts?: ChartSpec[] } | null;
  loading: boolean;
  error: string | null;
  onOpenReport: (id: string) => void;
  onCancel: (id: string) => void;
  /** A choice chip was clicked: send it as the user's reply. */
  onChoose: (choice: string) => void;
}) {
  const end = useRef<HTMLDivElement>(null);
  // follow the conversation once it has started; a project's opening is read from the top
  const started = !!busy || msgs.some((m) => m.role === "user");
  useEffect(() => {
    if (started) end.current?.scrollIntoView({ block: "end" });
  }, [started, msgs.length, busy?.since, busy?.text, busy?.charts?.length, jobs.length]);
  const now = useNow(jobs.some(isRunning));
  // each job card sits after the last message written before the job started
  const after = (m: Msg, next?: Msg) =>
    jobs.filter((j) => {
      const t = Date.parse(j.createdAt);
      const a = m.createdAt ? Date.parse(m.createdAt) : -Infinity;
      const b = next?.createdAt ? Date.parse(next.createdAt) : Infinity;
      return t >= a && t < b;
    });
  const placed = new Set<string>();
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto flex max-w-[920px] flex-col gap-8 px-4 pt-6 pb-10 sm:px-6">
        {loading && <p className="animate-pulse text-[13px] text-fg-4">Loading conversation…</p>}
        {msgs.map((m, i) => (
          <div key={m.key} className="contents">
            <Message m={m} onChoose={!busy && (i === msgs.length - 1 || m.questions?.length) ? onChoose : undefined} />
            {m.role === "assistant" &&
              after(m, msgs.slice(i + 1).find((x) => x.role === "assistant" && x.createdAt)).map((j) => {
                placed.add(j.id);
                return <JobCard key={j.id} j={j} now={now} onOpen={onOpenReport} onCancel={onCancel} />;
              })}
          </div>
        ))}
        {jobs
          .filter((j) => !placed.has(j.id))
          .map((j) => (
            <JobCard key={j.id} j={j} now={now} onOpen={onOpenReport} onCancel={onCancel} />
          ))}
        {busy?.links?.length ? <WebTrail links={busy.links} searching={!busy.text} /> : null}
        {busy && (busy.text || busy.charts?.length ? <Message m={{ key: "streaming", role: "assistant", text: busy.text ?? "", streaming: true, charts: busy.charts }} /> : <Waiting since={busy.since} status={busy.query ? `Searching the web: ${busy.query}` : undefined} />)}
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

function Waiting({ since, status }: { since: number; status?: string }) {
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
      <span className="min-w-0 truncate">{status ?? "Thinking"}</span> <span className="font-mono text-[11.5px] text-fg-4 tabular-nums">{seconds(Math.max(0, now - since))}</span>
    </p>
  );
}

function Message({ m, onChoose }: { m: Msg; onChoose?: (choice: string) => void }) {
  const [copied, setCopied] = useState(false);
  const ctx = useContext(ChatCtx);
  const { body, choices } = splitChoices(m.text);
  if (m.role === "event")
    return (
      <p role="status" className="mx-auto flex items-center gap-2 rounded-full border border-line px-3 py-1 text-center text-[12px] text-fg-3">
        <span className="size-1.5 shrink-0 rounded-full bg-amber" aria-hidden />
        {m.text}
      </p>
    );
  if (m.role === "user")
    return <div className="ml-auto max-w-[85%] rounded-2xl rounded-br-md border border-amber/15 bg-[color-mix(in_oklab,var(--surface-4)_88%,var(--amber))] px-4 py-2.5 text-[14.5px] leading-relaxed whitespace-pre-wrap text-fg sm:max-w-[75%]">{m.text}</div>;
  // a citation opens the story it rests on (the article itself when it has no story)
  const cite = (n: number) => {
    const src = m.sources?.find((s) => s.n === n);
    return src?.storyId && ctx.projectId ? `/projects/${ctx.projectId}/stories/${src.storyId}` : src?.url;
  };
  return (
    <div className="flex min-w-0 gap-3">
    <Mark />
    <article className="group/msg min-w-0 flex-1 text-[15px] leading-[1.7] [&_a]:text-amber/90 [&_a]:decoration-amber/40 hover:[&_a]:text-amber">
      <Markdown text={body} cite={cite} />
      {m.why && <p className="mt-3 border-l-2 border-amber/40 pl-3 text-[14px] leading-relaxed text-fg-3">{m.why}</p>}
      {ctx.projectId && m.charts?.map((c, i) => <ChatChart key={`${c.panel}-${c.range ?? c.storyId ?? i}`} c={c} orgId={ctx.orgId} projectId={ctx.projectId!} />)}
      {onChoose && choices.length > 0 && <Choices choices={choices} onChoose={onChoose} />}
      {m.questions?.length ? <Questions questions={m.questions} onAsk={onChoose} /> : null}
      {!m.streaming && !m.system && <Details m={m} />}
      {!m.streaming && !m.system && <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] text-fg-4 opacity-60 transition-opacity group-hover/msg:opacity-100 focus-within:opacity-100">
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

/** The opening's suggested questions: a click asks it. */
function Questions({ questions, onAsk }: { questions: string[]; onAsk?: (q: string) => void }) {
  return (
    <div className="mt-4 flex flex-wrap gap-2" role="group" aria-label="Suggested questions">
      {questions.map((q) => (
        <button
          key={q}
          type="button"
          disabled={!onAsk}
          onClick={() => onAsk?.(q)}
          className="rounded-full border border-line px-3.5 py-1.5 text-left text-[13.5px] leading-snug text-fg-2 transition-colors hover:border-amber/50 hover:text-fg disabled:opacity-50"
        >
          {q}
        </button>
      ))}
    </div>
  );
}

type OpeningResp = {
  opening: { day: string; summary: string; why: string; questions: string[]; sources: { n: number; storyId: string; url: string; title: string; date: string }[]; createdAt: string } | null;
  name: string;
  description: string | null;
  articles: number;
  stories: number;
};

/** The project's opening as a message: the pre-written brief, or what it is collecting until then. */
function useOpening(orgId: string, projectId: string | null): Msg {
  const [r, setR] = useState<{ id: string; data: OpeningResp | null } | null>(null);
  useEffect(() => {
    if (!projectId) return;
    let stop = false;
    const get = async () => {
      const { data } = await api<OpeningResp>(`/api/workspaces/${orgId}/projects/${projectId}/opening`);
      if (!stop) setR({ id: projectId, data });
      return data;
    };
    // until the first one is written, look again every 30 s
    void get();
    const t = setInterval(async () => {
      const d = await get();
      if (d?.opening) clearInterval(t);
    }, 30_000);
    return () => {
      stop = true;
      clearInterval(t);
    };
  }, [orgId, projectId]);
  const d = r?.id === projectId ? r.data : null;
  if (!d) return { key: "opening", role: "assistant", text: "Loading the latest brief…", system: true, streaming: true };
  if (!d.opening)
    return {
      key: "opening",
      role: "assistant",
      system: true,
      text: d.articles
        ? `**${d.name}** is collecting news: ${d.articles.toLocaleString()} headlines so far, grouped into ${d.stories.toLocaleString()} stories. The first summary is being written and will show up here in a few minutes.`
        : `**${d.name}** is collecting its first headlines. The first summary will show up here once stories have formed.`,
      questions: d.stories ? ["What are the biggest stories so far?", "What happened in the last 24 hours?", "Which stories are growing fastest?"] : undefined,
    };
  const o = d.opening;
  return {
    key: "opening",
    role: "assistant",
    system: true,
    text: `**Latest brief · ${o.day}**\n\n${o.summary}`,
    sources: o.sources.map((x) => ({ ...x, outlet: null })),
    why: o.why,
    questions: o.questions,
    createdAt: o.createdAt,
  };
}

type BurstResp = { id: string; storyId: string | null; sliceTs: string; kinds: string[]; createdAt: string; title: string | null }[];

/** Polls the project's burst alerts; each one becomes a message with its chart. */
function useBursts(orgId: string, projectId: string | null, add: (m: Msg) => void) {
  const addRef = useRef(add);
  useEffect(() => {
    addRef.current = add;
  });
  useEffect(() => {
    if (!projectId) return;
    let since = "";
    const get = async () => {
      const { data } = await api<BurstResp>(`/api/workspaces/${orgId}/projects/${projectId}/bursts${since ? `?since=${encodeURIComponent(since)}` : ""}`);
      for (const b of data ?? []) {
        since = b.createdAt;
        addRef.current({
          key: `burst-${b.id}`,
          role: "assistant",
          system: true,
          createdAt: b.createdAt,
          text: `**Something just spiked:** ${b.title ?? "coverage of this project"} (${b.kinds.map((k) => k.toLowerCase().replace(/_/g, " ")).join(", ")}, ${new Date(b.sliceTs).toUTCString().slice(5, 22)} UTC).`,
          charts: [b.storyId ? { panel: "story", storyId: b.storyId } : { panel: "anomaly", range: "24h" }],
        });
      }
    };
    void get();
    const t = setInterval(get, 60_000);
    return () => clearInterval(t);
  }, [orgId, projectId]);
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

const host = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
};

/** The pages the steward's web searches found this turn, newest last: site icon, title, site. */
function WebTrail({ links, searching }: { links: WebLink[]; searching: boolean }) {
  const [all, setAll] = useState(false);
  const shown = all ? links : links.slice(-6);
  return (
    <section aria-label="Pages the agent is reading" aria-live="polite" className="ml-10 flex flex-col gap-1.5">
      <p className={`${mono} flex items-center gap-2`}>
        <Globe size={12} aria-hidden className={searching ? "animate-pulse text-amber" : ""} />
        {searching ? "Reading" : "Read"} {links.length} {links.length === 1 ? "page" : "pages"}
        {!all && links.length > shown.length && (
          <button type="button" onClick={() => setAll(true)} className="text-fg-4 underline-offset-2 hover:text-fg hover:underline">
            show all
          </button>
        )}
      </p>
      <ul className="grid gap-1.5 sm:grid-cols-2">
        {shown.map((l) => (
          <li key={l.url}>
            <a
              href={l.url}
              target="_blank"
              rel="noreferrer"
              className="flex min-w-0 items-center gap-2.5 rounded-lg border border-line bg-surface-2 px-3 py-2 transition-colors hover:border-line-strong"
            >
              <Favicon url={l.url} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13px] text-fg">{l.title}</span>
                <span className="block truncate text-[11.5px] text-fg-4">{host(l.url)}</span>
              </span>
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Favicon({ url }: { url: string }) {
  const [broken, setBroken] = useState(false);
  if (broken) return <Globe size={16} aria-hidden className="shrink-0 text-fg-4" />;
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={`https://www.google.com/s2/favicons?domain=${host(url)}&sz=32`}
      alt=""
      width={16}
      height={16}
      className="size-4 shrink-0 rounded-sm"
      onError={() => setBroken(true)}
    />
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

function Composer({ busy, onSend, picker, autoFocus, hint }: { busy: boolean; hint: string; onSend: (text: string) => void; picker: ReactNode; autoFocus?: boolean }) {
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
        placeholder={busy ? "Waiting for the reply…" : hint}
        aria-label="Message"
        className="block min-h-[48px] w-full resize-none bg-transparent px-4 pt-3 pb-1 text-[15px] leading-[1.5] text-fg outline-none placeholder:text-fg-4"
      />
      <div className="flex items-center gap-2 px-2.5 pb-2.5" onClick={(e) => e.stopPropagation()}>
        {picker}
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

/** A background job as a card in the conversation stream. */
function JobCard({ j, now, onOpen, onCancel }: { j: Job; now: number; onOpen: (id: string) => void; onCancel: (id: string) => void }) {
  if (j.kind === "plan_watcher") return <ChefCard j={j} now={now} onCancel={onCancel} />;
  return (
    <div className="flex items-start gap-3 rounded-xl border border-line bg-surface-2 px-4 py-3">
      <span className="mt-0.5 shrink-0">
        {isRunning(j) ? <Loader2 size={15} className="animate-spin text-amber" /> : <FlaskConical size={15} strokeWidth={1.75} className={STATUS_TONE[j.status]} />}
      </span>
      <div className="min-w-0 flex-1">
        <p className="flex flex-wrap items-center gap-x-2 text-[11.5px] text-fg-4">
          <span className={STATUS_TONE[j.status]}>
            {jobLabel(j)} · {j.status}
          </span>
          <span className="font-mono tabular-nums">{elapsed(j, now)}</span>
          {j.costUsd !== null && <span className="font-mono">{usd(j.costUsd)}</span>}
        </p>
        <p className="mt-1 text-[13.5px] leading-snug text-fg-2">{j.question}</p>
        {j.error && <p className="mt-1 text-[12px] text-danger">{j.error}</p>}
        <JobProject j={j} />
      </div>
      {isRunning(j) && (
        <button type="button" onClick={() => onCancel(j.id)} className="inline-flex h-7 shrink-0 items-center gap-1 rounded-full border border-line px-2.5 text-[12px] text-fg-3 hover:border-line-strong hover:text-fg">
          <X size={12} /> Cancel
        </button>
      )}
      {j.status === "done" && (
        <button type="button" onClick={() => onOpen(j.id)} className="inline-flex h-7 shrink-0 items-center gap-1 rounded-full bg-solid px-3 text-[12px] font-medium text-solid-fg hover:bg-white">
          <FileText size={12} /> Report
        </button>
      )}
    </div>
  );
}

const CHEF_STEPS: { stage: JobProgress["stage"]; label: string }[] = [
  { stage: "angles", label: "Working out which angles to watch" },
  { stage: "headlines", label: "Reading the last 15 days of headlines" },
  { stage: "rewrite", label: "Rephrasing angles the news barely covers" },
  { stage: "writing", label: "Writing up what it found" },
];

/** A planning job, live: the chef's steps with the current one animated; the plan when done. */
function ChefCard({ j, now, onCancel }: { j: Job; now: number; onCancel: (id: string) => void }) {
  const p = j.result?.progress;
  const live = isRunning(j);
  const done = j.status === "done";
  const at = live ? (p ? CHEF_STEPS.findIndex((s) => s.stage === p.stage) : 0) : done ? CHEF_STEPS.length : -1;
  // the rewrite step only shows while the job is in it
  const steps = CHEF_STEPS.filter((s) => s.stage !== "rewrite" || (live && p?.stage === "rewrite"));
  const plan = j.result?.plan;
  return (
    <div className="rounded-xl border border-line bg-surface-2 px-4 py-3.5" aria-live="polite">
      <p className="flex flex-wrap items-center gap-x-2 text-[11.5px] text-fg-4">
        <span className={STATUS_TONE[j.status]}>
          {live ? "Planning your watch" : done ? "Plan ready" : `Planning ${j.status}`}
        </span>
        <span className="font-mono tabular-nums">{elapsed(j, now)}</span>
        {live && (
          <button type="button" onClick={() => onCancel(j.id)} className="ml-auto inline-flex h-6 items-center gap-1 rounded-full border border-line px-2 text-[11.5px] text-fg-3 hover:border-line-strong hover:text-fg">
            <X size={11} /> Cancel
          </button>
        )}
      </p>
      <ol className="mt-3 flex flex-col gap-2">
        {steps.map((s) => {
          const i = CHEF_STEPS.indexOf(s);
          const state = i < at ? "done" : i === at && live ? "now" : "todo";
          return (
            <li key={s.stage} className="flex items-start gap-2.5">
              <span className="mt-[3px] grid h-3.5 w-3.5 shrink-0 place-items-center">
                {state === "done" ? (
                  <CheckIcon size={13} className="text-fg-3" />
                ) : state === "now" ? (
                  <Loader2 size={13} className="animate-spin text-amber" />
                ) : (
                  <Circle size={9} className="text-fg-4/60" />
                )}
              </span>
              <div className="min-w-0 flex-1">
                <p className={`text-[13px] leading-snug ${state === "now" ? "text-fg" : state === "done" ? "text-fg-3" : "text-fg-4"}`}>{s.label}</p>
                {state === "now" && p && p.stage === s.stage && (
                  <div className="mt-1">
                    <p key={p.detail} className="truncate text-[12px] text-fg-3 motion-safe:animate-[fadein_300ms_ease-out]">
                      {p.stage === "headlines" && p.total ? `${(p.done ?? 0) + 1} of ${p.total}: ` : ""}
                      {p.detail}
                    </p>
                    {p.stage === "headlines" && p.total ? (
                      <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-surface-3">
                        <div className="h-full rounded-full bg-amber transition-[width] duration-700 ease-out" style={{ width: `${Math.round((((p.done ?? 0) + 0.5) / p.total) * 100)}%` }} />
                      </div>
                    ) : null}
                  </div>
                )}
              </div>
            </li>
          );
        })}
      </ol>
      {done && plan && (
        <p className="mt-3 border-t border-line pt-2.5 text-[12px] text-fg-3">
          <span className="text-fg-2">{plan.name}</span> · watching {plan.prompts.length} angles
        </p>
      )}
      {j.error && <p className="mt-2 text-[12px] text-danger">{j.error}</p>}
    </div>
  );
}

/** Which project a research job read, and a link into a finished project draft. */
function JobProject({ j }: { j: Job }) {
  const names = useContext(ProjectNames);
  const draft = j.kind === "project" && j.status === "done" ? j.result?.projectId : null;
  const on = j.kind === "research" && j.projectId ? names.get(j.projectId) : null;
  if (!draft && !on) return null;
  return (
    <p className="mt-1.5 flex flex-wrap items-center gap-x-3 text-[12px] text-fg-4">
      {on && <span>on {on}</span>}
      {draft && (
        <Link href={`/projects/${draft}`} className="inline-flex items-center gap-1 text-fg-2 underline-offset-2 hover:text-fg hover:underline">
          Open draft <ArrowUpRight size={12} />
        </Link>
      )}
    </p>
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
      <div className="border-b border-line/60 py-3 pr-12 pl-4">
        <p className="text-[13.5px] text-fg">Background research</p>
        <p className="mt-0.5 text-[12px] text-fg-4">Jobs the agent started in this conversation.{onCancel ? " They run while you keep chatting." : ""}</p>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {!list.length ? (
          <p className="px-4 py-4 text-[12.5px] text-fg-4">None yet. Ask for something that needs digging and the agent hands it off here.</p>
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
                <JobProject j={j} />
                <p className="mt-1.5 flex flex-wrap items-center gap-x-2 text-[11.5px] text-fg-4">
                  <span className="font-mono">{j.model}</span>
                  {j.costUsd !== null && <span className="font-mono">· {usd(j.costUsd)}</span>}
                  {j.error && <span className="text-danger">· {j.error}</span>}
                </p>
                <p className="mt-2 flex gap-2">
                  {isRunning(j) && onCancel && (
                    <button type="button" onClick={() => onCancel(j.id)} className="inline-flex h-7 items-center gap-1 rounded-md border border-line px-2 text-[12px] text-fg-2 hover:border-line-strong hover:text-fg">
                      <X size={12} /> Cancel
                    </button>
                  )}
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
      {report && loadReport && <Report key={report} load={loadReport} jobId={report} share={share} onClose={() => setReport(null)} />}
    </div>
  );
}

function Report({ load, jobId, share, onClose }: { load: LoadReport; jobId: string; share?: { orgId: string; projectId: string }; onClose: () => void }) {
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
          {share && r?.data?.text && <ShareButton orgId={share.orgId} projectId={share.projectId} what="this report" target={{ type: "report", id: jobId }} />}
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
