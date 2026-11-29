/**
 * Attach kept articles to persistent stories. Plain SQL on node-postgres.
 *
 * For one article (already embedded):
 *   candidates = the project's active stories seen within the window before the article
 *   score      = cosine(article, centroid) + bonus if they share a place or an org
 *   score >= threshold -> join the best story, else start a new one
 *
 * Joining a story:
 *   - a copy (cosine >= dupThreshold to an article already in it) bumps dup_count and
 *     leaves the centroid and article_count alone; otherwise article_count += 1 and the
 *     centroid is a time-decayed mean (see decayBlend: weights halve every centroidHalfLifeHours)
 *   - a story is only a candidate if the article is within anchorFloor of its anchor (the
 *     founding headline's embedding, never updated), so the moving centroid cannot drift far
 *   - outlets / places / orgs are merged and first_seen / last_seen widened either way.
 *
 * Story snapshots: attachPending walks the articles oldest to newest, and each time the next
 * article's SLICE time (its GDELT file stamp) crosses an hour boundary it first writes a
 * story_snapshot of the project's active stories, taken_at = that boundary. Because the stories
 * at that moment hold exactly the articles before the boundary, a backfill replay writes the
 * same history live would, whatever the wall-clock time. A boundary with no articles in it is
 * written too (same state) as long as a later article arrives; a snapshot is for stories
 * active at the boundary (not dormant, last_seen within dormantHours of it).
 *
 * Every attach runs in one transaction under a per-project advisory lock, so the
 * nightly merge and the ingest worker never interleave on the same project.
 */
import type { Pool, PoolClient } from 'pg';
import { stampToDate } from '../fetch/gdelt';
import { STORY_CONFIG, StoryConfig } from './config';
import type { Embedder } from './embedder';
import { decayBlend, fromSql, toSql } from './vectors';

export interface AttachInput {
  projectId: string;
  gkgRecordId: string;
  /** When the article was published (falls back to row creation time upstream). */
  ts: Date;
  source: string;
  places: string[];
  orgs: string[];
  embedding: number[];
}

export type AttachOutcome = 'created' | 'attached' | 'dup';

export const lockProject = (c: PoolClient, projectId: string) =>
  c.query('SELECT pg_advisory_xact_lock(hashtext($1))', [projectId]);

/** SQL for "union of two text[]" that keeps the array sorted and distinct. */
export const unionArr = (col: string, param: string) =>
  `ARRAY(SELECT DISTINCT x FROM unnest(${col} || ${param}::text[]) x WHERE x <> '' ORDER BY x)`;

