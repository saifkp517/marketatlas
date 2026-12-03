/**
 * The project Overview: everything the tab shows, computed from the project's own data.
 *
 *   articles (+ their labels)  daily headline bars, incident share, stories alive, shapes
 *   stories                    which story a headline is in (merged stories followed to the root)
 *   story_rank_day             the daily top 10 and the story labels, when the days were saved;
 *                              a day that was not saved is ranked from the articles instead
 *                              (stories/ranked.ts), so every project gets the same charts
 *   burst_alert                alerts per day
 *
 * "Now" is the project's own clock, not the wall clock: the end of its newest ingested file
 * (never later than the real now). A replay of past news therefore shows its last day as it was.
 */
import type { Pool } from 'pg';
import type { SnapshotLabels } from '../../db/schema';
import { storyHeads } from '../stories/heads';
import {
  dayEnd,
  dayOf,
  daysBetween,
  loadStoryItems,
  rankAt,
  type StoryItems,
} from '../stories/ranked';
import { STORY_ROOTS } from '../stories/roots';
import { outletKey } from '../stories/sampler';
import {
  INCIDENT_CONFIDENCE,
  MIN_SHAPE_HEADLINES,
  TOP_N,
  churn,
  lifecycle,
  median,
  type LifecycleBehaviour,
} from './shapes';

type Q = Pick<Pool, 'query'>;

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
/** "Alive" = a headline in this many hours before the project's now. */
export const ALIVE_HOURS = 72;
/** "New" = the story's first headline is this recent. */
export const NEW_HOURS = 24;
export const ALIVE_ROWS = 8;
const STEP_MS = 900_000;

export type AgePill =
  | { kind: 'new' }
  | { kind: 'surging' }
  | { kind: 'day'; day: number; fading: boolean };

export interface AliveStory {
  id: string;
  title: string | null;
  headlines: number;
  outlets: number;
  /** Headlines in each of the last three 24-hour blocks, oldest first. */
  spark: [number, number, number];
  age: AgePill;
  /** The newest headline that fed the story. */
  latest: { title: string | null; ts: string };
}

export interface WaveDay {
  day: string;
  /** Headlines by what the classifier said (copies take their original's label). */
  incident: number;
  commentary: number;
  /** No label yet (the project has no domain, or labeling has not reached them). */
  unlabeled: number;
  alerts: number;
  /** Share of the day's top 10 that was not in the previous day's top 10; null if unknown. */
  newInTop: number | null;
  /** The project's data stops part-way through this day. */
  partial: boolean;
}

export interface Overview {
  /** empty: the project has no headlines yet. */
  status: 'empty' | 'ready';
  /** The project's "now" (ISO). */
  asOf: string | null;
  firstDay: string | null;
  lastDay: string | null;
  metrics: {
    /** Stories with a headline in the last 72 hours. */
    alive: number;
    /** Stories whose first headline is under 24 hours old. */
    newToday: number;
    /** Median days from first to last headline of finished stories with 10+ headlines; null if none yet. */
    medianLifespanDays: number | null;
    lifespanStories: number;
    /** Alerts fired, all time and in the last 72 hours. */
    alerts: number;
    alertsAlive: number;
  };
  alive: AliveStory[];
  lifecycle: {
    behaviours: LifecycleBehaviour[];
    /** Stories with 10+ headlines (they get a shape), and all stories. */
    shaped: number;
    stories: number;
  };
  waves: WaveDay[];
  /** Mean of newInTop over the days that have one. */
  meanNewInTop: number | null;
  /** Where the daily top lists came from. */
  ranking: 'saved' | 'rebuilt' | 'mixed' | 'none';
}

const EMPTY: Overview = {
  status: 'empty',
  asOf: null,
  firstDay: null,
  lastDay: null,
  metrics: {
    alive: 0,
    newToday: 0,
    medianLifespanDays: null,
    lifespanStories: 0,
    alerts: 0,
    alertsAlive: 0,
  },
  alive: [],
  lifecycle: { behaviours: [], shaped: 0, stories: 0 },
  waves: [],
  meanNewInTop: null,
  ranking: 'none',
};

