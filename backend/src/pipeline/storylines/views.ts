/**
 * Read-only queries for the project pages: storyline list, one storyline with its stories and
 * their headlines, and past agent answers. Nothing here computes a number the pipeline did not
 * save: counts in time windows and the trend come from the newest storyline_day row.
 */
import type { Pool } from 'pg';
import { STORY_ROOTS } from './sql';

type Q = Pick<Pool, 'query'>;

// Live members of live storylines of project $1, each resolved to the story it was merged into.
const MEMBERS = `mem AS (
  SELECT DISTINCT m.storyline_id, r.root AS story_id
    FROM storyline_story m
    JOIN story_root r ON r.id = m.story_id
    JOIN storyline l ON l.id = m.storyline_id
   WHERE m.removed_at IS NULL AND l.merged_into IS NULL AND l.project_id = $1)`;

export interface StorylineRow {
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
  trend: 'escalating' | 'new' | 'steady' | null;
  summary: string | null;
  summaryDay: string | null;
  summaryOk: boolean | null;
}

const LIST_SQL = `WITH RECURSIVE ${STORY_ROOTS}, ${MEMBERS},
  counts AS (
    SELECT mem.storyline_id,
           count(*) FILTER (WHERE lab.label = 'incident')::int AS incidents,
           count(*) FILTER (WHERE lab.label IS DISTINCT FROM 'incident')::int AS commentary,
           min(s.first_seen) FILTER (WHERE lab.label = 'incident') AS first_seen,
           max(s.last_seen) FILTER (WHERE lab.label = 'incident') AS last_seen
      FROM mem JOIN stories s ON s.id = mem.story_id
      LEFT JOIN story_label_current lab ON lab.story_id = s.id
     GROUP BY mem.storyline_id)
  SELECT l.id, l.title,
         coalesce(c.incidents, 0) AS incidents, coalesce(c.commentary, 0) AS commentary,
         c.first_seen, c.last_seen,
         d.day, d.n7, d.n30, d.baseline_weekly, d.trend,
         sm.text AS summary, sm.day AS summary_day,
         (sm.numbers_ok AND coalesce(sm.links_ok, true)) AS summary_ok
    FROM storyline l
    LEFT JOIN counts c ON c.storyline_id = l.id
    LEFT JOIN LATERAL (
      SELECT to_char(day, 'YYYY-MM-DD') AS day, n7, n30, baseline_weekly, trend FROM storyline_day
       WHERE storyline_id = l.id ORDER BY day DESC LIMIT 1) d ON true
    LEFT JOIN LATERAL (
      SELECT text, to_char(day, 'YYYY-MM-DD') AS day, numbers_ok, links_ok
        FROM storyline_summary WHERE storyline_id = l.id
       ORDER BY day DESC, created_at DESC LIMIT 1) sm ON true
   WHERE l.project_id = $1 AND l.merged_into IS NULL`;

const iso = (v: unknown) => (v ? (v as Date).toISOString() : null);

function toLine(r: Record<string, unknown>): StorylineRow {
  return {
    id: r.id as string,
    title: r.title as string,
    incidents: r.incidents as number,
    commentary: r.commentary as number,
    firstSeen: iso(r.first_seen),
    lastSeen: iso(r.last_seen),
    day: (r.day as string) ?? null,
    n7: (r.n7 as number) ?? null,
    n30: (r.n30 as number) ?? null,
    baselineWeekly: (r.baseline_weekly as number) ?? null,
    trend: (r.trend as StorylineRow['trend']) ?? null,
    summary: (r.summary as string) ?? null,
    summaryDay: (r.summary_day as string) ?? null,
    summaryOk: (r.summary_ok as boolean) ?? null,
  };
}

const TREND_RANK = { escalating: 0, new: 1, steady: 2 } as const;

/** Live storylines with at least one incident: escalating first, then new, then by 7-day count. */
export async function listStorylines(pool: Q, projectId: string) {
  const { rows } = await pool.query(LIST_SQL, [projectId]);
  return rows
    .map(toLine)
    .filter((l) => l.incidents > 0)
    .sort(
      (a, b) =>
        (a.trend ? TREND_RANK[a.trend] : 3) -
          (b.trend ? TREND_RANK[b.trend] : 3) ||
        (b.n7 ?? 0) - (a.n7 ?? 0) ||
        (b.lastSeen ?? '').localeCompare(a.lastSeen ?? ''),
    );
}