export async function attachArticle(
  pool: Pool,
  a: AttachInput,
  cfg: StoryConfig = STORY_CONFIG,
): Promise<{ storyId: string; outcome: AttachOutcome }> {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    await lockProject(c, a.projectId);
    const vec = toSql(a.embedding);

    const best = await c.query<{
      id: string;
      centroid: string;
      centroid_weight: number;
      centroid_updated_at: Date;
      score: number;
    }>(
      `SELECT id, centroid::text AS centroid, centroid_weight, centroid_updated_at,
              1 - (centroid <=> $2::vector)
                + CASE WHEN places && $3::text[] OR orgs && $4::text[] THEN $7::float8 ELSE 0 END AS score
         FROM stories
        WHERE project_id = $1 AND status = 'active'
          AND last_seen > $5::timestamptz - make_interval(hours => $6::int)
          AND 1 - (COALESCE(anchor, centroid) <=> $2::vector) >= $8::float8
        ORDER BY score DESC
        LIMIT 1`,
      [
        a.projectId,
        vec,
        a.places,
        a.orgs,
        a.ts,
        cfg.windowHours,
        cfg.entityBonus,
        cfg.anchorFloor,
      ],
    );

    let storyId: string;
    let outcome: AttachOutcome;
    const hit = best.rows[0];
    if (hit && hit.score >= cfg.attachThreshold) {
      storyId = hit.id;
      const copy = await c.query(
        `SELECT 1 FROM article
          WHERE project_id = $1 AND story_id = $2 AND embedding IS NOT NULL
            AND 1 - (embedding <=> $3::vector) >= $4::float8
          LIMIT 1`,
        [a.projectId, storyId, vec, cfg.dupThreshold],
      );
      outcome = copy.rowCount ? 'dup' : 'attached';
      // A copy adds no new information: the centroid and its weight stay as they are.
      const next =
        outcome === 'dup'
          ? null
          : decayBlend(
              {
                centroid: fromSql(hit.centroid),
                weight: hit.centroid_weight,
                updatedAt: hit.centroid_updated_at,
              },
              a.embedding,
              a.ts,
              cfg.centroidHalfLifeHours,
            );
      await c.query(
        `UPDATE stories SET
           centroid = COALESCE($2::vector, centroid),
           centroid_weight = COALESCE($9::float8, centroid_weight),
           centroid_updated_at = COALESCE($10::timestamptz, centroid_updated_at),
           article_count = article_count + $3::int,
           dup_count = dup_count + $4::int,
           outlets = ${unionArr('outlets', '$5')},
           places = ${unionArr('places', '$6')},
           orgs = ${unionArr('orgs', '$7')},
           first_seen = LEAST(first_seen, $8::timestamptz),
           last_seen = GREATEST(last_seen, $8::timestamptz)
         WHERE id = $1`,
        [
          storyId,
          next ? toSql(next.centroid) : null,
          outcome === 'dup' ? 0 : 1,
          outcome === 'dup' ? 1 : 0,
          [a.source],
          a.places,
          a.orgs,
          a.ts,
          next?.weight ?? null,
          next?.updatedAt ?? null,
        ],
      );
    } else {
      outcome = 'created';
      const ins = await c.query<{ id: string }>(
        `INSERT INTO stories (project_id, centroid, anchor, centroid_weight, centroid_updated_at, outlets, places, orgs, first_seen, last_seen)
         VALUES ($1, $2::vector, $2::vector, 1, $6, $3::text[], $4::text[], $5::text[], $6, $6)
         RETURNING id`,
        [
          a.projectId,
          vec,
          [a.source].filter(Boolean),
          [...new Set(a.places.filter(Boolean))].sort(),
          [...new Set(a.orgs.filter(Boolean))].sort(),
          a.ts,
        ],
      );
      storyId = ins.rows[0].id;
    }

    await c.query(
      `UPDATE article SET story_id = $3 WHERE project_id = $1 AND gkg_record_id = $2`,
      [a.projectId, a.gkgRecordId, storyId],
    );
    await c.query('COMMIT');
    return { storyId, outcome };
  } catch (e) {
    await c.query('ROLLBACK').catch(() => undefined);
    throw e;
  } finally {
    c.release();
  }
}

interface PendingRow {
  gkg_record_id: string;
  file_stamp: string;
  at: Date;
  source: string;
  title: string;
  places: string[];
  orgs: string[];
  embedding: string | null;
}

export interface AttachStats {
  embedded: number;
  created: number;
  attached: number;
  dup: number;
  /** story_snapshot rows written. */
  snapshots: number;
}

const HOUR_MS = 3_600_000;
/** Never write more than this many boundaries for one gap in the news (30 days of hours). */
const MAX_GAP_BOUNDARIES = 24 * 30;
const hourOf = (t: Date) => Math.floor(t.getTime() / HOUR_MS) * HOUR_MS;

/** Slice time of an article row: its GDELT file stamp, else its own timestamp. */
const sliceTime = (r: { file_stamp: string; at: Date }): Date =>
  /^\d{14}$/.test(r.file_stamp) ? stampToDate(r.file_stamp) : r.at;

/**
 * Write the snapshot of one project's active stories as of `takenAt` (an hour boundary).
 * Idempotent: a story already snapshotted at that boundary keeps its row.
 */
