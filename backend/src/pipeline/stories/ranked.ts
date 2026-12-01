/**
 * Rank the stories of a project on any day, with the sampler's score (sampler.ts).
 *
 * Past days are rebuilt from today's clusters, not saved snapshots: every article with ts up to
 * the end of the day counts toward the story it is in now (merged stories followed to their
 * root), so a day shows what the clusters look like in hindsight, not what was shown that day.
 */
import type { Pool } from 'pg';
import { storyHeads, type StoryHead } from '../storylines/history';
import { STORY_ROOTS } from '../storylines/sql';
import {
  SAMPLER_CONFIG,
  coherence,
  median,
  outletKey,
  scoreStories,
  type ScoredStory,
  type StoryMetrics,
} from './sampler';

type Q = Pick<Pool, 'query'>;

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
export const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/** One headline of a story (a copy is a near-identical headline of its original). */
export interface Item {
  id: string;
  /** gkg_record_id of the headline this one copies, else its own id. */
  originalId: string;
  copy: boolean;
  ts: number;
  /** Outlet name (outletKey of the source). */
  outlet: string;
  source: string;
  title: string;
  url: string;
  /** True if the headline counts as an incident, false if labeled otherwise, null if unlabeled. */
  incident: boolean | null;
  /** Title embedding; only on originals. */
  emb: number[] | null;
}

export interface StoryItems {
  /** The root story. */
  id: string;
  /** Oldest first. */
  items: Item[];
}

/** First instant after the UTC day `day` (YYYY-MM-DD). */
export const dayEnd = (day: string): number => Date.parse(day) + DAY_MS;

export const dayOf = (ms: number): string =>
  new Date(ms).toISOString().slice(0, 10);

/** The day before `day`. */
export const prevDay = (day: string): string => dayOf(Date.parse(day) - DAY_MS);

/** Days from `from` to `to`, both included. */
export function daysBetween(from: string, to: string): string[] {
  const out: string[] = [];
  for (let t = Date.parse(from); t <= Date.parse(to); t += DAY_MS)
    out.push(dayOf(t));
  return out;
}

/** Days with at least one article, oldest first. */
export async function availableDays(
  pool: Q,
  projectId: string,
): Promise<string[]> {
  const { rows } = await pool.query<{ day: string }>(
    `SELECT DISTINCT to_char(ts AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day
       FROM article WHERE project_id = $1 AND ts IS NOT NULL AND story_id IS NOT NULL ORDER BY 1`,
    [projectId],
  );
  return rows.map((r) => r.day);
}

interface ItemRow {
  id: string;
  duplicate_of: string | null;
  ts: Date;
  source: string;
  title: string;
  url: string;
  incident: boolean | null;
  emb: string | null;
}

const toItem = (r: ItemRow): Item => ({
  id: r.id,
  originalId: r.duplicate_of ?? r.id,
  copy: r.duplicate_of != null,
  ts: r.ts.getTime(),
  outlet: outletKey(r.source),
  source: r.source,
  title: r.title,
  url: r.url,
  incident: r.incident,
  emb: r.emb ? (JSON.parse(r.emb) as number[]) : null,
});

/**
 * Every headline of every story of the project up to `until`, grouped by root story. The label
 * of a copy is its original's: coalesce(duplicate_of, gkg_record_id).
 */
export async function loadStoryItems(
  pool: Q,
  projectId: string,
  until: number,
): Promise<StoryItems[]> {
  const { rows } = await pool.query<ItemRow & { story: string }>(
    `WITH RECURSIVE ${STORY_ROOTS}
     SELECT r.root AS story, a.gkg_record_id AS id, a.duplicate_of, a.ts, a.source, a.title, a.url,
            CASE WHEN l.id IS NULL THEN NULL
                 ELSE (l.label = 'incident' AND (l.source = 'human' OR l.confidence >= 0.7)) END AS incident,
            CASE WHEN a.duplicate_of IS NULL THEN a.embedding::text END AS emb
       FROM article a
       JOIN story_root r ON r.id = a.story_id
       LEFT JOIN article_label_current l
         ON l.project_id = a.project_id AND l.gkg_record_id = coalesce(a.duplicate_of, a.gkg_record_id)
      WHERE a.project_id = $1 AND a.ts IS NOT NULL AND a.ts < $2::timestamptz
      ORDER BY a.ts, a.gkg_record_id`,
    [projectId, new Date(until).toISOString()],
  );
  const by = new Map<string, Item[]>();
  for (const r of rows) {
    const item = toItem(r);
    const list = by.get(r.story);
    if (list) list.push(item);
    else by.set(r.story, [item]);
  }
  return [...by].map(([id, items]) => ({ id, items }));
}

