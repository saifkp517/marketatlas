import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { db, pool, schema } from '../../db/client';
import { notify } from '../../notifications/notify';
import { deliverAlerts, Senders } from './alerts';
import { BURST_CONFIG } from './config';
import { detectProject, fitProject } from './detect';
import { sendDiscord } from './discord';

/**
 * Burst detection + alerts for the fetch worker. Called after a project's new articles are
 * attached to stories; refits every project's baseline nightly.
 */
@Injectable()
export class BurstsService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger(BurstsService.name);
  private timer?: NodeJS.Timeout;

  private readonly senders: Senders = {
    notify: async ({ organizationId, title, body }) => {
      const members = await db
        .select({ userId: schema.member.userId })
        .from(schema.member)
        .where(eq(schema.member.organizationId, organizationId));
      for (const m of members)
        await notify({
          userId: m.userId,
          organizationId,
          kind: 'burst.alert',
          title,
          body,
          email: false,
        });
    },
    discord: async (url, msg) => {
      if (!url) return 'skipped';
      const r = await sendDiscord(url, msg);
      if (!r.ok)
        this.log.warn(`discord delivery failed: ${r.error ?? r.status}`);
      return r.ok ? 'sent' : 'failed';
    },
  };

  get enabled() {
    return process.env.FETCH_ENABLED === '1';
  }

  onModuleInit() {
    if (this.enabled) this.scheduleNightly();
  }

  onModuleDestroy() {
    clearTimeout(this.timer);
  }

  /**
   * Detect on the project's new slices, then alert. Never throws: the next pass retries.
   * `now` is the clock the pass runs at, `senders` where alerts go (a replay passes the slice
   * time and senders that deliver nowhere).
   */
  async afterAttach(
    projectId: string,
    now: Date = new Date(),
    senders: Senders = this.senders,
  ): Promise<void> {
    try {
      const r = await detectProject(pool, projectId, now);
      if (r.stats.mode !== 'idle')
        this.log.log(
          `project ${projectId}: ${r.stats.mode} over ${r.stats.slices} slices (${r.stats.warmed} warm-only), ${r.detections.length} detections`,
        );
      const alerts = await deliverAlerts(
        pool,
        projectId,
        r.detections,
        senders,
        now,
      );
      if (alerts.length)
        this.log.log(
          `project ${projectId}: ${alerts.length} alerts (${alerts.map((a) => a.discord).join(', ')})`,
        );
    } catch (e) {
      this.log.warn(
        `project ${projectId}: burst pass failed: ${(e as Error).message}`,
      );
    }
  }

  private scheduleNightly() {
    const next = new Date();
    next.setUTCHours(BURST_CONFIG.refitHourUtc, 30, 0, 0);
    if (next.getTime() <= Date.now()) next.setUTCDate(next.getUTCDate() + 1);
    this.timer = setTimeout(() => {
      void this.nightly().finally(() => this.scheduleNightly());
    }, next.getTime() - Date.now());
  }

  async nightly(now: Date = new Date()) {
    try {
      const { rows } = await pool.query<{ project_id: string }>(
        `SELECT project_id FROM project_baselines`,
      );
      for (const r of rows) await fitProject(pool, r.project_id, now);
      this.log.log(`nightly: refit ${rows.length} baselines`);
    } catch (e) {
      this.log.error(`nightly refit failed: ${(e as Error).message}`);
    }
  }
}
