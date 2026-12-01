/**
 * One story, day by day, from its first headline to the last day of the project. Each day shows
 * what the saved ranking (story_rank_day) had for the story that day: rank, score, terms and
 * labels, with the headlines that arrived that day. A project whose days were not saved is
 * rebuilt from the articles with the same calculation (past days from today's clusters).
 */
import type { Pool } from 'pg';
import type { SnapshotLabels, SnapshotTerm } from '../../db/schema';
import { STORY_ROOTS } from '../storylines/sql';
import {
  availableDays,
  dayEnd,
  dayOf,
  daysBetween,
  loadItemsByIds,
  loadStoryItems,
  rankAt,
  type Item,
} from './ranked';

type Q = Pick<Pool, 'query'>;

type Terms = Record<
  'sources' | 'size' | 'velocity' | 'coherence',
  SnapshotTerm
>;

/** The story's standing on one day (a story_rank_day row, or what rankAt gives for it). */
export interface DaySnapshot {
  day: string;
  rank: number;
  /** Stories ranked that day. */
  ranked: number;
  score: number;
  terms: Terms;
  labels: SnapshotLabels;
  /** Headlines and outlets of the story that day, all together. */
  headlines: number;
  outlets: number;
}

export interface HistoryHeadline {
  title: string;
  url: string;
  outlet: string;
  ts: string;
  /** incident / commentary; null if the headline was never labeled. */
  label: 'incident' | 'commentary' | null;
  /** A near-identical copy of another headline of the story. */
  copy: boolean;
}

export interface MergedStory {
  id: string;
  mergedInto: string;
  mergedAt: string;
  headline: { title: string; url: string } | null;
}

export interface HistoryDay extends DaySnapshot {
  /** Headlines that arrived on the day, oldest first. */
  newHeadlines: HistoryHeadline[];
}

export interface StoryHistory {
  storyId: string;
  /** The id asked for, when it was merged into storyId. */
  requestedId: string;
  /** story_rank_day, or rebuilt from the articles for days that were not saved. */
  source: 'snapshot' | 'rebuilt';
  headline: {
    title: string | null;
    url: string | null;
    source: string | null;
  } | null;
  firstDay: string;
  lastDay: string;
  totalHeadlines: number;
  totalOutlets: number;
  merged: MergedStory[];
  /** Oldest first. */
  days: HistoryDay[];
}

const labelOf = (i: Item): HistoryHeadline['label'] =>
  i.incident === null ? null : i.incident ? 'incident' : 'commentary';

/** Put each day's snapshot next to the headlines that arrived that day. Pure. */
export function buildDays(items: Item[], snaps: DaySnapshot[]): HistoryDay[] {
  const sorted = [...items].sort(
    (a, b) => a.ts - b.ts || a.id.localeCompare(b.id),
  );
  return snaps.map((snap) => ({
    ...snap,
    newHeadlines: sorted
      .filter((it) => dayOf(it.ts) === snap.day)
      .map((it) => ({
        title: it.title,
        url: it.url,
        outlet: it.source,
        ts: new Date(it.ts).toISOString(),
        label: labelOf(it),
        copy: it.copy,
      })),
  }));
}

/** Stories merged into `rootId`, directly or through other merges, with each one's first headline. */
async function mergedInto(
  pool: Q,
  projectId: string,
  rootId: string,
): Promise<MergedStory[]> {
  const { rows } = await pool.query<{
    id: string;
    merged_into: string;
    merged_at: Date;
    title: string | null;
    url: string | null;
  }>(
    `WITH RECURSIVE ${STORY_ROOTS}
     SELECT s.id, s.merged_into, s.merged_at, h.title, h.url
       FROM story_root r
       JOIN stories s ON s.id = r.id
       LEFT JOIN LATERAL (
         SELECT a.title, a.url FROM article a
          WHERE a.project_id = $1 AND a.story_id = s.id AND a.duplicate_of IS NULL
          ORDER BY a.ts NULLS LAST, a.gkg_record_id LIMIT 1) h ON true
      WHERE r.root = $2 AND s.id <> $2 AND s.merged_at IS NOT NULL
      ORDER BY s.merged_at, s.id`,
    [projectId, rootId],
  );
  return rows.map((r) => ({
    id: r.id,
    mergedInto: r.merged_into,
    mergedAt: r.merged_at.toISOString(),
    headline: r.title && r.url ? { title: r.title, url: r.url } : null,
  }));
}

