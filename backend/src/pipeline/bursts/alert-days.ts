/**
 * Read-only view of alert_day (bursts/history.ts): what alerting did on each day, with each
 * entry's story headline and the storyline it belongs to now (a storyline merged since is
 * followed to the one it ended up in).
 */
import type { Pool } from 'pg';
import type { AlertDayEntry } from '../../db/schema';
import {
  liveIds,
  storyHeads,
  withHeadlines,
  type DayAlert,
} from '../storylines/history';

type Q = Pick<Pool, 'query'>;

export interface AlertDayView {
  day: string;
  asOf: string;
  fired: number;
  suppressed: number;
  alerts: (DayAlert & { storylineTitle: string | null })[];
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

/** alert_day rows of a project, oldest day first, entries with headline and live storyline. */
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

  const lines = (
    await pool.query(
      `SELECT id, title, merged_into FROM storyline WHERE project_id = $1`,
      [projectId],
    )
  ).rows.map((r) => ({
    id: r.id as string,
    title: r.title as string,
    mergedInto: r.merged_into as string | null,
  }));
  const live = liveIds(lines);
  const title = new Map(lines.map((l) => [l.id, l.title]));

  const entries = rows.flatMap((r) => r.alerts as AlertDayEntry[]);
  const heads = await storyHeads(pool, projectId, [
    ...new Set(entries.flatMap((e) => e.storyId ?? [])),
  ]);
  return rows.map((r) => ({
    day: r.day,
    asOf: (r.as_of as Date).toISOString(),
    fired: r.fired,
    suppressed: r.suppressed,
    alerts: withHeadlines(r.alerts as AlertDayEntry[], heads).map((e) => {
      const id = e.storylineId
        ? (live.get(e.storylineId) ?? e.storylineId)
        : null;
      return {
        ...e,
        storylineId: id,
        storylineTitle: id ? (title.get(id) ?? null) : null,
      };
    }),
  }));
}
