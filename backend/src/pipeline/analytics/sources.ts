/**
 * Source intelligence, per publisher domain.
 *
 *   active      headlines kept in the window
 *   earliest    how often the publisher had the first headline of a story cluster within THIS
 *               dataset (clusters whose first headline is in the window, 3+ publishers). It is the
 *               earliest this dataset saw, at 15-minute resolution, never the original reporter;
 *               ties share the credit equally
 *   delay       median time from the cluster's first headline to the publisher's first headline
 *   syndicated  share of the publisher's headlines that are near-copies of an earlier headline
 *               (embedding cosine above the dedup threshold)
 */
import type { Pool } from 'pg';
import { STORY_ROOTS } from '../stories/roots';
import { insufficient, meta, type Insufficient, type Meta, type Window } from './window';

type Q = Pick<Pool, 'query'>;

export const SOURCES = { top: 12, minClusters: 3, minHeadlines: 8, minClusterSources: 3 };

export interface SourceRow {
  source: string;
  headlines: number;
  copies: number;
  copyShare: number;
}
export interface TimingRow {
  source: string;
  /** Story clusters (new in the window, 3+ publishers) the publisher appears in. */
  clusters: number;
  /** Clusters where it was first (ties split). */
  firstCredit: number;
  firstShare: number;
  /** Median minutes behind the cluster's first headline. */
  medianDelayMin: number;
}
export interface SourcesResult {
  status: 'ready';
  meta: Meta;
  headlines: number;
  publishers: number;
  /** Clusters used for the earliest/delay charts. */
  clusters: number;
  active: SourceRow[];
  syndicated: SourceRow[];
  earliest: TimingRow[];
  delay: TimingRow[];
}

export async function sources(
  pool: Q,
  projectId: string,
  w: Window,
): Promise<SourcesResult | Insufficient> {
  const act = await pool.query<{ source: string; n: number; dup: number }>(
    `SELECT source, count(*)::int AS n, count(*) FILTER (WHERE duplicate_of IS NOT NULL)::int AS dup
       FROM article WHERE project_id = $1 AND ts >= $2 AND ts < $3 GROUP BY 1`,
    [projectId, w.from, w.to],
  );
  const headlines = act.rows.reduce((s, r) => s + r.n, 0);
  if (!headlines) return insufficient('headlines in this time range');
  const row = (r: { source: string; n: number; dup: number }): SourceRow => ({
    source: r.source,
    headlines: r.n,
    copies: r.dup,
    copyShare: r.dup / r.n,
  });
  const active = [...act.rows].sort((a, b) => b.n - a.n || a.source.localeCompare(b.source)).slice(0, SOURCES.top).map(row);
  const syndicated = act.rows
    .filter((r) => r.n >= SOURCES.minHeadlines)
    .map(row)
    .sort((a, b) => b.copyShare - a.copyShare || b.headlines - a.headlines)
    .slice(0, SOURCES.top);

  // Per cluster first-headline time and each publisher's first headline in it.
  const t = await pool.query<{ source: string; clusters: number; credit: number; delay: number }>(
    `WITH RECURSIVE ${STORY_ROOTS},
     h AS (
       SELECT r.root, a.source, min(a.ts) AS ts
         FROM article a JOIN story_root r ON r.id = a.story_id
        WHERE a.project_id = $1 AND a.ts < $3 GROUP BY 1, 2),
     c AS (
       SELECT root, min(ts) AS first_ts, count(*) AS k
         FROM h GROUP BY root
       HAVING min(ts) >= $2 AND count(*) >= ${SOURCES.minClusterSources}),
     f AS (
       SELECT h.root, h.source, extract(epoch FROM h.ts - c.first_ts) / 60 AS delay,
              (h.ts = c.first_ts) AS first,
              count(*) FILTER (WHERE h.ts = c.first_ts) OVER (PARTITION BY h.root) AS ties
         FROM h JOIN c USING (root))
     SELECT source, count(*)::int AS clusters,
            sum(CASE WHEN first THEN 1.0 / ties ELSE 0 END)::float8 AS credit,
            percentile_cont(0.5) WITHIN GROUP (ORDER BY delay)::float8 AS delay
       FROM f GROUP BY source`,
    [projectId, w.from, w.to],
  );
  const cl = await pool.query<{ n: number }>(
    `WITH RECURSIVE ${STORY_ROOTS},
     h AS (SELECT r.root, a.source, min(a.ts) AS ts FROM article a JOIN story_root r ON r.id = a.story_id
            WHERE a.project_id = $1 AND a.ts < $3 GROUP BY 1, 2)
     SELECT count(*)::int AS n FROM (SELECT root FROM h GROUP BY root
        HAVING min(ts) >= $2 AND count(*) >= ${SOURCES.minClusterSources}) x`,
    [projectId, w.from, w.to],
  );
  const timing = t.rows
    .filter((r) => r.clusters >= SOURCES.minClusters)
    .map<TimingRow>((r) => ({
      source: r.source,
      clusters: r.clusters,
      firstCredit: Math.round(r.credit * 100) / 100,
      firstShare: r.credit / r.clusters,
      medianDelayMin: Math.round(r.delay),
    }));
  return {
    status: 'ready',
    meta: meta(w),
    headlines,
    publishers: act.rows.length,
    clusters: cl.rows[0].n,
    active,
    syndicated,
    earliest: [...timing].sort((a, b) => b.firstCredit - a.firstCredit || b.firstShare - a.firstShare).slice(0, SOURCES.top),
    delay: [...timing].sort((a, b) => a.medianDelayMin - b.medianDelayMin || b.clusters - a.clusters).slice(0, SOURCES.top),
  };
}
