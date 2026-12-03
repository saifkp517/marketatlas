/**
 * Read-only view of alert_day (bursts/history.ts): what alerting did on each day, with each
 * entry's story headline (a story merged since is followed to the one it became).
 */
import type { Pool } from 'pg';
import type { AlertDayEntry } from '../../db/schema';
import { storyHeads, type StoryHead } from '../stories/heads';

type Q = Pick<Pool, 'query'>;

/** An alert entry of alert_day, with the headline of its story. */
export interface DayAlert extends AlertDayEntry {
  headline: Pick<StoryHead, 'title' | 'url' | 'source'> | null;
}

/** Add each alert's story headline. Pure. */
export function withHeadlines(
  entries: AlertDayEntry[],
  heads: Map<string, StoryHead>,
): DayAlert[] {
  return entries.map((e) => {
    const h = e.storyId ? heads.get(e.storyId) : undefined;
    return {
      ...e,
      headline: h ? { title: h.title, url: h.url, source: h.source } : null,
    };
  });
}

export interface AlertDayView {
  day: string;
  asOf: string;
  fired: number;
  suppressed: number;
  alerts: DayAlert[];
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** Days from ?day= or ?from=&to= (both ends included), else the newest `limit`. Null if malformed. */
export function dayRange(q: {
  day?: string;
  from?: string;
  to?: string;
}): { from?: string; to?: string } | null {
  const ok = (v?: string) =>
    v === undefined || (DAY.test(v) && !isNaN(Date.parse(v)));
  if (![q.day, q.from, q.to].every(ok)) return null;
  if (q.day) return { from: q.day, to: q.day };
  if (q.from && q.to && q.from > q.to) return null;
  return { from: q.from, to: q.to };
}

export const ALERT_DAYS_LIMIT = 60;

/** alert_day rows of a project, oldest day first, entries with their story's headline. */
export async function alertDays(
  pool: Q,
  projectId: string,
  range: { from?: string; to?: string } = {},
): Promise<AlertDayView[]> {
  // Newest rows if the range is open, then back to oldest first.
  const { rows } = await pool.query(
    `SELECT * FROM (
       SELECT to_char(day, 'YYYY-MM-DD') AS day, as_of, alerts, fired, suppressed
         FROM alert_day
        WHERE project_id = $1 AND ($2::date IS NULL OR day >= $2::date) AND ($3::date IS NULL OR day <= $3::date)
        ORDER BY alert_day.day DESC LIMIT $4) t
      ORDER BY day`,
    [projectId, range.from ?? null, range.to ?? null, ALERT_DAYS_LIMIT],
  );
  if (!rows.length) return [];

  const entries = rows.flatMap((r) => r.alerts as AlertDayEntry[]);
  const heads = await storyHeads(pool, projectId, [
    ...new Set(entries.flatMap((e) => e.storyId ?? [])),
  ]);
  return rows.map((r) => ({
    day: r.day,
    asOf: (r.as_of as Date).toISOString(),
    fired: r.fired,
    suppressed: r.suppressed,
    alerts: withHeadlines(r.alerts as AlertDayEntry[], heads),
  }));
}
