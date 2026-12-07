/**
 * Structural change: is the makeup of the coverage different from the previous window of the
 * same length? Topics (GDELT themes), entities (organisations), event types (the classifier's
 * reasons) and geography (countries) are compared as shares of their tags, and so is the
 * publisher mix.
 *
 *   shift       total variation distance between the two share vectors (0 same .. 1 disjoint);
 *               "material" = shift >= 0.10 and a chi-square test on headline-scaled counts has
 *               p < 0.01 (approximate: tags of one headline are not independent)
 *   reporting vs event  the shift is recomputed with the publisher mix held at the current
 *               window's (direct standardisation over the top publishers). If the shift mostly
 *               disappears (<= 50% of it left) it is carried by WHO is reporting; if it stays,
 *               the same publishers are covering different things. Both readings are inferred.
 */
import type { Pool } from 'pg';
import { outletKey } from '../stories/sampler';
import { countryName, humanize, humanizeTheme } from './reference';
import { chi2Homogeneity, shares, tvd } from './stats';
import { backfillNote, readiness } from './readiness';
import { insufficient, meta, type Insufficient, type Meta, type Window } from './window';

type Q = Pick<Pool, 'query'>;

export const STRUCTURE = {
  minHeadlines: 30,
  minPrevCover: 0.5,
  candidates: 25,
  strata: 10,
  minStratumTags: 10,
  minStdCover: 0.5,
  materialTvd: 0.1,
  materialP: 0.01,
  stdKeep: 0.5,
  shownItems: 10,
  sourceTvd: 0.15,
};

export type Verdict = 'stable' | 'reporting' | 'content' | 'shifted';
export const DIMS = ['topics', 'entities', 'types', 'geography'] as const;
export type DimKey = (typeof DIMS)[number];

export interface Item {
  key: string;
  label: string;
  previous: number;
  current: number;
}
export interface DimResult {
  key: DimKey | 'sources';
  label: string;
  /** Headlines with at least one tag, per window. */
  previousHeadlines: number;
  currentHeadlines: number;
  items: Item[];
  shift: number;
  /** Shift with the publisher mix held fixed; null when it cannot be computed. */
  shiftHeldMix: number | null;
  p: number | null;
  verdict: Verdict;
}
export interface StructureResult {
  status: 'ready';
  meta: Meta;
  previous: { from: string; to: string };
  dims: (DimResult | { key: DimKey; label: string; status: 'insufficient'; need: string })[];
  sources: DimResult;
  /** The publisher mix itself moved materially. */
  reportingShift: boolean;
}

interface Spec {
  key: DimKey;
  label: string;
  /** SELECT list `src AS source, tag AS k, win` over a FROM that provides alias a. */
  from: string;
  tag: string;
  where?: string;
  nameOf: (k: string) => string;
  need: string;
}

const SPECS: Spec[] = [
  { key: 'topics', label: 'Topics (GDELT themes)', from: 'article a, unnest(a.themes) t', tag: 't', nameOf: humanizeTheme, need: 'GDELT themes' },
  { key: 'entities', label: 'Entities (organisations)', from: 'article a, unnest(a.orgs) t', tag: 't', nameOf: (k) => k, need: 'GDELT organisations' },
  {
    key: 'types',
    label: 'Event types (classifier)',
    from: `article a JOIN article_label_current l ON l.project_id = a.project_id AND l.gkg_record_id = coalesce(a.duplicate_of, a.gkg_record_id), LATERAL (SELECT l.reason::text AS t) x`,
    tag: 't',
    nameOf: humanize,
    need: 'classifier labels in both windows',
  },
  { key: 'geography', label: 'Geography (countries mentioned)', from: 'article a, unnest(a.countries) t', tag: 't', nameOf: countryName, need: 'GDELT locations' },
];

const strip = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

