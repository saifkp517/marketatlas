import { Injectable, Logger } from '@nestjs/common';
import { pool } from '../../db/client';
import { ClaudeCliClassifier } from '../labels/claude-cli';
import { JevClassifier } from '../labels/jev';
import { labelArticles } from '../labels/labeler';
import type { HeadlineClassifier } from '../labels/types';
import { reportsEnabled, runReports } from '../agent/report';
import { writeAlertDay } from '../bursts/history';

/**
 * Incident labels, the day's alert history and the daily brief. Only projects with a
 * project_domain row take part (the pilot domain first).
 *   label(): after each attach in the fetch loop, a capped batch of due stories
 *   daily(): after the nightly merge: label what the merge changed, write the day's alert_day
 *            row, then (SUMMARIES=claude-cli) the daily brief
 */
@Injectable()
export class IncidentsService {
  private readonly log = new Logger(IncidentsService.name);
  // CLASSIFIER=claude-cli or no OPENROUTER_API_KEY: the claude CLI; Jev otherwise
  classifier: HeadlineClassifier =
    // No OpenRouter key: fall back to the claude CLI so every project gets classified.
    process.env.CLASSIFIER === 'claude-cli' || !process.env.OPENROUTER_API_KEY
      ? new ClaudeCliClassifier()
      : new JevClassifier();

  get enabled() {
    return (
      this.classifier.name === 'claude-cli' || !!process.env.OPENROUTER_API_KEY
    );
  }

  /** Never throws: the next call retries. */
  async label(projectId: string, limit?: number) {
    if (!this.enabled) return null;
    try {
      const s = await labelArticles(pool, this.classifier, projectId, {
        limit,
      });
      for (const m of s.errors) this.log.warn(`project ${projectId}: ${m}`);
      if (s.labeled || s.failed)
        this.log.log(
          `project ${projectId}: labeled ${s.labeled} headlines (+${s.reused} repeats, ${s.lowConfidence} low confidence), failed ${s.failed}`,
        );
      return s;
    } catch (e) {
      this.log.warn(
        `project ${projectId}: labeling failed: ${(e as Error).message}`,
      );
      return null;
    }
  }

  /** The scheduled run: every domain project, real history, logged in job_run. */
  async daily(now: Date = new Date()) {
    const { rows } = await pool.query<{ project_id: string }>(
      `SELECT DISTINCT d.project_id FROM project_domain d
         JOIN project p ON p.id = d.project_id WHERE p.archived_at IS NULL`,
    );
    for (const { project_id } of rows) {
      try {
        await this.label(project_id, 500);
        const alertDay = await writeAlertDay(pool, project_id, now);
        this.log.log(`daily ${project_id}: ${alertDay} alert day saved`);
        if (reportsEnabled()) {
          const r = await runReports(pool, project_id, now);
          this.log.log(
            `daily ${project_id}: brief ${r.brief ? (r.brief.numbersOk && r.brief.linksOk ? 'ok' : 'flagged') : 'none'}${r.posted === null ? '' : r.posted ? ', posted' : ', post failed'}`,
          );
          for (const m of r.errors) this.log.warn(`daily ${project_id}: ${m}`);
        }
      } catch (e) {
        this.log.error(`daily ${project_id} failed: ${(e as Error).message}`);
      }
    }
  }
}
