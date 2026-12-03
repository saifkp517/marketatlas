"use client";

import { useCallback, useEffect, useState } from "react";
import { api } from "@/lib/auth-client";

// Shapes of the intelligence endpoints (backend/src/projects/intel.controller.ts).

/** One numbered headline an [n] marker in model text stands for. */
export type Source = { n: number; url: string; title: string; date: string };

export type Label = "incident" | "commentary";

/** One place named by the headlines of a top story (GET places). */
export type Place = {
  name: string;
  cc: string;
  lat: number;
  lon: number;
  headlines: number;
  storyId: string;
  /** The story's headline. */
  title: string;
  /** The story is surging in the ranking. */
  surging: boolean;
};

/** One alert, fired or suppressed, as alert_day saved it. */
export type DayAlert = {
  /** The saved alert, when it fired. */
  id: string | null;
  sliceTs: string;
  storyId: string | null;
  outcome: "fired" | "suppressed";
  reason: string | null;
  kinds: string[];
  headline: { title: string | null; url: string | null; source: string | null } | null;
};

/** One day of GET alerts. */
export type AlertDay = {
  day: string;
  asOf: string;
  fired: number;
  suppressed: number;
  alerts: DayAlert[];
};

export type StoryLabels = {
  coverage: "WIDE" | "CONCENTRATED";
  momentum: "SURGING" | "RISING" | "STEADY" | "FADING" | "FADING FAST";
  /** exp(velocity), set when SURGING: "~Nx its earlier share". */
  momentumMultiple: number | null;
  focus: "TIGHT" | "FOCUSED" | "BROAD";
  freshness: "FRESH" | "RECENT" | "OLD";
};

export type TermName = "sources" | "size" | "velocity" | "coherence";
export type TermValue = { raw: number; scaled: number; norm: number; weighted: number };

export type DailyCount = { day: string; headlines: number; outlets: number };

/** One story of GET stories/ranked. */
export type RankedStory = {
  id: string;
  rank: number;
  /** Rank the day before; null when the story had no headline yet. */
  previousRank: number | null;
  score: number;
  headlines: number;
  outlets: number;
  incident: boolean;
  firstSeen: string;
  terms: Record<TermName, TermValue>;
  labels: StoryLabels;
  headline: { title: string | null; url: string | null; source: string | null } | null;
  daily: DailyCount[];
};

/** GET stories/ranked?asOf=&incidents=. Past days are rebuilt from today's clusters. */
export type RankedStories = {
  asOf: string;
  incidentsOnly: boolean;
  days: string[];
  total: number;
  /** story_rank_day, or rebuilt from the articles when the day was not saved. */
  source: "snapshot" | "rebuilt";
  stories: RankedStory[];
};

export type StoryDayHeadline = {
  title: string;
  url: string;
  outlet: string;
  ts: string;
  label: Label | null;
  copy: boolean;
};

export type StoryMerge = {
  id: string;
  mergedInto: string;
  mergedAt: string;
  headline: { title: string; url: string } | null;
};

export type StoryDay = {
  day: string;
  rank: number;
  /** Stories ranked that day. */
  ranked: number;
  score: number;
  terms: Record<TermName, TermValue>;
  labels: StoryLabels;
  /** The story's headlines and outlets that day, all together. */
  headlines: number;
  outlets: number;
  /** Headlines that arrived on the day. */
  newHeadlines: StoryDayHeadline[];
};

/** GET stories/:id/history, days oldest first. Each day is what the saved ranking had for it. */
export type StoryHistory = {
  storyId: string;
  requestedId: string;
  source: "snapshot" | "rebuilt";
  headline: { title: string | null; url: string | null; source: string | null } | null;
  firstDay: string;
  lastDay: string;
  totalHeadlines: number;
  totalOutlets: number;
  merged: StoryMerge[];
  days: StoryDay[];
};

export type Brief = {
  day: string;
  numbersOk: boolean;
  linksOk: boolean;
  /** storyId and labels are missing on briefs written before the brief was built from ranked stories. */
  sections: { storyId?: string; title: string; labels?: StoryLabels; numbers: string; sentences: string }[];
  sources: Source[];
};

// ---------- Overview (GET overview, overview/summary, overview/backfill) ----------

export type AgePill = { kind: "new" } | { kind: "surging" } | { kind: "day"; day: number; fading: boolean };

export type AliveStory = {
  id: string;
  title: string | null;
  headlines: number;
  outlets: number;
  /** Headlines in each of the last three 24-hour blocks, oldest first. */
  spark: [number, number, number];
  age: AgePill;
  /** The newest headline that fed the story. */
  latest: { title: string | null; ts: string };
};

