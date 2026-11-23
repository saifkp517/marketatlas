/**
 * Per-project GDELT ingest. One loop does both backfill and the 15-minute fetch:
 *
 *   for each active project with a config:
 *     files it should have = the project's last `backfillDays` of 15-min files
 *     minus the ones its ingest_log already has
 *     -> process the NEWEST missing file, then go round again
 *
 * Projects take turns one file at a time, so a new project sees today's news
 * within seconds and older days fill in behind. One download at a time overall.
 * After each file, the new articles are pushed live to the project's org.
 *
 * Users control each project (backfill days, pause). FETCH_ENABLED=1 in .env is only
 * a server-wide switch so dev and tests don't hit GDELT.
 */
import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { and, desc, eq, gte, inArray, isNull, or, sql } from 'drizzle-orm';
import { db, schema } from '../../db/client';
import { publish } from '../../realtime/bus';
import { buildRules } from '../classify/classify';
import type { MarketsConfig, Rules, ZonesConfig } from '../classify/classify';
import { extract } from './extract';
import {
  LAST_UPDATE_URL,
  gkgUrl,
  parseLastUpdate,
  recentStamps,
  stampToDate,
  unzipFirst,
} from './gdelt';

const TICK_MS = 15 * 60 * 1000;
const LATEST_REFRESH_MS = 60 * 1000;
const MAX_ATTEMPTS = 3;
const CHUNK = 500;
const LIVE_ARTICLES = 20; // how many new articles each live message carries

export const MAX_BACKFILL_DAYS = 30;
export const filesFor = (days: number) => days * 96;

interface ActiveProject {
  id: string;
  organizationId: string;
  backfillDays: number;
  version: number;
  rules: Rules;
}