export interface Headline {
  gkgRecordId: string;
  title: string;
  url: string;
  source: string;
  ts: string | null;
  label: 'incident' | 'commentary' | null;
  reason: string | null;
  confidence: number | null;
  copies: number;
}

export interface StoryRow {
  id: string;
  label: 'incident' | 'commentary' | null;
  reason: string | null;
  firstSeen: string;
  lastSeen: string;
  headlines: Headline[];
}

/** One storyline: its list row, its summary sources, its daily rows, and its stories with
 *  their original headlines (copies counted on the original, which carries the label). */
export async function storylineDetail(
  pool: Q,
  projectId: string,
  storylineId: string,
) {
  const { rows } = await pool.query(`${LIST_SQL} AND l.id = $2`, [
    projectId,
    storylineId,
  ]);
  if (!rows.length) return null;
  const line = toLine(rows[0]);

  const [summary, days, stories] = await Promise.all([
    pool.query(
      `SELECT sources FROM storyline_summary WHERE storyline_id = $1
        ORDER BY day DESC, created_at DESC LIMIT 1`,
      [storylineId],
    ),
    pool.query(
      `SELECT to_char(day, 'YYYY-MM-DD') AS day, n7, n14, n30, baseline_weekly AS "baselineWeekly",
              trend, cardinality(incident_ids) AS incidents, cardinality(new_incident_ids) AS added
         FROM storyline_day WHERE storyline_id = $1 ORDER BY day DESC LIMIT 30`,
      [storylineId],
    ),
    pool.query(
      `WITH RECURSIVE ${STORY_ROOTS}, ${MEMBERS}
       SELECT s.id, lab.label, lab.reason, s.first_seen, s.last_seen,
              coalesce((
                SELECT json_agg(h ORDER BY h.ts NULLS LAST, h."gkgRecordId")
                  FROM (
                    SELECT a.gkg_record_id AS "gkgRecordId", a.title, a.url, a.source, a.ts,
                           l.label, l.reason, l.confidence,
                           (SELECT count(*)::int FROM article c
                             WHERE c.project_id = a.project_id AND c.duplicate_of = a.gkg_record_id) AS copies
                      FROM story_root r
                      JOIN article a ON a.story_id = r.id AND a.project_id = $1
                      LEFT JOIN article_label_current l
                        ON l.project_id = a.project_id AND l.gkg_record_id = a.gkg_record_id
                     WHERE r.root = s.id AND a.duplicate_of IS NULL) h), '[]') AS headlines
         FROM mem JOIN stories s ON s.id = mem.story_id
         LEFT JOIN story_label_current lab ON lab.story_id = s.id
        WHERE mem.storyline_id = $2
        ORDER BY s.first_seen DESC, s.id`,
      [projectId, storylineId],
    ),
  ]);

  return {
    ...line,
    sources: summary.rows[0]?.sources ?? [],
    days: days.rows,
    stories: stories.rows.map(
      (r): StoryRow => ({
        id: r.id,
        label: r.label ?? null,
        reason: r.reason ?? null,
        firstSeen: iso(r.first_seen)!,
        lastSeen: iso(r.last_seen)!,
        headlines: r.headlines,
      }),
    ),
  };
}

/** The newest questions put to the agent, with their answers. */
export async function recentAnswers(pool: Q, projectId: string, limit = 20) {
  const { rows } = await pool.query(
    `SELECT a.id, a.question, a.outcome, a.text, a.sources, a.storyline_id AS "storylineId",
            l.title AS "storylineTitle",
            to_char(a.since_day, 'YYYY-MM-DD') AS "sinceDay", to_char(a.to_day, 'YYYY-MM-DD') AS "toDay",
            a.numbers_ok AS "numbersOk", a.links_ok AS "linksOk", a.created_at AS "createdAt"
       FROM agent_answer a LEFT JOIN storyline l ON l.id = a.storyline_id
      WHERE a.project_id = $1 ORDER BY a.created_at DESC LIMIT $2`,
    [projectId, limit],
  );
  return rows;
}
