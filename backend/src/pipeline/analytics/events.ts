/**
 * Event frequency: estimated unique incidents over time.
 *
 * Unit = a story cluster (headlines grouped by embedding, merged stories followed to their
 * root), not a headline: forty outlets repeating one strike are one incident. A cluster is an
 * incident when any of its headlines was labeled incident (the classifier's cheap model, 0.7+
 * confidence, or a human), the same rule the story page uses; commentary when it has labels but
 * none is an incident; unclassified when no headline has a label yet.
 *   new incident        the cluster's first headline is in this bucket
 *   continuing          an earlier incident still getting headlines
 * Category = the classifier's reason for the cluster's incident headlines, or the most common
 * GDELT CAMEO event type among its linked events.
 */
import { backfillNote, readiness } from './readiness';
import type { Pool } from 'pg';
import { INCIDENT_CONFIDENCE } from '../overview/shapes';
import { STORY_ROOTS } from '../stories/roots';
import { cameoName, humanize } from './reference';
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

export type Status = 'new' | 'continuing' | 'commentary' | 'unclassified';

export interface EventRow {
  b: number;
  status: Status;
  reason: string | null;
  cameo: string | null;
  clusters: number;
  headlines: number;
  copies: number;
}

/** Per bucket, cluster status and category: the one query behind the charts that count incidents. */
export async function eventRows(
  pool: Q,
  projectId: string,
  from: Date,
  to: Date,
  sec: number,
): Promise<EventRow[]> {
  const idx = bucketIdx('ts', '$2', '$4');
  const firstIdx = bucketIdx('c.first_ts', '$2', '$4');
  const { rows } = await pool.query<EventRow>(
    `WITH RECURSIVE ${STORY_ROOTS},
     lab AS (
       SELECT a.ts, r.root, a.duplicate_of IS NOT NULL AS dup, l.id IS NOT NULL AS labeled,
              coalesce(l.label = 'incident' AND (l.source = 'human' OR l.confidence >= ${INCIDENT_CONFIDENCE}), false) AS inc,
              l.reason::text AS reason
         FROM article a
         JOIN story_root r ON r.id = a.story_id
         LEFT JOIN article_label_current l
           ON l.project_id = a.project_id AND l.gkg_record_id = coalesce(a.duplicate_of, a.gkg_record_id)
        WHERE a.project_id = $1 AND a.ts < $3),
     c AS (
       SELECT root, min(ts) AS first_ts, bool_or(inc) AS inc, bool_or(labeled) AS labeled,
              mode() WITHIN GROUP (ORDER BY reason) FILTER (WHERE inc) AS reason
         FROM lab GROUP BY root),
     cm AS (
       SELECT r.root, mode() WITHIN GROUP (ORDER BY e.event_root_code) AS cameo
         FROM article a
         JOIN story_root r ON r.id = a.story_id
         JOIN article_event ae ON ae.project_id = a.project_id AND ae.article_id = a.gkg_record_id
         JOIN gdelt_event e ON e.global_event_id = ae.global_event_id
        WHERE a.project_id = $1 AND a.ts < $3 AND e.event_root_code IS NOT NULL
        GROUP BY 1),
     b AS (
       SELECT root, ${idx} AS b, count(*) AS hl, count(*) FILTER (WHERE dup) AS copies
         FROM lab WHERE ts >= $2 GROUP BY 1, 2)
     SELECT b.b,
            CASE WHEN c.inc THEN CASE WHEN ${firstIdx} = b.b THEN 'new' ELSE 'continuing' END
                 WHEN c.labeled THEN 'commentary' ELSE 'unclassified' END AS status,
            c.reason, cm.cameo,
            count(*)::int AS clusters, sum(b.hl)::int AS headlines, sum(b.copies)::int AS copies
       FROM b JOIN c USING (root) LEFT JOIN cm USING (root)
      GROUP BY 1, 2, 3, 4`,
    [projectId, from, to, sec],
  );
  return rows;
}

