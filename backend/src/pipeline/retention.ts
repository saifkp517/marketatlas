/**
 * Nightly cleanup of the snapshot and GDELT event tables. Retention is measured in SLICE time
 * (taken_at / slice_ts), not when the row was written, so a backfill that wrote old rows
 * in one afternoon is trimmed by the age of the news.
 */
import type { Pool } from 'pg';

export const RETENTION_DAYS = 30;
/** Supply chains keep this many days of articles and stories. Their events
 * (supply_chain_alert) are kept forever: each carries its own sample, trace and summary. */
export const CHAIN_ARTICLE_DAYS = 60;
/** gdelt_event_pending ids are forgotten after this many hours (also done on every slice). */
export const PENDING_HOURS = 72;

export interface RetentionStats {
  snapshots: number;
  dropped: number;
  pending: number;
  events: number;
  chainArticles: number;
  chainStories: number;
}

export async function cleanupRetention(
  pool: Pick<Pool, 'query'>,
  now: Date = new Date(),
  days: number = RETENTION_DAYS,
): Promise<RetentionStats> {
  const q = (sql: string, params: unknown[]) =>
    pool.query(sql, params).then((r) => r.rowCount ?? 0);
  const snapshots = await q(
    `DELETE FROM story_snapshot WHERE taken_at < $1::timestamptz - make_interval(days => $2::int)`,
    [now, days],
  );
  const dropped = await q(
    `DELETE FROM dropped_article WHERE slice_ts < $1::timestamptz - make_interval(days => $2::int)`,
    [now, days],
  );
  const pending = await q(
    `DELETE FROM gdelt_event_pending WHERE created_at < $1::timestamptz - make_interval(hours => $2::int)`,
    [now, PENDING_HOURS],
  );
  // events nobody links to any more (their articles or project were deleted)
  const events = await q(
    `DELETE FROM gdelt_event e
      WHERE e.created_at < $1::timestamptz - make_interval(hours => $2::int)
        AND NOT EXISTS (SELECT 1 FROM article_event l WHERE l.global_event_id = e.global_event_id)
        AND NOT EXISTS (SELECT 1 FROM gdelt_event_pending p WHERE p.global_event_id = e.global_event_id)`,
    [now, PENDING_HOURS],
  );
  // Supply chains (project with no org): articles older than CHAIN_ARTICLE_DAYS by news
  // time, then stories left with no articles. Events lose their story link, not their row.
  const chainArticles = await q(
    `DELETE FROM article a USING project p
      WHERE a.project_id = p.id AND p.organization_id IS NULL
        AND a.ts < $1::timestamptz - make_interval(days => $2::int)`,
    [now, CHAIN_ARTICLE_DAYS],
  );
  const empty = `SELECT s.id FROM stories s JOIN project p ON p.id = s.project_id
                  WHERE p.organization_id IS NULL
                    AND s.created_at < $1::timestamptz - make_interval(days => $2::int)
                    AND NOT EXISTS (SELECT 1 FROM article a WHERE a.story_id = s.id)`;
  await q(
    `UPDATE stories SET merged_into = NULL WHERE merged_into IN (${empty})`,
    [now, CHAIN_ARTICLE_DAYS],
  );
  const chainStories = await q(`DELETE FROM stories WHERE id IN (${empty})`, [
    now,
    CHAIN_ARTICLE_DAYS,
  ]);
  return { snapshots, dropped, pending, events, chainArticles, chainStories };
}