function compare(
  label: string,
  key: DimResult['key'],
  keys: string[],
  nameOf: (k: string) => string,
  /** stratum -> key -> [prev, cur]; key '_other' is the remainder */
  cells: Map<string, Map<string, [number, number]>>,
  headlines: [number, number],
  tagsToHeadlines: [number, number],
): DimResult {
  const all = [...keys, '_other'];
  const totals = all.map((k): [number, number] => {
    let p = 0;
    let c = 0;
    for (const m of cells.values()) {
      const v = m.get(k);
      if (v) {
        p += v[0];
        c += v[1];
      }
    }
    return [p, c];
  });
  const prev = shares(totals.map((t) => t[0]));
  const cur = shares(totals.map((t) => t[1]));
  const shift = tvd(prev, cur);
  // headline-scaled counts for the test
  const test = chi2Homogeneity(
    totals.map((t) => t[0] * tagsToHeadlines[0]),
    totals.map((t) => t[1] * tagsToHeadlines[1]),
  );

  // direct standardisation to the current publisher mix
  let held: number | null = null;
  const strata = [...cells].map(([s, m]) => {
    let p = 0;
    let c = 0;
    for (const v of m.values()) {
      p += v[0];
      c += v[1];
    }
    return { s, m, p, c };
  });
  const curTags = strata.reduce((a, x) => a + x.c, 0);
  const usable = strata.filter((x) => x.p >= STRUCTURE.minStratumTags && x.c >= STRUCTURE.minStratumTags);
  const covered = usable.reduce((a, x) => a + x.c, 0) / (curTags || 1);
  if (usable.length >= 2 && covered >= STRUCTURE.minStdCover) {
    const wsum = usable.reduce((a, x) => a + x.c, 0);
    const sp = all.map(() => 0);
    const sc = all.map(() => 0);
    for (const x of usable) {
      const w = x.c / wsum;
      all.forEach((k, i) => {
        sp[i] += (w * (x.m.get(k)?.[0] ?? 0)) / x.p;
        sc[i] += (w * (x.m.get(k)?.[1] ?? 0)) / x.c;
      });
    }
    held = tvd(sp, sc);
  }
  const p = test ? test.p : null;
  const material = shift >= STRUCTURE.materialTvd && p !== null && p < STRUCTURE.materialP;
  const verdict: Verdict = !material
    ? 'stable'
    : held === null
      ? 'shifted'
      : held <= STRUCTURE.stdKeep * shift
        ? 'reporting'
        : 'content';
  const items: Item[] = all
    .map((k, i) => ({ key: k, label: k === '_other' ? 'All other' : nameOf(k), previous: prev[i], current: cur[i] }))
    .filter((it) => it.key !== '_other')
    .sort((a, b) => Math.max(b.previous, b.current) - Math.max(a.previous, a.current))
    .slice(0, STRUCTURE.shownItems);
  return {
    key,
    label,
    previousHeadlines: headlines[0],
    currentHeadlines: headlines[1],
    items,
    shift: Math.round(shift * 1000) / 1000,
    shiftHeldMix: held === null ? null : Math.round(held * 1000) / 1000,
    p: p === null ? null : p,
    verdict,
  };
}

