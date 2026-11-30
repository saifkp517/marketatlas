/** Rows for the SQL specs of storylines, corrections and the agent (not a spec itself). */
import type { Pool } from 'pg';

const vec = `[${Array.from({ length: 384 }, (_, i) => (i === 0 ? 1 : 0)).join(',')}]`;

export interface StoryOpts {
  title?: string;
  url?: string;
  /** Label of the story's one headline: incident / commentary / null (not labeled yet). */
  label?: 'incident' | 'commentary' | null;
  confidence?: number;
  articles?: number;
}

/**
 * A story with one (or `articles`) headline(s), first_seen = `at`. The story id is also its
 * first headline's gkg_record_id.
 */
export async function makeStory(
  pool: Pick<Pool, 'query'>,
  projectId: string,
  at: Date,
  orgs: string[],
  o: StoryOpts = {},
): Promise<string> {
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO stories (project_id, centroid, centroid_updated_at, outlets, places, orgs, first_seen, last_seen, article_count)
     VALUES ($1, $2, $3, '{}', '{}', $4, $3, $3, $5) RETURNING id`,
    [projectId, vec, at, orgs, o.articles ?? 1],
  );
  const id = rows[0].id;
  for (let i = 0; i < (o.articles ?? 1); i++) {
    const rec = i === 0 ? id : `${id}-${i}`;
    await pool.query(
      `INSERT INTO article (project_id, gkg_record_id, file_stamp, ts, source, url, title, countries, places, themes, orgs, story_id, deduped_at)
       VALUES ($1, $2, '20261101000000', $3, 'x.com', $4, $5, '{}', '{}', '{}', $6, $7, now())`,
      [
        projectId,
        rec,
        new Date(at.getTime() + i * 60_000),
        o.url ?? `https://x.com/${id}`,
        o.title ?? `headline ${id}`,
        orgs,
        id,
      ],
    );
  }
  const label = o.label === undefined ? 'incident' : o.label;
  if (label)
    await pool.query(
      `INSERT INTO article_label (project_id, gkg_record_id, label, reason, confidence, source, classifier, model_version)
       VALUES ($1, $2, $3, 'other', $4, 'model', 'test', 'm1')`,
      [projectId, id, label, o.confidence ?? 0.9],
    );
  return id;
}