/** New incident clusters per bucket (the history chart's incident metric). */
export async function newIncidentsPerBucket(
  pool: Q,
  projectId: string,
  from: Date,
  to: Date,
  sec: number,
  buckets: number,
): Promise<number[]> {
  const out = Array(buckets).fill(0);
  for (const r of await eventRows(pool, projectId, from, to, sec))
    if (r.status === 'new' && r.b >= 0 && r.b < buckets) out[r.b] += r.clusters;
  return out;
}

export interface Stack {
  key: string;
  label: string;
  counts: number[];
}

export interface EventsResult {
  status: 'ready';
  meta: Meta;
  timeline: string[];
  /** Clusters per bucket by status. */
  byStatus: Stack[];
  /** New incident clusters per bucket by the classifier's reason. */
  byType: Stack[];
  /** New incident clusters per bucket by GDELT CAMEO event type. */
  byCameo: Stack[];
  /** Headlines that are near-copies of an earlier headline, per bucket. */
  copies: number[];
  totals: {
    newIncidents: number;
    continuing: number;
    commentary: number;
    unclassified: number;
    headlines: number;
    copies: number;
  };
}

const STATUS_LABEL: Record<Status, string> = {
  new: 'New incidents',
  continuing: 'Continuing incidents',
  commentary: 'Commentary and analysis',
  unclassified: 'Not classified yet',
};

function stacks(
  rows: EventRow[],
  buckets: number,
  keyOf: (r: EventRow) => string | null,
  labelOf: (k: string) => string,
  keep?: (r: EventRow) => boolean,
): Stack[] {
  const m = new Map<string, number[]>();
  for (const r of rows) {
    if (keep && !keep(r)) continue;
    const k = keyOf(r);
    if (k === null || r.b < 0 || r.b >= buckets) continue;
    const a = m.get(k) ?? Array(buckets).fill(0);
    a[r.b] += r.clusters;
    m.set(k, a);
  }
  return [...m]
    .map(([key, counts]) => ({ key, label: labelOf(key), counts }))
    .sort((a, b) => sumOf(b.counts) - sumOf(a.counts));
}
const sumOf = (a: number[]) => a.reduce((x, y) => x + y, 0);

export async function events(
  pool: Q,
  projectId: string,
  w: Window,
): Promise<EventsResult | Insufficient> {
  const rows = await eventRows(pool, projectId, w.from, w.to, w.bucketMs / 1000);
  if (!rows.length) return insufficient('headlines in this time range');
  if (!rows.some((r) => r.status !== 'unclassified')) {
    const r = await readiness(projectId);
    return insufficient(
      r.domain === 'ok' || r.domain === 'fallback'
        ? `classifier labels: labeling has not reached these headlines yet${backfillNote(r)}`
        : r.domain === 'failed'
          ? 'a classifier domain: setting it up failed. Retry it from the status bar on the project page'
          : 'a classifier domain: it is being set up, labels start right after',
    );
  }
  const n = w.buckets;
  const isNew = (r: EventRow) => r.status === 'new';
  const copies = Array(n).fill(0);
  const t = { newIncidents: 0, continuing: 0, commentary: 0, unclassified: 0, headlines: 0, copies: 0 };
  for (const r of rows) {
    if (r.b < 0 || r.b >= n) continue;
    copies[r.b] += r.copies;
    t.headlines += r.headlines;
    t.copies += r.copies;
    if (r.status === 'new') t.newIncidents += r.clusters;
    else t[r.status] += r.clusters;
  }
  const order: Status[] = ['new', 'continuing', 'commentary', 'unclassified'];
  const byStatus = order.map((k) => ({
    key: k,
    label: STATUS_LABEL[k],
    counts: stacks(rows, n, (r) => (r.status === k ? k : null), () => STATUS_LABEL[k])[0]?.counts ?? Array(n).fill(0),
  }));
  return {
    status: 'ready',
    meta: meta(w),
    timeline: bucketStarts(w),
    byStatus,
    byType: stacks(rows, n, (r) => r.reason ?? 'other', humanize, isNew),
    byCameo: stacks(
      rows,
      n,
      (r) => r.cameo ?? 'none',
      (k) => (k === 'none' ? 'No GDELT event linked' : cameoName(k)),
      isNew,
    ),
    copies,
    totals: t,
  };
}
