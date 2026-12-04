"use client";

import { api } from "@/lib/auth-client";

// Shapes of /api/workspaces/:org/projects/:project/chat (backend src/projects/chat.controller.ts,
// src/agent). The steward answers each message; research it hands off runs as background jobs.

export type Source = { n: number; url: string; title: string; outlet: string | null; date: string };
export type Check = { checked: boolean; ok: boolean; numbersOk: boolean; linksOk: boolean; problems: string[]; cited: number[] };
export type Trace = { tool: string; ms: number; error?: string };

export type Session = { id: string; projectId: string; title: string | null; createdAt: string; updatedAt: string };
export type StoredMessage = {
  seq: number;
  role: "user" | "assistant";
  text: string;
  rendered: string | null;
  sources: Source[] | null;
  check: Check | null;
  model: string | null;
  createdAt: string;
};
export type JobStatus = "queued" | "running" | "done" | "failed" | "cancelled";
export type Job = {
  id: string;
  kind: "research" | "project";
  question: string;
  status: JobStatus;
  model: string;
  costUsd: number | null;
  error: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  deliveredAt: string | null;
};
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
  switchTo?: { id: string; name: string };
};

export const isRunning = (j: Pick<Job, "status">) => j.status === "queued" || j.status === "running";

export function chatApi(orgId: string, projectId: string) {
  const base = `/api/workspaces/${orgId}/projects/${projectId}/chat`;
  return {
    sessions: () => api<Session[]>(`${base}/sessions`),
    newSession: () => api<Session>(`${base}/sessions`, { method: "POST" }),
    detail: (id: string) => api<{ session: Session; messages: StoredMessage[]; jobs: Job[] }>(`${base}/sessions/${id}`),
    send: (id: string, message: string) => api<Turn>(`${base}/sessions/${id}/messages`, { method: "POST", body: { message } }),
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
