/**
 * Storyline titles. A new storyline is named after its founding story's headline, which often
 * says nothing about the situation it grows into ("Iran's Truckers Defy Official Denials..." for
 * the US blockade of Iranian ports). Haiku writes a short neutral title from the incident
 * headlines instead, again whenever the storyline has gained incidents since its last title.
 * The title is a label, not a claim: no numbers, no verdicts.
 */
import type { Pool } from 'pg';
import { runClaude } from '../../llm/claude-cli';
import type { Llm } from '../agent/validate';
import { LABEL_CONFIG } from '../labels/config';
import { STORY_ROOTS } from './sql';

const SYSTEM = [
  'Name the ongoing situation these news headlines are about, in 3 to 8 words.',
  'Neutral and factual: who and what, and where if it matters. No numbers, no dates,',
  'no opinion or verdict words ("escalates", "crisis deepens"). Title case.',
  'Answer with the title only, no quotes or punctuation at the end.',
].join('\n');

/** Most recent incident headlines a title is written from. */
const MAX_HEADLINES = 12;

export async function retitleStorylines(
  pool: Pick<Pool, 'query'>,
  projectId: string,
  opts: { llm?: Llm; model?: string; now?: Date } = {},
): Promise<{ retitled: number; errors: string[] }> {
  const llm = opts.llm ?? runClaude;
  const model = opts.model ?? LABEL_CONFIG.summaryModel;
  const { rows } = await pool.query<{
    id: string;
    n: number;
    headlines: string[] | null;
  }>(
    `WITH RECURSIVE ${STORY_ROOTS},
     inc AS (
       SELECT DISTINCT m.storyline_id, s.id, s.first_seen,
              (SELECT a.title FROM article a WHERE a.story_id = s.id ORDER BY a.ts, a.gkg_record_id LIMIT 1) AS h
         FROM storyline_story m
         JOIN story_root r ON r.id = m.story_id
         JOIN stories s ON s.id = r.root
         JOIN story_label_current lab ON lab.story_id = s.id AND lab.label = 'incident'
        WHERE m.removed_at IS NULL)
     SELECT l.id, count(inc.id)::int AS n,
            (array_agg(inc.h ORDER BY inc.first_seen DESC))[1:$2] AS headlines
       FROM storyline l JOIN inc ON inc.storyline_id = l.id
      WHERE l.project_id = $1 AND l.merged_into IS NULL
      GROUP BY l.id, l.title_incidents
     HAVING l.title_incidents IS NULL OR count(inc.id) > l.title_incidents`,
    [projectId, MAX_HEADLINES],
  );
  const errors: string[] = [];
  let retitled = 0;
  for (const r of rows) {
    try {
      const reply = await llm({
        model,
        system: SYSTEM,
        prompt: (r.headlines ?? []).map((h) => `- ${h}`).join('\n'),
      });
      const title = reply.text
        .trim()
        .split('\n')[0]
        .replace(/^["'“]+|["'”.]+$/g, '')
        .trim()
        .slice(0, 120);
      if (!title) throw new Error('empty title');
      await pool.query(
        `UPDATE storyline SET title = $2, title_incidents = $3, title_model = $4, titled_at = $5
          WHERE id = $1`,
        [r.id, title, r.n, model, opts.now ?? new Date()],
      );
      retitled++;
    } catch (e) {
      errors.push(`title ${r.id}: ${(e as Error).message}`);
      break; // the CLI is probably down: the rest would fail the same way
    }
  }
  return { retitled, errors };
}
