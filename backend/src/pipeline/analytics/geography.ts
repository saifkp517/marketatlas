/**
 * Geographic concentration.
 *
 * Countries (GDELT FIPS) and named places in the headline's GKG locations: where the coverage
 * points, which is not always where the event happened.
 * Hotspot = a share that rose against the previous window of the same length (two-proportion
 * z >= 2 with 5+ headlines); needs a previous window with data.
 */
import type { Pool } from 'pg';
import { proportionZ } from './stats';
import { countryName } from './reference';
import {
  bucketIdx,
  bucketStarts,
  insufficient,
  meta,
  type Insufficient,
  type Meta,
  type Window,
} from './window';

type Q = Pick<Pool, 'query'>;

export const GEO = { topCountries: 12, heatmapRows: 10, topPlaces: 12, minHotspot: 5, hotspotZ: 2, minPrev: 30, minPrevCover: 0.5 };

export interface CountryRow {
  cc: string;
  name: string;
  mentions: number;
  share: number;
}
export interface Hotspot {
  kind: 'country' | 'place';
  key: string;
  name: string;
  current: number;
  previous: number;
  share: number;
  previousShare: number;
  z: number;
  isNew: boolean;
}
export interface GeoResult {
  status: 'ready';
  meta: Meta;
  headlines: number;
  countries: CountryRow[];
  places: { name: string; mentions: number; share: number }[];
  heatmap: { timeline: string[]; rows: { cc: string; name: string; counts: number[] }[] };
  hotspots: Hotspot[] | null;
  hotspotsNote: string | null;
}

export async function geography(
  pool: Q,
  projectId: string,
  w: Window,
): Promise<GeoResult | Insufficient> {
  const from = w.from;
  const to = w.to;
  const pFrom = w.prev?.from ?? from;
  const n = await pool.query<{ cur: number; prev: number }>(
    `SELECT count(*) FILTER (WHERE ts >= $2)::int AS cur, count(*) FILTER (WHERE ts < $2)::int AS prev
       FROM article WHERE project_id = $1 AND ts >= $4 AND ts < $3`,
    [projectId, from, to, pFrom],
  );
  const nCur = n.rows[0].cur;
  const nPrev = w.prev ? n.rows[0].prev : 0;
  if (!nCur) return insufficient('headlines in this time range');

  const ment = await pool.query<{ cc: string; cur: number; prev: number }>(
    `SELECT c AS cc, count(*) FILTER (WHERE a.ts >= $2)::int AS cur, count(*) FILTER (WHERE a.ts < $2)::int AS prev
       FROM article a, unnest(a.countries) c
      WHERE a.project_id = $1 AND a.ts >= $4 AND a.ts < $3 GROUP BY 1`,
    [projectId, from, to, pFrom],
  );
  const places = await pool.query<{ p: string; cur: number; prev: number }>(
    `SELECT p, count(*) FILTER (WHERE a.ts >= $2)::int AS cur, count(*) FILTER (WHERE a.ts < $2)::int AS prev
       FROM article a, unnest(a.places) p
      WHERE a.project_id = $1 AND a.ts >= $4 AND a.ts < $3 AND p LIKE '%,%' GROUP BY 1
      HAVING count(*) FILTER (WHERE a.ts >= $2) > 0
      ORDER BY 2 DESC, 1 LIMIT 200`,
    [projectId, from, to, pFrom],
  );

  const countries: CountryRow[] = ment.rows
    .filter((r) => r.cur > 0)
    .sort((a, b) => b.cur - a.cur || a.cc.localeCompare(b.cc))
    .slice(0, GEO.topCountries)
    .map((r) => ({
      cc: r.cc,
      name: countryName(r.cc),
      mentions: r.cur,
      share: r.cur / nCur,
    }));
  // Heatmap: the top countries by mentions, per bucket.
  const topCc = countries.slice(0, GEO.heatmapRows).map((c) => c.cc);
  const heat = await pool.query<{ cc: string; b: number; n: number }>(
    `SELECT c AS cc, ${bucketIdx('a.ts', '$2', '$4')} AS b, count(*)::int AS n
       FROM article a, unnest(a.countries) c
      WHERE a.project_id = $1 AND a.ts >= $2 AND a.ts < $3 AND c = ANY($5::text[]) GROUP BY 1, 2`,
    [projectId, from, to, w.bucketMs / 1000, topCc],
  );
  const heatmap = {
    timeline: bucketStarts(w),
    rows: topCc.map((cc) => {
      const counts: number[] = Array(w.buckets).fill(0);
      for (const r of heat.rows) if (r.cc === cc && r.b >= 0 && r.b < w.buckets) counts[r.b] = r.n;
      return { cc, name: countryName(cc), counts };
    }),
  };

  // Hotspots: rising shares against the previous window.
  let hotspots: Hotspot[] | null = null;
  let note: string | null = null;
  if (!w.prev) note = 'Choose a range shorter than all time: a previous window of the same length is needed to see what is rising.';
  else if (w.prev.covered < GEO.minPrevCover || nPrev < GEO.minPrev)
    note = `The previous window has ${nPrev} headlines (${Math.round(w.prev.covered * 100)}% covered); at least ${GEO.minPrev} and half the window are needed to compare.`;
  else {
    const hs: Hotspot[] = [];
    const push = (kind: Hotspot['kind'], key: string, name: string, cur: number, prev: number) => {
      if (cur < GEO.minHotspot) return;
      const z = proportionZ(cur, nCur, prev, nPrev);
      if (z < GEO.hotspotZ) return;
      hs.push({ kind, key, name, current: cur, previous: prev, share: cur / nCur, previousShare: prev / nPrev, z: Math.round(z * 100) / 100, isNew: prev === 0 });
    };
    for (const r of ment.rows) push('country', r.cc, countryName(r.cc), r.cur, r.prev);
    for (const r of places.rows) push('place', r.p, r.p, r.cur, r.prev);
    hotspots = hs.sort((a, b) => b.z - a.z).slice(0, 10);
  }

  return {
    status: 'ready',
    meta: meta(w),
    headlines: nCur,
    countries,
    places: places.rows.slice(0, GEO.topPlaces).map((r) => ({ name: r.p, mentions: r.cur, share: r.cur / nCur })),
    heatmap,
    hotspots,
    hotspotsNote: note,
  };
}
