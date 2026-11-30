/**
 * Agent answers: "what is new in <storyline> since <day>?"
 *   1. pick     one Haiku call chooses the storyline (from the live storyline titles) and the
 *               "since" day; code validates both and defaults the day to yesterday
 *   2. diff     code compares the saved storyline_day rows of the two days by primary key
 *               (diff.ts): added incidents, count changes, trend, rule version
 *   3. write    Haiku writes the answer from that diff, citing the numbered headlines
 * The answer goes through the shared check (validate.ts) and is stored append-only in
 * agent_answer. If the since day has no saved row the answer says so: history is never
 * recomputed. Answers that need no model (no match, no history, nothing changed) are written
 * by code.
 */
import { STORY_ROOTS } from '../storylines/sql';
import type { Pool } from 'pg';
import type { Source } from '../../db/schema';
import { runClaude } from '../../llm/claude-cli';
import { LABEL_CONFIG } from '../labels/config';
import { DayDiff, diffRows, latestRow, savedDays, savedRow } from './diff';
import {
  fmtNum,
  IncidentFact,
  incidentFacts,
  sourceLine,
  toSources,
  trendWord,
} from './facts';
import {
  checkText,
  generateChecked,
  Llm,
  Usage,
  WRITING_RULES,
} from './validate';

export const ASK_CONFIG = {
  /** Storyline titles offered to the picker. */
  maxStorylines: 60,
  /** Added / removed headlines shown to the writer, most recent first. */
  maxHeadlines: 12,
  maxQuestion: 500,
};

const PICK_SYSTEM = [
  'You route a question about news storylines.',
  "Given today's date, a numbered list of storylines and a question, say which storyline the question is about and since which day it asks for changes.",
  'Answer with JSON only: {"storyline": <number from the list, or null if none fits>, "since": "YYYY-MM-DD" or null}',
  'since is null when the question names no day; "since Monday" means the most recent Monday before today.',
].join('\n');

const WRITE_SYSTEM = [
  'You answer a question about how one news storyline changed between two saved days (2-4 sentences).',
  'You are given the saved numbers of both days, which incidents were added, and which are no longer counted, with numbered headlines.',
  ...WRITING_RULES,
  'Say the trend as given (escalating / new / normal). Plain text, no lists, no preamble.',
].join('\n');

export interface AnswerResult {
  id: string;
  outcome: 'answered' | 'no_storyline' | 'no_history' | 'no_change';
  storylineId: string | null;
  sinceDay: string | null;
  toDay: string | null;
  text: string;
  rendered: string;
  sources: Source[];
  numbersOk: boolean;
  linksOk: boolean;
  problems: string[];
  attempts: number;
  usage: Usage;
}

const isDay = (s: unknown): s is string =>
  typeof s === 'string' &&
  /^\d{4}-\d{2}-\d{2}$/.test(s) &&
  new Date(s + 'T00:00:00Z').toISOString().slice(0, 10) === s;

const addDays = (day: string, n: number) =>
  new Date(Date.parse(day + 'T00:00:00Z') + n * 86_400_000)
    .toISOString()
    .slice(0, 10);

/** Reads the picker's JSON; anything unusable becomes null / the default day. */
export function parsePick(
  reply: string,
  count: number,
  today: string,
): { index: number | null; since: string } {
  let index: number | null = null;
  let since: string | null = null;
  try {
    const o = JSON.parse(
      reply.slice(reply.indexOf('{'), reply.lastIndexOf('}') + 1),
    );
    const i = Number(o?.storyline);
    if (Number.isInteger(i) && i >= 1 && i <= count) index = i - 1;
    if (isDay(o?.since)) since = o.since;
  } catch {
    // unusable reply: no storyline, default day
  }
  // a day that is not before today cannot be "since": use the default
  if (!since || since >= today) since = addDays(today, -1);
  return { index, since };
}

/** Numbers of both rows and of the diff, as the writer may state them. */
export function diffNumbers(d: DayDiff, shown: number): string[] {
  const out = [
    d.from.n7,
    d.from.n14,
    d.from.n30,
    d.to.n7,
    d.to.n14,
    d.to.n30,
    Math.abs(d.delta.n7),
    Math.abs(d.delta.n14),
    Math.abs(d.delta.n30),
    d.added.length,
    d.removed.length,
    shown,
    d.from.incident_ids.length,
    d.to.incident_ids.length,
  ].map(String);
  for (const b of [d.from.baseline_weekly, d.to.baseline_weekly])
    out.push(fmtNum(Number(b)));
  for (const v of [d.ruleVersion.from, d.ruleVersion.to])
    if (v !== null) out.push(String(v));
  return [...out, '7', '14', '30'];
}

const change = (x: number) =>
  x === 0 ? 'unchanged' : `${x > 0 ? 'up' : 'down'} by ${Math.abs(x)}`;