export async function structure(
  pool: Q,
  projectId: string,
  w: Window,
): Promise<StructureResult | Insufficient> {
  if (!w.prev)
    return insufficient('an earlier period to compare against: "all" spans the whole history, so pick a shorter range');
  const range = [projectId, w.from, w.to, w.prev.from] as const;
  const n = await pool.query<{ c: number; p: number }>(
    `SELECT count(*) FILTER (WHERE ts >= $2)::int AS c, count(*) FILTER (WHERE ts < $2)::int AS p
       FROM article WHERE project_id = $1 AND ts >= $4 AND ts < $3`,
    [...range],
  );
  const { c: nC, p: nP } = n.rows[0];
  // Coverage first: an earlier window the project never fetched is the blocker, not the count.
  if (w.prev.covered < STRUCTURE.minPrevCover) {
    const r = await readiness(projectId);
    return insufficient(
      `data for the earlier window (${w.prev.from.toISOString().slice(0, 10)} to ${w.prev.to.toISOString().slice(0, 10)}): only ${Math.round(w.prev.covered * 100)}% of it is covered${backfillNote(r)}. Pick a shorter range, or extend the project's history`,
    );
  }
  if (nP < STRUCTURE.minHeadlines || nC < STRUCTURE.minHeadlines)
    return insufficient(
      `${STRUCTURE.minHeadlines}+ headlines in each of two equal windows (now ${nC}, before ${nP}). The topic is thin here: broaden a bucket or pick a longer range`,
    );

  // Publisher strata: the busiest publishers across both windows, everything else together.
  const src = await pool.query<{ source: string; p: number; c: number }>(
    `SELECT source, count(*) FILTER (WHERE ts < $2)::int AS p, count(*) FILTER (WHERE ts >= $2)::int AS c
       FROM article WHERE project_id = $1 AND ts >= $4 AND ts < $3 GROUP BY 1`,
    [...range],
  );
  const top = new Set(
    [...src.rows].sort((a, b) => b.p + b.c - (a.p + a.c) || a.source.localeCompare(b.source)).slice(0, STRUCTURE.strata).map((r) => r.source),
  );
  const stratum = (s: string) => (top.has(s) ? s : '_others');
  const publishers = new Set(src.rows.map((r) => strip(outletKey(r.source))));

  // Reporting behaviour: the publisher mix.
  const mix = new Map<string, Map<string, [number, number]>>([['all', new Map()]]);
  for (const r of src.rows) mix.get('all')!.set(stratum(r.source), [(mix.get('all')!.get(stratum(r.source))?.[0] ?? 0) + r.p, (mix.get('all')!.get(stratum(r.source))?.[1] ?? 0) + r.c]);
  const srcKeys = [...top];
  const sourcesRes = compare('Publisher mix', 'sources', srcKeys, (k) => k, new Map([['all', new Map([...mix.get('all')!].map(([k, v]) => [k === '_others' ? '_other' : k, v] as [string, [number, number]]))]]), [nP, nC], [1, 1]);
  const reportingShift = sourcesRes.shift >= STRUCTURE.sourceTvd && sourcesRes.p !== null && sourcesRes.p < STRUCTURE.materialP;

  const dims: StructureResult['dims'] = [];
  for (const sp of SPECS) {
    const base = `FROM ${sp.from} WHERE a.project_id = $1 AND a.ts >= $4 AND a.ts < $3 AND $2::timestamptz IS NOT NULL`;
    const cand = await pool.query<{ k: string }>(
      `SELECT ${sp.tag} AS k ${base} GROUP BY 1 ORDER BY count(*) DESC, 1 LIMIT ${STRUCTURE.candidates + 15}`,
      [...range],
    );
    const keys = cand.rows
      .map((r) => r.k)
      .filter((k) => !(sp.key === 'entities' && publishers.has(strip(k))))
      .slice(0, STRUCTURE.candidates);
    const rows = await pool.query<{ source: string; k: string | null; p: number; c: number }>(
      `SELECT a.source, CASE WHEN ${sp.tag} = ANY($5::text[]) THEN ${sp.tag} END AS k,
              count(*) FILTER (WHERE a.ts < $2)::int AS p, count(*) FILTER (WHERE a.ts >= $2)::int AS c
         ${base} GROUP BY 1, 2`,
      [...range, keys],
    );
    const heads = await pool.query<{ p: number; c: number; tp: number; tc: number }>(
      `SELECT count(DISTINCT a.gkg_record_id) FILTER (WHERE a.ts < $2)::int AS p,
              count(DISTINCT a.gkg_record_id) FILTER (WHERE a.ts >= $2)::int AS c,
              count(*) FILTER (WHERE a.ts < $2)::int AS tp, count(*) FILTER (WHERE a.ts >= $2)::int AS tc
         ${base}`,
      [...range],
    );
    const h = heads.rows[0];
    if (h.p < STRUCTURE.minHeadlines || h.c < STRUCTURE.minHeadlines || !keys.length) {
      dims.push({ key: sp.key, label: sp.label, status: 'insufficient', need: `${STRUCTURE.minHeadlines}+ headlines with ${sp.need} in each window (now ${h.c}, before ${h.p})` });
      continue;
    }
    const cells = new Map<string, Map<string, [number, number]>>();
    for (const r of rows.rows) {
      const s = stratum(r.source);
      const m = cells.get(s) ?? new Map<string, [number, number]>();
      const k = r.k ?? '_other';
      const v = m.get(k) ?? [0, 0];
      m.set(k, [v[0] + r.p, v[1] + r.c]);
      cells.set(s, m);
    }
    dims.push(compare(sp.label, sp.key, keys, sp.nameOf, cells, [h.p, h.c], [h.p / (h.tp || 1), h.c / (h.tc || 1)]));
  }
  return {
    status: 'ready',
    meta: meta(w),
    previous: { from: w.prev.from.toISOString(), to: w.prev.to.toISOString() },
    dims,
    sources: sourcesRes,
    reportingShift,
  };
}
