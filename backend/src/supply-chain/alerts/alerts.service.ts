import { Injectable, Logger } from '@nestjs/common';
import { pool } from '../../db/client';
import type { MetadataConfig } from '../../pipeline/metadata/filter';
import { GRAPHS } from '../registry';
import { chainOf, loadClusters, runCluster } from './pipeline';

/**
 * Supply-chain alerts for the fetch worker. Called after a supply chain's new articles are
 * attached to stories (fetch.service.ts, beside the burst pass). A story qualifies once it
 * has `minArticles`, whatever its date: backfilled history becomes events at its real dates.
 * Newest stories go first, so live news never waits behind the backlog.
 * A story the bouncer drops is not recorded, so it is checked again as it grows.
 */
export const ALERTS_CONFIG = {
  /** The spec's clusters are 10–30 articles; smaller ones are not an event yet. */
  minArticles: 10,
  /** Stories per pass; each alert is one Haiku call. The rest wait for the next pass. */
  perPass: 10,
  /** A dropped story is checked again once it has this many times the articles. */
  regrowth: 1.5,
};

interface ChainRow {
  name: string;
  metadata: (MetadataConfig & { graph?: string }) | null;
}

@Injectable()
export class SupplyAlertsService {
  private readonly log = new Logger(SupplyAlertsService.name);
  /** story → article count when the bouncer last dropped it. Re-checked once it grows by
   * `regrowth`, so dropped stories don't take every pass's slots. Lost on restart (one re-check). */
  private readonly dropped = new Map<string, number>();

  /** Run the alert pipeline on the project's due stories. Never throws: the next pass retries.
   * Returns how many stories were due (0 once the backlog is drained). */
  async afterAttach(projectId: string): Promise<number> {
    try {
      const { rows } = await pool.query<ChainRow>(
        `SELECT p.name, c.metadata
           FROM project p
           JOIN LATERAL (SELECT metadata FROM project_config
                          WHERE project_id = p.id ORDER BY version DESC LIMIT 1) c ON true
          WHERE p.id = $1 AND p.organization_id IS NULL`,
        [projectId],
      );
      const row = rows[0];
      const graph = GRAPHS[row?.metadata?.graph ?? 'lng'];
      if (!row?.metadata || !graph) return 0; // not a supply chain
      const chain = chainOf(graph, row.metadata);

      const { rows: candidates } = await pool.query<{
        story_id: string;
        n: number;
      }>(
        `SELECT a.story_id, count(*)::int AS n
           FROM article a
          WHERE a.project_id = $1 AND a.story_id IS NOT NULL
            AND NOT EXISTS (SELECT 1 FROM supply_chain_alert x
                             WHERE x.project_id = $1 AND x.story_id = a.story_id)
          GROUP BY a.story_id
         HAVING count(*) >= $2
          ORDER BY max(a.ts) DESC
          LIMIT 500`,
        [projectId, ALERTS_CONFIG.minArticles],
      );
      const due = candidates
        .filter((c) => {
          const was = this.dropped.get(c.story_id);
          return was === undefined || c.n >= was * ALERTS_CONFIG.regrowth;
        })
        .slice(0, ALERTS_CONFIG.perPass);
      if (!due.length) return 0;

      const clusters = await loadClusters(pool, projectId, {
        storyIds: due.map((d) => d.story_id),
        limit: due.length,
      });
      let made = 0;
      let dropped = 0;
      for (const c of clusters) {
        const o = await runCluster(chain, c);
        if (o.status === 'dropped') {
          this.dropped.set(c.id, c.articles.length);
          dropped++;
          continue;
        }
        const { alert } = o;
        const saved = await pool.query<{ id: string }>(
          `INSERT INTO supply_chain_alert
             (project_id, story_id, event_at, article_count, seed_nodes, title, summary, payload, model)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
           ON CONFLICT (project_id, story_id) DO NOTHING
           RETURNING id`,
          [
            projectId,
            c.id,
            o.sample.medianTs,
            c.articles.length,
            o.seeds.map((s) => s.id),
            alert.title,
            alert.what,
            JSON.stringify({
              sample: o.sample.articles.map((a) => ({
                id: a.id,
                title: a.title,
                source: a.source,
                url: a.url,
                ts: a.ts,
              })),
              seeds: o.seeds,
              trace: o.trace,
              alert,
            }),
            alert.model,
          ],
        );
        if (!saved.rows[0]) continue; // another pass got there first
        made++;
        this.dropped.delete(c.id);
        this.log.log(
          `project ${projectId}: alert "${alert.title}" [${o.seeds.map((s) => s.id).join(', ')}]`,
        );
      }
      this.log.log(
        `project ${projectId}: ${due.length} due stories, ${made} alerts, ${dropped} dropped by the bouncer`,
      );
      return due.length;
    } catch (e) {
      this.log.warn(
        `project ${projectId}: supply-chain alert pass failed: ${(e as Error).message}`,
      );
      return 0;
    }
  }
}
