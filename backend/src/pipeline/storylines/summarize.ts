/**
 * Storyline summaries through the claude CLI, built from a saved daily row, never from raw
 * articles: the row's counts and trend plus the founding headline of its incident stories,
 * numbered [1], [2]... Facts only: no predictions, no confirmation beyond what the headlines say.
 *
 * The reply goes through the shared check (agent/validate.ts): every number from the row, a
 * date or a cited headline, every sentence cited; [n] becomes the headline link. One retry,
 * then the result is stored flagged.
 */
import type { Pool } from 'pg';
import { runClaude } from '../../llm/claude-cli';
import {
  DayRow,
  fmtNum,
  incidentFacts,
  pickIncidents,
  rowNumbers,
  sourceLine,
  toSources,
  trendWord,
} from '../agent/facts';
import {
  checkText,
  generateChecked,
  Llm,
  numberCheck,
  WRITING_RULES,
} from '../agent/validate';
import { LABEL_CONFIG } from '../labels/config';

export type { DayRow };
export { numberCheck };

/** Incidents of a row shown to the model (new ones first, then the most recent). */
export const SUMMARY_HEADLINES = 20;

const SYSTEM = [
  'You write a short situation summary (2-3 sentences) of one ongoing news storyline, for a reader who wants to know what is going on.',
  'You are given its saved counts and its numbered incident headlines.',
  'Lead with what is happening now: the latest events, who did what, where. Then one sentence of how it got here, if the earlier headlines add something.',
  'Do not recite the counts, the usual rate or the trend: the page shows them next to your text. Never say "the storyline", "incidents" or "headlines"; write about the events.',
  'Write dates as "27 Nov", not 2026-11-27. Merge headlines that report the same event into one clause.',
  ...WRITING_RULES,
  'Plain text, no lists, no preamble.',
].join('\n');

export interface Summary {
  text: string;
  rendered: string;
  numbersOk: boolean;
  linksOk: boolean;
  badNumbers: string[];
  problems: string[];
}

export async function summarizeStoryline(
  pool: Pick<Pool, 'query'>,
  row: DayRow,
  model = LABEL_CONFIG.summaryModel,
  llm: Llm = runClaude,
): Promise<Summary> {
  const [line] = (
    await pool.query(`SELECT title FROM storyline WHERE id = $1`, [
      row.storyline_id,
    ])
  ).rows;
  const facts = await incidentFacts(pool, row.incident_ids);
  const shown = pickIncidents(row, facts, SUMMARY_HEADLINES);
  const sources = toSources(shown);
  const isNew = new Set(
    row.new_incident_ids.map((id) => facts.get(id)?.storyId ?? id),
  );
  const baseline = fmtNum(Number(row.baseline_weekly));
  const prompt = [
    `STORYLINE: ${line?.title ?? ''}`,
    `AS OF: ${row.day}`,
    `NUMBERS: incidents in the last 7 days = ${row.n7}; last 14 days = ${row.n14}; last 30 days = ${row.n30}; usual weekly rate = ${baseline}; trend = ${trendWord(row.trend)}; new since the previous day = ${row.new_incident_ids.length}`,
    'HEADLINES (the incidents behind these numbers, oldest first; [new] = new since the previous day):',
    ...sources.map((s, i) => sourceLine(s, shown[i], isNew.has(s.storyId))),
  ].join('\n');

  const out = await generateChecked(
    llm,
    { model, system: SYSTEM, prompt },
    (reply) => {
      const c = checkText({
        text: reply,
        sources,
        rowNumbers: rowNumbers(row),
        dates: [row.day, ...sources.map((x) => x.date.slice(0, 10))],
      });
      return { value: c, ...c };
    },
  );
  const c = out.value;
  await pool.query(
    `INSERT INTO storyline_summary (storyline_id, day, text, rendered, sources, model, numbers_ok, links_ok, bad_numbers, problems, incident_ids)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
    [
      row.storyline_id,
      row.day,
      c.text,
      c.rendered,
      JSON.stringify(sources),
      model,
      out.numbersOk,
      out.linksOk,
      c.badNumbers,
      out.problems,
      row.incident_ids,
    ],
  );
  return {
    text: c.text,
    rendered: c.rendered,
    numbersOk: out.numbersOk,
    linksOk: out.linksOk,
    badNumbers: c.badNumbers,
    problems: out.problems,
  };
}
