/**
 * Storylines in the database: the automatic pass (assign.ts) and manual attach / detach.
 * Membership rows are never deleted: leaving a storyline sets removed_at (removed_by says
 * whether a user or the automatic pass did it).
 */
import type { Pool, PoolClient } from 'pg';
import { lockProject } from '../stories/attach';
import { fromSql } from '../stories/vectors';
import { linked, planAssignments } from './assign';
import { STORY_ROOTS } from './sql';
import { STORYLINE_CONFIG, StorylineConfig } from './config';

export interface StorylineStats {
  created: number;
  joined: number;
  merged: number;
  /** Commentary stories attached for reading (never counted). */
  commentary: number;
}

/** Labeled stories of the lookback window with their rare-entity signature and storyline. */
async function loadStories(
  c: PoolClient,
  projectId: string,
  now: Date,
  cfg: StorylineConfig,
) {
  const { rows } = await c.query<{
    id: string;
    first_seen: Date;
    title: string | null;
    entities: string[] | null;
    centroid: string;
    storyline_id: string | null;
    blocked: boolean;
    label: 'incident' | 'commentary';
  }>(
    `WITH RECURSIVE ${STORY_ROOTS},
     win AS (
       SELECT s.id FROM stories s
        WHERE s.project_id = $1 AND s.merged_into IS NULL
          AND s.first_seen > $2::timestamptz - make_interval(days => $3::int)),
     per AS (
       SELECT a.story_id, lower(e) AS e, count(*) AS c
         FROM article a, unnest(a.orgs || coalesce(a.persons, '{}')) e
        WHERE a.project_id = $1 AND a.story_id IN (SELECT id FROM win) AND e <> ''
        GROUP BY 1, 2),
     rare AS (
       SELECT e FROM per GROUP BY e
       HAVING count(*) >= $4 AND count(*) <= greatest($5::int, $6::float8 * (SELECT count(*) FROM win))),
     best AS (
       SELECT story_id, array_agg(e ORDER BY c DESC, e) AS entities FROM (
         SELECT p.story_id, p.e, p.c, row_number() OVER (PARTITION BY p.story_id ORDER BY p.c DESC, p.e) AS rk
           FROM per p WHERE p.e IN (SELECT e FROM rare)) r
        WHERE rk <= $7 GROUP BY story_id),
     line AS (
       SELECT DISTINCT ON (r.root) r.root, m.storyline_id
         FROM storyline_story m
         JOIN story_root r ON r.id = m.story_id
         JOIN storyline l ON l.id = m.storyline_id
        WHERE m.removed_at IS NULL AND l.merged_into IS NULL
        ORDER BY r.root, l.created_at, l.id),
     blocked AS (
       SELECT DISTINCT r.root FROM storyline_story m JOIN story_root r ON r.id = m.story_id
        WHERE m.removed_by = 'user')
     SELECT s.id, s.first_seen, b.entities, s.centroid::text AS centroid, line.storyline_id, lab.label,
            (s.id IN (SELECT root FROM blocked)) AS blocked,
            (SELECT a.title FROM article a WHERE a.story_id = s.id ORDER BY a.ts, a.gkg_record_id LIMIT 1) AS title
       FROM stories s
       JOIN story_label_current lab ON lab.story_id = s.id
       LEFT JOIN best b ON b.story_id = s.id
       LEFT JOIN line ON line.root = s.id
      WHERE s.id IN (SELECT id FROM win)`,
    [
      projectId,
      now,
      cfg.lookbackDays,
      cfg.rareMinStories,
      cfg.rareFloor,
      cfg.rareMaxShare,
      cfg.topEntities,
    ],
  );
  return rows;
}

