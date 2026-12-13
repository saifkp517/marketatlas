"use client";

import { api, apiUrl } from "@/lib/auth-client";

// Shapes of /api/workspaces/:org/chat and the older /api/workspaces/:org/projects/:project/chat
// (backend src/projects/chat.controller.ts, src/agent). The steward answers each message; research
// it hands off runs as background jobs. A session belongs to the workspace and looks at one
// project at a time (projectId null: none yet).

export type Source = { n: number; url: string; title: string; outlet: string | null; date: string; storyId?: string | null };
/** A chart a reply shows inline (backend agent/capabilities.ts ChartSpec). */
export type ChartSpec = {
  panel: "momentum" | "anomaly" | "events" | "entities" | "geography" | "sources" | "lifecycle" | "story";
  range?: string;
  storyId?: string;
};
export type Check = { checked: boolean; ok: boolean; numbersOk: boolean; linksOk: boolean; problems: string[]; cited: number[] };
export type Trace = { tool: string; ms: number; error?: string };

export type Session = { id: string; organizationId: string; projectId: string | null; title: string | null; createdAt: string; updatedAt: string };
export type StoredMessage = {
  seq: number;
  role: "user" | "assistant";
  text: string;
  rendered: string | null;
  sources: Source[] | null;
  check: Check | null;
  model: string | null;
  charts?: ChartSpec[] | null;
  createdAt: string;
};
export type JobStatus = "queued" | "running" | "done" | "failed" | "cancelled";
export type Job = {
  id: string;
  /** The project a research job reads; null for project jobs. */
  projectId: string | null;
  /** plan_watcher: a watcher plan from the steward's brief. research, project: from before. */
  kind: "plan_watcher" | "research" | "project";
  question: string;
  status: JobStatus;
  model: string;
  costUsd: number | null;
  error: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  deliveredAt: string | null;
  /** A done project job: the draft's id (opens at /projects/<id>). A running plan_watcher job:
   * where it is (progress). A done one: the plan. */
  result?: { projectId?: string; progress?: JobProgress; plan?: { name: string; prompts: string[] } } | null;
};
/** A running planning job's step (backend agent/planner.ts PlanProgress). */
export type JobProgress = {
  stage: "angles" | "headlines" | "rewrite" | "writing";
  detail: string;
  done?: number;
  total?: number;
};
export const jobLabel = (j: Pick<Job, "kind">) => (j.kind === "plan_watcher" ? "Planning" : j.kind === "project" ? "Project draft" : "Research");
export type JobReport = Job & { text: string | null; rendered: string | null; sources: Source[] | null; check: Check | null };
export type Turn = {
  text: string;
  rendered: string;
  sources: Source[];
  check: Check;
  trace: Trace[];
  attempts: number;
  model: string;
  costUsd: number;
  charts?: ChartSpec[];
  switchTo?: { id: string; name: string };
};

export const isRunning = (j: Pick<Job, "status">) => j.status === "queued" || j.status === "running";

export function chatApi(orgId: string, projectId: string) {
  return routes(`/api/workspaces/${orgId}/projects/${projectId}/chat`);
}

/** The workspace chat: sessions start on `projectId` when given, else on no project. */
export function workspaceChatApi(orgId: string) {
  const r = routes(`/api/workspaces/${orgId}/chat`);
  return {
    ...r,
    newSession: (projectId?: string | null) =>
      api<Session>(`/api/workspaces/${orgId}/chat/sessions`, { method: "POST", body: projectId ? { projectId } : {} }),
  };
}

