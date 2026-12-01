/**
 * Read-only history of a storyline: one entry per saved storyline_day row, oldest first, with
 * what changed that day (new incidents with their headlines, the trend flip), the summary saved
 * for the day and the alerts of the day. Nothing here is computed from live data: every number
 * is a saved row, the headlines are looked up for the ids the rows name.
 */
import type { Pool } from 'pg';
import type { AlertDayEntry, Source } from '../../db/schema';
import { STORY_ROOTS } from './sql';

type Q = Pick<Pool, 'query'>;

type Trend = 'escalating' | 'new' | 'steady';

/** The headline that stands for a story: its earliest original article. */
export interface StoryHead {
  /** The story it is now (the root, if the saved id was merged since). */
  id: string;
  title: string | null;
  url: string | null;
  source: string | null;
  firstSeen: string;
}

/** An alert entry of alert_day, with the headline of its story. */
export interface DayAlert extends AlertDayEntry {
  headline: Pick<StoryHead, 'title' | 'url' | 'source'> | null;
}

export interface MergedStoryline {
  id: string;
  title: string;
  /** The storyline it was merged into directly. */
  mergedInto: string;
  mergedAt: string | null;
}

export interface HistoryDay {
  day: string;
  asOf: string;
  n7: number;
  n14: number;
  n30: number;
  baselineWeekly: number;
  trend: Trend;
  /** Trend of the day before, when it differs. Null on the first day and when unchanged. */
  trendChange: { from: Trend; to: Trend } | null;
  incidents: number;
  added: number;
  incidentIds: string[];
  newIncidentIds: string[];
  alertIds: string[];
  newIncidents: StoryHead[];
  summary: {
    text: string;
    sources: Source[];
    numbersOk: boolean;
    linksOk: boolean | null;
    model: string;
  } | null;
  alerts: DayAlert[];
}

export interface StorylineHistory {
  storylineId: string;
  title: string;
  mergedInto: string | null;
  merged: MergedStoryline[];
  days: HistoryDay[];
}

interface LineRow {
  id: string;
  title: string;
  mergedInto: string | null;
  mergedAt: Date | null;
}

/** Id of the live storyline each one ended up in (itself if live), following merged_into. */
export function liveIds(
  lines: { id: string; mergedInto: string | null }[],
): Map<string, string> {
  const parent = new Map(lines.map((l) => [l.id, l.mergedInto]));
  const out = new Map<string, string>();
  for (const l of lines) {
    let at = l.id;
    for (let i = 0; i < lines.length && parent.get(at); i++)
      at = parent.get(at)!;
    out.set(l.id, at);
  }
  return out;
}

/** Storylines merged into `id`, directly or through another merge. */
export function mergedLines(lines: LineRow[], id: string): MergedStoryline[] {
  const parent = new Map(lines.map((l) => [l.id, l.mergedInto]));
  const reaches = (from: string) => {
    for (let at = parent.get(from); at; at = parent.get(at))
      if (at === id) return true;
    return false;
  };
  return lines
    .filter((l) => l.mergedInto && reaches(l.id))
    .map((l) => ({
      id: l.id,
      title: l.title,
      mergedInto: l.mergedInto!,
      mergedAt: l.mergedAt?.toISOString() ?? null,
    }))
    .sort(
      (a, b) =>
        (a.mergedAt ?? '').localeCompare(b.mergedAt ?? '') ||
        a.id.localeCompare(b.id),
    );
}

/** Each saved story id mapped to its story and the headline of that story. Unknown ids are skipped. */
export async function storyHeads(
  pool: Q,
  projectId: string,
  ids: string[],
): Promise<Map<string, StoryHead>> {
  if (!ids.length) return new Map();
  const { rows } = await pool.query(
    `WITH RECURSIVE ${STORY_ROOTS}
     SELECT w.id AS saved, r.root AS id, s.first_seen, h.title, h.url, h.source
       FROM unnest($2::uuid[]) AS w(id)
       JOIN story_root r ON r.id = w.id
       JOIN stories s ON s.id = r.root
       LEFT JOIN LATERAL (
         SELECT a.title, a.url, a.source
           FROM story_root r2
           JOIN article a ON a.story_id = r2.id AND a.project_id = $1
          WHERE r2.root = r.root AND a.duplicate_of IS NULL
          ORDER BY a.ts NULLS LAST, a.gkg_record_id LIMIT 1) h ON true`,
    [projectId, ids],
  );
  return new Map(
    rows.map((r) => [
      r.saved as string,
      {
        id: r.id,
        title: r.title ?? null,
        url: r.url ?? null,
        source: r.source ?? null,
        firstSeen: (r.first_seen as Date).toISOString(),
      },
    ]),
  );
}

/** A day lists its new incidents in the order they broke. */
const byFirstSeen = (a: StoryHead, b: StoryHead) =>
  a.firstSeen.localeCompare(b.firstSeen) || a.id.localeCompare(b.id);

export interface DayInput {
  day: string;
  asOf: Date;
  n7: number;
  n14: number;
  n30: number;
  baselineWeekly: number;
  trend: Trend;
  incidentIds: string[];
  newIncidentIds: string[];
  alertIds: string[];
}

