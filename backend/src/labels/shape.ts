/**
 * Small helpers that keep label output compact for an LLM: short times, rounded numbers, top-N,
 * and a change between two counts as a plain flag (code measures, it never gives a verdict).
 */
import type { Pool } from 'pg';
import type { Window } from '../pipeline/analytics/window';
import type { Clock } from './window';

export type Q = Pick<Pool, 'query'>;

export interface Ctx {
  pool: Q;
  projectId: string;
  clock: Clock;
}

/** What a label run receives after run.ts resolved defaults and windows. */
export interface Input {
  /** time_range (or its default); null for labels without one. */
  w: Window | null;
  /** comparison_range as its own window; `adjacent` when it ends where w starts. */
  cmp: { w: Window; adjacent: boolean } | null;
  /** Every other param, validated. */
  p: Record<string, any>;
}

export type Ready = { status: 'ready'; data: unknown; rules?: Record<string, unknown> };
export type Insuff = { status: 'insufficient'; need: string };
export type NotFound = { status: 'not_found'; what: string };
export type Unsupported = { status: 'unsupported'; reason: string; detail?: unknown };
export type RunOut = Ready | Insuff | NotFound | Unsupported;

export const ready = (data: unknown, rules?: Record<string, unknown>): Ready => (rules ? { status: 'ready', data, rules } : { status: 'ready', data });
export const insuff = (need: string): Insuff => ({ status: 'insufficient', need });
export const notFound = (what: string): NotFound => ({ status: 'not_found', what });

/** ISO time to the minute: 2026-11-20T14:00Z. */
export const t = (x: string | number | Date | null | undefined): string | null => {
  if (x === null || x === undefined) return null;
  const d = x instanceof Date ? x : new Date(x);
  return isNaN(d.getTime()) ? null : d.toISOString().slice(0, 16) + 'Z';
};
export const r = (x: number | null | undefined, d = 2): number | null =>
  x === null || x === undefined || !isFinite(x) ? null : Math.round(x * 10 ** d) / 10 ** d;
export const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);
export const cut = (s: string, n = 110) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

/** Relative change; null when the base is 0. */
export const change = (now: number, before: number | null) =>
  before === null || before === 0 ? null : r((now - before) / before, 2);

export const CHANGE = { flatBand: 0.2, minCount: 10 };
export type Trend = 'up' | 'flat' | 'down' | 'too_few' | 'no_comparison';

/** up/flat/down vs the comparison (±20% is flat); too_few when both counts are under 10. */
export function trend(now: number, before: number | null): Trend {
  if (before === null) return 'no_comparison';
  if (now < CHANGE.minCount && before < CHANGE.minCount) return 'too_few';
  if (before === 0) return 'up';
  const c = (now - before) / before;
  return c > CHANGE.flatBand ? 'up' : c < -CHANGE.flatBand ? 'down' : 'flat';
}
export const TREND_RULE = `up/down = more than ${CHANGE.flatBand * 100}% change vs the comparison; flat otherwise; too_few = under ${CHANGE.minCount} in both periods`;

export const windowOut = (w: Window) => ({ from: t(w.from), to: t(w.to) });
