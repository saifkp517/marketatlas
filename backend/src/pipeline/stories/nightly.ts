/**
 * Nightly story upkeep, per project:
 *   1. merge active stories that look like one incident told twice: centroids at least
 *      mergeThreshold similar, started within mergeGapHours of each other, anchors at least
 *      mergeAnchorFloor similar. Stories that started days apart never merge: with similar
 *      headlines they are usually repeated incidents (tuned on the 15-day Hormuz replay)
 *   2. mark active stories not seen for dormantHours as dormant
 *
 * Merging keeps the bigger / older story's id (so ids stay stable), moves the other
 * stories' articles onto it, and recomputes the centroid as the blend of the two,
 * each weighted by its time-decayed weight (see decayMerge). A story only absorbs stories close to its own *current* centroid,
 * so a chain A~B~C does not glue A and C together.
 */
import type { Pool, PoolClient } from 'pg';
import { STORY_CONFIG, StoryConfig } from './config';
import { lockProject, unionArr } from './attach';
import { decayMerge, dot, fromSql, toSql } from './vectors';

interface Row {
  id: string;
  centroid: number[];
  anchor: number[];
  article_count: number;
  centroid_weight: number;
  centroid_updated_at: Date;
  dup_count: number;
  first_seen: Date;
  last_seen: Date;
}