interface Row {
  /** Root story, null while the headline is not attached yet. */
  story: string | null;
  ts: number;
  outlet: string;
  /** true incident, false commentary or low-confidence, null no label. */
  incident: boolean | null;
  labeled: boolean;
  title: string | null;
}

/** Every headline with a time, with its root story and label. */
async function loadRows(pool: Q, projectId: string): Promise<Row[]> {
  const { rows } = await pool.query<{
    story: string | null;
    ts: Date;
    source: string;
    incident: boolean | null;
    title: string | null;
  }>(
    `WITH RECURSIVE ${STORY_ROOTS}
     SELECT r.root AS story, a.ts, a.source, a.title,
            CASE WHEN l.id IS NULL THEN NULL
                 ELSE (l.label = 'incident' AND (l.source = 'human' OR l.confidence >= ${INCIDENT_CONFIDENCE})) END AS incident
       FROM article a
       LEFT JOIN story_root r ON r.id = a.story_id
       LEFT JOIN article_label_current l
         ON l.project_id = a.project_id AND l.gkg_record_id = coalesce(a.duplicate_of, a.gkg_record_id)
      WHERE a.project_id = $1 AND a.ts IS NOT NULL
      ORDER BY a.ts`,
    [projectId],
  );
  return rows.map((r) => ({
    story: r.story,
    ts: r.ts.getTime(),
    outlet: outletKey(r.source),
    incident: r.incident,
    labeled: r.incident !== null,
    title: r.title,
  }));
}

export interface ProjectSummary {
  firstDay: string | null;
  lastDay: string | null;
  headlines: number;
  /** Stories (after merges) that have a headline. */
  stories: number;
  /** Distinct outlets (stories/sampler.ts outletKey). */
  outlets: number;
}

/** What the page header says of a project: its dates, stories and outlets. Cheap: no ranking. */
export async function projectSummary(
  pool: Q,
  projectId: string,
): Promise<ProjectSummary> {
  const { rows } = await pool.query<{
    first: Date | null;
    last: Date | null;
    headlines: string;
    stories: string;
  }>(
    `WITH RECURSIVE ${STORY_ROOTS}
     SELECT min(a.ts) AS first, max(a.ts) AS last, count(*) AS headlines, count(DISTINCT r.root) AS stories
       FROM article a LEFT JOIN story_root r ON r.id = a.story_id
      WHERE a.project_id = $1 AND a.ts IS NOT NULL`,
    [projectId],
  );
  const sources = await pool.query<{ source: string }>(
    `SELECT DISTINCT source FROM article WHERE project_id = $1 AND ts IS NOT NULL`,
    [projectId],
  );
  const r = rows[0];
  return {
    firstDay: r.first ? dayOf(r.first.getTime()) : null,
    lastDay: r.last ? dayOf(r.last.getTime()) : null,
    headlines: Number(r.headlines),
    stories: Number(r.stories),
    outlets: new Set(sources.rows.map((x) => outletKey(x.source))).size,
  };
}

/** Story id as saved on a day -> the story it is now. */
async function rootMap(
  pool: Q,
  projectId: string,
): Promise<Map<string, string>> {
  const { rows } = await pool.query<{ id: string; root: string }>(
    `WITH RECURSIVE ${STORY_ROOTS} SELECT id, root FROM story_root`,
    [projectId],
  );
  return new Map(rows.map((r) => [r.id, r.root]));
}

/** The project's now: the end of its newest finished file, at most the real now. */
export async function projectNow(
  pool: Q,
  projectId: string,
  lastTs: number,
  now: Date,
): Promise<number> {
  const { rows } = await pool.query<{ t: Date | null }>(
    `SELECT max(file_time) AS t FROM ingest_log WHERE project_id = $1 AND status IN ('ok', 'missing')`,
    [projectId],
  );
  const fileEnd = rows[0]?.t ? rows[0].t.getTime() + STEP_MS : 0;
  return Math.min(now.getTime(), Math.max(fileEnd, lastTs));
}

interface Standing {
  rank: number;
  labels: SnapshotLabels;
}

