/**
 * The daily brief. Code builds the skeleton from the day's ranking of incident stories
 * (stories/ranked.ts, the Stories tab):
 *   - the top BRIEF_CONFIG.stories stories of the day
 *   - for each: its founding headline as the title, a numbers line written by code (headlines,
 *     outlets, rank, coverage and momentum wording), and its headlines numbered [1], [2]...
 *     (numbering runs across the whole brief)
 * Haiku fills one or two sentences per story, citing the numbers of that story's headlines.
 * The check (validate.ts) holds every sentence to a citation and every number to the saved
 * ranking; a failed brief is retried once, then stored flagged. No predictions, nothing the
 * headlines do not say (see WRITING_RULES).
 */
import type { Pool } from 'pg';
import type { SnapshotLabels, Source } from '../../db/schema';
import { runClaude } from '../../llm/claude-cli';
import { LABEL_CONFIG } from '../labels/config';
import { dayEnd, rankedStories, type RankedStory } from '../stories/ranked';
import { STORY_ROOTS } from '../stories/roots';
import {
  checkText,
  generateChecked,
  Llm,
  renderLinks,
  Usage,
  WRITING_RULES,
} from './validate';

export const BRIEF_CONFIG = {
  /** Stories in a brief. */
  stories: 3,
  /** Headlines shown per story (those of the day first, then the most recent). */
  headlines: 8,
};

const DAY_MS = 86_400_000;

const SYSTEM = [
  'You write the sentences of a daily news-monitoring brief.',
  'You are given a few top news stories, each with its saved numbers and its numbered headlines.',
  'For each story write one or two sentences saying what its headlines report.',
  'Cite only the headlines listed under that story.',
  ...WRITING_RULES,
  'Do not repeat the NUMBERS line; the reader already sees it.',
  'Answer with a JSON array of strings only, one string per story in the order given: ["...", "..."]',
].join('\n');

export interface BriefSection {
  storyId: string;
  title: string;
  /** Coverage, momentum and focus of the story on the day. */
  labels: SnapshotLabels;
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
  model: string;
  numbersOk: boolean;
  linksOk: boolean;
  problems: string[];
  attempts: number;
  usage: Usage;
}

/** One headline of a story as the writer sees it. */
interface Headline {
  date: string;
  title: string;
  url: string;
  /** Arrived on the day of the brief. */
  isNew: boolean;
}

interface Skeleton {
  story: RankedStory;
  title: string;
  headlines: Headline[];
  sources: Source[];
  numbers: string;
}

const lower = (s: string) => s.toLowerCase();

/** The numbers line of a section, in code (label wording included). */
export function numbersLine(s: RankedStory, total: number): string {
  const l = s.labels;
  const surge =
    l.momentum === 'SURGING' && l.momentumMultiple != null
      ? ` (about ${l.momentumMultiple < 10 ? l.momentumMultiple.toFixed(1) : Math.round(l.momentumMultiple)}x its earlier share)`
      : '';
  const before =
    s.previousRank === null
      ? 'New in the ranking'
      : `Rank the day before: ${s.previousRank}`;
  return `Headlines: ${s.headlines} from ${s.outlets} outlets. Rank ${s.rank} of ${total} incident stories. ${before}. Coverage: ${lower(l.coverage)}. Momentum: ${lower(l.momentum)}${surge}.`;
}

/** Numbers of a section the text may use: its counts, ranks and the window size. */
export function sectionNumbers(
  s: RankedStory,
  total: number,
  shown: number,
): string[] {
  const out = [s.headlines, s.outlets, s.rank, total, shown];
  if (s.previousRank !== null) out.push(s.previousRank);
  const m = s.labels.momentumMultiple;
  if (s.labels.momentum === 'SURGING' && m != null)
    out.push(m < 10 ? Number(m.toFixed(1)) : Math.round(m));
  return out.map(String);
}

/** The top incident stories of the day, best first. */
export async function topStories(
  pool: Pick<Pool, 'query'>,
  projectId: string,
  day: string,
  limit = BRIEF_CONFIG.stories,
): Promise<{ stories: RankedStory[]; total: number }> {
  const r = await rankedStories(pool, projectId, {
    asOf: day,
    limit,
    incidentsOnly: true,
  });
  return { stories: r.stories, total: r.total };
}

/**
 * The headlines to show for each story (originals only, merged stories followed to their root,
 * up to the end of `day`): the day's own first, then the most recent, oldest first when shown.
 */
