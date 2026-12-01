/**
 * The day's alert history, one alert_day row per project per day (insert only, never
 * recomputed). Written by the nightly job, so the live loop and a replay produce the same rows.
 *
 * Detector hits (detections) of the 24 hours up to asOf are grouped the way alerts are: one
 * entry per scope (project or story) and slice. An entry is fired if its hits became a
 * burst_alert, otherwise suppressed with the gate's reason. Each entry names the story's
 * storyline as it is when the row is written.
 */
import type { Pool } from 'pg';
import type { AlertDayEntry } from '../../db/schema';
import { STORY_ROOTS } from '../storylines/sql';

const DAY_MS = 86_400_000;

interface HitRow {
  id: string;
  story_id: string | null;
  kind: string;
  slice_ts: Date;
  outcome: string | null;
  reason: string | null;
  alert_id: string | null;
  storyline_id: string | null;
}

/** Group detector hits into alert entries. Pure. A hit nobody decided on counts as suppressed. */
export function alertEntries(hits: HitRow[]): AlertDayEntry[] {
  const groups = new Map<string, HitRow[]>();
  for (const h of hits) {
    const k = `${h.story_id ?? 'project'}|${h.slice_ts.getTime()}`;
    groups.set(k, [...(groups.get(k) ?? []), h]);
  }
  const out: AlertDayEntry[] = [];
  for (const g of groups.values()) {
    const fired = g.filter((h) => h.outcome === 'fired');
    const own = fired.length ? fired : g;
    out.push({
      id: fired[0]?.alert_id ?? null,
      sliceTs: g[0].slice_ts.toISOString(),
      storyId: g[0].story_id,
      storylineId: g[0].storyline_id,
      outcome: fired.length ? 'fired' : 'suppressed',
      reason: fired.length ? null : (own[0].reason ?? 'undecided'),
      kinds: own.map((h) => h.kind).sort(),
      detections: g
        .map((h) => ({
          id: h.id,
          kind: h.kind,
          outcome: h.outcome ?? 'suppressed',
          reason: h.outcome ? h.reason : 'undecided',
        }))
        .sort((a, b) => a.kind.localeCompare(b.kind)),
    });
  }
  return out.sort(
    (a, b) =>
      a.sliceTs.localeCompare(b.sliceTs) ||
      (a.storyId ?? '').localeCompare(b.storyId ?? ''),
  );
}

/** Write the alert_day row of asOf's UTC day, covering the 24 hours up to asOf. 1 if written. */
export async function writeAlertDay(
  pool: Pick<Pool, 'query'>,
  projectId: string,
  asOf: Date = new Date(),
): Promise<number> {
  const { rows } = await pool.query<HitRow>(
    `WITH RECURSIVE ${STORY_ROOTS}
     SELECT d.id, d.story_id, d.kind, d.slice_ts, d.outcome, d.reason, d.alert_id,
            (SELECT m.storyline_id FROM storyline_story m
               JOIN story_root r2 ON r2.id = m.story_id
               JOIN storyline l ON l.id = m.storyline_id
              WHERE r2.root = r.root AND m.removed_at IS NULL AND l.merged_into IS NULL
              ORDER BY m.created_at, m.id LIMIT 1) AS storyline_id
       FROM detections d LEFT JOIN story_root r ON r.id = d.story_id
      WHERE d.project_id = $1
        AND d.slice_ts > $2::timestamptz - make_interval(secs => $3::float8)
        AND d.slice_ts <= $2::timestamptz
      ORDER BY d.slice_ts, d.id`,
    [projectId, asOf, DAY_MS / 1000],
  );
  const alerts = alertEntries(rows);
  const fired = alerts.filter((a) => a.outcome === 'fired').length;
  const r = await pool.query(
    `INSERT INTO alert_day (project_id, day, as_of, alerts, fired, suppressed)
     VALUES ($1, $2::date, $3, $4::jsonb, $5, $6)
     ON CONFLICT (project_id, day) DO NOTHING`,
    [
      projectId,
      asOf.toISOString().slice(0, 10),
      asOf,
      JSON.stringify(alerts),
      fired,
      alerts.length - fired,
    ],
  );
  return r.rowCount ?? 0;
}
