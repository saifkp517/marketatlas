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

export type StorylineDetail = Storyline & { sources: Source[]; days: DayRow[]; stories: Story[] };

export type Brief = {
  day: string;
  numbersOk: boolean;
  linksOk: boolean;
  sections: { storylineId: string; title: string; trend: Trend | "normal"; numbers: string; sentences: string }[];
  sources: Source[];
};

export type Answer = {
  id?: string;
  question?: string;
  outcome: "answered" | "no_storyline" | "no_history" | "no_change";
  text: string;
  sources: Source[];
  storylineId: string | null;
  storylineTitle?: string | null;
  sinceDay: string | null;
  toDay: string | null;
  numbersOk: boolean;
  linksOk: boolean;
  createdAt?: string;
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

export const TREND_LABEL: Record<Trend, string> = { escalating: "Escalating", new: "New", steady: "Normal" };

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
