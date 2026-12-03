/**
 * The headline that stands for a story, looked up for story ids that may have been merged since
 * they were saved (alert days and rankings name stories by the id they had then).
 */
import type { Pool } from 'pg';
import { STORY_ROOTS } from './roots';

type Q = Pick<Pool, 'query'>;

/** The headline that stands for a story: its earliest original article. */
export interface StoryHead {
  /** The story it is now (the root, if the saved id was merged since). */
  id: string;
  title: string | null;
  url: string | null;
  source: string | null;
  firstSeen: string;
}

/** Each saved story id mapped to its story and the headline of that story. Unknown ids are skipped. */
export async function storyHeads(
  pool: Q,
  projectId: string,
  ids: string[],
): Promise<Map<string, StoryHead>> {
  if (!ids.length) return new Map();
  const { rows } = await pool.query(
    `WITH RECURSIVE ${STORY_ROOTS}
     SELECT w.id AS saved, r.root AS id, s.first_seen, h.title, h.url, h.source
       FROM unnest($2::uuid[]) AS w(id)
       JOIN story_root r ON r.id = w.id
       JOIN stories s ON s.id = r.root
       LEFT JOIN LATERAL (
         SELECT a.title, a.url, a.source
           FROM story_root r2
           JOIN article a ON a.story_id = r2.id AND a.project_id = $1
          WHERE r2.root = r.root AND a.duplicate_of IS NULL
          ORDER BY a.ts NULLS LAST, a.gkg_record_id LIMIT 1) h ON true`,
    [projectId, ids],
  );
  return new Map(
    rows.map((r) => [
      r.saved as string,
      {
        id: r.id,
        title: r.title ?? null,
        url: r.url ?? null,
        source: r.source ?? null,
        firstSeen: (r.first_seen as Date).toISOString(),
      },
    ]),
  );
}
