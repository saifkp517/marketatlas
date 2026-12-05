// Shapes of what lib/queries.ts returns.

export type ChatSums = {
  day: string | null;
  model: string | null;
  turns: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  cost: number;
  toolCalls: number;
  toolErrors: number;
  toolMs: number;
  checked: number;
  passed: number;
  /** Turns with a recorded wall time (latency_ms), and its sum. */
  timed: number;
  latencyMs: number;
  /** Turns with a recorded attempts count, and those the citation check sent back (attempts > 1). */
  counted: number;
  retried: number;
};

export type Benchmarks = {
  range: { from: string; to: string; days: number };
  generatedAt: string;
  days: string[];
  ingest: {
    days: { day: string; ok: number; missing: number; error: number; kept: number; duplicates: number; dropped: number }[];
    projects: {
      id: string;
      name: string;
      archived: boolean;
      filesOk: number;
      filesMissing: number;
      filesError: number;
      filesRetried: number;
      articles: number;
      duplicates: number;
      dropped: number;
      lagSeconds: number | null;
      lastFileAt: string | null;
            notDeduped: number;
      notEmbedded: number;
      backfill: { state: string; filesDone: number; filesTotal: number } | null;
    }[];
  };
  pipeline: {
    days: { day: string; storiesBuilt: number; labels: number; confidence: number | null; lowConfidence: number; fired: number; suppressed: number; }[];
    labelKinds: { label: string; source: string; model: string | null; n: number }[];
    detectionsByKind: Record<string, { fired: number; suppressed: number }>;
    suppressedByReason: Record<string, number>;
    alertStatus: Record<string, number>;
  };
  chat: {
    days: ChatSums[];
    sessions: { count: number; avgMessages: number; avgSpanSeconds: number; maxSpanSeconds: number };
  };
  jobs: {
    byStatus: { kind: string; status: string; jobs: number; avgRunSeconds: number | null; avgWaitSeconds: number | null; cost: number; checked: number; passed: number }[];
  };
  spend: {
    days: { day: string; chat: number; research: number; project: number }[];
    byModel: { model: string; units: number; cost: number; input: number; output: number; cacheRead: number; cacheWrite: number }[];
    agentLog: { agent: string; model: string | null; turns: number; errors: number; avgSeconds: number; input: number; output: number; cacheRead: number; cacheWrite: number }[];
  };
  notRecorded: string[];
};

export type Compare = {
  a: { from: string; to: string; models: ChatSums[] };
  b: { from: string; to: string; models: ChatSums[] };
};

// ---------- dates (UTC days, like the server) ----------

export const DAY_MS = 86_400_000;
export const isoDay = (d: Date) => d.toISOString().slice(0, 10);
export const shiftDay = (day: string, n: number) => isoDay(new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS));
export const today = () => isoDay(new Date());
export const shortDay = (day: string) => {
  const d = new Date(`${day}T00:00:00Z`);
  return `${d.toLocaleString("en-US", { month: "short", timeZone: "UTC" })} ${d.getUTCDate()}`;
};

// ---------- formatting ----------

export const int = (n: number) => Math.round(n).toLocaleString("en-US");

export function tokens(n: number) {
  const a = Math.abs(n);
  if (a >= 1e6) return `${(n / 1e6).toFixed(a >= 1e7 ? 1 : 2)}M`;
  if (a >= 1e3) return `${(n / 1e3).toFixed(a >= 1e4 ? 0 : 1)}k`;
  return String(Math.round(n));
}

export function usd(n: number) {
  if (n === 0) return "$0";
  const a = Math.abs(n);
  if (a < 0.01) return `$${n.toFixed(4)}`;
  if (a < 10) return `$${n.toFixed(3)}`;
  return `$${n.toFixed(2)}`;
}

export function duration(sec: number | null) {
  if (sec == null || !Number.isFinite(sec)) return "–";
  if (sec < 1) return `${Math.round(sec * 1000)} ms`;
  if (sec < 60) return `${sec < 10 ? sec.toFixed(1) : Math.round(sec)} s`;
  const m = Math.floor(sec / 60);
  if (sec < 3600) return `${m} min${sec % 60 >= 1 && m < 10 ? ` ${Math.round(sec % 60)} s` : ""}`;
  const h = Math.floor(sec / 3600);
  if (h < 48) return `${h} h${Math.round((sec % 3600) / 60) ? ` ${Math.round((sec % 3600) / 60)} min` : ""}`;
  return `${(sec / 86400).toFixed(1)} days`;
}

export const pct = (n: number, d: number, digits = 0) => (d > 0 ? `${((n / d) * 100).toFixed(digits)}%` : "–");

/** Short model name: claude-haiku-5-5 -> Haiku 5.5. */
export function modelName(m: string | null) {
  if (!m) return "Unknown";
  const x = /^claude-([a-z]+)-(\d+)-(\d+)/.exec(m);
  return x ? `${x[1][0].toUpperCase()}${x[1].slice(1)} ${x[2]}.${x[3]}` : m;
}

/** Sums of several rows, with per-turn averages. */
export function total(rows: ChatSums[]) {
  const t = { turns: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, toolCalls: 0, toolErrors: 0, toolMs: 0, checked: 0, passed: 0, timed: 0, latencyMs: 0, counted: 0, retried: 0 };
  for (const r of rows) for (const k of Object.keys(t) as (keyof typeof t)[]) t[k] += r[k];
  return t;
}