export async function mergeProject(
  c: PoolClient,
  projectId: string,
  cfg: StoryConfig,
): Promise<number> {
  // Only stories that have a close neighbour can merge: find them with one self-join.
  const pairs = await c.query<{ id: string }>(
    `SELECT DISTINCT a.id FROM stories a JOIN stories b
       ON b.project_id = a.project_id AND b.id <> a.id
      WHERE a.project_id = $1 AND a.status = 'active' AND b.status = 'active'
        AND 1 - (a.centroid <=> b.centroid) >= $2::float8
        AND abs(extract(epoch FROM a.first_seen - b.first_seen)) <= $3::float8 * 3600
        AND 1 - (COALESCE(a.anchor, a.centroid) <=> COALESCE(b.anchor, b.centroid)) >= $4::float8`,
    [projectId, cfg.mergeThreshold, cfg.mergeGapHours, cfg.mergeAnchorFloor],
  );
  if (pairs.rowCount === 0) return 0;

  const { rows } = await c.query<Row & { centroid: string; anchor: string }>(
    `SELECT id, centroid::text AS centroid, COALESCE(anchor, centroid)::text AS anchor, article_count, centroid_weight, centroid_updated_at, dup_count, first_seen, last_seen
       FROM stories WHERE id = ANY($1::uuid[])
      ORDER BY article_count DESC, first_seen, id`,
    [pairs.rows.map((r) => r.id)],
  );
  const live: Row[] = rows.map((r) => ({
    ...r,
    centroid: fromSql(r.centroid),
    anchor: fromSql(r.anchor),
  }));

  let merged = 0;
  const gone = new Set<string>();
  for (const keep of live) {
    if (gone.has(keep.id)) continue;
    const absorbed: Row[] = [];
    for (const other of live) {
      if (other === keep || gone.has(other.id)) continue;
      if (dot(keep.centroid, other.centroid) < cfg.mergeThreshold) continue;
      // same incident: started together and founded on similar headlines; keep's anchor stays
      if (
        Math.abs(keep.first_seen.getTime() - other.first_seen.getTime()) >
        cfg.mergeGapHours * 3_600_000
      )
        continue;
      if (dot(keep.anchor, other.anchor) < cfg.mergeAnchorFloor) continue;
      const m = decayMerge(
        {
          centroid: keep.centroid,
          weight: keep.centroid_weight,
          updatedAt: keep.centroid_updated_at,
        },
        {
          centroid: other.centroid,
          weight: other.centroid_weight,
          updatedAt: other.centroid_updated_at,
        },
        cfg.centroidHalfLifeHours,
      );
      keep.centroid = m.centroid;
      keep.centroid_weight = m.weight;
      keep.centroid_updated_at = m.updatedAt;
      keep.article_count += other.article_count;
      keep.dup_count += other.dup_count;
      if (other.first_seen < keep.first_seen)
        keep.first_seen = other.first_seen;
      if (other.last_seen > keep.last_seen) keep.last_seen = other.last_seen;
      gone.add(other.id);
      absorbed.push(other);
    }
    if (!absorbed.length) continue;
    const ids = absorbed.map((o) => o.id);
    await c.query(
      `UPDATE article SET story_id = $1 WHERE project_id = $3 AND story_id = ANY($2::uuid[])`,
      [keep.id, ids, projectId],
    );
    await c.query(
      `UPDATE stories s SET
         centroid = $2::vector, centroid_weight = $8::float8, centroid_updated_at = $9::timestamptz,
         article_count = $3::int, dup_count = $4::int,
         first_seen = $5, last_seen = $6,
         outlets = ${unionArr('s.outlets', '(SELECT array_agg(x) FROM (SELECT unnest(outlets) x FROM stories WHERE id = ANY($7::uuid[])) t)')},
         places  = ${unionArr('s.places', '(SELECT array_agg(x) FROM (SELECT unnest(places) x FROM stories WHERE id = ANY($7::uuid[])) t)')},
         orgs    = ${unionArr('s.orgs', '(SELECT array_agg(x) FROM (SELECT unnest(orgs) x FROM stories WHERE id = ANY($7::uuid[])) t)')},
         persons = ${unionArr('s.persons', '(SELECT array_agg(x) FROM (SELECT unnest(persons) x FROM stories WHERE id = ANY($7::uuid[])) t)')},
         event_ids = ARRAY(SELECT DISTINCT x FROM unnest(s.event_ids || (SELECT array_agg(x) FROM (SELECT unnest(event_ids) x FROM stories WHERE id = ANY($7::uuid[])) t)) x WHERE x IS NOT NULL ORDER BY x)
       WHERE s.id = $1`,
      [
        keep.id,
        toSql(keep.centroid),
        keep.article_count,
        keep.dup_count,
        keep.first_seen,
        keep.last_seen,
        ids,
        keep.centroid_weight,
        keep.centroid_updated_at,
      ],
    );
    // keep burst history: the absorbed stories' detections and alerts move to the survivor
    // (their FKs cascade, so deleting the stories first would erase them)
    await c.query(
      `UPDATE detections SET story_id = $1 WHERE story_id = ANY($2::uuid[])`,
      [keep.id, ids],
    );
    // hourly snapshots move too. Both stories may have one at the same hour: fold the absorbed
    // story's numbers into the survivor's (counts add; outlets overlap so the larger is kept)
    await c.query(
      `UPDATE story_snapshot k SET
         article_count = k.article_count + a.article_count,
         dup_count = k.dup_count + a.dup_count,
         outlet_count = GREATEST(k.outlet_count, a.outlet_count),
         rank_score = GREATEST(k.rank_score, a.rank_score)
       FROM (SELECT taken_at, sum(article_count)::int AS article_count, sum(dup_count)::int AS dup_count,
                    max(outlet_count) AS outlet_count, max(rank_score) AS rank_score
               FROM story_snapshot WHERE story_id = ANY($2::uuid[]) GROUP BY taken_at) a
       WHERE k.story_id = $1 AND k.taken_at = a.taken_at`,
      [keep.id, ids],
    );
    await c.query(
      `DELETE FROM story_snapshot a WHERE a.story_id = ANY($2::uuid[]) AND EXISTS (
         SELECT 1 FROM story_snapshot k WHERE k.story_id = $1 AND k.taken_at = a.taken_at)`,
      [keep.id, ids],
    );
    // what is left of the absorbed stories' snapshots: several of them may share an hour
    await c.query(
      `INSERT INTO story_snapshot (story_id, project_id, taken_at, article_count, dup_count, outlet_count, status, rank_score)
       SELECT $1::uuid, $3::uuid, taken_at, sum(article_count)::int, sum(dup_count)::int,
              max(outlet_count), 'active', max(rank_score)
         FROM story_snapshot WHERE story_id = ANY($2::uuid[]) GROUP BY taken_at`,
      [keep.id, ids, projectId],
    );
    await c.query(
      `DELETE FROM story_snapshot WHERE story_id = ANY($1::uuid[])`,
      [ids],
    );
    for (const id of ids) {
      // one alert per scope + slice: if the survivor already has one for that slice, fold this
      // one into it (kinds, detection ids) and drop it; move the rest
      await c.query(
        `UPDATE burst_alert k SET
           kinds = ARRAY(SELECT DISTINCT unnest(k.kinds || a.kinds)),
           detection_ids = ARRAY(SELECT DISTINCT unnest(k.detection_ids || a.detection_ids))
         FROM burst_alert a
         WHERE a.story_id = $2 AND k.story_id = $1 AND k.slice_ts = a.slice_ts`,
        [keep.id, id],
      );
      await c.query(
        `DELETE FROM burst_alert a WHERE a.story_id = $2 AND EXISTS (
           SELECT 1 FROM burst_alert k WHERE k.story_id = $1 AND k.slice_ts = a.slice_ts)`,
        [keep.id, id],
      );
      await c.query(
        `UPDATE burst_alert SET story_id = $1 WHERE story_id = $2`,
        [keep.id, id],
      );
    }
    await c.query(`DELETE FROM stories WHERE id = ANY($1::uuid[])`, [ids]);
    merged += ids.length;
  }
  return merged;
}

export interface NightlyStats {
  merged: number;
  dormant: number;
}

export async function runNightly(
  pool: Pool,
  now: Date = new Date(),
  cfg: StoryConfig = STORY_CONFIG,
): Promise<NightlyStats> {
  const projects = await pool.query<{ project_id: string }>(
    `SELECT DISTINCT project_id FROM stories WHERE status = 'active'`,
  );
  let merged = 0;
  for (const { project_id } of projects.rows) {
    const c = await pool.connect();
    try {
      await c.query('BEGIN');
      await lockProject(c, project_id);
      merged += await mergeProject(c, project_id, cfg);
      await c.query('COMMIT');
    } catch (e) {
      await c.query('ROLLBACK').catch(() => undefined);
      throw e;
    } finally {
      c.release();
    }
  }
  const dormant = await pool.query(
    `UPDATE stories SET status = 'dormant'
      WHERE status = 'active' AND last_seen < $1::timestamptz - make_interval(hours => $2::int)`,
    [now, cfg.dormantHours],
  );
  return { merged, dormant: dormant.rowCount ?? 0 };
}
