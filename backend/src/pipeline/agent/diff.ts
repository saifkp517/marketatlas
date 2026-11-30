/**
 * "What changed since <day>" for one storyline: the difference of two SAVED storyline_day rows,
 * found by primary key (storyline, day). Nothing is recomputed from articles, so the answer is
 * what the product said on those days, not what today's labels would say about them.
 *
 * Incident ids are compared as the stories they are today: a story that was merged into another
 * since the earlier row is the same incident, not a new one (and not a removed one).
 */
import type { Pool } from 'pg';
import { DayRow, rootsOf } from './facts';

export interface DayDiff {
  storylineId: string;
  sinceDay: string;
  toDay: string;
  from: DayRow;
  to: DayRow;
  /** Incident stories in the later row and not in the earlier one (surviving ids). */
  added: string[];
  /** In the earlier row and not in the later one (a correction or relabel took them out). */
  removed: string[];
  delta: { n7: number; n14: number; n30: number; baselineWeekly: number };
  trend: { from: string; to: string };
  ruleVersion: { from: number | null; to: number | null };
}

const COLS = `storyline_id, day::text AS day, n7, n14, n30, baseline_weekly, trend, rule_version,
              incident_ids, new_incident_ids`;

export async function savedRow(
  pool: Pick<Pool, 'query'>,
  storylineId: string,
  day: string,
): Promise<DayRow | null> {
  const { rows } = await pool.query<DayRow>(
    `SELECT ${COLS} FROM storyline_day WHERE storyline_id = $1 AND day = $2::date`,
    [storylineId, day],
  );
  return rows[0] ?? null;
}

export async function latestRow(
  pool: Pick<Pool, 'query'>,
  storylineId: string,
): Promise<DayRow | null> {
  const { rows } = await pool.query<DayRow>(
    `SELECT ${COLS} FROM storyline_day WHERE storyline_id = $1 ORDER BY day DESC LIMIT 1`,
    [storylineId],
  );
  return rows[0] ?? null;
}

/** Days that have a saved row for the storyline, newest first. */
export async function savedDays(
  pool: Pick<Pool, 'query'>,
  storylineId: string,
  limit = 10,
): Promise<string[]> {
  const { rows } = await pool.query<{ day: string }>(
    `SELECT day::text AS day FROM storyline_day WHERE storyline_id = $1 ORDER BY day DESC LIMIT $2`,
    [storylineId, limit],
  );
  return rows.map((r) => r.day);
}

export async function diffRows(
  pool: Pick<Pool, 'query'>,
  from: DayRow,
  to: DayRow,
): Promise<DayDiff> {
  const roots = await rootsOf(pool, [...from.incident_ids, ...to.incident_ids]);
  const rootSet = (ids: string[]) =>
    new Set(ids.map((id) => roots.get(id) ?? id));
  const a = rootSet(from.incident_ids);
  const b = rootSet(to.incident_ids);
  return {
    storylineId: to.storyline_id,
    sinceDay: from.day,
    toDay: to.day,
    from,
    to,
    added: [...b].filter((id) => !a.has(id)),
    removed: [...a].filter((id) => !b.has(id)),
    delta: {
      n7: to.n7 - from.n7,
      n14: to.n14 - from.n14,
      n30: to.n30 - from.n30,
      baselineWeekly: Number(to.baseline_weekly) - Number(from.baseline_weekly),
    },
    trend: { from: from.trend, to: to.trend },
    ruleVersion: {
      from: from.rule_version ?? null,
      to: to.rule_version ?? null,
    },
  };
}
