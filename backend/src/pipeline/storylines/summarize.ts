/**
 * Storyline summaries through the claude CLI, built from a saved daily row, never from raw
 * articles: the row's counts and trend plus one headline per incident (its founding headline).
 * Facts only: no predictions, no confirmation beyond what the headlines say.
 *
 * Number check: every number in the reply must be one of the row's numbers or a day / month /
 * year of an incident date; otherwise numbers_ok = false and the offending numbers are stored.
 */
import type { Pool } from 'pg';
import { runClaude } from '../../llm/claude-cli';
import { LABEL_CONFIG } from '../labels/config';

const SYSTEM = [
  'You write a short situation summary (2-4 sentences) of one ongoing news storyline.',
  'Use only the facts in the incident headlines and only the numbers given under COUNTS.',
  'Do not compute new numbers, do not predict, do not speculate, no opinions.',
  'Say the trend as given (escalating / new / normal). Plain text, no lists, no preamble.',
].join('\n');

export interface DayRow {
  storyline_id: string;
  day: string;
  n7: number;
  n14: number;
  n30: number;
  baseline_weekly: number;
  trend: string;
  incident_ids: string[];
  new_incident_ids: string[];
}

const fmtNum = (x: number) => (Number.isInteger(x) ? String(x) : x.toFixed(1));

export function numberCheck(text: string, allowed: Set<string>): string[] {
  const found = text.match(/\d+(?:\.\d+)?/g) ?? [];
  return [...new Set(found.filter((n) => !allowed.has(n) && !allowed.has(String(Number(n)))))];
}

export async function summarizeStoryline(
  pool: Pick<Pool, 'query'>,
  row: DayRow,
  model = LABEL_CONFIG.summaryModel,
): Promise<{ text: string; numbersOk: boolean; badNumbers: string[] }> {
  const [line] = (
    await pool.query(`SELECT title FROM storyline WHERE id = $1`, [row.storyline_id])
  ).rows;
  const { rows: inc } = await pool.query<{
    id: string;
    first_seen: Date;
    headline: string;
    reason: string | null;
  }>(
    `SELECT s.id, s.first_seen, l.reason,
            (SELECT a.title FROM article a WHERE a.story_id = s.id ORDER BY a.ts, a.gkg_record_id LIMIT 1) AS headline
       FROM stories s LEFT JOIN story_label_current l ON l.story_id = s.id
      WHERE s.id = ANY($1::uuid[]) ORDER BY s.first_seen`,
    [row.incident_ids],
  );
  const isNew = new Set(row.new_incident_ids);
  const baseline = fmtNum(Number(row.baseline_weekly));
  const trend = row.trend === 'steady' ? 'normal' : row.trend;
  const prompt = [
    `STORYLINE: ${line?.title ?? ''}`,
    `AS OF: ${row.day}`,
    `COUNTS: incidents in last 7 days = ${row.n7}; last 14 days = ${row.n14}; last 30 days = ${row.n30}; usual weekly rate = ${baseline}; trend = ${trend}; new since previous day = ${row.new_incident_ids.length}`,
    'INCIDENTS (date, reason, headline):',
    ...inc.map(
      (i) =>
        `- ${i.first_seen.toISOString().slice(0, 10)} ${i.reason ?? ''}${isNew.has(i.id) ? ' [new]' : ''}: ${i.headline}`,
    ),
  ].join('\n');

  const allowed = new Set<string>([
    String(row.n7),
    String(row.n14),
    String(row.n30),
    baseline,
    String(row.new_incident_ids.length),
    String(row.incident_ids.length),
    '7',
    '14',
    '30',
  ]);
  for (const d of [row.day, ...inc.map((i) => i.first_seen.toISOString().slice(0, 10))]) {
    const [y, m, dd] = d.split('-');
    for (const x of [y, m, dd, String(Number(m)), String(Number(dd))]) allowed.add(x);
  }
  // numbers inside the headlines themselves are facts the model may repeat
  for (const i of inc) for (const n of i.headline?.match(/\d+(?:\.\d+)?/g) ?? []) allowed.add(n);

  const r = await runClaude({ model, system: SYSTEM, prompt });
  const text = r.text.trim().replace(/\s+/g, ' ');
  const bad = numberCheck(text, allowed);
  await pool.query(
    `INSERT INTO storyline_summary (storyline_id, day, text, model, numbers_ok, bad_numbers, incident_ids)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [row.storyline_id, row.day, text, model, bad.length === 0, bad, row.incident_ids],
  );
  return { text, numbersOk: bad.length === 0, badNumbers: bad };
}
