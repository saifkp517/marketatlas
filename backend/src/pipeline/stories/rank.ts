import type { Pool } from 'pg';
import { STORY_CONFIG, StoryConfig } from './config';

export interface RankedStory {
  id: string;
  status: 'active' | 'dormant';
  score: number;
  articleCount: number;
  dupCount: number;
  outletCount: number;
  outlets: string[];
  places: string[];
  orgs: string[];
  firstSeen: Date;
  lastSeen: Date;
  summary: string | null;
  /** Title / link of the article closest to the story centroid. */
  headline: string | null;
  headlineUrl: string | null;
}

/** score = ln(1 + outlets) + ln(1 + article_count) + exp(-hours since last_seen / decay) */
export async function rankStories(
  pool: Pool,
  projectId: string,
  opts: { limit?: number; status?: 'active' | 'dormant'; now?: Date } = {},
  cfg: StoryConfig = STORY_CONFIG,
): Promise<RankedStory[]> {
  const { rows } = await pool.query(
    `SELECT s.id, s.status, s.article_count, s.dup_count, s.outlets, s.places, s.orgs,
            s.first_seen, s.last_seen, s.summary,
            ln(1 + cardinality(s.outlets)) + ln(1 + s.article_count)
              + exp(-GREATEST(extract(epoch FROM ($4::timestamptz - s.last_seen)), 0) / 3600.0 / $5::float8) AS score,
            h.title AS headline, h.url AS headline_url
       FROM stories s
       LEFT JOIN LATERAL (
         SELECT a.title, a.url FROM article a
          WHERE a.project_id = s.project_id AND a.story_id = s.id AND a.embedding IS NOT NULL
          ORDER BY a.embedding <=> s.centroid LIMIT 1
       ) h ON true
      WHERE s.project_id = $1 AND s.status = $2
      ORDER BY score DESC, s.last_seen DESC, s.id
      LIMIT $3`,
    [
      projectId,
      opts.status ?? 'active',
      opts.limit ?? 20,
      opts.now ?? new Date(),
      cfg.recencyDecayHours,
    ],
  );
  return rows.map((r) => ({
    id: r.id,
    status: r.status,
    score: Number(r.score),
    articleCount: r.article_count,
    dupCount: r.dup_count,
    outletCount: r.outlets.length,
    outlets: r.outlets,
    places: r.places,
    orgs: r.orgs,
    firstSeen: r.first_seen,
    lastSeen: r.last_seen,
    summary: r.summary,
    headline: r.headline,
    headlineUrl: r.headline_url,
  }));
}
