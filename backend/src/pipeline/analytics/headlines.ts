/**
 * Drill-down: the headlines behind a point on any chart. A bounded list (never more than
 * MAX_ROWS) plus the true total, filtered by whatever the chart point stands for.
 */
import type { Pool } from 'pg';
import { INCIDENT_CONFIDENCE } from '../overview/shapes';
import { STORY_ROOTS } from '../stories/roots';

type Q = Pick<Pool, 'query'>;

export const MAX_ROWS = 30;
const MAX_TEXT = 200;

export interface DrillFilter {
  from: Date;
  to: Date;
  /** GDELT FIPS code the headline mentions. */
  country?: string;
  /** FIPS code of the GDELT action location of a linked event. */
  eventCountry?: string;
  place?: string;
  entity?: string;
  etype?: 'org' | 'person' | 'location';
  source?: string;
  story?: string;
  /** Classifier reason. */
  reason?: string;
  label?: 'incident' | 'commentary' | 'unlabeled';
  theme?: string;
  /** CAMEO root code of a linked event. */
  cameo?: string;
  copies?: boolean;
  limit?: number;
}

export interface DrillRow {
  title: string;
  url: string;
  source: string;
  ts: string;
  label: 'incident' | 'commentary' | null;
  reason: string | null;
  copy: boolean;
}
export interface DrillResult {
  total: number;
  shown: number;
  rows: DrillRow[];
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const clean = (s: string | undefined) => (s ? s.slice(0, MAX_TEXT) : undefined);

export function parseDrill(
  q: Record<string, string | undefined>,
): DrillFilter | null {
  const from = new Date(q.from ?? '');
  const to = new Date(q.to ?? '');
  if (isNaN(from.getTime()) || isNaN(to.getTime()) || from >= to) return null;
  const f: DrillFilter = { from, to };
  f.country = clean(q.country);
  f.eventCountry = clean(q.eventCountry);
  f.place = clean(q.place);
  f.entity = clean(q.entity);
  if (q.etype === 'org' || q.etype === 'person' || q.etype === 'location')
    f.etype = q.etype;
  f.source = clean(q.source);
  if (q.story) {
    if (!UUID.test(q.story)) return null;
    f.story = q.story;
  }
  f.reason = clean(q.reason);
  if (q.label === 'incident' || q.label === 'commentary' || q.label === 'unlabeled')
    f.label = q.label;
  f.theme = clean(q.theme);
  f.cameo = clean(q.cameo);
  f.copies = q.copies === '1';
  const n = Number(q.limit);
  f.limit = Number.isInteger(n) && n > 0 ? Math.min(n, MAX_ROWS) : 12;
  return f;
}

const COUNTS = `l.label = 'incident' AND (l.source = 'human' OR l.confidence >= ${INCIDENT_CONFIDENCE})`;

export async function headlines(
  pool: Q,
  projectId: string,
  f: DrillFilter,
): Promise<DrillResult> {
  const p: unknown[] = [projectId, f.from, f.to];
  const add = (v: unknown) => `$${p.push(v)}`;
  const where = ['a.project_id = $1', 'a.ts >= $2', 'a.ts < $3'];
  if (f.country) where.push(`a.countries && ARRAY[${add(f.country)}]::text[]`);
  if (f.place) where.push(`${add(f.place)} = ANY(a.places)`);
  if (f.entity) {
    const col = f.etype === 'person' ? 'a.persons' : f.etype === 'location' ? 'a.countries' : 'a.orgs';
    where.push(`${add(f.entity)} = ANY(${col})`);
  }
  if (f.source) where.push(`a.source = ${add(f.source)}`);
  if (f.story)
    where.push(
      `a.story_id IN (SELECT id FROM story_root WHERE root = ${add(f.story)}::uuid)`,
    );
  if (f.theme) where.push(`${add(f.theme)} = ANY(a.themes)`);
  if (f.reason) where.push(`l.reason::text = ${add(f.reason)}`);
  if (f.label === 'incident') where.push(COUNTS);
  if (f.label === 'commentary') where.push(`l.id IS NOT NULL AND NOT (${COUNTS})`);
  if (f.label === 'unlabeled') where.push('l.id IS NULL');
  if (f.copies) where.push('a.duplicate_of IS NOT NULL');
  if (f.cameo || f.eventCountry) {
    const e: string[] = [];
    if (f.cameo) e.push(`e.event_root_code = ${add(f.cameo)}`);
    if (f.eventCountry) e.push(`e.action_geo_country = ${add(f.eventCountry)}`);
    where.push(
      `EXISTS (SELECT 1 FROM article_event ae JOIN gdelt_event e ON e.global_event_id = ae.global_event_id
                WHERE ae.project_id = a.project_id AND ae.article_id = a.gkg_record_id AND ${e.join(' AND ')})`,
    );
  }
  const limit = add(f.limit ?? 12);
  const { rows } = await pool.query<{
    title: string;
    url: string;
    source: string;
    ts: Date;
    label: 'incident' | 'commentary' | null;
    reason: string | null;
    dup: boolean;
    total: string;
  }>(
    `WITH RECURSIVE ${f.story ? STORY_ROOTS : 'unused(x) AS (SELECT 1)'}
     SELECT a.title, a.url, a.source, a.ts, l.label::text AS label, l.reason::text AS reason,
            a.duplicate_of IS NOT NULL AS dup, count(*) OVER () AS total
       FROM article a
       LEFT JOIN article_label_current l
         ON l.project_id = a.project_id AND l.gkg_record_id = coalesce(a.duplicate_of, a.gkg_record_id)
      WHERE ${where.join(' AND ')}
      ORDER BY a.ts DESC, a.gkg_record_id LIMIT ${limit}`,
    p,
  );
  return {
    total: rows[0] ? Number(rows[0].total) : 0,
    shown: rows.length,
    rows: rows.map((r) => ({
      title: r.title,
      url: r.url,
      source: r.source,
      ts: r.ts.toISOString(),
      label: r.label,
      reason: r.reason,
      copy: r.dup,
    })),
  };
}
