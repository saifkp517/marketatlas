/**
 * Narrative divergence: how each publisher (or publisher country) distributes its coverage over
 * the same categories. Descriptive only: a difference in emphasis is not evidence of bias, since
 * publishers also differ in what they cover at all.
 *
 *   type   the classifier's reason for the headline (original's label for near-copies)
 *   theme  the project's most distinguishing GDELT themes (those on under 40% of headlines)
 *   tone   GDELT's average tone of the article, in four bands
 * Publisher country is inferred from the country-code domain (.uk, .in, ...); generic domains
 * (.com, .org, .net) have no country and are grouped as "no country domain".
 * divergence = Jensen-Shannon divergence (bits, 0..1) of the group's distribution from the
 * all-publisher distribution.
 */
import type { Pool } from 'pg';
import { humanize, humanizeTheme, publisherRegion } from './reference';
import { jsd, shares } from './stats';
import { insufficient, meta, type Insufficient, type Meta, type Window } from './window';

type Q = Pick<Pool, 'query'>;

export const NARRATIVE = { maxGroups: 8, minGroupN: 15, maxCategories: 7, themeUbiquity: 0.4, themeTop: 8 };

export type By = 'publisher' | 'region';
export type Dim = 'type' | 'theme' | 'tone';
export const parseBy = (v: unknown): By => (v === 'region' ? 'region' : 'publisher');
export const parseDim = (v: unknown): Dim => (v === 'theme' || v === 'tone' ? v : 'type');

const TONE = [
  { key: 'neg2', label: 'Strongly negative (below -6)', sql: 'a.tone < -6' },
  { key: 'neg1', label: 'Negative (-6 to -2)', sql: 'a.tone >= -6 AND a.tone < -2' },
  { key: 'neu', label: 'Neutral (-2 to 2)', sql: 'a.tone >= -2 AND a.tone <= 2' },
  { key: 'pos', label: 'Positive (above 2)', sql: 'a.tone > 2' },
];

export interface Group {
  name: string;
  n: number;
  /** Share per category, same order as `categories`. */
  shares: number[];
  /** JS divergence from all publishers combined. */
  divergence: number;
}
export interface NarrativeResult {
  status: 'ready';
  meta: Meta;
  by: By;
  dim: Dim;
  categories: { key: string; label: string }[];
  overall: number[];
  groups: Group[];
  /** Groups left out for having fewer than the minimum tagged headlines. */
  excluded: number;
  minGroupN: number;
}

