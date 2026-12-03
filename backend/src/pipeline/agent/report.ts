/**
 * What the daily job writes after the day's alert row is saved: the day's brief, posted to the
 * project's Discord webhook if it has one. It calls the claude CLI, so it runs only with
 * SUMMARIES=claude-cli (the VPS has no CLI). A failed check is stored flagged; a flagged brief
 * is not posted.
 */
import type { Pool } from 'pg';
import { sendDiscord, webhookFor } from '../bursts/discord';
import { briefForDiscord, BriefResult, generateBrief } from './brief';
import type { Llm } from './validate';

export const reportsEnabled = () => process.env.SUMMARIES === 'claude-cli';

export interface ReportStats {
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
    brief: null,
    posted: null,
    errors: [],
  };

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
