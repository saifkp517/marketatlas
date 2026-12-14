import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { pool } from '../../db/client';
import { cleanupRetention } from '../retention';
import { attachPending, AttachStats } from './attach';
import { dedupPending } from './dedup';
import { IncidentsService } from '../incidents/incidents.service';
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

  constructor(private readonly incidents: IncidentsService) {}

  onModuleInit() {
    if (process.env.NODE_ENV !== 'test') this.scheduleNightly();
  }

  onModuleDestroy() {
    clearTimeout(this.timer);
  }

  /** Embed and dedup a project's new headlines (before labeling). Never throws. */
  async dedupPending(projectId: string) {
    try {
      const s = await dedupPending(pool, this.embedder, projectId);
      if (s.originals || s.copies)
        this.log.log(
          `project ${projectId}: dedup ${s.originals} originals, ${s.copies} near copies (embedded ${s.embedded})`,
        );
      return s;
    } catch (e) {
      this.log.warn(
        `project ${projectId}: dedup failed: ${(e as Error).message}`,
      );
      return null;
    }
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

  /** The nightly run; `now` is the clock it runs at (a replay passes the night's time). */
  async nightly(now: Date = new Date()) {
    try {
      const s = await runNightly(pool, now);
      this.log.log(
        `nightly: merged ${s.merged} stories, ${s.dormant} went dormant`,
      );
    } catch (e) {
      this.log.error(`nightly failed: ${(e as Error).message}`);
    }
    try {
      const r = await cleanupRetention(pool, now);
      this.log.log(
        `nightly cleanup: ${r.snapshots} snapshots, ${r.dropped} dropped samples, ${r.pending} pending ids, ${r.events} unlinked events, ${r.chainArticles} chain articles, ${r.chainStories} chain stories`,
      );
    } catch (e) {
      this.log.error(`nightly cleanup failed: ${(e as Error).message}`);
    }
    // after the merge: relabel merged survivors, save the alert day, write the daily brief
    await this.incidents.daily(now);
  }
}