export interface DayMetrics extends StoryMetrics {
  /** Any headline of the story counts as an incident. */
  incident: boolean;
}

/**
 * The story as of `end` (ms, exclusive): counts, velocity halves, coherence and age. Null if
 * none of its headlines is out yet.
 */
export function metricsAt(
  story: StoryItems,
  end: number,
  cfg = SAMPLER_CONFIG,
): DayMetrics | null {
  const items = story.items.filter((i) => i.ts < end);
  if (!items.length) return null;
  const mid = end - (cfg.windowDays * DAY_MS) / 2;
  const start = end - cfg.windowDays * DAY_MS;
  const copies = new Map<string, number>();
  for (const i of items)
    if (i.copy) copies.set(i.originalId, (copies.get(i.originalId) ?? 0) + 1);
  const originals = items.filter((i) => i.emb);
  return {
    id: story.id,
    outlets: new Set(items.map((i) => i.outlet)).size,
    headlines: items.length,
    recent: items.filter((i) => i.ts >= mid).length,
    previous: items.filter((i) => i.ts >= start && i.ts < mid).length,
    coherence: coherence(
      originals.map((i) => i.emb!),
      originals.map((i) => 1 + (copies.get(i.id) ?? 0)),
    ),
    medianAgeHours: median(items.map((i) => (end - i.ts) / HOUR_MS)),
    incident: items.some((i) => i.incident === true),
  };
}

/** Rank on the day ending at `end`; incidentsOnly drops the other stories before scoring. */
export function rankAt(
  stories: StoryItems[],
  end: number,
  incidentsOnly = false,
): (DayMetrics & ScoredStory)[] {
  const metrics = stories
    .map((s) => metricsAt(s, end))
    .filter((m): m is DayMetrics => m !== null)
    .filter((m) => !incidentsOnly || m.incident);
  return scoreStories(metrics);
}

export interface DailyCount {
  day: string;
  headlines: number;
  outlets: number;
}

/** Headlines and distinct outlets per day over `days`; days without any are 0. */
export function dailyCounts(items: Item[], days: string[]): DailyCount[] {
  const by = new Map<string, Item[]>();
  for (const i of items) {
    const d = dayOf(i.ts);
    const list = by.get(d);
    if (list) list.push(i);
    else by.set(d, [i]);
  }
  return days.map((day) => {
    const list = by.get(day) ?? [];
    return {
      day,
      headlines: list.length,
      outlets: new Set(list.map((i) => i.outlet)).size,
    };
  });
}

export interface RankedStory extends Omit<DayMetrics & ScoredStory, 'id'> {
  id: string;
  /** Rank on the day before; null if the story had no headline yet (NEW). */
  previousRank: number | null;
  firstSeen: string;
  headline: Pick<StoryHead, 'title' | 'url' | 'source'> | null;
  daily: DailyCount[];
}

export interface RankedResponse {
  asOf: string;
  incidentsOnly: boolean;
  /** Days that have headlines, oldest first. */
  days: string[];
  /** Stories ranked that day, before limit. */
  total: number;
  /** Read from story_rank_day, or rebuilt from the articles when the day was not saved. */
  source: 'snapshot' | 'rebuilt';
  stories: RankedStory[];
}

/** Headlines by id (no embeddings), oldest first, with the labels of their originals. */
export async function loadItemsByIds(
  pool: Q,
  projectId: string,
  ids: string[],
): Promise<Item[]> {
  if (!ids.length) return [];
  const { rows } = await pool.query<ItemRow>(
    `SELECT a.gkg_record_id AS id, a.duplicate_of, a.ts, a.source, a.title, a.url,
            CASE WHEN l.id IS NULL THEN NULL
                 ELSE (l.label = 'incident' AND (l.source = 'human' OR l.confidence >= 0.7)) END AS incident,
            NULL::text AS emb
       FROM article a
       LEFT JOIN article_label_current l
         ON l.project_id = a.project_id AND l.gkg_record_id = coalesce(a.duplicate_of, a.gkg_record_id)
      WHERE a.project_id = $1 AND a.gkg_record_id = ANY($2::text[]) AND a.ts IS NOT NULL
      ORDER BY a.ts, a.gkg_record_id`,
    [projectId, ids],
  );
  return rows.map(toItem);
}

interface SnapshotRow {
  story_id: string;
  rank: number;
  ranked: number;
  score: number;
  terms: ScoredStory['terms'];
  labels: ScoredStory['labels'];
  headlines: number;
  outlets: number;
  recent: number;
  previous: number;
  coherence: number;
  median_age_hours: number;
  velocity: number;
  incident: boolean;
  article_ids: string[];
}

