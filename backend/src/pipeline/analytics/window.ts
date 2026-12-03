/**
 * The time window every analytics chart shares. "Now" is the project's own clock (the end of its
 * newest ingested file, never later than the real now), so a replay of past news shows its last
 * day as it was. Buckets are epoch-aligned (UTC) so the labels are round times.
 */
import type { Pool } from 'pg';
import { projectNow } from '../overview/overview';

type Q = Pick<Pool, 'query'>;

export const RANGES = ['24h', '3d', '7d', '14d', '30d', 'all'] as const;
export type Range = (typeof RANGES)[number];

const HOUR = 3_600_000;
const RANGE_MS: Record<Exclude<Range, 'all'>, number> = {
  '24h': 24 * HOUR,
  '3d': 72 * HOUR,
  '7d': 168 * HOUR,
  '14d': 336 * HOUR,
  '30d': 720 * HOUR,
};
/** Bucket sizes tried in order: the first one that keeps the window at 30 buckets or fewer. */
const BUCKET_HOURS = [1, 3, 6, 12, 24];
const MAX_BUCKETS = 30;

export function parseRange(raw: unknown): Range | null {
  if (raw === undefined || raw === '') return '7d';
  return (RANGES as readonly string[]).includes(raw as string)
    ? (raw as Range)
    : null;
}

export interface Window {
  range: Range;
  /** The project's now. */
  asOf: Date;
  /** Its first headline. */
  first: Date;
  /** Start of the first bucket, and the end of the data. */
  from: Date;
  to: Date;
  bucketMs: number;
  buckets: number;
  /** The same elapsed time right before `from`; null for "all". */
  prev: { from: Date; to: Date; covered: number } | null;
}

/** Pure part of resolveWindow: the buckets and the previous window. */
export function buildWindow(
  range: Range,
  first: Date,
  asOf: Date,
): Window {
  const to = asOf;
  const rawFrom =
    range === 'all'
      ? first.getTime()
      : Math.max(to.getTime() - RANGE_MS[range], 0);
  const span = Math.max(to.getTime() - rawFrom, HOUR);
  const bucketMs =
    (BUCKET_HOURS.find((h) => span / (h * HOUR) <= MAX_BUCKETS) ??
      BUCKET_HOURS[BUCKET_HOURS.length - 1]) * HOUR;
  const from = Math.floor(rawFrom / bucketMs) * bucketMs;
  const buckets = Math.max(1, Math.ceil((to.getTime() - from) / bucketMs));
  let prev: Window['prev'] = null;
  if (range !== 'all') {
    const len = to.getTime() - from;
    const pFrom = from - len;
    const have = Math.max(0, from - Math.max(pFrom, first.getTime()));
    prev = {
      from: new Date(pFrom),
      to: new Date(from),
      covered: len > 0 ? Math.min(1, have / len) : 0,
    };
  }
  return {
    range,
    asOf,
    first,
    from: new Date(from),
    to,
    bucketMs,
    buckets,
    prev,
  };
}

/** Null when the project has no headline with a time. */
export async function resolveWindow(
  pool: Q,
  projectId: string,
  range: Range,
  nowReal: Date = new Date(),
): Promise<Window | null> {
  const { rows } = await pool.query<{ first: Date | null; last: Date | null }>(
    `SELECT min(ts) AS first, max(ts) AS last FROM article WHERE project_id = $1 AND ts IS NOT NULL`,
    [projectId],
  );
  const { first, last } = rows[0];
  if (!first || !last) return null;
  const asOf = await projectNow(pool, projectId, last.getTime(), nowReal);
  return buildWindow(range, first, new Date(asOf));
}

/** SQL expression for the bucket index of a timestamp column: floor((ts - origin) / bucket). */
export const bucketIdx = (ts: string, originParam: string, secParam: string) =>
  `floor(extract(epoch FROM (${ts} - ${originParam}::timestamptz)) / ${secParam}::float8)::int`;

export const meta = (w: Window) => ({
  range: w.range,
  asOf: w.asOf.toISOString(),
  from: w.from.toISOString(),
  to: w.to.toISOString(),
  bucketHours: w.bucketMs / HOUR,
  buckets: w.buckets,
  prev: w.prev && {
    from: w.prev.from.toISOString(),
    to: w.prev.to.toISOString(),
    covered: w.prev.covered,
  },
  firstHeadline: w.first.toISOString(),
});
export type Meta = ReturnType<typeof meta>;

/** Insufficient-data marker the charts render as an explicit state. */
export interface Insufficient {
  status: 'insufficient';
  /** What is missing, in a sentence. */
  need: string;
}
export const insufficient = (need: string): Insufficient => ({
  status: 'insufficient',
  need,
});

/** Start of every bucket (ISO), for charts that plot per bucket. */
export const bucketStarts = (w: Window, from: Date = w.from): string[] =>
  Array.from({ length: w.buckets }, (_, i) =>
    new Date(from.getTime() + i * w.bucketMs).toISOString(),
  );

/** How much of the last bucket has elapsed (0..1]; the rest is the future. */
export const lastBucketFraction = (w: Window): number => {
  const f = (w.to.getTime() - w.from.getTime() - (w.buckets - 1) * w.bucketMs) / w.bucketMs;
  return Math.min(1, Math.max(0.01, f));
};
