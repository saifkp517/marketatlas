/**
 * What the writers (summaries, briefs, answers) are shown: saved daily rows and, for each
 * incident story in them, its founding headline with link and its reason.
 */
import type { Pool } from 'pg';
import type { Source } from '../../db/schema';

/** A storyline_day row as the writers read it. */
export interface DayRow {
  storyline_id: string;
  day: string;
  n7: number;
  n14: number;
  n30: number;
  baseline_weekly: number;
  trend: string;
  rule_version?: number;
  incident_ids: string[];
  new_incident_ids: string[];
}

export interface IncidentFact {
  storyId: string;
  /** first_seen, YYYY-MM-DD */
  date: string;
  /** first_seen, ISO: the order within a day */
  at: string;
  headline: string;
  url: string;
  reason: string | null;
}

export const fmtNum = (x: number) =>
  Number.isInteger(x) ? String(x) : x.toFixed(1);

/** Trend wording is code's: a stored "steady" reads "normal". */
export const trendWord = (t: string) => (t === 'steady' ? 'normal' : t);

/** Dates are YYYY-MM-DD in UTC, as everywhere else in the storyline code. */
export const dayOf = (d: Date | string) =>
  (d instanceof Date ? d.toISOString() : d).slice(0, 10);

/** Each story id -> the story it was (transitively) merged into; itself when not merged. */
export async function rootsOf(
  pool: Pick<Pool, 'query'>,
  storyIds: string[],
): Promise<Map<string, string>> {
  const { rows } = await pool.query<{ orig: string; root: string }>(
    `WITH RECURSIVE up(orig, cur) AS (
       SELECT id, id FROM stories WHERE id = ANY($1::uuid[])
       UNION ALL
       SELECT up.orig, s.merged_into FROM up JOIN stories s ON s.id = up.cur WHERE s.merged_into IS NOT NULL)
     SELECT up.orig, up.cur AS root FROM up JOIN stories r ON r.id = up.cur AND r.merged_into IS NULL`,
    [storyIds],
  );
  return new Map(rows.map((r) => [r.orig, r.root]));
}

/**
 * Facts of the given stories, keyed by the id asked for; a story merged since is shown as the
 * one it was merged into (its storyId).
 */
export async function incidentFacts(
  pool: Pick<Pool, 'query'>,
  askedIds: string[],
): Promise<Map<string, IncidentFact>> {
  const out = new Map<string, IncidentFact>();
  if (!askedIds.length) return out;
  const roots = await rootsOf(pool, askedIds);
  const storyIds = [...new Set(roots.values())];
  const { rows } = await pool.query<{
    id: string;
    first_seen: Date;
    reason: string | null;
    title: string | null;
    url: string | null;
  }>(
    `SELECT s.id, s.first_seen, l.reason, a.title, a.url
       FROM stories s
       LEFT JOIN story_label_current l ON l.story_id = s.id
       LEFT JOIN LATERAL (
         SELECT a.title, a.url FROM article a WHERE a.story_id = s.id
          ORDER BY (a.duplicate_of IS NOT NULL), a.ts, a.gkg_record_id LIMIT 1) a ON true
      WHERE s.id = ANY($1::uuid[])`,
    [storyIds],
  );
  const byRoot = new Map<string, IncidentFact>();
  for (const r of rows) {
    byRoot.set(r.id, {
      storyId: r.id,
      date: dayOf(r.first_seen),
      at: r.first_seen.toISOString(),
      headline: r.title ?? '(no headline)',
      url: r.url ?? '',
      reason: r.reason,
    });
  }
  for (const [asked, root] of roots) {
    const f = byRoot.get(root);
    if (f) out.set(asked, f);
  }
  return out;
}

/** Numbered sources [from], [from+1], ... for the facts, in the order given. */
export function toSources(facts: IncidentFact[], from = 1): Source[] {
  return facts.map((f, i) => ({
    n: from + i,
    storyId: f.storyId,
    url: f.url,
    title: f.headline,
    date: f.date,
  }));
}

/** One prompt line: "[3] 2026-11-24 seizure_detention [new]: headline". */
export function sourceLine(s: Source, f: IncidentFact, isNew: boolean): string {
  return `[${s.n}] ${s.date}${f.reason ? ` ${f.reason}` : ''}${isNew ? ' [new]' : ''}: ${s.title}`;
}

/** Numbers of a saved row the text may use: its counts, rate, and the window sizes. */
export function rowNumbers(row: DayRow): string[] {
  return [
    String(row.n7),
    String(row.n14),
    String(row.n30),
    fmtNum(Number(row.baseline_weekly)),
    String(row.new_incident_ids.length),
    String(row.incident_ids.length),
    '7',
    '14',
    '30',
  ];
}

/**
 * The incidents of a row to show: all new ones first, then the most recent, up to `cap`,
 * oldest first (the order a reader follows).
 */
export function pickIncidents(
  row: DayRow,
  facts: Map<string, IncidentFact>,
  cap: number,
): IncidentFact[] {
  const isNew = new Set(
    row.new_incident_ids.map((id) => facts.get(id)?.storyId ?? id),
  );
  const all = [
    ...new Map(
      row.incident_ids
        .map((id) => facts.get(id))
        .filter((f): f is IncidentFact => !!f)
        .map((f) => [f.storyId, f] as const),
    ).values(),
  ].sort(
    (a, b) => a.at.localeCompare(b.at) || a.storyId.localeCompare(b.storyId),
  );
  const newest = [...all].reverse();
  const keep = new Set<string>();
  for (const f of newest.filter((f) => isNew.has(f.storyId)))
    if (keep.size < cap) keep.add(f.storyId);
  for (const f of newest) if (keep.size < cap) keep.add(f.storyId);
  return all.filter((f) => keep.has(f.storyId));
}