function numbersBlock(
  d: DayDiff,
  shownAdded: number,
  shownRemoved: number,
): string {
  const rule =
    d.ruleVersion.from === d.ruleVersion.to
      ? `escalation rule version ${d.ruleVersion.to} on both days`
      : `escalation rule version ${d.ruleVersion.from} on ${d.sinceDay}, ${d.ruleVersion.to} on ${d.toDay}`;
  return [
    `incidents in the last 7 days: ${d.from.n7} on ${d.sinceDay}, ${d.to.n7} on ${d.toDay} (${change(d.delta.n7)})`,
    `last 14 days: ${d.from.n14} then ${d.to.n14} (${change(d.delta.n14)})`,
    `last 30 days: ${d.from.n30} then ${d.to.n30} (${change(d.delta.n30)})`,
    `usual weekly rate: ${fmtNum(Number(d.from.baseline_weekly))} then ${fmtNum(Number(d.to.baseline_weekly))}`,
    `trend: ${trendWord(d.trend.from)} on ${d.sinceDay}, ${trendWord(d.trend.to)} on ${d.toDay}`,
    rule,
    `incidents added since ${d.sinceDay}: ${d.added.length} (${shownAdded} listed)`,
    `incidents no longer counted: ${d.removed.length} (${shownRemoved} listed)`,
  ].join('; ');
}

