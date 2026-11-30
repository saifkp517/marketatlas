/**
 * Dedup, the step between filtering and labeling / clustering:
 *
 *   filter -> embed + dedup (here) -> label originals -> attach to stories -> storylines
 *
 * Every kept headline is embedded (once) and compared, oldest first, with the project's
 * ORIGINAL headlines (not copies) from the dedupWindowHours before it. If the closest is at
 * least dedupThreshold similar, the headline is a copy: duplicate_of = that original. Copies
 * are never labeled (they count with the original's label) and join the original's story as a
 * dup. Nothing is deleted. deduped_at marks a headline as checked; the step is idempotent.
 */
import type { Pool } from 'pg';
import { STORY_CONFIG, StoryConfig } from './config';
import type { Embedder } from './embedder';
import { fromSql, toSql } from './vectors';

export interface DedupStats {
  embedded: number;
  originals: number;
  copies: number;
}

export async function dedupPending(
  pool: Pool,
  embedder: Embedder,
  projectId: string,
  cfg: StoryConfig = STORY_CONFIG,
): Promise<DedupStats> {
  const stats: DedupStats = { embedded: 0, originals: 0, copies: 0 };
  for (;;) {
    const { rows } = await pool.query<{
      gkg_record_id: string;
      title: string;
      at: Date;
      embedding: string | null;
    }>(
      `SELECT gkg_record_id, title, COALESCE(ts, created_at) AS at, embedding::text AS embedding
         FROM article
        WHERE project_id = $1 AND deduped_at IS NULL AND title <> ''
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

    // one at a time: a headline earlier in this batch is already an original for the next
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      const { rows: near } = await pool.query<{ gkg_record_id: string }>(
        `SELECT gkg_record_id FROM article
          WHERE project_id = $1 AND deduped_at IS NOT NULL AND duplicate_of IS NULL
            AND embedding IS NOT NULL AND gkg_record_id <> $2
            AND COALESCE(ts, created_at) <= $3::timestamptz
            AND COALESCE(ts, created_at) > $3::timestamptz - make_interval(hours => $4::int)
            AND 1 - (embedding <=> $5::vector) >= $6::float8
          ORDER BY embedding <=> $5::vector
          LIMIT 1`,
        [
          projectId,
          r.gkg_record_id,
          r.at,
          cfg.dedupWindowHours,
          toSql(vectors[i] as number[]),
          cfg.dedupThreshold,
        ],
      );
      const of = near[0]?.gkg_record_id ?? null;
      await pool.query(
        `UPDATE article SET deduped_at = now(), duplicate_of = $3
          WHERE project_id = $1 AND gkg_record_id = $2`,
        [projectId, r.gkg_record_id, of],
      );
      if (of) stats.copies++;
      else stats.originals++;
    }
  }
}
