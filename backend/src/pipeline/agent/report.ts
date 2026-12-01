/**
 * What the daily job writes after the day's storyline_day rows are saved:
 *   1. a summary for each storyline whose new row has new incidents, or that has none yet
 *   2. the day's brief, posted to the project's Discord webhook if it has one
 * Both call the claude CLI, so they run only with SUMMARIES=claude-cli (the VPS has no CLI).
 * A failed check is stored flagged; a flagged brief is not posted.
 */
import { retitleStorylines } from '../storylines/titles';
import type { Pool } from 'pg';
import { sendDiscord, webhookFor } from '../bursts/discord';
import { summarizeStoryline } from '../storylines/summarize';
import { briefForDiscord, BriefResult, generateBrief } from './brief';
import type { DayRow } from './facts';
import type { Llm } from './validate';

export const REPORT_CONFIG = {
  /** Summaries written per project per run, busiest storylines first. */
  maxSummaries: 10,
};

export const reportsEnabled = () => process.env.SUMMARIES === 'claude-cli';

export interface ReportStats {
  summaries: number;
  flagged: number;
  brief: BriefResult | null;
  posted: boolean | null;
  errors: string[];
}

export async function runReports(
  pool: Pick<Pool, 'query'>,
  projectId: string,
  now: Date = new Date(),
  opts: { llm?: Llm; send?: typeof sendDiscord } = {},
): Promise<ReportStats> {
  const day = now.toISOString().slice(0, 10);
  const stats: ReportStats = {
    summaries: 0,
    flagged: 0,
    brief: null,
    posted: null,
    errors: [],
  };

  // titles first: summaries, the brief and the agent show them
  const t = await retitleStorylines(pool, projectId, {
    llm: opts.llm,
    now,
  });
  stats.errors.push(...t.errors);

  const { rows } = await pool.query<DayRow>(
    `SELECT d.storyline_id, d.day::text AS day, d.n7, d.n14, d.n30, d.baseline_weekly, d.trend,
            d.rule_version, d.incident_ids, d.new_incident_ids
       FROM storyline_day d JOIN storyline l ON l.id = d.storyline_id
      WHERE d.project_id = $1 AND d.day = $2::date AND l.merged_into IS NULL
        AND cardinality(d.incident_ids) > 0
        AND NOT EXISTS (SELECT 1 FROM storyline_summary s WHERE s.storyline_id = d.storyline_id AND s.day = d.day)
        AND (cardinality(d.new_incident_ids) > 0
             OR NOT EXISTS (SELECT 1 FROM storyline_summary s WHERE s.storyline_id = d.storyline_id))
      ORDER BY d.n7 DESC, d.storyline_id
      LIMIT $3`,
    [projectId, day, REPORT_CONFIG.maxSummaries],
  );
  for (const row of rows) {
    try {
      const s = await summarizeStoryline(pool, row, undefined, opts.llm);
      stats.summaries++;
      if (!s.numbersOk || !s.linksOk) stats.flagged++;
    } catch (e) {
      // the CLI is probably down or missing: the rest would fail the same way
      stats.errors.push(`summary ${row.storyline_id}: ${(e as Error).message}`);
      break;
    }
  }

  try {
    const { rows: have } = await pool.query(
      `SELECT 1 FROM brief WHERE project_id = $1 AND day = $2::date AND numbers_ok AND links_ok LIMIT 1`,
      [projectId, day],
    );
    if (!have.length) {
      stats.brief = await generateBrief(pool, projectId, day, {
        llm: opts.llm,
      });
      const b = stats.brief;
      if (b && b.numbersOk && b.linksOk) {
        const { rows: p } = await pool.query<{ url: string | null }>(
          `SELECT discord_webhook_url AS url FROM project WHERE id = $1`,
          [projectId],
        );
        const hook = webhookFor(p[0]?.url);
        if (hook) {
          const res = await (opts.send ?? sendDiscord)(hook, {
            embeds: [
              {
                title: `Daily brief, ${day}`,
                description: briefForDiscord(b)
                  .split('\n')
                  .slice(1)
                  .join('\n')
                  .trim()
                  .slice(0, 4000),
              },
            ],
          });
          stats.posted = res.ok;
          if (!res.ok) stats.errors.push(`discord: ${res.error ?? 'failed'}`);
        }
      }
    }
  } catch (e) {
    stats.errors.push(`brief: ${(e as Error).message}`);
  }
  return stats;
}