function routes(base: string) {
  return {
    sessions: () => api<Session[]>(`${base}/sessions`),
    newSession: () => api<Session>(`${base}/sessions`, { method: "POST" }),
    detail: (id: string) => api<{ session: Session; messages: StoredMessage[]; jobs: Job[] }>(`${base}/sessions/${id}`),
    send: (id: string, message: string) => api<Turn>(`${base}/sessions/${id}/messages`, { method: "POST", body: { message } }),
    /** The same turn, streamed: `onText` gets the reply so far as it is written. */
    sendStream: (id: string, message: string, onText: (soFar: string) => void, onSearch?: (e: SearchEvent) => void, onChart?: (c: ChartSpec) => void) =>
      streamTurn(`${base}/sessions/${id}/messages?stream=1`, message, onText, onSearch, onChart),
    jobs: (id: string) => api<Job[]>(`${base}/sessions/${id}/jobs`),
    job: (id: string, jobId: string) => api<JobReport>(`${base}/sessions/${id}/jobs/${jobId}`),
    cancel: (id: string, jobId: string) => api<{ cancelled: boolean; job: Job }>(`${base}/sessions/${id}/jobs/${jobId}/cancel`, { method: "POST" }),
  };
}

/** What the server does not keep about a turn (latency as this browser measured it, cost, tools). */
export type TurnMeta = { ms: number; costUsd: number; attempts: number; trace: Trace[] };

const metaKey = (sessionId: string) => `ma-chat:meta:${sessionId}`;
export function readMeta(sessionId: string): Record<number, TurnMeta> {
  try {
    return JSON.parse(localStorage.getItem(metaKey(sessionId)) ?? "{}") as Record<number, TurnMeta>;
  } catch {
    return {};
  }
}
export function saveMeta(sessionId: string, seq: number, m: TurnMeta) {
  try {
    localStorage.setItem(metaKey(sessionId), JSON.stringify({ ...readMeta(sessionId), [seq]: m }));
  } catch {}
}

export const sessionKey = (projectId: string) => `ma-chat:${projectId}`;
export const PROJECT_KEY = "ma-chat:project";

export function store(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {}
}
export function load(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

export const seconds = (ms: number) => (ms < 10_000 ? `${(ms / 1000).toFixed(1)} s` : ms < 120_000 ? `${Math.round(ms / 1000)} s` : `${Math.floor(ms / 60_000)} min ${Math.round((ms % 60_000) / 1000)} s`);
export const usd = (x: number) => (x < 0.01 ? `$${x.toFixed(4)}` : `$${x.toFixed(3)}`);

export type WebLink = { title: string; url: string };
/** A web search the steward ran mid-turn: its query, then the pages it found. */
export type SearchEvent = { query: string } | { links: WebLink[] };

type TurnResult = { data: Turn; error: null } | { data: null; error: { message: string; status: number } };

/** Reads the NDJSON turn stream (chat.controller.ts reply()): text deltas, resets, then done or error. */
async function streamTurn(path: string, message: string, onText: (soFar: string) => void, onSearch?: (e: SearchEvent) => void, onChart?: (c: ChartSpec) => void): Promise<TurnResult> {
  const fail = (message: string, status = 0): TurnResult => ({ data: null, error: { message, status } });
  let res: Response;
  try {
    res = await fetch(`${apiUrl}${path}`, {
      method: "POST",
      credentials: "include",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ message }),
    });
  } catch {
    return fail("Can't reach the server. Try again.");
  }
  if (!res.ok || !res.body) {
    const body = (await res.json().catch(() => null)) as { message?: string } | null;
    return fail(body?.message ?? "That didn't work. Try again.", res.status);
  }
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buf = "";
  let text = "";
  for (;;) {
    const { value, done } = await reader.read().catch(() => ({ value: undefined, done: true }));
    if (done) break;
    buf += value;
    let i: number;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line) continue;
      const e = JSON.parse(line) as { type: "text"; delta: string } | { type: "reset" } | ({ type: "search" } & SearchEvent) | { type: "chart"; chart: ChartSpec } | { type: "done"; turn: Turn } | { type: "error"; message: string };
      if (e.type === "text") onText((text += e.delta));
      else if (e.type === "reset") onText((text = ""));
      else if (e.type === "search") onSearch?.("query" in e ? { query: e.query } : { links: e.links });
      else if (e.type === "chart") onChart?.(e.chart);
      else if (e.type === "done") return { data: e.turn, error: null };
      else return fail(e.message, 502);
    }
  }
  return fail("The reply was cut off. Try again.");
}
