/**
 * Save the ranking of one UTC day (table story_rank_day), from the project as it stands NOW.
 * Call it at the end of the day (the replay does, with its clock at the day's last instant):
 * then the clusters, merges and labels in the database are the ones that day had, and what is
 * saved is what the ranking looked like, not a later rebuild. Run for a past day on a database
 * that has moved on, it saves today's clusters cut at that day (ranked.ts says the same).
 *
 * Two scopes per day: 'all' ranks every story with a headline by the end of the day, 'incidents'
 * ranks only the incident stories (filtered before scoring, so its terms and ranks differ).
 * Insert only: a day that is already saved is left as it is.
 */
import type { Pool } from 'pg';
import { STORY_ROOTS } from '../storylines/sql';
import { dayEnd, loadStoryItems, rankAt, type StoryItems } from './ranked';

type Q = Pick<Pool, 'query'>;

export type Scope = 'all' | 'incidents';

/** Stories folded into each root (directly or through other merges) as the database has them. */
async function mergedByRoot(
  pool: Q,
  projectId: string,
): Promise<Map<string, string[]>> {
  const { rows } = await pool.query<{ id: string; root: string }>(
    `WITH RECURSIVE ${STORY_ROOTS} SELECT id, root FROM story_root WHERE id <> root ORDER BY id`,
    [projectId],
  );
  const out = new Map<string, string[]>();
  for (const r of rows) out.set(r.root, [...(out.get(r.root) ?? []), r.id]);
  return out;
}

/** Rank `day` and save both scopes. Returns the rows written (0 if the day was already saved). */
export async function writeRankDay(
  pool: Q,
  projectId: string,
  day: string,
): Promise<number> {
  const end = dayEnd(day);
  const stories = await loadStoryItems(pool, projectId, end);
  const items = new Map<string, StoryItems['items']>(
    stories.map((s) => [s.id, s.items]),
  );
  const merged = await mergedByRoot(pool, projectId);
  let written = 0;
  for (const scope of ['all', 'incidents'] as const) {
    const ranked = rankAt(stories, end, scope === 'incidents');
    if (!ranked.length) continue;
    const rows = ranked.map((s) => ({
      story_id: s.id,
      merged_ids: merged.get(s.id) ?? [],
      article_ids: items
        .get(s.id)!
        .filter((i) => i.ts < end)
        .map((i) => i.id),
      headlines: s.headlines,
      outlets: s.outlets,
      recent: s.recent,
      previous: s.previous,
      coherence: s.coherence,
      median_age_hours: s.medianAgeHours,
      velocity: s.velocity,
      incident: s.incident,
      terms: s.terms,
      score: s.score,
      rank: s.rank,
      ranked: ranked.length,
      labels: s.labels,
    }));
    const r = await pool.query(
      `INSERT INTO story_rank_day (project_id, day, scope, as_of, story_id, merged_ids, article_ids,
              headlines, outlets, recent, previous, coherence, median_age_hours, velocity, incident,
              terms, score, rank, ranked, labels)
       SELECT $1, $2::date, $3, $4::timestamptz, x.story_id, x.merged_ids, x.article_ids,
              x.headlines, x.outlets, x.recent, x.previous, x.coherence, x.median_age_hours,
              x.velocity, x.incident, x.terms, x.score, x.rank, x.ranked, x.labels
         FROM jsonb_to_recordset($5::jsonb) AS x(story_id uuid, merged_ids uuid[], article_ids text[],
              headlines int, outlets int, recent int, previous int, coherence float8,
              median_age_hours float8, velocity float8, incident boolean, terms jsonb,
              score float8, rank int, ranked int, labels jsonb)
       ON CONFLICT DO NOTHING`,
      [
        projectId,
        day,
        scope,
        new Date(end - 1).toISOString(),
        JSON.stringify(rows),
      ],
    );
    written += r.rowCount ?? 0;
  }
  return written;
}