export async function snapshotStories(
  q: Pick<Pool, 'query'>,
  projectId: string,
  takenAt: Date,
  cfg: StoryConfig = STORY_CONFIG,
): Promise<number> {
  const r = await q.query(
    `INSERT INTO story_snapshot (story_id, project_id, taken_at, article_count, dup_count, outlet_count, status, rank_score)
     SELECT s.id, s.project_id, $2::timestamptz, s.article_count, s.dup_count, cardinality(s.outlets), s.status,
            ln(1 + cardinality(s.outlets)) + ln(1 + s.article_count)
              + exp(-GREATEST(extract(epoch FROM ($2::timestamptz - s.last_seen)), 0) / 3600.0 / $4::float8)
       FROM stories s
      WHERE s.project_id = $1 AND s.status = 'active'
        AND s.last_seen > $2::timestamptz - make_interval(hours => $3::int)
     ON CONFLICT (story_id, taken_at) DO NOTHING`,
    [projectId, takenAt, cfg.dormantHours, cfg.recencyDecayHours],
  );
  return r.rowCount ?? 0;
}

/** Slice time of the newest article already attached: where the snapshots left off. */
async function lastAttachedSlice(
  pool: Pool,
  projectId: string,
): Promise<Date | null> {
  const { rows } = await pool.query<{ stamp: string | null; at: Date | null }>(
    `SELECT max(file_stamp) FILTER (WHERE file_stamp ~ '^[0-9]{14}$') AS stamp,
            max(COALESCE(ts, created_at)) AS at
       FROM article WHERE project_id = $1 AND story_id IS NOT NULL`,
    [projectId],
  );
  const r = rows[0];
  if (r?.stamp) return stampToDate(r.stamp);
  return r?.at ?? null;
}

/**
 * Embed (once) and attach every unattached article of one project, oldest to newest,
 * so stories build in the order the news happened. Safe to re-run: attached rows are
 * skipped, so a second run changes nothing and story ids stay put.
 */
export async function attachPending(
  pool: Pool,
  embedder: Embedder,
  projectId: string,
  cfg: StoryConfig = STORY_CONFIG,
): Promise<AttachStats> {
  const stats: AttachStats = {
    embedded: 0,
    created: 0,
    attached: 0,
    dup: 0,
    snapshots: 0,
  };
  // the hour (slice time) the stories are currently "in"; null until the first article is seen
  const done = await lastAttachedSlice(pool, projectId);
  let hour: number | null = done ? hourOf(done) : null;
  for (;;) {
    const { rows } = await pool.query<PendingRow>(
      `SELECT gkg_record_id, file_stamp, COALESCE(ts, created_at) AS at, source, title, places, orgs,
              embedding::text AS embedding
         FROM article
        WHERE project_id = $1 AND story_id IS NULL AND title <> ''
        ORDER BY COALESCE(ts, created_at), gkg_record_id
        LIMIT $2`,
      [projectId, cfg.embedBatch],
    );
    if (!rows.length) return stats;

    const vectors = rows.map((r) =>
      r.embedding ? fromSql(r.embedding) : null,
    );
    const todo = rows.flatMap((r, i) => (vectors[i] ? [] : [i]));
    if (todo.length) {
      const fresh = await embedder.embed(todo.map((i) => rows[i].title));
      await pool.query(
        `UPDATE article a SET embedding = v.e::vector
           FROM unnest($2::text[], $3::text[]) AS v(id, e)
          WHERE a.project_id = $1 AND a.gkg_record_id = v.id`,
        [projectId, todo.map((i) => rows[i].gkg_record_id), fresh.map(toSql)],
      );
      todo.forEach((i, k) => (vectors[i] = fresh[k]));
      stats.embedded += todo.length;
    }

    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      const h = hourOf(sliceTime(r));
      if (hour === null) hour = h;
      else if (h > hour) {
        // crossing into a later hour: the stories now are the stories at each boundary passed
        for (
          let b = Math.max(hour + HOUR_MS, h - MAX_GAP_BOUNDARIES * HOUR_MS);
          b <= h;
          b += HOUR_MS
        )
          stats.snapshots += await snapshotStories(
            pool,
            projectId,
            new Date(b),
            cfg,
          );
        hour = h;
      }
      const { outcome } = await attachArticle(
        pool,
        {
          projectId,
          gkgRecordId: r.gkg_record_id,
          ts: r.at,
          source: r.source,
          places: r.places,
          orgs: r.orgs,
          embedding: vectors[i] as number[],
        },
        cfg,
      );
      stats[outcome]++;
    }
  }
}