export async function ask(
  pool: Pick<Pool, 'query'>,
  projectId: string,
  question: string,
  opts: { llm?: Llm; model?: string; now?: Date; userId?: string | null } = {},
): Promise<AnswerResult> {
  const llm = opts.llm ?? runClaude;
  const model = opts.model ?? LABEL_CONFIG.summaryModel;
  const now = opts.now ?? new Date();
  const today = now.toISOString().slice(0, 10);
  const q = question.trim().slice(0, ASK_CONFIG.maxQuestion);
  let usage: Usage = {};
  let calls = 0;
  const count = (u?: Usage) => {
    calls++;
    for (const [k, v] of Object.entries(u ?? {}))
      usage[k] = (usage[k] ?? 0) + v;
  };

  // 1. pick the storyline and the since day
  // each storyline with its 3 newest incident headlines: a title alone can be too vague to match
  const { rows: lines } = await pool.query<{
    id: string;
    title: string;
    recent: string[] | null;
  }>(
    `WITH RECURSIVE ${STORY_ROOTS}
     SELECT l.id, l.title,
            (SELECT array_agg(h ORDER BY fs DESC) FROM (
               SELECT DISTINCT s.id, s.first_seen AS fs,
                      (SELECT a.title FROM article a WHERE a.story_id = s.id ORDER BY a.ts, a.gkg_record_id LIMIT 1) AS h
                 FROM storyline_story m
                 JOIN story_root r ON r.id = m.story_id
                 JOIN stories s ON s.id = r.root
                 JOIN story_label_current lab ON lab.story_id = s.id AND lab.label = 'incident'
                WHERE m.storyline_id = l.id AND m.removed_at IS NULL) x
             WHERE h IS NOT NULL) AS recent
       FROM storyline l
      WHERE l.project_id = $1 AND l.merged_into IS NULL
      ORDER BY (SELECT max(d.day) FROM storyline_day d WHERE d.storyline_id = l.id) DESC NULLS LAST,
               l.created_at
      LIMIT $2`,
    [projectId, ASK_CONFIG.maxStorylines],
  );
  let index: number | null = null;
  let since = addDays(today, -1);
  if (lines.length) {
    const weekday = now.toLocaleDateString('en-US', {
      weekday: 'long',
      timeZone: 'UTC',
    });
    const r = await llm({
      model,
      system: PICK_SYSTEM,
      prompt: [
        `TODAY: ${today} (${weekday})`,
        'STORYLINES:',
        ...lines.map(
          (l, i) =>
            `${i + 1}. ${l.title}` +
            (l.recent?.length
              ? `\n   recent: ${l.recent.slice(0, 3).join(' | ')}`
              : ''),
        ),
        `QUESTION: ${q}`,
      ].join('\n'),
    });
    count(r.usage);
    ({ index, since } = parsePick(r.text, lines.length, today));
  }

  const save = async (
    a: Omit<
      AnswerResult,
      'id' | 'attempts' | 'usage' | 'rendered' | 'sources'
    > &
      Partial<Pick<AnswerResult, 'rendered' | 'sources'>> & {
        facts?: unknown;
        model?: string | null;
      },
  ): Promise<AnswerResult> => {
    const sources = a.sources ?? [];
    const rendered = a.rendered ?? a.text;
    const { rows } = await pool.query<{ id: string }>(
      `INSERT INTO agent_answer (project_id, question, storyline_id, since_day, to_day, outcome, facts, text,
                                 rendered, sources, model, numbers_ok, links_ok, problems, attempts, usage, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17) RETURNING id`,
      [
        projectId,
        q,
        a.storylineId,
        a.sinceDay,
        a.toDay,
        a.outcome,
        a.facts ? JSON.stringify(a.facts) : null,
        a.text,
        rendered,
        JSON.stringify(sources),
        a.model ?? null,
        a.numbersOk,
        a.linksOk,
        a.problems,
        calls,
        JSON.stringify(usage),
        opts.userId ?? null,
      ],
    );
    return { ...a, id: rows[0].id, rendered, sources, attempts: calls, usage };
  };
  const codeAnswer = (
    outcome: AnswerResult['outcome'],
    text: string,
    f: {
      storylineId?: string | null;
      sinceDay?: string | null;
      toDay?: string | null;
      facts?: unknown;
    } = {},
  ) =>
    save({
      outcome,
      storylineId: f.storylineId ?? null,
      sinceDay: f.sinceDay ?? null,
      toDay: f.toDay ?? null,
      facts: f.facts,
      text,
      model: null,
      numbersOk: true,
      linksOk: true,
      problems: [],
    });

  if (index === null) {
    const names = lines
      .slice(0, 10)
      .map((l) => `"${l.title}"`)
      .join('; ');
    return codeAnswer(
      'no_storyline',
      lines.length
        ? `I could not tell which storyline the question is about. Storylines in this project: ${names}.`
        : 'This project has no storylines yet.',
    );
  }
  const line = lines[index];

  // 2. diff the two saved rows
  const from = await savedRow(pool, line.id, since);
  if (!from) {
    const days = await savedDays(pool, line.id);
    return codeAnswer(
      'no_history',
      `There is no saved row for "${line.title}" on ${since}, so I cannot say what changed since then.` +
        (days.length
          ? ` Days with a saved row: ${days.join(', ')}.`
          : ' It has no saved rows yet.'),
      { storylineId: line.id, sinceDay: since },
    );
  }
  const to = (await latestRow(pool, line.id))!;
  if (to.day <= from.day)
    return codeAnswer(
      'no_change',
      `The latest saved row for "${line.title}" is ${to.day}, so there is nothing newer than ${since} to compare.`,
      { storylineId: line.id, sinceDay: from.day, toDay: to.day },
    );
  const d = await diffRows(pool, from, to);
  const base = {
    storylineId: line.id,
    sinceDay: d.sinceDay,
    toDay: d.toDay,
    facts: d,
  };
  if (!d.added.length && !d.removed.length)
    return codeAnswer(
      'no_change',
      `No incidents were added to or removed from "${line.title}" between ${d.sinceDay} and ${d.toDay}. ` +
        `Incidents in the last 7 days: ${d.from.n7} then ${d.to.n7}; trend ${trendWord(d.trend.from)} then ${trendWord(d.trend.to)}.`,
      base,
    );

  // 3. write the answer from the diff
  const facts = await incidentFacts(pool, [...d.added, ...d.removed]);
  const newest = (ids: string[]) =>
    ids
      .map((id) => facts.get(id))
      .filter((f): f is IncidentFact => !!f)
      .sort(
        (a, b) =>
          b.at.localeCompare(a.at) || a.storyId.localeCompare(b.storyId),
      )
      .slice(0, ASK_CONFIG.maxHeadlines)
      .reverse();
  const added = newest(d.added);
  const removed = newest(d.removed);
  const addedSrc = toSources(added, 1);
  const removedSrc = toSources(removed, addedSrc.length + 1);
  const sources = [...addedSrc, ...removedSrc];
  const prompt = [
    `STORYLINE: ${line.title}`,
    `QUESTION: ${q}`,
    `NUMBERS: ${numbersBlock(d, added.length, removed.length)}`,
    `ADDED SINCE ${d.sinceDay} (oldest first):`,
    ...(addedSrc.length
      ? addedSrc.map((s, i) => sourceLine(s, added[i], false))
      : ['(none)']),
    'NO LONGER COUNTED:',
    ...(removedSrc.length
      ? removedSrc.map((s, i) => sourceLine(s, removed[i], false))
      : ['(none)']),
  ].join('\n');
  const rowNums = diffNumbers(d, Math.max(added.length, removed.length));

  const out = await generateChecked(
    llm,
    { model, system: WRITE_SYSTEM, prompt },
    (reply) => {
      const c = checkText({
        text: reply,
        sources,
        rowNumbers: rowNums,
        dates: [d.sinceDay, d.toDay],
      });
      return { value: c, ...c };
    },
  );
  // generateChecked made out.attempts calls; the pick call was counted above
  calls += out.attempts;
  for (const [k, v] of Object.entries(out.usage))
    usage[k] = (usage[k] ?? 0) + v;
  return save({
    outcome: 'answered',
    ...base,
    text: out.value.text,
    rendered: out.value.rendered,
    sources,
    model: out.model,
    numbersOk: out.numbersOk,
    linksOk: out.linksOk,
    problems: out.problems,
  });
}