/** Join the saved pieces of each day. Pure: `days` oldest first, `alerts` by day. */
export function assembleDays(
  days: DayInput[],
  summaries: Map<string, HistoryDay['summary']>,
  alerts: Map<string, DayAlert[]>,
  heads: Map<string, StoryHead>,
): HistoryDay[] {
  return days.map((d, i) => {
    const prev = days[i - 1];
    const found = d.newIncidentIds.flatMap((id) => heads.get(id) ?? []);
    // Ids merged into one story since the row was saved collapse to one entry.
    const newIncidents = [
      ...new Map(found.map((h) => [h.id, h])).values(),
    ].sort(byFirstSeen);
    return {
      day: d.day,
      asOf: d.asOf.toISOString(),
      n7: d.n7,
      n14: d.n14,
      n30: d.n30,
      baselineWeekly: d.baselineWeekly,
      trend: d.trend,
      trendChange:
        prev && prev.trend !== d.trend
          ? { from: prev.trend, to: d.trend }
          : null,
      incidents: d.incidentIds.length,
      added: d.newIncidentIds.length,
      incidentIds: d.incidentIds,
      newIncidentIds: d.newIncidentIds,
      alertIds: d.alertIds,
      newIncidents,
      summary: summaries.get(d.day) ?? null,
      alerts: alerts.get(d.day) ?? [],
    };
  });
}

/** Add each alert's story headline. Pure. */
export function withHeadlines(
  entries: AlertDayEntry[],
  heads: Map<string, StoryHead>,
): DayAlert[] {
  return entries.map((e) => {
    const h = e.storyId ? heads.get(e.storyId) : undefined;
    return {
      ...e,
      headline: h ? { title: h.title, url: h.url, source: h.source } : null,
    };
  });
}

/** The saved history of one storyline of the project, or null if it is not there. */
export async function storylineHistory(
  pool: Q,
  projectId: string,
  storylineId: string,
): Promise<StorylineHistory | null> {
  const lines = (
    await pool.query(
      `SELECT id, title, merged_into, merged_at FROM storyline WHERE project_id = $1`,
      [projectId],
    )
  ).rows.map((r): LineRow => ({
    id: r.id,
    title: r.title,
    mergedInto: r.merged_into,
    mergedAt: r.merged_at,
  }));
  const line = lines.find((l) => l.id === storylineId);
  if (!line) return null;
  const merged = mergedLines(lines, storylineId);
  const mine = new Set([storylineId, ...merged.map((m) => m.id)]);

  const [dayRows, sumRows] = await Promise.all([
    pool.query(
      `SELECT to_char(day, 'YYYY-MM-DD') AS day, as_of, n7, n14, n30, baseline_weekly, trend,
              incident_ids, new_incident_ids, alert_ids
         FROM storyline_day WHERE storyline_id = $1 ORDER BY day`,
      [storylineId],
    ),
    pool.query(
      `SELECT DISTINCT ON (day) to_char(day, 'YYYY-MM-DD') AS day, text, sources, numbers_ok,
              links_ok, model
         FROM storyline_summary WHERE storyline_id = $1
        ORDER BY day, created_at DESC`,
      [storylineId],
    ),
  ]);
  const days: DayInput[] = dayRows.rows.map((r) => ({
    day: r.day,
    asOf: r.as_of,
    n7: r.n7,
    n14: r.n14,
    n30: r.n30,
    baselineWeekly: r.baseline_weekly,
    trend: r.trend,
    incidentIds: r.incident_ids,
    newIncidentIds: r.new_incident_ids,
    alertIds: r.alert_ids ?? [],
  }));
  const summaries = new Map(
    sumRows.rows.map((r) => [
      r.day as string,
      {
        text: r.text as string,
        sources: (r.sources ?? []) as Source[],
        numbersOk: r.numbers_ok as boolean,
        linksOk: (r.links_ok ?? null) as boolean | null,
        model: r.model as string,
      },
    ]),
  );

  // Alert entries name the storyline their story was in when the day was written.
  const alertRows = days.length
    ? (
        await pool.query(
          `SELECT to_char(day, 'YYYY-MM-DD') AS day, alerts FROM alert_day
            WHERE project_id = $1 AND day = ANY($2::date[])`,
          [projectId, days.map((d) => d.day)],
        )
      ).rows
    : [];
  const mineByDay = new Map<string, AlertDayEntry[]>(
    alertRows.map((r) => [
      r.day as string,
      (r.alerts as AlertDayEntry[]).filter(
        (e) => e.storylineId && mine.has(e.storylineId),
      ),
    ]),
  );

  const ids = new Set<string>();
  for (const d of days) d.newIncidentIds.forEach((id) => ids.add(id));
  for (const es of mineByDay.values())
    for (const e of es) if (e.storyId) ids.add(e.storyId);
  const heads = await storyHeads(pool, projectId, [...ids]);

  const alerts = new Map(
    [...mineByDay].map(([day, es]) => [day, withHeadlines(es, heads)]),
  );
  return {
    storylineId,
    title: line.title,
    mergedInto: line.mergedInto,
    merged,
    days: assembleDays(days, summaries, alerts, heads),
  };
}
