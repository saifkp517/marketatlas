/**
 * Windows for labels: any {from, to} range, a fixed preset, or "today so far", all clamped to the
 * project's own clock. Same bucket rule as analytics/window.ts buildWindow.
 */
import type { Pool } from 'pg';
import { RANGES, resolveWindow, type Range, type Window } from '../pipeline/analytics/window';

type Q = Pick<Pool, 'query'>;
const HOUR = 3_600_000;
const BUCKET_HOURS = [1, 3, 6, 12, 24];
const MAX_BUCKETS = 30;

/** What a label accepts for time_range / comparison_range. */
export type RangeParam = { from: string; to: string } | Range | 'today';

export interface Clock {
  first: Date;
  asOf: Date;
}

/** The project's first headline and its now; null when it has no dated headline. */
export async function clockOf(pool: Q, projectId: string): Promise<Clock | null> {
  const w = await resolveWindow(pool, projectId, 'all');
  return w ? { first: w.first, asOf: w.asOf } : null;
}

/** Parse a range param; a string error when it is malformed. */
export function parseRangeParam(raw: unknown): RangeParam | string {
  if (typeof raw === 'string') {
    if (raw === 'today' || (RANGES as readonly string[]).includes(raw)) return raw as RangeParam;
    return `"${raw}" is not a range: use {from, to} ISO times, "today", or one of ${RANGES.join(', ')}`;
  }
  if (raw && typeof raw === 'object') {
    const { from, to } = raw as Record<string, unknown>;
    const f = Date.parse(String(from));
    const t = Date.parse(String(to));
    if (isNaN(f) || isNaN(t)) return 'from and to must be ISO times';
    if (f >= t) return 'from must be before to';
    return { from: String(from), to: String(to) };
  }
  return 'expected {from, to}, "today", or a preset range';
}

/** Window over [from, to) with buckets like buildWindow; prev is the adjacent equal window. */
export function customWindow(clock: Clock, fromMs: number, toMs: number, range: Range = '7d'): Window {
  const to = Math.min(toMs, clock.asOf.getTime());
  const rawFrom = Math.min(fromMs, to - HOUR);
  const span = Math.max(to - rawFrom, HOUR);
  const bucketMs =
    (BUCKET_HOURS.find((h) => span / (h * HOUR) <= MAX_BUCKETS) ?? BUCKET_HOURS[BUCKET_HOURS.length - 1]) * HOUR;
  const from = Math.floor(rawFrom / bucketMs) * bucketMs;
  const buckets = Math.max(1, Math.ceil((to - from) / bucketMs));
  const len = to - from;
  const pFrom = from - len;
  const have = Math.max(0, from - Math.max(pFrom, clock.first.getTime()));
  return {
    // `range` only labels the window; history() refuses 'all', which a custom window never is
    range,
    asOf: clock.asOf,
    first: clock.first,
    from: new Date(from),
    to: new Date(to),
    bucketMs,
    buckets,
    prev: { from: new Date(pFrom), to: new Date(from), covered: len > 0 ? Math.min(1, have / len) : 0 },
  };
}

const PRESET_MS: Record<Exclude<Range, 'all'>, number> = {
  '24h': 24 * HOUR,
  '3d': 72 * HOUR,
  '7d': 168 * HOUR,
  '14d': 336 * HOUR,
  '30d': 720 * HOUR,
};

export function windowOf(clock: Clock, r: RangeParam): Window {
  const now = clock.asOf.getTime();
  if (r === 'all') return customWindow(clock, clock.first.getTime(), now, 'all');
  if (r === 'today') {
    const midnight = Math.floor(now / (24 * HOUR)) * 24 * HOUR;
    return customWindow(clock, midnight, now, '24h');
  }
  if (typeof r === 'string') return customWindow(clock, now - PRESET_MS[r], now, r);
  return customWindow(clock, Date.parse(r.from), Date.parse(r.to));
}

/** Use an explicit comparison range as the window's prev. Null when it is the adjacent one anyway. */
export function withComparison(clock: Clock, w: Window, c: RangeParam): { w: Window; adjacent: boolean } {
  const cw = windowOf(clock, c);
  const adjacent = Math.abs(cw.to.getTime() - w.from.getTime()) <= w.bucketMs;
  const len = cw.to.getTime() - cw.from.getTime();
  const have = Math.max(0, cw.to.getTime() - Math.max(cw.from.getTime(), clock.first.getTime()));
  return {
    w: { ...w, prev: { from: cw.from, to: cw.to, covered: len > 0 ? Math.min(1, have / len) : 0 } },
    adjacent,
  };
}

export const span = (w: Window) => ({ from: w.from.toISOString(), to: w.to.toISOString() });