@Injectable()
export class FetchService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger(FetchService.name);
  private timer?: NodeJS.Timeout;
  private running = false;
  private again = false;
  private latest: { stamp: string; at: number } | null = null;
  private rulesCache = new Map<string, { version: number; rules: Rules }>();

  get enabled() {
    return process.env.FETCH_ENABLED === '1';
  }

  onModuleInit() {
    if (!this.enabled) return;
    this.log.log('GDELT fetch on: every 15 min, per-project backfill');
    this.kick();
    this.timer = setInterval(() => this.kick(), TICK_MS);
  }

  onModuleDestroy() {
    clearInterval(this.timer);
  }

  /** Start the loop now (new project, config change, timer). Safe to call anytime. */
  kick(): void {
    if (!this.enabled) return;
    if (this.running) {
      this.again = true;
      return;
    }
    void this.drain();
  }

  private async drain(): Promise<void> {
    this.running = true;
    try {
      do {
        this.again = false;
        let worked = true;
        while (worked) {
          worked = false;
          const latest = await this.latestStamp();
          for (const p of await this.activeProjects()) {
            const stamp = await this.nextFile(p, latest);
            if (!stamp) continue;
            await this.processFile(p, stamp, latest);
            worked = true;
          }
        }
      } while (this.again);
    } catch (e) {
      this.log.error(`ingest loop failed: ${(e as Error).message}`);
    } finally {
      this.running = false;
    }
  }

  /** Newest GDELT file stamp, re-checked at most once a minute. */
  private async latestStamp(): Promise<string> {
    if (this.latest && Date.now() - this.latest.at < LATEST_REFRESH_MS)
      return this.latest.stamp;
    const res = await fetch(LAST_UPDATE_URL);
    if (!res.ok) throw new Error(`lastupdate.txt: HTTP ${res.status}`);
    const stamp = parseLastUpdate(await res.text());
    if (!stamp) throw new Error('no GKG file in lastupdate.txt');
    this.latest = { stamp, at: Date.now() };
    return stamp;
  }

  /** Non-archived projects with their latest config turned into rules. */
  private async activeProjects(): Promise<ActiveProject[]> {
    const rows = await db
      .select({
        id: schema.project.id,
        organizationId: schema.project.organizationId,
        backfillDays: schema.project.backfillDays,
        version: schema.projectConfig.version,
        zones: schema.projectConfig.zones,
        markets: schema.projectConfig.markets,
      })
      .from(schema.project)
      .innerJoin(
        schema.projectConfig,
        eq(schema.projectConfig.projectId, schema.project.id),
      )
      .where(
        and(
          isNull(schema.project.archivedAt),
          eq(schema.project.fetchPaused, false),
        ),
      )
      .orderBy(schema.project.createdAt, desc(schema.projectConfig.version));

    const out: ActiveProject[] = [];
    const seen = new Set<string>();
    for (const r of rows) {
      if (seen.has(r.id)) continue; // first row per project = latest version
      seen.add(r.id);
      const cached = this.rulesCache.get(r.id);
      let rules = cached?.version === r.version ? cached.rules : null;
      if (!rules) {
        try {
          rules = buildRules(
            r.zones as ZonesConfig,
            r.markets as MarketsConfig,
          );
          this.rulesCache.set(r.id, { version: r.version, rules });
        } catch (e) {
          this.log.warn(`project ${r.id}: bad config: ${(e as Error).message}`);
          continue;
        }
      }
      out.push({ ...r, rules });
    }
    return out;
  }

  /** Newest file in the window this project hasn't finished yet. */
  private async nextFile(p: ActiveProject, latest: string) {
    const wanted = recentStamps(latest, p.backfillDays * 24);
    const done = await this.doneStamps(p.id, wanted);
    return wanted.find((s) => !done.has(s)) ?? null;
  }

  private async doneStamps(projectId: string, stamps: string[]) {
    const l = schema.ingestLog;
    const rows = await db
      .select({ s: l.fileStamp })
      .from(l)
      .where(
        and(
          eq(l.projectId, projectId),
          inArray(l.fileStamp, stamps),
          or(
            inArray(l.status, ['ok', 'missing']),
            gte(l.attempts, MAX_ATTEMPTS),
          ),
        ),
      );
    return new Set(rows.map((r) => r.s));
  }

  private async processFile(p: ActiveProject, stamp: string, latest: string) {
    let kept: (typeof schema.article.$inferInsert)[] = [];
    try {
      const res = await fetch(gkgUrl(stamp));
      if (res.status === 404) {
        await this.mark(p.id, stamp, 'missing');
      } else {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const text = unzipFirst(Buffer.from(await res.arrayBuffer())).toString(
          'utf8',
        );
        const out = extract(text, p.id, stamp, p.rules);
        await db.transaction(async (tx) => {
          for (let i = 0; i < out.articles.length; i += CHUNK)
            await tx
              .insert(schema.article)
              .values(out.articles.slice(i, i + CHUNK))
              .onConflictDoNothing();
        });
        await this.mark(p.id, stamp, 'ok', out.articles.length);
        kept = out.articles;
        this.log.log(
          `project ${p.id} ${stamp}: ${out.lines} lines, kept ${kept.length}`,
        );
      }
    } catch (e) {
      const msg = (e as Error).message;
      this.log.warn(`project ${p.id} ${stamp}: ${msg}`);
      await this.mark(p.id, stamp, 'error', null, msg);
    }
    await this.announce(p, stamp, latest, kept);
  }

  /** Push progress + the new articles to everyone in the project's org. */
  private async announce(
    p: ActiveProject,
    stamp: string,
    latest: string,
    kept: (typeof schema.article.$inferInsert)[],
  ) {
    const wanted = recentStamps(latest, p.backfillDays * 24);
    const filesDone = (await this.doneStamps(p.id, wanted)).size;
    const members = await db
      .select({ userId: schema.member.userId })
      .from(schema.member)
      .where(eq(schema.member.organizationId, p.organizationId));
    publish(
      members.map((m) => m.userId),
      {
        type: 'ingest',
        projectId: p.id,
        fileStamp: stamp,
        filesDone,
        filesTotal: wanted.length,
        articles: kept.slice(0, LIVE_ARTICLES).map((a) => ({
          gkgRecordId: a.gkgRecordId,
          ts: a.ts,
          title: a.title,
          url: a.url,
          source: a.source,
          countries: a.countries,
        })),
        newArticles: kept.length,
      },
    );
  }

  private async mark(
    projectId: string,
    stamp: string,
    status: 'ok' | 'missing' | 'error',
    rowCount: number | null = null,
    error: string | null = null,
  ): Promise<void> {
    const l = schema.ingestLog;
    await db
      .insert(l)
      .values({
        projectId,
        fileStamp: stamp,
        fileTime: stampToDate(stamp),
        status,
        rowCount,
        error,
      })
      .onConflictDoUpdate({
        target: [l.projectId, l.fileStamp],
        set: { status, rowCount, error, attempts: sql`${l.attempts} + 1` },
      });
  }
}