interface Ranking {
  /** Top-N story roots per day. */
  tops: Map<string, Set<string>>;
  /** Rank and labels of every ranked story on the last day. */
  last: Map<string, Standing>;
  source: Overview['ranking'];
}

/** The daily top lists and the last day's labels: saved days first, the rest ranked from the articles. */
async function rankings(
  pool: Q,
  projectId: string,
  days: string[],
): Promise<Ranking> {
  const lastDay = days[days.length - 1];
  const roots = await rootMap(pool, projectId);
  const rootOf = (id: string) => roots.get(id) ?? id;
  const { rows } = await pool.query<{
    day: string;
    story_id: string;
    rank: number;
    labels: SnapshotLabels;
  }>(
    `SELECT to_char(day, 'YYYY-MM-DD') AS day, story_id, rank, labels
       FROM story_rank_day
      WHERE project_id = $1 AND scope = 'all' AND (rank <= $2 OR day = $3::date)
      ORDER BY day, rank`,
    [projectId, TOP_N, lastDay],
  );
  const tops = new Map<string, Set<string>>();
  const last = new Map<string, Standing>();
  const saved = new Set<string>();
  for (const r of rows) {
    saved.add(r.day);
    if (r.rank <= TOP_N) {
      const set = tops.get(r.day) ?? new Set<string>();
      set.add(rootOf(r.story_id));
      tops.set(r.day, set);
    }
    if (r.day === lastDay)
      last.set(rootOf(r.story_id), { rank: r.rank, labels: r.labels });
  }

  const missing = days.filter((d) => !saved.has(d));
  if (missing.length) {
    const stories: StoryItems[] = await loadStoryItems(
      pool,
      projectId,
      dayEnd(lastDay),
    );
    for (const d of missing) {
      const ranked = rankAt(stories, dayEnd(d));
      if (ranked.length)
        tops.set(d, new Set(ranked.slice(0, TOP_N).map((s) => s.id)));
      if (d === lastDay)
        for (const s of ranked)
          last.set(s.id, { rank: s.rank, labels: s.labels });
    }
  }
  return {
    tops,
    last,
    source: !missing.length
      ? 'saved'
      : missing.length === days.length
        ? 'rebuilt'
        : 'mixed',
  };
}

