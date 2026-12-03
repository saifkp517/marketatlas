/** The KPI strip: a handful of headline numbers for the window, each with its previous-window change. */
import type { Pool } from 'pg';
import { anomalies } from './anomaly';
import { newIncidentsPerBucket } from './events';
import { meta, type Meta, type Window } from './window';

type Q = Pick<Pool, 'query'>;

export interface Kpi {
  value: number | null;
  /** Previous window of the same length; null when it has no data. */
  previous: number | null;
}
export interface SummaryResult {
  status: 'ready';
  meta: Meta;
  headlines: Kpi;
  uniqueHeadlines: Kpi;
  copyShare: Kpi;
  publishers: Kpi;
  newIncidents: Kpi;
  /** Hours flagged as spikes, and the episodes they form. */
  spikeHours: number | null;
  episodes: number | null;
  /** Share of headlines with a classifier label. */
  labeledShare: number | null;
}

export async function summary(
  pool: Q,
  projectId: string,
  w: Window,
): Promise<SummaryResult> {
  const pFrom = w.prev?.from ?? w.from;
  const { rows } = await pool.query<{
    win: 'c' | 'p';
    n: number;
    uniq: number;
    pubs: number;
    labeled: number;
  }>(
    `SELECT CASE WHEN a.ts >= $2 THEN 'c' ELSE 'p' END AS win,
            count(*)::int AS n,
            count(*) FILTER (WHERE a.duplicate_of IS NULL)::int AS uniq,
            count(DISTINCT a.source)::int AS pubs,
            count(l.id)::int AS labeled
       FROM article a
       LEFT JOIN article_label_current l
         ON l.project_id = a.project_id AND l.gkg_record_id = coalesce(a.duplicate_of, a.gkg_record_id)
      WHERE a.project_id = $1 AND a.ts >= $4 AND a.ts < $3 GROUP BY 1`,
    [projectId, w.from, w.to, pFrom],
  );
  const c = rows.find((r) => r.win === 'c');
  const p = w.prev && w.prev.covered >= 0.5 ? rows.find((r) => r.win === 'p') : undefined;
  const share = (r?: { n: number; uniq: number }) =>
    r && r.n ? 1 - r.uniq / r.n : null;
  const sec = w.bucketMs / 1000;
  const total = (a: number[]) => a.reduce((x, y) => x + y, 0);
  const cur = total(
    await newIncidentsPerBucket(pool, projectId, w.from, w.to, sec, w.buckets),
  );
  const prev =
    p && w.prev
      ? total(
          await newIncidentsPerBucket(pool, projectId, w.prev.from, w.prev.to, sec, w.buckets),
        )
      : null;
  const anom = await anomalies(pool, projectId, w);
  const ready = anom.status === 'ready' ? anom : null;
  return {
    status: 'ready',
    meta: meta(w),
    headlines: { value: c?.n ?? 0, previous: p?.n ?? null },
    uniqueHeadlines: { value: c?.uniq ?? 0, previous: p?.uniq ?? null },
    copyShare: { value: share(c), previous: share(p) },
    publishers: { value: c?.pubs ?? 0, previous: p?.pubs ?? null },
    newIncidents: { value: cur, previous: prev },
    spikeHours: ready ? ready.totals.spikeHours : null,
    episodes: ready ? ready.episodes.length : null,
    labeledShare: c && c.n ? c.labeled / c.n : null,
  };
}

/** Correlation of news activity with market moves needs a market price series. None exists. */
export function market() {
  return {
    status: 'unavailable' as const,
    missing: 'market price data',
    detail:
      'This workspace stores no market prices (no price or quote tables, and no price feed in the ingest pipeline). A correlation needs a daily or intraday price series for an instrument, aligned with the news counts. Add that source and this chart can compute r, n, the window and the lags from it.',
  };
}
