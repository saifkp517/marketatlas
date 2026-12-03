"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "@/lib/auth-client";

// Shapes of GET analytics/* (backend/src/pipeline/analytics). Every chart endpoint takes ?range=
// and answers { status: "ready" | "empty" | "insufficient" | "unavailable" }.

export const RANGES = [
  { id: "24h", label: "24h" },
  { id: "3d", label: "3d" },
  { id: "7d", label: "7d" },
  { id: "14d", label: "14d" },
  { id: "30d", label: "30d" },
  { id: "all", label: "All" },
] as const;
export type RangeId = (typeof RANGES)[number]["id"];

export type Meta = {
  range: RangeId;
  asOf: string;
  from: string;
  to: string;
  bucketHours: number;
  buckets: number;
  prev: { from: string; to: string; covered: number } | null;
  firstHeadline: string;
};

export type Insufficient = { status: "insufficient"; need: string };
export type Empty = { status: "empty" };
export type Unavailable = { status: "unavailable"; missing: string; detail: string };
export type Resp<T> = (T & { status: "ready" }) | Insufficient | Empty;

export type Kpi = { value: number | null; previous: number | null };
export type Summary = {
  meta: Meta;
  headlines: Kpi;
  uniqueHeadlines: Kpi;
  copyShare: Kpi;
  publishers: Kpi;
  newIncidents: Kpi;
  spikeHours: number | null;
  episodes: number | null;
  labeledShare: number | null;
};

export type AnomalyPoint = {
  t: string;
  observed: number;
  expected: number | null;
  lower: number | null;
  upper: number | null;
  z: number | null;
  flag: "spike" | "drop" | null;
  strength: "moderate" | "strong" | "extreme" | null;
  alerts: number;
};
export type Episode = {
  start: string;
  end: string;
  hours: number;
  peakAt: string;
  peakZ: number;
  observed: number;
  expected: number;
  strength: "moderate" | "strong" | "extreme";
};
export type Anomalies = {
  meta: Meta;
  model: { mode: "flat" | "hour" | "hour_weekday"; completeDays: number; trailingHours: number; zThreshold: number; minObserved: number };
  series: AnomalyPoint[];
  episodes: Episode[];
  totals: { observed: number; expected: number; spikeHours: number; dropHours: number };
  partialHourExcluded: boolean;
};

export type TopicTag = "emerging" | "accelerating" | "steady" | "fading" | "ended";
export type Topics = {
  meta: Meta;
  kind: "cluster" | "theme";
  timeline: string[];
  topics: { id: string; name: string; total: number; counts: number[]; firstSeen: string | null; tag: TopicTag; ratio: number | null }[];
  other: number[];
  totals: number[];
  headlines: number;
};

export type Stack = { key: string; label: string; counts: number[] };
export type Events = {
  meta: Meta;
  timeline: string[];
  byStatus: Stack[];
  byType: Stack[];
  byCameo: Stack[];
  copies: number[];
  totals: { newIncidents: number; continuing: number; commentary: number; unclassified: number; headlines: number; copies: number };
};

export type EntityType = "org" | "person" | "location";
export type Entities = {
  meta: Meta;
  types: EntityType[];
  headlines: number;
  nodes: { id: string; type: EntityType; name: string; count: number; previous: number | null }[];
  edges: { source: string; target: string; weight: number }[];
};

export type Geography = {
  meta: Meta;
  headlines: number;
  locatedEvents: number;
  countries: { cc: string; name: string; mentions: number; share: number; events: number; eventShare: number }[];
  places: { name: string; mentions: number; share: number }[];
  heatmap: { timeline: string[]; rows: { cc: string; name: string; counts: number[] }[] };
  hotspots:
    | { kind: "country" | "place"; key: string; name: string; current: number; previous: number; share: number; previousShare: number; z: number; isNew: boolean }[]
    | null;
  hotspotsNote: string | null;
};

export type SourceRow = { source: string; headlines: number; copies: number; copyShare: number };
export type TimingRow = { source: string; clusters: number; firstCredit: number; firstShare: number; medianDelayMin: number };
export type Sources = {
  meta: Meta;
  headlines: number;
  publishers: number;
  clusters: number;
  active: SourceRow[];
  syndicated: SourceRow[];
  earliest: TimingRow[];
  delay: TimingRow[];
};

export type Narrative = {
  meta: Meta;
  by: "publisher" | "region";
  dim: "type" | "theme" | "tone";
  categories: { key: string; label: string }[];
  overall: number[];
  groups: { name: string; n: number; shares: number[]; divergence: number }[];
  excluded: number;
  minGroupN: number;
};

export type HistoryMetric = "volume" | "incidents" | "topics";
export type History = {
  meta: Meta;
  metric: HistoryMetric;
  timeline: string[];
  current: { counts: number[]; mean: number; total: number };
  comparisons: { key: string; label: string; from: string; counts: number[]; covered: number; mean: number; total: number; available: boolean; reason?: string }[];
};

