/**
 * The opening message of a project's chat: the latest brief in plain words. Pre-written after
 * pipeline passes (OpeningService) and stored in project_opening, so the project page shows it
 * at once.
 *
 * Code picks the stories: the day's top incident stories (the brief's ranking, brief.ts), or the
 * top stories by headlines when nothing is labeled yet, and numbers their headlines [1], [2]...
 * When a stored brief covers the day, its cited sentences go in too. Haiku then writes:
 *   - summary: a few plain sentences on what is happening, each citing the [n] it rests on
 *   - why: one line on why it matters to this user, from the project's brief (the interview);
 *     kept apart from the cited facts and worded as relevance, not fact
 *   - questions: 3 short follow-up questions for the chat
 * The check holds every [n] to the numbered headlines and every sentence to a citation; a failed
 * reply is retried once, then stored flagged.
 */
import type { Pool } from 'pg';
import type { Source } from '../../db/schema';
import { runClaude } from '../../llm/claude-cli';
import { LABEL_CONFIG } from '../labels/config';
import { rankedStories } from '../stories/ranked';
import { BRIEF_CONFIG, storyHeadlines, topStories } from './brief';
import { generateChecked, type Llm, WRITING_RULES } from './validate';

type Q = Pick<Pool, 'query'>;

export const OPENING_CONFIG = {
  /** Headlines per story the writer sees. */
  headlines: 5,
};

export interface OpeningStory {
  storyId: string;
  title: string;
  headlines: number;
}

export interface Opening {
  projectId: string;
  day: string;
  summary: string;
  why: string;
  questions: string[];
  stories: OpeningStory[];
  sources: Source[];
  ok: boolean;
  problems: string[];
  model: string;
  createdAt: string;
}

const SYSTEM = [
  'You write the opening message of a news-monitoring chat for one user.',
  'You get: what the user told us about themselves and what they watch (their brief), the top news stories with numbered headlines, and sometimes a short brief already written about them.',
  'Write for a busy reader, in plain words, like a knowledgeable colleague. No jargon, no headline lists.',
  'Answer with JSON only: {"summary": "...", "why": "...", "questions": ["...", "...", "..."]}',
  '- summary: 3 to 5 sentences on what is happening. Every sentence ends with the [n] numbers of the headlines it rests on. Only what the headlines say.',
  '- why: ONE sentence on why this matters for this user, drawn from their brief. No [n] numbers. Word it as relevance ("This matters for you because..."), not as a new fact.',
  '- questions: 3 short questions the user would want to ask next about these stories (under 70 characters each).',
  ...WRITING_RULES,
].join('\n');

/** The day of the project's latest headline (YYYY-MM-DD), or null with no headlines. */
async function latestDay(pool: Q, projectId: string): Promise<string | null> {
  const { rows } = await pool.query<{ t: Date | null }>(
    `SELECT max(ts) AS t FROM article WHERE project_id = $1`,
    [projectId],
  );
  return rows[0]?.t ? rows[0].t.toISOString().slice(0, 10) : null;
}