export type LifecycleBehaviour = {
  id: "spike" | "burst" | "tail";
  label: string;
  stories: number;
  /** Mean share of the story's peak day, for days 0..5 since the first headline. */
  curve: number[];
};

export type WaveDay = {
  day: string;
  incident: number;
  commentary: number;
  unlabeled: number;
  alerts: number;
  /** Share (0..1) of the day's top 10 that was not in the day before's; null if unknown. */
  newInTop: number | null;
  partial: boolean;
};

export type Overview = {
  status: "empty" | "ready";
  asOf: string | null;
  firstDay: string | null;
  lastDay: string | null;
  metrics: {
    alive: number;
    newToday: number;
    medianLifespanDays: number | null;
    lifespanStories: number;
    alerts: number;
    alertsAlive: number;
  };
  alive: AliveStory[];
  lifecycle: { behaviours: LifecycleBehaviour[]; shaped: number; stories: number };
  waves: WaveDay[];
  meanNewInTop: number | null;
  ranking: "saved" | "rebuilt" | "mixed" | "none";
};

export type ProjectSummary = {
  firstDay: string | null;
  lastDay: string | null;
  headlines: number;
  stories: number;
  outlets: number;
};

export type BackfillCell = { day: string; state: "done" | "active" | "pending"; files: number; done: number; partial: boolean };

export type BackfillProgress = {
  state: "draft" | "running" | "paused" | "done";
  filesDone: number;
  filesTotal: number;
  days: BackfillCell[];
  daysDone: number;
  /** Seconds left at the pace of the last minutes; null when too few files finished lately. */
  etaSeconds: number | null;
  lastSyncedAt: string | null;
};

export const intelPath = (orgId: string, projectId: string) => `/api/workspaces/${orgId}/projects/${projectId}`;

/** GET a project endpoint once (and on reload()). `data` is undefined while loading. */
export function useIntel<T>(orgId: string | undefined, path: string | null) {
  const [state, setState] = useState<{ key?: string; data?: T; error?: string }>({});
  const key = orgId && path ? `${orgId}${path}` : undefined;

  const load = useCallback(async () => {
    if (!orgId || !path) return;
    const { data, error } = await api<T>(`/api/workspaces/${orgId}${path}`);
    setState(error ? { key: `${orgId}${path}`, error: error.message } : { key: `${orgId}${path}`, data: data as T });
  }, [orgId, path]);

  useEffect(() => {
    queueMicrotask(load);
  }, [load]);

  // Hide a result that belongs to the previous path.
  const fresh = state.key === key;
  return { data: fresh ? state.data : undefined, error: fresh ? state.error : undefined, reload: load };
}

/** "2026-11-27" or an ISO time -> "27 Nov 2026" (UTC). */
export function dayLabel(value: string, year = true) {
  const d = new Date(value.length === 10 ? `${value}T00:00:00Z` : value);
  return d.toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    ...(year ? { year: "numeric" } : {}),
    timeZone: "UTC",
  });
}

/** ISO time -> "just now", "12m ago", "5h ago", "3d ago". */
export function agoLabel(iso: string) {
  const m = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (m < 1) return "just now";
  if (m < 60) return `${m}m ago`;
  if (m < 1440) return `${Math.round(m / 60)}h ago`;
  return `${Math.round(m / 1440)}d ago`;
}

/** ISO time -> "27 Nov, 14:30 UTC". */
export function timeLabel(iso: string) {
  const d = new Date(iso);
  const hm = d.toISOString().slice(11, 16);
  return `${dayLabel(iso, false)}, ${hm} UTC`;
}

/** First and last day of a span: "24 – 28 Nov 2026", or one day. */
export function spanLabel(from: string | null, to: string | null) {
  if (!from || !to) return "";
  const a = dayLabel(from);
  const b = dayLabel(to);
  if (a === b) return a;
  const [ad, am, ay] = a.split(" ");
  const [, bm, by] = b.split(" ");
  if (ay === by && am === bm) return `${ad} – ${b}`;
  if (ay === by) return `${ad} ${am} – ${b}`;
  return `${a} – ${b}`;
}

/** Why a would-be alert was dropped (detections.reason). */
export const SUPPRESS_LABEL: Record<string, string> = {
  not_top_ranked: "Not among the top-ranked stories",
  not_incident: "Story is commentary, not an incident",
  unlabeled: "Story not labeled yet",
  spike_cooldown: "Spike repeated within the cooldown",
  already_alerted: "Already alerted for this scope and slice",
  undecided: "No decision recorded",
};

export const KIND_LABEL: Record<string, string> = { spike: "Spike", building: "Building" };