export async function projectOverview(
  pool: Q,
  projectId: string,
  nowReal: Date = new Date(),
): Promise<Overview> {
  const rows = await loadRows(pool, projectId);
  if (!rows.length) return EMPTY;

  const asOfMs = await projectNow(
    pool,
    projectId,
    rows[rows.length - 1].ts,
    nowReal,
  );
  const days = daysBetween(dayOf(rows[0].ts), dayOf(asOfMs));
  const dayIdx = new Map(days.map((d, i) => [d, i]));

  // Headlines per day, split by label.
  const waves: WaveDay[] = days.map((day) => ({
    day,
    incident: 0,
    commentary: 0,
    unlabeled: 0,
    alerts: 0,
    newInTop: null,
    partial: asOfMs < dayEnd(day),
  }));
  for (const r of rows) {
    const w = waves[dayIdx.get(dayOf(r.ts))!];
    if (r.incident === true) w.incident++;
    else if (r.labeled) w.commentary++;
    else w.unlabeled++;
  }

  const alertRows = await pool.query<{ day: string; n: string }>(
    `SELECT to_char(slice_ts AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day, count(*) AS n
       FROM burst_alert WHERE project_id = $1 GROUP BY 1`,
    [projectId],
  );
  for (const a of alertRows.rows) {
    const i = dayIdx.get(a.day);
    if (i !== undefined) waves[i].alerts = Number(a.n);
  }
  const recentAlerts = await pool.query<{ n: string }>(
    `SELECT count(*) AS n FROM burst_alert
      WHERE project_id = $1 AND slice_ts > $2::timestamptz - make_interval(hours => ${ALIVE_HOURS})`,
    [projectId, new Date(asOfMs)],
  );

  // Stories: the headline times of each root story.
  const byStory = new Map<string, Row[]>();
  for (const r of rows) {
    if (!r.story) continue;
    const list = byStory.get(r.story);
    if (list) list.push(r);
    else byStory.set(r.story, [r]);
  }
  const aliveSince = asOfMs - ALIVE_HOURS * HOUR_MS;
  const newSince = asOfMs - NEW_HOURS * HOUR_MS;
  const spans = [...byStory].map(([id, list]) => ({
    id,
    list,
    first: list[0].ts,
    last: list[list.length - 1].ts,
  }));
  const alive = spans.filter((s) => s.last > aliveSince);
  const finished = spans.filter(
    (s) => s.last <= aliveSince && s.list.length >= MIN_SHAPE_HEADLINES,
  );
  const lifespan = median(finished.map((s) => (s.last - s.first) / DAY_MS));

  const shapes = lifecycle(spans.map((s) => s.list.map((r) => r.ts)));

  // Daily top 10 -> how much of it is new each day (only when there are stories at all).
  let ranking: Ranking = { tops: new Map(), last: new Map(), source: 'none' };
  if (spans.length) {
    ranking = await rankings(pool, projectId, days);
    const share = churn(days.map((d) => ranking.tops.get(d) ?? null));
    share.forEach((v, i) => (waves[i].newInTop = v));
  }
  const shares = waves.flatMap((w) =>
    w.newInTop === null ? [] : [w.newInTop],
  );

  // Alive now, ranked live: headlines in the last 24 hours, then the last 72, then the last
  // day's saved ranking. Incoming news moves stories up as it lands.
  const recent = (s: (typeof alive)[number], h: number) =>
    s.list.filter((r) => r.ts > asOfMs - h * HOUR_MS).length;
  const order = [...alive].sort(
    (a, b) =>
      recent(b, 24) - recent(a, 24) ||
      recent(b, 72) - recent(a, 72) ||
      (ranking.last.get(a.id)?.rank ?? Infinity) -
        (ranking.last.get(b.id)?.rank ?? Infinity) ||
      b.list.length - a.list.length,
  );
  const shown = order.slice(0, ALIVE_ROWS);
  const heads = await storyHeads(
    pool,
    projectId,
    shown.map((s) => s.id),
  );
  const lastDayStart = Date.parse(days[days.length - 1]);
  const aliveRows: AliveStory[] = shown.map((s) => {
    const block = (k: number) =>
      s.list.filter(
        (r) => r.ts > asOfMs - (k + 1) * DAY_MS && r.ts <= asOfMs - k * DAY_MS,
      ).length;
    const labels = ranking.last.get(s.id)?.labels;
    const ageDay =
      Math.floor((lastDayStart - Date.parse(dayOf(s.first))) / DAY_MS) + 1;
    return {
      id: s.id,
      title: heads.get(s.id)?.title ?? null,
      headlines: s.list.length,
      outlets: new Set(s.list.map((r) => r.outlet)).size,
      spark: [block(2), block(1), block(0)],
      latest: {
        title: s.list[s.list.length - 1].title,
        ts: new Date(s.last).toISOString(),
      },
      age:
        s.first > newSince
          ? { kind: 'new' }
          : labels?.momentum === 'SURGING'
            ? { kind: 'surging' }
            : {
                kind: 'day',
                day: ageDay,
                fading:
                  labels?.momentum === 'FADING' ||
                  labels?.momentum === 'FADING FAST',
              },
    };
  });

  return {
    status: 'ready',
    asOf: new Date(asOfMs).toISOString(),
    firstDay: days[0],
    lastDay: days[days.length - 1],
    metrics: {
      alive: alive.length,
      newToday: spans.filter((s) => s.first > newSince).length,
      medianLifespanDays:
        lifespan === null ? null : Math.round(lifespan * 10) / 10,
      lifespanStories: finished.length,
      alerts: waves.reduce((n, w) => n + w.alerts, 0),
      alertsAlive: Number(recentAlerts.rows[0]?.n ?? 0),
    },
    alive: aliveRows,
    lifecycle: { ...shapes, stories: byStory.size },
    waves,
    meanNewInTop: shares.length
      ? shares.reduce((a, b) => a + b, 0) / shares.length
      : null,
    ranking: ranking.source,
  };
}
