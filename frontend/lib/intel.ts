"use client";

import { useCallback, useEffect, useState } from "react";
import { api } from "@/lib/auth-client";

// Shapes of the intelligence endpoints (backend/src/projects/intel.controller.ts).

export type Trend = "escalating" | "new" | "steady";

/** One numbered headline an [n] marker in model text stands for. */
export type Source = { n: number; url: string; title: string; date: string };

export type Storyline = {
  id: string;
  title: string;
  incidents: number;
  commentary: number;
  firstSeen: string | null;
  lastSeen: string | null;
  day: string | null;
  n7: number | null;
  n30: number | null;
  baselineWeekly: number | null;
  trend: Trend | null;
  summary: string | null;
  summaryDay: string | null;
  summaryOk: boolean | null;
};

export type Label = "incident" | "commentary";

export type Headline = {
  gkgRecordId: string;
  title: string;
  url: string;
  source: string;
  ts: string | null;
  label: Label | null;
  reason: string | null;
  confidence: number | null;
  copies: number;
};

export type Story = {
  id: string;
  label: Label | null;
  reason: string | null;
  firstSeen: string;
  lastSeen: string;
  headlines: Headline[];
};

export type DayRow = {
  day: string;
  n7: number;
  n14: number;
  n30: number;
  baselineWeekly: number;
  trend: Trend;
  incidents: number;
  added: number;
};

export type Place = {
  name: string;
  cc: string;
  lat: number;
  lon: number;
  headlines: number;
  storylineId: string;
  title: string;
  trend: Trend | null;
  incident: boolean;
};

export type Outlet = { source: string; headlines: number };

export type StorylineDetail = Storyline & {
  sources: Source[];
  days: DayRow[];
  stories: Story[];
  places: Place[];
  outlets: Outlet[];
};

/** The headline that stands for a story. */
export type StoryHead = { id: string; title: string | null; url: string | null; source: string | null; firstSeen: string };

/** One alert, fired or suppressed, as alert_day saved it. */
export type DayAlert = {
  /** The saved alert, when it fired. */
  id: string | null;
  sliceTs: string;
  storyId: string | null;
  storylineId: string | null;
  outcome: "fired" | "suppressed";
  reason: string | null;
  kinds: string[];
  headline: { title: string | null; url: string | null; source: string | null } | null;
};

export type HistoryDay = {
  day: string;
  asOf: string;
  n7: number;
  n14: number;
  n30: number;
  baselineWeekly: number;
  trend: Trend;
  /** Set when the trend differs from the day before. */
  trendChange: { from: Trend; to: Trend } | null;
  incidents: number;
  added: number;
  alertIds: string[];
  newIncidents: StoryHead[];
  summary: { text: string; sources: Source[]; numbersOk: boolean; linksOk: boolean | null; model: string } | null;
  alerts: DayAlert[];
};

export type MergedStoryline = { id: string; title: string; mergedInto: string; mergedAt: string | null };

/** GET storylines/:id/history, days oldest first. */
export type StorylineHistory = {
  storylineId: string;
  title: string;
  mergedInto: string | null;
  merged: MergedStoryline[];
  days: HistoryDay[];
};

/** One day of GET alerts: entries name the storyline they belong to now. */
export type AlertDay = {
  day: string;
  asOf: string;
  fired: number;
  suppressed: number;
  alerts: (DayAlert & { storylineTitle: string | null })[];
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
  sections: { storylineId: string; title: string; trend: Trend | "normal"; numbers: string; sentences: string }[];
  sources: Source[];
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

export const TREND_LABEL: Record<Trend, string> = { escalating: "Above normal", new: "New", steady: "Normal" };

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

export const REASON_LABEL: Record<string, string> = {
  physical_attack: "Attack",
  seizure_detention: "Seizure",
  official_action: "Official action",
  outage_breach: "Outage",
  launch_deal: "Launch or deal",
  result_outcome: "Result",
  market_reaction: "Market reaction",
  opinion_analysis: "Opinion",
  feature: "Feature",
  preview_speculation: "Preview",
  other: "Other",
};