/**
 * The saved ranking of `day` (story_rank_day), best first, or null if that day was not saved.
 * The day before is needed too, for previousRank, unless `day` is the first day of the project.
 */
async function savedRanking(
  pool: Q,
  projectId: string,
  day: string,
  scope: 'all' | 'incidents',
  limit: number,
  hasPrevious: boolean,
): Promise<{ rows: SnapshotRow[]; before: Map<string, number> } | null> {
  const { rows } = await pool.query<SnapshotRow>(
    `SELECT story_id, rank, ranked, score, terms, labels, headlines, outlets, recent, previous,
            coherence, median_age_hours, velocity, incident, article_ids
       FROM story_rank_day WHERE project_id = $1 AND day = $2::date AND scope = $3
      ORDER BY rank LIMIT $4`,
    [projectId, day, scope, limit],
  );
  if (!rows.length) return null;
  const prev = await pool.query<{ story_id: string; rank: number }>(
    `SELECT story_id, rank FROM story_rank_day
      WHERE project_id = $1 AND day = $2::date - 1 AND scope = $3`,
    [projectId, day, scope],
  );
  if (hasPrevious && !prev.rows.length) return null;
  return {
    rows,
    before: new Map(prev.rows.map((r) => [r.story_id, r.rank])),
  };
}

/**
 * The ranked stories on `asOf` (default: the latest day with headlines), with each story's rank
 * the day before. Reads the days saved in story_rank_day; a day that was not saved is rebuilt
 * from the articles with the same calculation.
 */
export async function rankedStories(
  pool: Q,
  projectId: string,
  opts: { asOf?: string; limit?: number; incidentsOnly?: boolean } = {},
): Promise<RankedResponse> {
  const days = await availableDays(pool, projectId);
  const asOf = opts.asOf ?? days[days.length - 1];
  const incidentsOnly = opts.incidentsOnly ?? false;
  const limit = opts.limit ?? 50;
  if (!asOf)
    return {
      asOf: '',
      incidentsOnly,
      days,
      total: 0,
      source: 'rebuilt',
      stories: [],
    };
  const upTo = days.filter((d) => d <= asOf);
  const span = upTo.length ? daysBetween(upTo[0], asOf) : [];

  const saved = await savedRanking(
    pool,
    projectId,
    asOf,
    incidentsOnly ? 'incidents' : 'all',
    limit,
    upTo.length > 1,
  );
  if (saved) {
    const items = await loadItemsByIds(
      pool,
      projectId,
      saved.rows.flatMap((r) => r.article_ids),
    );
    const byId = new Map(items.map((i) => [i.id, i]));
    const heads = await storyHeads(
      pool,
      projectId,
      saved.rows.map((r) => r.story_id),
    );
    return {
      asOf,
      incidentsOnly,
      days,
      total: saved.rows[0].ranked,
      source: 'snapshot',
      stories: saved.rows.map((r) => {
        const mine = r.article_ids.flatMap((id) => byId.get(id) ?? []);
        const h = heads.get(r.story_id);
        return {
          id: r.story_id,
          rank: r.rank,
          score: r.score,
          terms: r.terms,
          labels: r.labels,
          headlines: r.headlines,
          outlets: r.outlets,
          recent: r.recent,
          previous: r.previous,
          coherence: r.coherence,
          medianAgeHours: r.median_age_hours,
          velocity: r.velocity,
          incident: r.incident,
          previousRank: saved.before.get(r.story_id) ?? null,
          firstSeen: new Date(mine[0]?.ts ?? 0).toISOString(),
          headline: h ? { title: h.title, url: h.url, source: h.source } : null,
          daily: dailyCounts(mine, span),
        };
      }),
    };
  }

  // Not saved: rebuild from the articles. Past days come from today's clusters.
  const end = dayEnd(asOf);
  const stories = await loadStoryItems(pool, projectId, end);
  const today = rankAt(stories, end, incidentsOnly);
  const before = new Map(
    rankAt(stories, end - DAY_MS, incidentsOnly).map((s) => [s.id, s.rank]),
  );
  const top = today.slice(0, limit);
  const heads = await storyHeads(
    pool,
    projectId,
    top.map((s) => s.id),
  );
  const items = new Map(stories.map((s) => [s.id, s.items]));
  return {
    asOf,
    incidentsOnly,
    days,
    total: today.length,
    source: 'rebuilt',
    stories: top.map((s) => {
      const h = heads.get(s.id);
      const mine = items.get(s.id)!;
      return {
        ...s,
        previousRank: before.get(s.id) ?? null,
        firstSeen: new Date(mine[0].ts).toISOString(),
        headline: h ? { title: h.title, url: h.url, source: h.source } : null,
        daily: dailyCounts(mine, span),
      };
    }),
  };
}
