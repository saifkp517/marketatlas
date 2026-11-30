/**
 * The daily brief. Code builds the skeleton from the day's saved storyline_day rows:
 *   - the top BRIEF_CONFIG.storylines storylines, escalating / new first, then by incidents in
 *     the last 7 days (n7)
 *   - for each: its title, a numbers line written by code (trend wording too), and its incident
 *     headlines numbered [1], [2]... (numbering runs across the whole brief)
 * Haiku fills one or two sentences per storyline, citing the numbers of that storyline's
 * headlines. The check (validate.ts) holds every sentence to a citation and every number to the
 * saved row; a failed brief is retried once, then stored flagged. No predictions, nothing the
 * headlines do not say (see WRITING_RULES).
 */
import type { Pool } from 'pg';
import type { Source } from '../../db/schema';
import { runClaude } from '../../llm/claude-cli';
import { LABEL_CONFIG } from '../labels/config';
import {
  DayRow,
  fmtNum,
  incidentFacts,
  pickIncidents,
  rowNumbers,
  sourceLine,
  toSources,
  trendWord,
} from './facts';
import {
  checkText,
  generateChecked,
  Llm,
  renderLinks,
  Usage,
  WRITING_RULES,
} from './validate';

export const BRIEF_CONFIG = {
  /** Storylines in a brief. */
  storylines: 3,
  /** Incident headlines shown per storyline (new ones first, then the most recent). */
  headlines: 8,
};

const SYSTEM = [
  'You write the sentences of a daily news-monitoring brief.',
  'You are given a few storylines, each with its saved numbers and its numbered incident headlines.',
  'For each storyline write one or two sentences saying what its headlines report.',
  'Cite only the headlines listed under that storyline.',
  ...WRITING_RULES,
  'Do not repeat the NUMBERS line; the reader already sees it.',
  'Answer with a JSON array of strings only, one string per storyline in the order given: ["...", "..."]',
].join('\n');

export interface BriefSection {
  storylineId: string;
  title: string;
  trend: string;
  numbers: string;
  /** The sentences with their [n] markers. */
  sentences: string;
}

export interface BriefResult {
  id: string;
  day: string;
  text: string;
  rendered: string;
  sections: BriefSection[];
  sources: Source[];
  storylineIds: string[];
  model: string;
  numbersOk: boolean;
  linksOk: boolean;
  problems: string[];
  attempts: number;
  usage: Usage;
}

interface Skeleton {
  row: DayRow & { title: string };
  sources: Source[];
  numbers: string;
  isNew: Set<string>;
}

/** The numbers line of a section, in code (trend wording included). */
export function numbersLine(r: DayRow): string {
  return `Incidents in the last 7 days: ${r.n7}; 14 days: ${r.n14}; 30 days: ${r.n30}. Usual weekly rate: ${fmtNum(Number(r.baseline_weekly))}. New since the previous day: ${r.new_incident_ids.length}. Trend: ${trendWord(r.trend)}.`;
}

/** The day's rows of live storylines, in brief order, at most `limit`. */
export async function topRows(
  pool: Pick<Pool, 'query'>,
  projectId: string,
  day: string,
  limit = BRIEF_CONFIG.storylines,
): Promise<(DayRow & { title: string })[]> {
  const { rows } = await pool.query(
    `SELECT d.storyline_id, d.day::text AS day, d.n7, d.n14, d.n30, d.baseline_weekly, d.trend,
            d.rule_version, d.incident_ids, d.new_incident_ids, l.title
       FROM storyline_day d JOIN storyline l ON l.id = d.storyline_id
      WHERE d.project_id = $1 AND d.day = $2::date AND l.merged_into IS NULL
        AND cardinality(d.incident_ids) > 0
      ORDER BY (d.trend IN ('escalating', 'new')) DESC, d.n7 DESC, d.storyline_id
      LIMIT $3`,
    [projectId, day, limit],
  );
  return rows;
}

function markdown(
  day: string,
  sections: BriefSection[],
  sources: Source[],
  withSources: boolean,
): string {
  const out = [`**Daily brief, ${day}**`];
  for (const s of sections)
    out.push(
      '',
      `**${s.title}**`,
      s.numbers,
      renderLinks(s.sentences, sources),
    );
  if (withSources) {
    out.push('', '**Sources**');
    for (const s of sources)
      out.push(`[${s.n}] ${s.date}: [${s.title}](${s.url})`);
  }
  return out.join('\n');
}

/** The brief as Discord shows it: inline links only, no source list. */
export const briefForDiscord = (b: BriefResult) =>
  markdown(b.day, b.sections, b.sources, false);

