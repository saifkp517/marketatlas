/**
 * Facts about stories for readers of the saved data: the founding headline of a story with its
 * link and label reason, and the story a merged story became.
 */
import type { Pool } from 'pg';

export interface IncidentFact {
  storyId: string;
  /** first_seen, YYYY-MM-DD */
  date: string;
  /** first_seen, ISO: the order within a day */
  at: string;
  headline: string;
  url: string;
  reason: string | null;
}

/** Dates are YYYY-MM-DD in UTC, as everywhere else. */
export const dayOf = (d: Date | string) =>
  (d instanceof Date ? d.toISOString() : d).slice(0, 10);

/** Each story id -> the story it was (transitively) merged into; itself when not merged. */
export async function rootsOf(
  pool: Pick<Pool, 'query'>,
  storyIds: string[],
): Promise<Map<string, string>> {
  const { rows } = await pool.query<{ orig: string; root: string }>(
    `WITH RECURSIVE up(orig, cur) AS (
       SELECT id, id FROM stories WHERE id = ANY($1::uuid[])
       UNION ALL
       SELECT up.orig, s.merged_into FROM up JOIN stories s ON s.id = up.cur WHERE s.merged_into IS NOT NULL)
     SELECT up.orig, up.cur AS root FROM up JOIN stories r ON r.id = up.cur AND r.merged_into IS NULL`,
    [storyIds],
  );
  return new Map(rows.map((r) => [r.orig, r.root]));
}

/**
 * Facts of the given stories, keyed by the id asked for; a story merged since is shown as the
 * one it was merged into (its storyId).
 */
export async function incidentFacts(
  pool: Pick<Pool, 'query'>,
  askedIds: string[],
): Promise<Map<string, IncidentFact>> {
  const out = new Map<string, IncidentFact>();
  if (!askedIds.length) return out;
  const roots = await rootsOf(pool, askedIds);
  const storyIds = [...new Set(roots.values())];
  const { rows } = await pool.query<{
    id: string;
    first_seen: Date;
    reason: string | null;
    title: string | null;
    url: string | null;
  }>(
    `SELECT s.id, s.first_seen, l.reason, a.title, a.url
       FROM stories s
       LEFT JOIN story_label_current l ON l.story_id = s.id
       LEFT JOIN LATERAL (
         SELECT a.title, a.url FROM article a WHERE a.story_id = s.id
          ORDER BY (a.duplicate_of IS NOT NULL), a.ts, a.gkg_record_id LIMIT 1) a ON true
      WHERE s.id = ANY($1::uuid[])`,
    [storyIds],
  );
  const byRoot = new Map<string, IncidentFact>();
  for (const r of rows) {
    byRoot.set(r.id, {
      storyId: r.id,
      date: dayOf(r.first_seen),
      at: r.first_seen.toISOString(),
      headline: r.title ?? '(no headline)',
      url: r.url ?? '',
      reason: r.reason,
    });
  }
  for (const [asked, root] of roots) {
    const f = byRoot.get(root);
    if (f) out.set(asked, f);
  }
  return out;
}
