/**
 * Topic lifecycle: how the biggest topics of the window rose and fell, bucket by bucket.
 * A topic is a story cluster (headlines grouped by embedding, merged stories followed to their
 * root) or a GDELT theme code. Counts are measured; the lifecycle tag is a rule over the counts.
 */
import { backfillNote, readiness } from './readiness';
import type { Pool } from 'pg';
import { storyHeads } from '../stories/heads';
import { STORY_ROOTS } from '../stories/roots';
import { humanizeTheme } from './reference';
import {
  bucketIdx,
  bucketStarts,
  insufficient,
  lastBucketFraction,
  meta,
  type Insufficient,
  type Meta,
  type Window,
} from './window';

type Q = Pick<Pool, 'query'>;

export const TOPIC = {
  top: 6,
  minHeadlines: 5,
  /** A theme on more than this share of headlines tells nothing apart. */
  ubiquitousShare: 0.5,
  accelerate: 1.5,
  fade: 0.5,
  emergeWithin: 1 / 3,
};

export type Tag = 'emerging' | 'accelerating' | 'steady' | 'fading' | 'ended';

/**
 * Lifecycle tag from a topic's per-bucket counts.
 *  emerging      first headline ever is in the last third of the window
 *  accelerating  the latest quarter of the window is 1.5x the quarter before, by 1+ headline per bucket
 *  fading        peaked at least a quarter ago and now at most half the peak
 *  ended         headlines before, none in the latest quarter
 * `fraction` is how much of the last bucket has elapsed; a bucket less than half done is left out.
 */
export function tagTopic(
  counts: number[],
  firstEver: number | null,
  from: number,
  to: number,
  fraction: number,
): { tag: Tag; ratio: number | null } {
  const s = counts.slice();
  if (fraction < 0.5) s.pop();
  else if (fraction < 1) s[s.length - 1] = s[s.length - 1] / fraction;
  const B = s.length;
  const r = Math.max(1, Math.floor(B / 4));
  const mean = (a: number[]) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);
  const recent = mean(s.slice(B - r));
  const prior = mean(s.slice(Math.max(0, B - 2 * r), B - r));
  const ratio = prior > 0 ? recent / prior : null;
  const peak = Math.max(...s);
  const peakIdx = s.indexOf(peak);

  if (firstEver !== null && firstEver >= from + (to - from) * (1 - TOPIC.emergeWithin) && recent > 0)
    return { tag: 'emerging', ratio };
  if (recent === 0 && s.some((x) => x > 0)) return { tag: 'ended', ratio };
  if (B >= 4 && peakIdx <= B - 1 - r && recent <= TOPIC.fade * peak) return { tag: 'fading', ratio };
  if (B >= 4 && recent >= TOPIC.accelerate * prior && recent - prior >= 1) return { tag: 'accelerating', ratio };
  return { tag: 'steady', ratio };
}

export interface Topic {
  id: string;
  name: string;
  total: number;
  counts: number[];
  firstSeen: string | null;
  tag: Tag;
  /** Latest quarter of the window vs the quarter before; null when the earlier one is empty. */
  ratio: number | null;
}

export interface TopicsResult {
  status: 'ready';
  meta: Meta;
  kind: 'cluster' | 'theme';
  timeline: string[];
  topics: Topic[];
  /** Headlines of the window not in a listed topic, per bucket. */
  other: number[];
  totals: number[];
  headlines: number;
}

