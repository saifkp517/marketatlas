import { Injectable, Logger } from '@nestjs/common';
import { pool } from '../../db/client';
import { buildOpening } from './opening';

/** An opening is rewritten at most this often, and only when new headlines or labels came in. */
const MIN_GAP_MS = 20 * 60_000;
/** How often refresh() looks at the database for one project (it is called every pipeline round). */
const CHECK_MS = 60_000;

/**
 * Keeps each project's chat opening (opening.ts) fresh. refresh() is called after pipeline passes;
 * it rewrites the opening in the background when there is none, or when it is older than
 * MIN_GAP_MS and headlines or labels arrived since. One at a time per project; never throws.
 */
@Injectable()
export class OpeningService {
  private readonly log = new Logger(OpeningService.name);
  private readonly running = new Set<string>();
  private readonly checked = new Map<string, number>();

  refresh(projectId: string): void {
    if (this.running.has(projectId)) return;
    if (Date.now() - (this.checked.get(projectId) ?? 0) < CHECK_MS) return;
    this.checked.set(projectId, Date.now());
    this.running.add(projectId);
    void this.run(projectId).finally(() => this.running.delete(projectId));
  }

  private async run(projectId: string) {
    try {
      const { rows } = await pool.query<{ at: Date | null; fresh: boolean }>(
        `SELECT o.created_at AS at,
                (o.created_at > now() - $2 * interval '1 millisecond'
                 OR (NOT EXISTS (SELECT 1 FROM article a WHERE a.project_id = $1 AND a.story_id IS NOT NULL AND a.created_at > o.created_at)
                     AND NOT EXISTS (SELECT 1 FROM article_label l WHERE l.project_id = $1 AND l.created_at > o.created_at))) AS fresh
           FROM (SELECT $1::uuid AS id) p LEFT JOIN project_opening o ON o.project_id = p.id`,
        [projectId, MIN_GAP_MS],
      );
      if (rows[0]?.at && rows[0].fresh) return;
      const o = await buildOpening(pool, projectId);
      if (o)
        this.log.log(
          `project ${projectId}: opening written (${o.stories.length} stories${o.ok ? '' : ', flagged: ' + o.problems.join('; ')})`,
        );
    } catch (e) {
      this.log.warn(
        `project ${projectId}: opening failed: ${(e as Error).message}`,
      );
    }
  }
}
