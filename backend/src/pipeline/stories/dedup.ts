/**
 * Dedup, the step between filtering and labeling / clustering:
 *
 *   filter -> embed + dedup (here) -> label originals -> attach to stories -> storylines
 *
 * Every kept headline is embedded (once) and compared, oldest first, with the project's
 * ORIGINAL headlines (not copies) from the dedupWindowHours before it. The closest original
 * that is at least dedupThreshold similar AND states the same numbers (sameNumbers) makes the
 * headline a copy: duplicate_of = that original. Embeddings barely see numbers, so without
 * that check "Three tankers hit mines" was a copy of "Two tankers hit mines". Copies
 * are never labeled (they count with the original's label) and join the original's story as a
 * dup. Nothing is deleted. deduped_at marks a headline as checked; the step is idempotent.
 */
import type { Pool } from 'pg';
import { STORY_CONFIG, StoryConfig } from './config';
import type { Embedder } from './embedder';
import { fromSql, toSql } from './vectors';

const NUMBER_WORDS: Record<string, string> = {
  one: '1',
  two: '2',
  three: '3',
  four: '4',
  five: '5',
  six: '6',
  seven: '7',
  eight: '8',
  nine: '9',
  ten: '10',
  eleven: '11',
  twelve: '12',
  dozen: '12',
  twenty: '20',
  hundred: '100',
  first: '1',
  second: '2',
  third: '3',
  fourth: '4',
  fifth: '5',
};

/** Numbers a headline states, digits or words ("two", "third"), as a set of digit strings. */
export function headlineNumbers(title: string): Set<string> {
  const out = new Set<string>();
  for (const m of title.toLowerCase().matchAll(/\d+(?:[.,]\d+)?|[a-z]+/g)) {
    const t = m[0];
    if (/^\d/.test(t)) out.add(t.replace(/,/g, ''));
    else if (NUMBER_WORDS[t]) out.add(NUMBER_WORDS[t]);
  }
  return out;
}

/**
 * Two headlines may be copies only if they do not state different numbers. A headline without
 * numbers matches anything ("US disables ship" vs "US disables 2nd ship" is still decided by
 * the embedding); two headlines that both state numbers must state the same ones.
 */
export function sameNumbers(a: string, b: string): boolean {
  const x = headlineNumbers(a);
  const y = headlineNumbers(b);
  if (!x.size || !y.size) return true;
  return x.size === y.size && [...x].every((n) => y.has(n));
}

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
      const { rows: near } = await pool.query<{
        gkg_record_id: string;
        title: string;
      }>(
        `SELECT gkg_record_id, title FROM article
          WHERE project_id = $1 AND deduped_at IS NOT NULL AND duplicate_of IS NULL
            AND embedding IS NOT NULL AND gkg_record_id <> $2
            AND COALESCE(ts, created_at) <= $3::timestamptz
            AND COALESCE(ts, created_at) > $3::timestamptz - make_interval(hours => $4::int)
            AND 1 - (embedding <=> $5::vector) >= $6::float8
          ORDER BY embedding <=> $5::vector
          LIMIT $7`,
        [
          projectId,
          r.gkg_record_id,
          r.at,
          cfg.dedupWindowHours,
          toSql(vectors[i] as number[]),
          cfg.dedupThreshold,
          cfg.dedupCandidates,
        ],
      );
      const of =
        near.find((n) => sameNumbers(n.title, r.title))?.gkg_record_id ?? null;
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