/**
 * Build, write and store the brief of `day`. Returns null when the day has no storyline with
 * incidents (nothing to say). A CLI error throws; the daily job logs it and the next run retries.
 */
export async function generateBrief(
  pool: Pick<Pool, 'query'>,
  projectId: string,
  day: string,
  opts: { llm?: Llm; model?: string } = {},
): Promise<BriefResult | null> {
  const llm = opts.llm ?? runClaude;
  const model = opts.model ?? LABEL_CONFIG.summaryModel;
  const rows = await topRows(pool, projectId, day);
  if (!rows.length) return null;
  const facts = await incidentFacts(
    pool,
    rows.flatMap((r) => r.incident_ids),
  );

  const sk: Skeleton[] = [];
  let n = 1;
  for (const row of rows) {
    const shown = pickIncidents(row, facts, BRIEF_CONFIG.headlines);
    const sources = toSources(shown, n);
    n += sources.length;
    sk.push({
      row,
      sources,
      numbers: numbersLine(row),
      isNew: new Set(
        row.new_incident_ids.map((id) => facts.get(id)?.storyId ?? id),
      ),
    });
  }
  const allSources = sk.flatMap((s) => s.sources);
  const byStory = new Map(
    [...facts.values()].map((f) => [f.storyId, f] as const),
  );

  const prompt = [
    `DATE: ${day}`,
    ...sk.flatMap((s, i) => [
      '',
      `STORYLINE ${i + 1}: ${s.row.title}`,
      `NUMBERS: incidents in the last 7 days = ${s.row.n7}; last 14 days = ${s.row.n14}; last 30 days = ${s.row.n30}; usual weekly rate = ${fmtNum(Number(s.row.baseline_weekly))}; trend = ${trendWord(s.row.trend)}; new since the previous day = ${s.row.new_incident_ids.length}`,
      'HEADLINES ([new] = new since the previous day):',
      ...s.sources.map((src) =>
        sourceLine(src, byStory.get(src.storyId)!, s.isNew.has(src.storyId)),
      ),
    ]),
  ].join('\n');

  const out = await generateChecked(
    llm,
    { model, system: SYSTEM, prompt },
    (reply) => {
      let arr: unknown[] = [];
      try {
        const a = reply.indexOf('[');
        const b = reply.lastIndexOf(']');
        arr = JSON.parse(reply.slice(a, b + 1)) as unknown[];
        if (!Array.isArray(arr)) throw new Error('not an array');
      } catch {
        return {
          value: sk.map(() => ''),
          numbersOk: false,
          linksOk: false,
          problems: ['the reply is not a JSON array of strings'],
        };
      }
      const problems: string[] = [];
      if (arr.length !== sk.length)
        problems.push(
          `expected ${sk.length} strings, one per storyline, got ${arr.length}`,
        );
      let numbersOk = arr.length === sk.length;
      let linksOk = numbersOk;
      const value = sk.map((s, i) => {
        const c = checkText({
          text: typeof arr[i] === 'string' ? (arr[i] as string) : '',
          sources: s.sources,
          rowNumbers: rowNumbers(s.row),
          dates: [day],
        });
        numbersOk &&= c.numbersOk;
        linksOk &&= c.linksOk;
        problems.push(...c.problems.map((p) => `storyline ${i + 1}: ${p}`));
        return c.text;
      });
      return { value, numbersOk, linksOk, problems };
    },
  );

  const sections: BriefSection[] = sk.map((s, i) => ({
    storylineId: s.row.storyline_id,
    title: s.row.title,
    trend: trendWord(s.row.trend),
    numbers: s.numbers,
    sentences: out.value[i],
  }));
  const text = sections
    .map((s) => `${s.title}\n${s.numbers}\n${s.sentences}`)
    .join('\n\n');
  const rendered = markdown(day, sections, allSources, true);
  const { rows: saved } = await pool.query<{ id: string }>(
    `INSERT INTO brief (project_id, day, text, rendered, sections, sources, storyline_ids, model,
                        numbers_ok, links_ok, problems, attempts, usage)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) RETURNING id`,
    [
      projectId,
      day,
      text,
      rendered,
      JSON.stringify(sections),
      JSON.stringify(allSources),
      sections.map((s) => s.storylineId),
      out.model,
      out.numbersOk,
      out.linksOk,
      out.problems,
      out.attempts,
      JSON.stringify(out.usage),
    ],
  );
  return {
    id: saved[0].id,
    day,
    text,
    rendered,
    sections,
    sources: allSources,
    storylineIds: sections.map((s) => s.storylineId),
    model: out.model,
    numbersOk: out.numbersOk,
    linksOk: out.linksOk,
    problems: out.problems,
    attempts: out.attempts,
    usage: out.usage,
  };
}