/** Writes and stores the opening. Null when the project has no story yet. */
export async function buildOpening(
  pool: Q,
  projectId: string,
  opts: { llm?: Llm; model?: string } = {},
): Promise<Opening | null> {
  const day = await latestDay(pool, projectId);
  if (!day) return null;
  // the brief's ranking (incident stories); before labels arrive, the biggest stories by headlines
  let { stories } = await topStories(pool, projectId, day);
  if (!stories.length)
    stories = (
      await rankedStories(pool, projectId, {
        asOf: day,
        limit: BRIEF_CONFIG.stories,
        incidentsOnly: false,
      })
    ).stories;
  if (!stories.length) return null;
  const heads = await storyHeadlines(
    pool,
    projectId,
    stories.map((s) => s.id),
    day,
    OPENING_CONFIG.headlines,
  );
  const { rows: pr } = await pool.query<{
    name: string;
    description: string | null;
  }>(`SELECT name, description FROM project WHERE id = $1`, [projectId]);
  const { rows: br } = await pool.query<{
    sections: { storyId: string; sentences: string }[];
  }>(
    `SELECT sections FROM brief WHERE project_id = $1 AND day = $2 ORDER BY created_at DESC LIMIT 1`,
    [projectId, day],
  );
  const briefOf = new Map(
    (br[0]?.sections ?? []).map((s) => [s.storyId, s.sentences]),
  );

  const sources: Source[] = [];
  const top: OpeningStory[] = [];
  const blocks: string[] = [];
  for (const [i, s] of stories.entries()) {
    const hs = heads.get(s.id) ?? [];
    const title =
      s.headline?.title ?? hs[hs.length - 1]?.title ?? '(no headline)';
    top.push({ storyId: s.id, title, headlines: s.headlines });
    const lines = hs.map((h) => {
      const n = sources.length + 1;
      sources.push({
        n,
        storyId: s.id,
        url: h.url,
        title: h.title,
        date: h.date,
      });
      return `[${n}] ${h.date}: ${h.title}`;
    });
    blocks.push(
      '',
      `STORY ${i + 1}: ${title} (${s.headlines} headlines)`,
      ...lines,
    );
  }
  const prompt = [
    `PROJECT: ${pr[0]?.name ?? ''}`,
    `USER'S BRIEF: ${pr[0]?.description?.trim() || '(none given)'}`,
    `DATE OF THE LATEST HEADLINE: ${day}`,
    ...blocks,
    ...(briefOf.size
      ? [
          '',
          'ALREADY WRITTEN (cited sentences of the daily brief; numbers there are NOT the ones above, so re-cite):',
          ...stories
            .map((s) => briefOf.get(s.id))
            .filter(Boolean)
            .map((t) => `- ${String(t).replace(/\[\d+\]/g, '')}`),
        ]
      : []),
  ].join('\n');

  const model = opts.model ?? LABEL_CONFIG.summaryModel;
  const out = await generateChecked(
    opts.llm ?? runClaude,
    { model, system: SYSTEM, prompt },
    (reply) => checkOpening(reply, sources.length),
  );
  const o: Opening = {
    projectId,
    day,
    ...out.value,
    stories: top,
    sources,
    ok: out.numbersOk && out.linksOk,
    problems: out.problems,
    model: out.model,
    createdAt: new Date().toISOString(),
  };
  await pool.query(
    `INSERT INTO project_opening (project_id, day, summary, why, questions, stories, sources, ok, problems, model, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, now())
     ON CONFLICT (project_id) DO UPDATE SET day = excluded.day, summary = excluded.summary, why = excluded.why,
       questions = excluded.questions, stories = excluded.stories, sources = excluded.sources, ok = excluded.ok,
       problems = excluded.problems, model = excluded.model, created_at = excluded.created_at`,
    [
      projectId,
      day,
      o.summary,
      o.why,
      o.questions,
      JSON.stringify(top),
      JSON.stringify(sources),
      o.ok,
      o.problems,
      o.model,
    ],
  );
  return o;
}

/** Parses Haiku's JSON and checks the citations: every [n] in range, every sentence cited. */
export function checkOpening(reply: string, n: number) {
  const empty = { summary: '', why: '', questions: [] as string[] };
  let v: { summary?: unknown; why?: unknown; questions?: unknown };
  try {
    v = JSON.parse(
      reply.slice(reply.indexOf('{'), reply.lastIndexOf('}') + 1),
    ) as typeof v;
  } catch {
    return {
      value: empty,
      numbersOk: false,
      linksOk: false,
      problems: ['the reply is not the JSON object asked for'],
    };
  }
  const summary = typeof v.summary === 'string' ? v.summary.trim() : '';
  const why =
    typeof v.why === 'string' ? v.why.replace(/\s*\[\d+\]/g, '').trim() : '';
  const questions = (Array.isArray(v.questions) ? v.questions : [])
    .filter((q): q is string => typeof q === 'string' && !!q.trim())
    .map((q) => q.trim())
    .slice(0, 3);
  const problems: string[] = [];
  const bad = [...summary.matchAll(/\[(\d+)\]/g)]
    .map((m) => Number(m[1]))
    .filter((k) => k < 1 || k > n);
  if (bad.length)
    problems.push(
      `citations out of range (1 to ${n}): ${[...new Set(bad)].join(', ')}`,
    );
  const sentences = summary
    .split(/(?<=[.!?](?:\s*\[\d+\])*)\s+(?=[A-Z])/)
    .filter((s) => s.trim());
  const uncited = sentences.filter((s) => !/\[\d+\]/.test(s));
  if (!summary) problems.push('summary is empty');
  if (uncited.length)
    problems.push(
      `sentences without a citation: ${uncited.map((s) => `"${s.slice(0, 60)}"`).join('; ')}`,
    );
  if (!why) problems.push('why is empty');
  if (questions.length < 3) problems.push('give exactly 3 questions');
  return {
    value: { summary, why, questions },
    numbersOk: true,
    linksOk: !problems.length,
    problems,
  };
}

/** The stored opening, or null. */
export async function getOpening(
  pool: Q,
  projectId: string,
): Promise<Opening | null> {
  const { rows } = await pool.query<{
    day: Date | string;
    summary: string;
    why: string;
    questions: string[];
    stories: OpeningStory[];
    sources: Source[];
    ok: boolean;
    problems: string[];
    model: string;
    created_at: Date;
  }>(
    `SELECT day::text AS day, summary, why, questions, stories, sources, ok, problems, model, created_at FROM project_opening WHERE project_id = $1`,
    [projectId],
  );
  const r = rows[0];
  if (!r) return null;
  return {
    projectId,
    day: r.day instanceof Date ? r.day.toISOString().slice(0, 10) : r.day,
    summary: r.summary,
    why: r.why,
    questions: r.questions,
    stories: r.stories,
    sources: r.sources,
    ok: r.ok,
    problems: r.problems,
    model: r.model,
    createdAt: r.created_at.toISOString(),
  };
}