interface SavedRow {
  day: string;
  story_id: string;
  rank: number;
  ranked: number;
  score: number;
  terms: Terms;
  labels: SnapshotLabels;
  headlines: number;
  outlets: number;
  article_ids: string[];
}

/**
 * The story's saved days: the row of the story itself, else (before a merge) the best row of a
 * story that was later merged into it. Null if any day of `span` is missing.
 */
async function savedDays(
  pool: Q,
  projectId: string,
  ids: string[],
  span: string[],
): Promise<{ snaps: DaySnapshot[]; articleIds: string[] } | null> {
  const { rows } = await pool.query<SavedRow>(
    `SELECT to_char(day, 'YYYY-MM-DD') AS day, story_id, rank, ranked, score, terms, labels,
            headlines, outlets, article_ids
       FROM story_rank_day
      WHERE project_id = $1 AND scope = 'all' AND story_id = ANY($2::uuid[]) AND day = ANY($3::date[])
      ORDER BY day, (story_id = $4::uuid) DESC, rank`,
    [projectId, ids, span, ids[0]],
  );
  const first = new Map<string, SavedRow>();
  for (const r of rows) if (!first.has(r.day)) first.set(r.day, r);
  if (span.some((d) => !first.has(d))) return null;
  return {
    snaps: span.map((d) => {
      const r = first.get(d)!;
      return {
        day: d,
        rank: r.rank,
        ranked: r.ranked,
        score: r.score,
        terms: r.terms,
        labels: r.labels,
        headlines: r.headlines,
        outlets: r.outlets,
      };
    }),
    articleIds: [...new Set(rows.flatMap((r) => r.article_ids))],
  };
}

/** The history of a story, or null if the project has no such story. A merged story gives its root's. */
export async function storyHistory(
  pool: Q,
  projectId: string,
  storyId: string,
): Promise<StoryHistory | null> {
  const days = await availableDays(pool, projectId);
  if (!days.length) return null;
  const lastDay = days[days.length - 1];

  // The story asked for may have been merged since: follow it to its root.
  const { rows } = await pool.query<{ root: string }>(
    `WITH RECURSIVE ${STORY_ROOTS} SELECT root FROM story_root WHERE id = $2`,
    [projectId, storyId],
  );
  const rootId = rows[0]?.root;
  if (!rootId) return null;
  const merged = await mergedInto(pool, projectId, rootId);

  // Saved days first: the member headlines come from the saved rows.
  const ids = [rootId, ...merged.map((m) => m.id)];
  const { rows: first } = await pool.query<{ day: string }>(
    `SELECT to_char(min(day), 'YYYY-MM-DD') AS day FROM story_rank_day
      WHERE project_id = $1 AND scope = 'all' AND story_id = ANY($2::uuid[])`,
    [projectId, ids],
  );
  if (first[0]?.day) {
    const span = daysBetween(first[0].day, lastDay);
    const saved = await savedDays(pool, projectId, ids, span);
    if (saved) {
      const items = await loadItemsByIds(pool, projectId, saved.articleIds);
      const head = items.find((i) => !i.copy) ?? items[0];
      return {
        storyId: rootId,
        requestedId: storyId,
        source: 'snapshot',
        headline: head
          ? { title: head.title, url: head.url, source: head.source }
          : null,
        firstDay: span[0],
        lastDay,
        totalHeadlines: items.length,
        totalOutlets: new Set(items.map((i) => i.outlet)).size,
        merged,
        days: buildDays(items, saved.snaps),
      };
    }
  }

  // Not (fully) saved: rebuild each day from the articles.
  const stories = await loadStoryItems(pool, projectId, dayEnd(lastDay));
  const story = stories.find((s) => s.id === rootId);
  if (!story) return null;
  const firstDay = dayOf(story.items[0].ts);
  const snaps: DaySnapshot[] = daysBetween(firstDay, lastDay).map((day) => {
    const ranked = rankAt(stories, dayEnd(day));
    const me = ranked.find((s) => s.id === rootId)!;
    return {
      day,
      rank: me.rank,
      ranked: ranked.length,
      score: me.score,
      terms: me.terms,
      labels: me.labels,
      headlines: me.headlines,
      outlets: me.outlets,
    };
  });
  const head = story.items.find((i) => !i.copy) ?? story.items[0];
  return {
    storyId: rootId,
    requestedId: storyId,
    source: 'rebuilt',
    headline: { title: head.title, url: head.url, source: head.source },
    firstDay,
    lastDay,
    totalHeadlines: story.items.length,
    totalOutlets: new Set(story.items.map((i) => i.outlet)).size,
    merged,
    days: buildDays(story.items, snaps),
  };
}
