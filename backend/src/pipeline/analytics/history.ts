/**
 * Historical comparison: the current window against earlier periods of the same length, bucket
 * by bucket, for volume, new incidents and topic activity.
 *
 *   volume   headlines
 *   incidents new incident clusters (events.ts)
 *   topics   distinct story clusters with a headline (how many topics were active)
 * "normalised" = each value divided by the mean per bucket of the comparison period, x100, so
 * 100 means "as busy as the comparison period on average". A comparison is offered only when
 * the project has data reaching back that far (at least half of its buckets).
 */
import type { Pool } from 'pg';
import { STORY_ROOTS } from '../stories/roots';
import { newIncidentsPerBucket } from './events';
import {
  bucketIdx,
  bucketStarts,
  insufficient,
  meta,
  type Insufficient,
  type Meta,
  type Window,
} from './window';

type Q = Pick<Pool, 'query'>;
const DAY = 86_400_000;

export const METRICS = ['volume', 'incidents', 'topics'] as const;
export type Metric = (typeof METRICS)[number];
export const parseMetric = (v: unknown): Metric =>
  (METRICS as readonly string[]).includes(v as string) ? (v as Metric) : 'volume';

export interface Series {
  /** previous | week | twoWeeks */
  key: string;
  label: string;
  from: string;
  counts: number[];
  /** Share of the window's time the project had data for (0..1). */
  covered: number;
  mean: number;
  total: number;
  available: boolean;
  /** Why it is not available. */
  reason?: string;
}
export interface HistoryResult {
  status: 'ready';
  meta: Meta;
  metric: Metric;
  timeline: string[];
  current: { counts: number[]; mean: number; total: number };
  comparisons: Series[];
}

async function series(
  pool: Q,
  projectId: string,
  metric: Metric,
  from: Date,
  to: Date,
  sec: number,
  buckets: number,
): Promise<number[]> {
  if (metric === 'incidents') return newIncidentsPerBucket(pool, projectId, from, to, sec, buckets);
  const idx = bucketIdx('a.ts', '$2', '$4');
  const { rows } =
    metric === 'volume'
      ? await pool.query<{ b: number; n: number }>(
          `SELECT ${idx} AS b, count(*)::int AS n FROM article a
            WHERE a.project_id = $1 AND a.ts >= $2 AND a.ts < $3 GROUP BY 1`,
          [projectId, from, to, sec],
        )
      : await pool.query<{ b: number; n: number }>(
          `WITH RECURSIVE ${STORY_ROOTS}
           SELECT ${idx} AS b, count(DISTINCT r.root)::int AS n
             FROM article a JOIN story_root r ON r.id = a.story_id
            WHERE a.project_id = $1 AND a.ts >= $2 AND a.ts < $3 GROUP BY 1`,
          [projectId, from, to, sec],
        );
  const out = Array(buckets).fill(0);
  for (const r of rows) if (r.b >= 0 && r.b < buckets) out[r.b] = r.n;
  return out;
}

const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);

export async function history(
  pool: Q,
  projectId: string,
  w: Window,
  metric: Metric = 'volume',
): Promise<HistoryResult | Insufficient> {
  const sec = w.bucketMs / 1000;
  const len = w.to.getTime() - w.from.getTime();
  const cur = await series(pool, projectId, metric, w.from, w.to, sec, w.buckets);
  if (!sum(cur)) return insufficient('headlines in this time range');
  if (w.range === 'all')
    return insufficient('an earlier period: "all" already spans the whole history, so pick a shorter range to compare');

  const offsets: { key: string; label: string; ms: number }[] = [
    { key: 'previous', label: 'Previous period', ms: len },
    { key: 'week', label: '7 days earlier', ms: 7 * DAY },
    { key: 'twoWeeks', label: '14 days earlier', ms: 14 * DAY },
  ];
  const comparisons: Series[] = [];
  for (const o of offsets) {
    // A fixed offset shorter than the window overlaps the window itself: no comparison.
    const dup = o.key !== 'previous' && o.ms <= len;
    const from = new Date(w.from.getTime() - o.ms);
    const to = new Date(from.getTime() + len);
    const covered = Math.min(1, Math.max(0, (to.getTime() - Math.max(from.getTime(), w.first.getTime())) / len));
    const base = { key: o.key, label: o.label, from: from.toISOString(), covered };
    if (dup) {
      comparisons.push({ ...base, counts: [], mean: 0, total: 0, available: false, reason: `the window is longer than ${o.ms / DAY} days, so that period overlaps it` });
      continue;
    }
    if (covered < 0.5) {
      comparisons.push({ ...base, counts: [], mean: 0, total: 0, available: false, reason: `the project only has ${Math.round(covered * 100)}% of that period (data starts ${w.first.toISOString().slice(0, 10)}); a ${Math.ceil((o.ms + len) / DAY)}+ day history covers it` });
      continue;
    }
    const counts = await series(pool, projectId, metric, from, to, sec, w.buckets);
    comparisons.push({ ...base, counts, mean: sum(counts) / w.buckets, total: sum(counts), available: true });
  }
  return {
    status: 'ready',
    meta: meta(w),
    metric,
    timeline: bucketStarts(w),
    current: { counts: cur, mean: sum(cur) / w.buckets, total: sum(cur) },
    comparisons,
  };
}
