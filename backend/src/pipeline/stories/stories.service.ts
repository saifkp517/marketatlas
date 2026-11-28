import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { pool } from '../../db/client';
import { cleanupRetention } from '../retention';
import { attachPending, AttachStats } from './attach';
import { STORY_CONFIG } from './config';
import { defaultEmbedder, Embedder } from './embedder';
import { runNightly } from './nightly';
import { rankStories } from './rank';

/** Story attach (called by the fetch worker), the nightly upkeep, and the ranked list. */
@Injectable()
export class StoriesService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger(StoriesService.name);
  private timer?: NodeJS.Timeout;
  private embedder: Embedder = defaultEmbedder();

  get enabled() {
    return process.env.FETCH_ENABLED === '1';
  }

  onModuleInit() {
    if (this.enabled) this.scheduleNightly();
  }

  onModuleDestroy() {
    clearTimeout(this.timer);
  }

  /** Embed and attach a project's new articles. Never throws: the next call retries. */
  async attachPending(projectId: string): Promise<AttachStats | null> {
    try {
      const s = await attachPending(pool, this.embedder, projectId);
      if (s.embedded || s.created || s.attached || s.dup)
        this.log.log(
          `project ${projectId}: embedded ${s.embedded}, new stories ${s.created}, attached ${s.attached}, dups ${s.dup}`,
        );
      return s;
    } catch (e) {
      this.log.warn(
        `project ${projectId}: story attach failed: ${(e as Error).message}`,
      );
      return null;
    }
  }

  stories(projectId: string, limit?: number, status?: 'active' | 'dormant') {
    return rankStories(pool, projectId, { limit, status });
  }

  private scheduleNightly() {
    const next = new Date();
    next.setUTCHours(STORY_CONFIG.nightlyHourUtc, 0, 0, 0);
    if (next.getTime() <= Date.now()) next.setUTCDate(next.getUTCDate() + 1);
    this.timer = setTimeout(() => {
      void this.nightly().finally(() => this.scheduleNightly());
    }, next.getTime() - Date.now());
  }

  async nightly() {
    try {
      const s = await runNightly(pool);
      this.log.log(
        `nightly: merged ${s.merged} stories, ${s.dormant} went dormant`,
      );
    } catch (e) {
      this.log.error(`nightly failed: ${(e as Error).message}`);
    }
    try {
      const r = await cleanupRetention(pool);
      this.log.log(
        `nightly cleanup: ${r.snapshots} snapshots, ${r.dropped} dropped samples, ${r.pending} pending ids, ${r.events} unlinked events`,
      );
    } catch (e) {
      this.log.error(`nightly cleanup failed: ${(e as Error).message}`);
    }
  }
}