export async function narrative(
  pool: Q,
  projectId: string,
  w: Window,
  by: By = 'publisher',
  dim: Dim = 'type',
): Promise<NarrativeResult | Insufficient> {
  const base = [projectId, w.from, w.to];
  let rows: { source: string; k: string; n: number }[] = [];
  let labelOf = (k: string) => (dim === 'theme' ? humanizeTheme(k) : humanize(k));
  if (dim === 'type') {
    rows = (
      await pool.query(
        `SELECT a.source, l.reason::text AS k, count(*)::int AS n
           FROM article a
           JOIN article_label_current l
             ON l.project_id = a.project_id AND l.gkg_record_id = coalesce(a.duplicate_of, a.gkg_record_id)
          WHERE a.project_id = $1 AND a.ts >= $2 AND a.ts < $3 GROUP BY 1, 2`,
        base,
      )
    ).rows;
  } else if (dim === 'tone') {
    labelOf = (k) => TONE.find((t) => t.key === k)?.label ?? k;
    rows = (
      await pool.query(
        `SELECT a.source, CASE ${TONE.map((t) => `WHEN ${t.sql} THEN '${t.key}'`).join(' ')} END AS k, count(*)::int AS n
           FROM article a WHERE a.project_id = $1 AND a.ts >= $2 AND a.ts < $3 AND a.tone IS NOT NULL GROUP BY 1, 2`,
        base,
      )
    ).rows;
  } else {
    const total = (
      await pool.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM article WHERE project_id = $1 AND ts >= $2 AND ts < $3`,
        base,
      )
    ).rows[0].n;
    rows = (
      await pool.query(
        `WITH top AS (
           SELECT th FROM article a, unnest(a.themes) th
            WHERE a.project_id = $1 AND a.ts >= $2 AND a.ts < $3
            GROUP BY th HAVING count(*) <= ${NARRATIVE.themeUbiquity} * $4 AND count(*) >= 10
            ORDER BY count(*) DESC, th LIMIT ${NARRATIVE.themeTop})
         SELECT a.source, th AS k, count(*)::int AS n
           FROM article a, unnest(a.themes) th
          WHERE a.project_id = $1 AND a.ts >= $2 AND a.ts < $3 AND th IN (SELECT th FROM top) GROUP BY 1, 2`,
        [...base, total],
      )
    ).rows;
  }
  if (!rows.length)
    return insufficient(
      dim === 'type'
        ? 'classifier labels for headlines in this range (set an incident/commentary definition)'
        : dim === 'tone'
          ? 'GDELT tone values for headlines in this range'
          : 'GDELT themes shared by 10+ headlines in this range',
    );

  // Group, then pick the categories and the groups.
  const group = (s: string) =>
    by === 'publisher' ? s : (publisherRegion(s) ?? 'No country domain (.com, .org, ...)');
  const cells = new Map<string, Map<string, number>>();
  const catTotals = new Map<string, number>();
  for (const r of rows) {
    const g = group(r.source);
    const m = cells.get(g) ?? new Map<string, number>();
    m.set(r.k, (m.get(r.k) ?? 0) + r.n);
    cells.set(g, m);
    catTotals.set(r.k, (catTotals.get(r.k) ?? 0) + r.n);
  }
  let keys = [...catTotals].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([k]) => k);
  const fixed = dim === 'tone';
  if (fixed) keys = TONE.map((t) => t.key);
  const shown = fixed || dim === 'theme' ? keys : keys.slice(0, NARRATIVE.maxCategories);
  const withOther = !fixed && dim === 'type' && keys.length > shown.length;
  const categories = [
    ...shown.map((k) => ({ key: k, label: labelOf(k) })),
    ...(withOther ? [{ key: '_other', label: 'Remaining types' }] : []),
  ];
  const vec = (m: Map<string, number>) => {
    const v = shown.map((k) => m.get(k) ?? 0);
    if (withOther) {
      const tot = [...m.values()].reduce((a, b) => a + b, 0);
      v.push(tot - v.reduce((a, b) => a + b, 0));
    }
    return v;
  };
  const all = new Map<string, number>();
  for (const m of cells.values()) for (const [k, n] of m) all.set(k, (all.get(k) ?? 0) + n);
  const overallCounts = vec(all);
  const overall = shares(overallCounts);

  const sized = [...cells]
    .map(([name, m]) => ({ name, counts: vec(m), n: [...m.values()].reduce((a, b) => a + b, 0) }))
    .sort((a, b) => b.n - a.n || a.name.localeCompare(b.name));
  const eligible = sized.filter((g) => g.n >= NARRATIVE.minGroupN);
  if (eligible.length < 2)
    return insufficient(
      `two or more ${by === 'publisher' ? 'publishers' : 'publisher countries'} with ${NARRATIVE.minGroupN}+ tagged headlines in this range`,
    );
  const groups: Group[] = eligible.slice(0, NARRATIVE.maxGroups).map((g) => {
    const s = shares(g.counts);
    return { name: g.name, n: g.n, shares: s, divergence: Math.round(jsd(s, overall) * 1000) / 1000 };
  });
  return {
    status: 'ready',
    meta: meta(w),
    by,
    dim,
    categories,
    overall,
    groups,
    excluded: sized.length - eligible.length,
    minGroupN: NARRATIVE.minGroupN,
  };
}
