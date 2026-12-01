/**
 * The daily saved summary: one storyline_day row per live storyline per UTC day. Rows are
 * only ever inserted (ON CONFLICT DO NOTHING; a trigger refuses UPDATE), never recomputed.
 *
 * For a storyline, as of `asOf`:
 *   incidents  = its live member stories, each resolved to the story it was merged into,
 *                whose current label (story_label_current) is incident
 *   n7/14/30   = incidents whose first_seen is in (asOf - N days, asOf]
 *   baseline   = incidents in (asOf - 7d - baselineWeeks weeks, asOf - 7d], per week
 *   new        = incidents not in the storyline's previous row (its ids resolved through
 *                merges, so a merged story is not "new" again)
 *   trend      = escalation.ts with the current rule; the rule version is stored
 *
 * "What is new since Monday" = this row's incident_ids minus Monday's row's, by primary key.
 */
import { createHash } from 'node:crypto';
import type { Pool } from 'pg';
import { STORY_ROOTS } from './sql';
import { currentRule, evaluate } from './escalation';

const DAY = 86_400_000;

export interface DayValues {
  storylineId: string;
  day: string;
  incidentIds: string[];
  newIncidentIds: string[];
  n7: number;
  n14: number;
  n30: number;
  baselineWeekly: number;
  trend: string;
  ruleVersion: number;
  modelVersions: string[];
  domainVersion: number | null;
  /** burst_alert ids of the day on the storyline's stories (empty on older rows). */
  alertIds?: string[];
}

/** sha256 over a row's values in a fixed order; stored at insert, recomputed by health checks. */
export function rowHash(v: DayValues): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        v.storylineId,
        v.day,
        v.incidentIds,
        v.newIncidentIds,
        v.n7,
        v.n14,
        v.n30,
        Number(v.baselineWeekly),
        v.trend,
        v.ruleVersion,
        v.modelVersions,
        v.domainVersion ?? null,
        // Only when there are alerts, so rows written before alert_ids existed (none) and
        // rows without alerts keep the hash they were stored with.
        ...(v.alertIds?.length ? [[...v.alertIds].sort()] : []),
      ]),
    )
    .digest('hex');
}

export async function snapshotProject(
  pool: Pick<Pool, 'query'>,
  projectId: string,
  asOf: Date = new Date(),
): Promise<number> {
  const rule = await currentRule(pool);
  const day = asOf.toISOString().slice(0, 10);
  const [dom] = (
    await pool.query(
      `SELECT max(version) AS v FROM project_domain WHERE project_id = $1`,
      [projectId],
    )
  ).rows;
  const { rows } = await pool.query<{
    storyline_id: string;
    incidents:
      { id: string; first_seen: string; model: string | null }[] | null;
    prev: string[] | null;
    alert_ids: string[] | null;
  }>(
    `WITH RECURSIVE ${STORY_ROOTS},
     mem AS (
       SELECT DISTINCT m.storyline_id, r.root
         FROM storyline_story m JOIN story_root r ON r.id = m.story_id
        WHERE m.removed_at IS NULL)
     SELECT l.id AS storyline_id,
            (SELECT json_agg(json_build_object('id', s.id, 'first_seen', s.first_seen, 'model', lab.model_version)
                             ORDER BY s.first_seen, s.id)
               FROM mem JOIN stories s ON s.id = mem.root
               JOIN story_label_current lab ON lab.story_id = s.id AND lab.label = 'incident'
              WHERE mem.storyline_id = l.id AND s.first_seen <= $2::timestamptz) AS incidents,
            (SELECT array_agg(DISTINCT coalesce(r.root, x))
               FROM (SELECT incident_ids FROM storyline_day d
                      WHERE d.storyline_id = l.id AND d.day < $3::date
                      ORDER BY d.day DESC LIMIT 1) p,
                    unnest(p.incident_ids) x LEFT JOIN story_root r ON r.id = x) AS prev,
            -- alerts that fired in the 24 hours up to asOf on any story of the storyline
            (SELECT array_agg(DISTINCT a.id)
               FROM burst_alert a
               JOIN story_root ar ON ar.id = a.story_id
               JOIN mem ON mem.root = ar.root
              WHERE mem.storyline_id = l.id
                AND a.slice_ts > $2::timestamptz - interval '1 day' AND a.slice_ts <= $2::timestamptz) AS alert_ids
       FROM storyline l
      WHERE l.project_id = $1 AND l.merged_into IS NULL`,
    [projectId, asOf, day],
  );
  const p = rule.params;
  let written = 0;
  for (const r of rows) {
    const inc = r.incidents ?? [];
    const age = (i: { first_seen: string }) =>
      asOf.getTime() - new Date(i.first_seen).getTime();
    const within = (lo: number, hi: number) =>
      inc.filter((i) => age(i) >= lo * DAY && age(i) < hi * DAY).length;
    const n7 = within(0, 7);
    const baselineWeekly = within(7, 7 + 7 * p.baselineWeeks) / p.baselineWeeks;
    const prev = new Set(r.prev ?? []);
    const ids = inc.map((i) => i.id);
    const v: DayValues = {
      storylineId: r.storyline_id,
      day,
      incidentIds: ids,
      newIncidentIds: ids.filter((id) => !prev.has(id)),
      n7,
      n14: within(0, 14),
      n30: within(0, 30),
      baselineWeekly,
      trend: evaluate(n7, baselineWeekly, p),
      ruleVersion: rule.version,
      modelVersions: [...new Set(inc.map((i) => i.model ?? 'human'))].sort(),
      domainVersion: dom?.v ?? null,
      alertIds: (r.alert_ids ?? []).sort(),
    };
    const cols = `storyline_id, day, project_id, as_of, incident_ids, new_incident_ids,
                  n7, n14, n30, baseline_weekly, trend, rule_version, model_versions, domain_version, row_hash, alert_ids`;
    const vals = [
      v.storylineId,
      v.day,
      projectId,
      asOf,
      v.incidentIds,
      v.newIncidentIds,
      v.n7,
      v.n14,
      v.n30,
      v.baselineWeekly,
      v.trend,
      v.ruleVersion,
      v.modelVersions,
      v.domainVersion,
      rowHash(v),
      v.alertIds,
    ];
    const res = await pool.query(
      `INSERT INTO storyline_day (${cols})
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
       ON CONFLICT (storyline_id, day) DO NOTHING`,
      vals,
    );
    written += res.rowCount ?? 0;
  }
  return written;
}