export type Verdict = "stable" | "reporting" | "content" | "shifted";
export type StructDim = {
  key: string;
  label: string;
  previousHeadlines: number;
  currentHeadlines: number;
  items: { key: string; label: string; previous: number; current: number }[];
  shift: number;
  shiftHeldMix: number | null;
  p: number | null;
  verdict: Verdict;
};
export type Structure = {
  meta: Meta;
  previous: { from: string; to: string };
  dims: (StructDim | { key: string; label: string; status: "insufficient"; need: string })[];
  sources: StructDim;
  reportingShift: boolean;
};

export type Drill = {
  total: number;
  shown: number;
  rows: { title: string; url: string; source: string; ts: string; label: "incident" | "commentary" | null; reason: string | null; copy: boolean }[];
};
export type DrillFilter = Partial<{
  from: string;
  to: string;
  country: string;
  eventCountry: string;
  place: string;
  entity: string;
  etype: EntityType;
  source: string;
  story: string;
  reason: string;
  label: "incident" | "commentary" | "unlabeled";
  theme: string;
  cameo: string;
  copies: "1";
}>;

const base = (orgId: string, projectId: string) => `/api/workspaces/${orgId}/projects/${projectId}/analytics`;

export async function fetchDrill(orgId: string, projectId: string, f: DrillFilter, limit = 12) {
  const q = new URLSearchParams({ limit: String(limit) });
  for (const [k, v] of Object.entries(f)) if (v) q.set(k, v);
  return api<Drill>(`${base(orgId, projectId)}/headlines?${q}`);
}

/** Pooled "now" tick so every chart refreshes together while a project collects live. */
export type ChartState<T> = { data?: T; error?: string; loading: boolean };

/**
 * One analytics chart. Loads when the panel first scrolls near the viewport, reloads when the
 * range or params change (the previous result stays on screen, dimmed, meanwhile) and every
 * `refreshMs` while the project collects live.
 */
export function useChart<T>(
  orgId: string,
  projectId: string,
  chart: string,
  range: RangeId,
  params: Record<string, string> = {},
  refreshMs: number | null = null,
) {
  const [state, setState] = useState<{ key: string; data?: T; error?: string }>({ key: "" });
  const [seen, setSeen] = useState(false);
  const ref = useRef<HTMLDivElement | null>(null);
  const q = new URLSearchParams({ range, ...params }).toString();
  const key = `${orgId}/${projectId}/${chart}?${q}`;

  useEffect(() => {
    const el = ref.current;
    if (!el || seen) return;
    if (typeof IntersectionObserver === "undefined") {
      queueMicrotask(() => setSeen(true));
      return;
    }
    const io = new IntersectionObserver(
      (es) => {
        if (es.some((e) => e.isIntersecting)) {
          setSeen(true);
          io.disconnect();
        }
      },
      { rootMargin: "400px" },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [seen]);

  const load = useCallback(async () => {
    const { data, error } = await api<T>(`${base(orgId, projectId)}/${chart}?${q}`);
    setState((s) => (error ? { key, data: s.key === key ? s.data : undefined, error: error.message } : { key, data: data as T }));
  }, [orgId, projectId, chart, q, key]);

  useEffect(() => {
    if (!seen) return;
    queueMicrotask(load);
    if (!refreshMs) return;
    const t = setInterval(load, refreshMs);
    return () => clearInterval(t);
  }, [seen, load, refreshMs]);

  const fresh = state.key === key;
  return {
    ref,
    data: state.data as (Resp<T> | Unavailable) | undefined,
    error: fresh ? state.error : undefined,
    // Showing the previous parameters' result while the new one loads.
    loading: seen && !fresh,
  };
}

export const num = (n: number) => n.toLocaleString("en-GB");
export const pct = (x: number, digits = 0) => `${(x * 100).toFixed(digits)}%`;

/** "+12%" / "-8%" / "new" for a change against a previous value; null when it can't be said. */
export function change(value: number | null, previous: number | null): { text: string; dir: -1 | 0 | 1 } | null {
  if (value === null || previous === null) return null;
  if (previous === 0) return value === 0 ? { text: "0%", dir: 0 } : { text: "new", dir: 1 };
  const c = (value - previous) / previous;
  if (Math.abs(c) < 0.005) return { text: "0%", dir: 0 };
  return { text: `${c > 0 ? "+" : "−"}${Math.abs(c * 100).toFixed(Math.abs(c) < 0.1 ? 1 : 0)}%`, dir: c > 0 ? 1 : -1 };
}

/** "27 Nov 14:00" (UTC) for a bucket start. */
export function bucketLabel(iso: string, bucketHours: number) {
  const d = new Date(iso);
  const day = d.toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
  return bucketHours >= 24 ? day : `${day} ${iso.slice(11, 16)}`;
}
export const axisDay = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
/** Axis label: the clock time on short spans; the date at midnight (date and time otherwise) on long ones. */
export const axisTime = (iso: string, spanHours: number) =>
  spanHours <= 36 ? iso.slice(11, 16) : iso.slice(11, 16) === "00:00" ? axisDay(iso) : `${axisDay(iso)} ${iso.slice(11, 16)}`;

export function minutesLabel(m: number) {
  if (m < 60) return `${m} min`;
  const h = m / 60;
  return h < 48 ? `${h.toFixed(h < 10 ? 1 : 0)} h` : `${(h / 24).toFixed(1)} d`;
}