export async function topics(
  pool: Q,
  projectId: string,
  w: Window,
  kind: 'cluster' | 'theme',
): Promise<TopicsResult | Insufficient> {
  const sec = w.bucketMs / 1000;
  const idx = bucketIdx('a.ts', '$2', '$4');
  const base = [projectId, w.from, w.to, sec];
  const tot = await pool.query<{ b: number; n: number }>(
    `SELECT ${idx} AS b, count(*)::int AS n FROM article a
      WHERE a.project_id = $1 AND a.ts >= $2 AND a.ts < $3 GROUP BY 1`,
    base,
  );
  const totals = Array(w.buckets).fill(0);
  for (const r of tot.rows) if (r.b >= 0 && r.b < w.buckets) totals[r.b] = r.n;
  const headlines = totals.reduce((a, b) => a + b, 0);
  if (!headlines) return insufficient('headlines in this time range');

  let picked: { id: string; name: string; first: Date | null; counts: number[] }[] = [];
  if (kind === 'cluster') {
    const { rows } = await pool.query<{ root: string; b: number; n: number }>(
      `WITH RECURSIVE ${STORY_ROOTS},
       x AS (
         SELECT r.root, ${idx} AS b, count(*)::int AS n
           FROM article a JOIN story_root r ON r.id = a.story_id
          WHERE a.project_id = $1 AND a.ts >= $2 AND a.ts < $3 GROUP BY 1, 2),
       top AS (SELECT root FROM x GROUP BY root HAVING sum(n) >= ${TOPIC.minHeadlines}
                ORDER BY sum(n) DESC, root LIMIT ${TOPIC.top})
       SELECT x.root, x.b, x.n FROM x JOIN top USING (root)`,
      base,
    );
    const ids = [...new Set(rows.map((r) => r.root))];
    if (ids.length) {
      const heads = await storyHeads(pool, projectId, ids);
      const firsts = await pool.query<{ root: string; first: Date }>(
        `WITH RECURSIVE ${STORY_ROOTS}
         SELECT r.root, min(a.ts) AS first FROM article a JOIN story_root r ON r.id = a.story_id
          WHERE a.project_id = $1 AND r.root = ANY($2::uuid[]) GROUP BY 1`,
        [projectId, ids],
      );
      const fm = new Map(firsts.rows.map((r) => [r.root, r.first]));
      picked = ids.map((id) => {
        const counts = Array(w.buckets).fill(0);
        for (const r of rows) if (r.root === id && r.b >= 0 && r.b < w.buckets) counts[r.b] = r.n;
        return { id, name: heads.get(id)?.title ?? 'Untitled story', first: fm.get(id) ?? null, counts };
      });
    }
  } else {
    const { rows } = await pool.query<{ t: string; b: number; n: number }>(
      `WITH x AS (
         SELECT th AS t, ${idx} AS b, count(*)::int AS n
           FROM article a, unnest(a.themes) th
          WHERE a.project_id = $1 AND a.ts >= $2 AND a.ts < $3 GROUP BY 1, 2),
       top AS (SELECT t FROM x GROUP BY t
                HAVING sum(n) >= ${TOPIC.minHeadlines} AND sum(n) <= ${TOPIC.ubiquitousShare} * ${headlines}
                ORDER BY sum(n) DESC, t LIMIT ${TOPIC.top})
       SELECT x.t, x.b, x.n FROM x JOIN top USING (t)`,
      base,
    );
    const ids = [...new Set(rows.map((r) => r.t))];
    if (ids.length) {
      const firsts = await pool.query<{ t: string; first: Date }>(
        `SELECT th AS t, min(a.ts) AS first FROM article a, unnest(a.themes) th
          WHERE a.project_id = $1 AND th = ANY($2::text[]) GROUP BY 1`,
        [projectId, ids],
      );
      const fm = new Map(firsts.rows.map((r) => [r.t, r.first]));
      picked = ids.map((id) => {
        const counts = Array(w.buckets).fill(0);
        for (const r of rows) if (r.t === id && r.b >= 0 && r.b < w.buckets) counts[r.b] = r.n;
        return { id, name: humanizeTheme(id), first: fm.get(id) ?? null, counts };
      });
    }
  }
  const ready = kind === 'cluster' && !picked.length ? await readiness(projectId) : null;
  if (!picked.length)
    return insufficient(
      kind === 'cluster'
        ? ready && !ready.backfillDone
          ? `story clusters: stories are built after the backfill finishes${backfillNote(ready)}`
          : `a story cluster with ${TOPIC.minHeadlines}+ headlines in this range`
        : `a theme (on under ${TOPIC.ubiquitousShare * 100}% of headlines) with ${TOPIC.minHeadlines}+ headlines in this range`,
    );

  const fraction = lastBucketFraction(w);
  const list: Topic[] = picked
    .map((p) => {
      const { tag, ratio } = tagTopic(
        p.counts,
        p.first ? p.first.getTime() : null,
        w.from.getTime(),
        w.to.getTime(),
        fraction,
      );
      return {
        id: p.id,
        name: p.name,
        total: p.counts.reduce((a, b) => a + b, 0),
        counts: p.counts,
        firstSeen: p.first ? p.first.toISOString() : null,
        tag,
        ratio: ratio === null ? null : Math.round(ratio * 100) / 100,
      };
    })
    .sort((a, b) => b.total - a.total);
  const other = totals.map((t, i) => Math.max(0, t - list.reduce((s, x) => s + x.counts[i], 0)));
  return {
    status: 'ready',
    meta: meta(w),
    kind,
    timeline: bucketStarts(w),
    topics: list,
    other,
    totals,
    headlines,
  };
}