export async function assignProject(
  c: PoolClient,
  projectId: string,
  now: Date = new Date(),
  cfg: StorylineConfig = STORYLINE_CONFIG,
): Promise<StorylineStats> {
  const all = await loadStories(c, projectId, now, cfg);
  const rows = all.filter((r) => r.label === 'incident');
  const lines = (
    await c.query<{ id: string; created_at: Date }>(
      `SELECT id, created_at FROM storyline WHERE project_id = $1 AND merged_into IS NULL`,
      [projectId],
    )
  ).rows;
  const plan = planAssignments(
    rows.map((r) => ({
      id: r.id,
      firstSeen: r.first_seen,
      title: r.title ?? '(untitled)',
      entities: r.entities ?? [],
      centroid: fromSql(r.centroid),
      storylineId: r.storyline_id,
      blocked: r.blocked,
    })),
    lines.map((l) => ({ id: l.id, createdAt: l.created_at })),
    cfg.minShared,
    cfg.minSimilarity,
  );
  const ids = new Map<string, string>();
  for (const cr of plan.creates) {
    const { rows: r } = await c.query<{ id: string }>(
      `INSERT INTO storyline (project_id, title, created_at) VALUES ($1, $2, $3) RETURNING id`,
      [projectId, cr.title, now],
    );
    ids.set(cr.tempId, r[0].id);
  }
  for (const m of plan.merges)
    await mergeLines(c, m.from, m.into, 'auto', null, now);
  for (const j of plan.joins)
    await c.query(
      `INSERT INTO storyline_story (storyline_id, story_id, source, created_at) VALUES ($1, $2, 'auto', $3)`,
      [ids.get(j.storylineId) ?? j.storylineId, j.storyId, now],
    );
  // Commentary: a commentary story linked to incidents of storylines joins the storyline it
  // shares most linked incidents with (oldest on a tie). Counts never see it: they filter on
  // the incident label.
  const merged = new Map(plan.merges.map((m) => [m.from, m.into]));
  const lineOf = new Map<string, string>();
  for (const r of rows)
    if (r.storyline_id)
      lineOf.set(r.id, merged.get(r.storyline_id) ?? r.storyline_id);
  for (const j of plan.joins)
    lineOf.set(j.storyId, ids.get(j.storylineId) ?? j.storylineId);
  const created = new Map(lines.map((l) => [l.id, l.created_at.getTime()]));
  let commentary = 0;
  for (const s of all) {
    if (s.label !== 'commentary' || s.storyline_id || s.blocked) continue;
    const votes = new Map<string, number>();
    for (const r of rows) {
      const line = lineOf.get(r.id);
      if (
        line &&
        linked(
          { entities: s.entities ?? [], centroid: fromSql(s.centroid) },
          { entities: r.entities ?? [], centroid: fromSql(r.centroid) },
          cfg.minShared,
          cfg.minSimilarity,
        )
      )
        votes.set(line, (votes.get(line) ?? 0) + 1);
    }
    const best = [...votes].sort(
      (a, b) =>
        b[1] - a[1] ||
        (created.get(a[0]) ?? Infinity) - (created.get(b[0]) ?? Infinity),
    )[0];
    if (!best) continue;
    await c.query(
      `INSERT INTO storyline_story (storyline_id, story_id, source, created_at) VALUES ($1, $2, 'auto', $3)`,
      [best[0], s.id, now],
    );
    commentary++;
  }
  return {
    created: plan.creates.length,
    joined: plan.joins.length,
    merged: plan.merges.length,
    commentary,
  };
}

/** Merge storyline `from` into `into`: live members move (new rows), `from` keeps its id. */
export async function mergeLines(
  c: Pick<PoolClient, 'query'>,
  from: string,
  into: string,
  by: 'auto' | 'user',
  userId: string | null = null,
  now: Date = new Date(),
) {
  const moved = await c.query<{ story_id: string; source: string }>(
    `UPDATE storyline_story SET removed_at = $3, removed_by = $2
      WHERE storyline_id = $1 AND removed_at IS NULL
      RETURNING story_id, source`,
    [from, by, now],
  );
  for (const m of moved.rows)
    await c.query(
      `INSERT INTO storyline_story (storyline_id, story_id, source, created_by, created_at) VALUES ($1, $2, $3, $4, $5)`,
      [into, m.story_id, m.source, userId, now],
    );
  await c.query(
    `UPDATE storyline SET merged_into = $2, merged_at = $3 WHERE id = $1`,
    [from, into, now],
  );
}

/** A user puts a story in a storyline (moving it out of any other). */
export async function attachStory(
  pool: Pool,
  storylineId: string,
  storyId: string,
  userId: string | null,
) {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    await c.query(
      `UPDATE storyline_story SET removed_at = now(), removed_by = 'user'
        WHERE story_id = $1 AND removed_at IS NULL`,
      [storyId],
    );
    await c.query(
      `INSERT INTO storyline_story (storyline_id, story_id, source, created_by) VALUES ($1, $2, 'user', $3)`,
      [storylineId, storyId, userId],
    );
    await c.query('COMMIT');
  } catch (e) {
    await c.query('ROLLBACK').catch(() => undefined);
    throw e;
  } finally {
    c.release();
  }
}

/** A user takes a story out; the automatic pass will not put it back anywhere. */
export async function detachStory(
  pool: Pick<Pool, 'query'>,
  storylineId: string,
  storyId: string,
): Promise<boolean> {
  const r = await pool.query(
    `UPDATE storyline_story SET removed_at = now(), removed_by = 'user'
      WHERE storyline_id = $1 AND story_id = $2 AND removed_at IS NULL`,
    [storylineId, storyId],
  );
  return (r.rowCount ?? 0) > 0;
}

/** The automatic pass for one project, under the project lock (no attach/merge interleaves). */
export async function runStorylines(
  pool: Pool,
  projectId: string,
  now: Date = new Date(),
  cfg: StorylineConfig = STORYLINE_CONFIG,
): Promise<StorylineStats> {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    await lockProject(c, projectId);
    const s = await assignProject(c, projectId, now, cfg);
    await c.query('COMMIT');
    return s;
  } catch (e) {
    await c.query('ROLLBACK').catch(() => undefined);
    throw e;
  } finally {
    c.release();
  }
}