export async function storyHeadlines(
  pool: Pick<Pool, 'query'>,
  projectId: string,
  storyIds: string[],
  day: string,
  cap = BRIEF_CONFIG.headlines,
): Promise<Map<string, Headline[]>> {
  const end = dayEnd(day);
  const { rows } = await pool.query<{
    story_id: string;
    ts: Date;
    title: string;
    url: string;
  }>(
    `WITH RECURSIVE ${STORY_ROOTS}
     SELECT story_id, ts, title, url FROM (
       SELECT r.root AS story_id, a.ts, a.title, a.url,
              row_number() OVER (PARTITION BY r.root
                ORDER BY (a.ts >= $4::timestamptz) DESC, a.ts DESC, a.gkg_record_id) AS rk
         FROM story_root r
         JOIN article a ON a.story_id = r.id AND a.project_id = $1
        WHERE r.root = ANY($2::uuid[]) AND a.duplicate_of IS NULL
          AND a.ts IS NOT NULL AND a.ts < $3::timestamptz) t
      WHERE rk <= $5
      ORDER BY story_id, ts, title`,
    [
      projectId,
      storyIds,
      new Date(end).toISOString(),
      new Date(end - DAY_MS).toISOString(),
      cap,
    ],
  );
  const out = new Map<string, Headline[]>();
  for (const r of rows) {
    const list = out.get(r.story_id) ?? [];
    list.push({
      date: r.ts.toISOString().slice(0, 10),
      title: r.title,
      url: r.url,
      isNew: r.ts.getTime() >= end - DAY_MS,
    });
    out.set(r.story_id, list);
  }
  return out;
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
 * Build, write and store the brief of `day`. Returns null when the day has no incident story
 * (nothing to say). A CLI error throws; the daily job logs it and the next run retries.
 */
export async function generateBrief(
  pool: Pick<Pool, 'query'>,
  projectId: string,
  day: string,
  opts: { llm?: Llm; model?: string } = {},
): Promise<BriefResult | null> {
  const llm = opts.llm ?? runClaude;
  const model = opts.model ?? LABEL_CONFIG.summaryModel;
  const { stories, total } = await topStories(pool, projectId, day);
  if (!stories.length) return null;
  const heads = await storyHeadlines(
    pool,
    projectId,
    stories.map((s) => s.id),
    day,
  );

  const sk: Skeleton[] = [];
  let n = 1;
  for (const story of stories) {
    const headlines = heads.get(story.id) ?? [];
    const sources = headlines.map((h, i): Source => ({
      n: n + i,
      storyId: story.id,
      url: h.url,
      title: h.title,
      date: h.date,
    }));
    n += sources.length;
    sk.push({
      story,
      title: story.headline?.title ?? headlines[0]?.title ?? '(no headline)',
      headlines,
      sources,
      numbers: numbersLine(story, total),
    });
  }
  const allSources = sk.flatMap((s) => s.sources);

  const prompt = [
    `DATE: ${day}`,
    ...sk.flatMap((s, i) => [
      '',
      `STORY ${i + 1}: ${s.title}`,
      `NUMBERS: headlines = ${s.story.headlines}; outlets = ${s.story.outlets}; rank = ${s.story.rank} of ${total} incident stories; ${
        s.story.previousRank === null
          ? 'new in the ranking'
          : `rank the day before = ${s.story.previousRank}`
      }; coverage = ${lower(s.story.labels.coverage)}; momentum = ${lower(s.story.labels.momentum)}`,
      'HEADLINES ([new] = arrived on the day of the brief):',
      ...s.sources.map(
        (src, j) =>
          `[${src.n}] ${src.date}${s.headlines[j].isNew ? ' [new]' : ''}: ${src.title}`,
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
          `expected ${sk.length} strings, one per story, got ${arr.length}`,
        );
      let numbersOk = arr.length === sk.length;
      let linksOk = numbersOk;
      const value = sk.map((s, i) => {
        const c = checkText({
          text: typeof arr[i] === 'string' ? (arr[i] as string) : '',
          sources: s.sources,
          rowNumbers: sectionNumbers(s.story, total, s.sources.length),
          dates: [day],
        });
        numbersOk &&= c.numbersOk;
        linksOk &&= c.linksOk;
        problems.push(...c.problems.map((p) => `story ${i + 1}: ${p}`));
        return c.text;
      });
      return { value, numbersOk, linksOk, problems };
    },
  );

  const sections: BriefSection[] = sk.map((s, i) => ({
    storyId: s.story.id,
    title: s.title,
    labels: s.story.labels,
    numbers: s.numbers,
    sentences: out.value[i],
  }));
  const text = sections
    .map((s) => `${s.title}\n${s.numbers}\n${s.sentences}`)
    .join('\n\n');
  const rendered = markdown(day, sections, allSources, true);
  const { rows: saved } = await pool.query<{ id: string }>(
    `INSERT INTO brief (project_id, day, text, rendered, sections, sources, model,
                        numbers_ok, links_ok, problems, attempts, usage)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING id`,
    [
      projectId,
      day,
      text,
      rendered,
      JSON.stringify(sections),
      JSON.stringify(allSources),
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
    model: out.model,
    numbersOk: out.numbersOk,
    linksOk: out.linksOk,
    problems: out.problems,
    attempts: out.attempts,
    usage: out.usage,
  };
}
