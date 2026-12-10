/**
 * Per-project GDELT ingest. One loop does both backfill and the 15-minute fetch:
 *
 *   for each active project with a config:
 *     files it should have = the project's last `backfillDays` of 15-min files
 *     minus the ones its ingest_log already has
 *     -> process the NEWEST missing file, then go round again
 *
 * Up to WORKERS (8) files are processed at once. Each round hands out files round-robin
 * (every project's newest missing file first, then its next one...), so one backfilling
 * project gets all 8 workers and many projects each get at least one file per round.
 * A new project sees today's news within seconds and older days fill in behind.
 * Each file's articles are saved as soon as it is done, so readers see them right away.
 * Files are streamed line by line (fetch/stream.ts), never held whole: the VPS has 512 MB.
 * After a slice's GKG file is saved, its GDELT Mentions and Events are linked to the kept
 * articles (fetch/events.ts) and a sample of what filter stages 2-4 dropped is stored; neither
 * can fail the slice.
 *
 * Once a project has every file in its window, its new articles are embedded and attached
 * to stories (see ../stories/attach.ts), oldest first, so stories build in the order of the news.
 * Right after that the burst detectors run (../bursts/detect.ts): the first pass replays the
 * backfill to warm baselines and scores without alerting; later passes check each new slice.
 *
 * Users control each project (backfill days, pause/play). An unpaused project fills its
 * `backfillDays` before launch, then collects every new file; pausing is the only off switch.
 *
 * Semantic projects (projects with buckets, see ../semantic/) skip the zone/theme rules: every
 * English headline of the file is embedded in one batch and kept if it lands in a bucket.
 * Metadata projects (config.metadata set, see ../metadata/filter.ts) skip both: GDELT's own
 * themes + locations/entities decide, deterministically. They win over buckets and zones.
 * Everything after the save (dedup, stories, bursts, events) is the same for all kinds.
 */
import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import {
  and,
  desc,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  or,
  sql,
} from 'drizzle-orm';
import { db, pool, schema } from '../../db/client';
import { buildRules } from '../classify/classify';
import type { MarketsConfig, Rules, ZonesConfig } from '../classify/classify';
import { BurstsService } from '../bursts/bursts.service';
import { IncidentsService } from '../incidents/incidents.service';
import { SupplyAlertsService } from '../../supply-chain/alerts/alerts.service';
import { StoriesService } from '../stories/stories.service';
import { dropLine } from '../filters/filters';
import { Extractor } from './extract';
import { MAX_BACKFILL_DAYS } from './limits';
import { linkSlice } from './events';
import {
  LAST_UPDATE_URL,
  gkgUrl,
  parseLastUpdate,
  dateToStamp,
  recentStamps,
  stampToDate,
} from './gdelt';
import { downloadedBytes, openLines } from './stream';
import { defaultEmbedder } from '../stories/embedder';
import type { Embedder } from '../stories/embedder';
import type { PreparedBucket } from '../semantic/match';
import {
  bucketRows,
  loadBuckets,
  matchFile,
  SemanticCollector,
} from '../semantic/ingest';
import { buildMetadataRules, MetadataCollector } from '../metadata/filter';
import type { MetadataConfig, MetadataRules } from '../metadata/filter';

const TICK_MS = 15 * 60 * 1000;
const LATEST_REFRESH_MS = 60 * 1000;
const MAX_ATTEMPTS = 3;
const CHUNK = 500;
/** Files processed at once across all projects (FETCH_WORKERS overrides). */
const WORKERS = Math.max(1, Number(process.env.FETCH_WORKERS) || 8);

export { MAX_BACKFILL_DAYS } from './limits';
export const filesFor = (days: number) => days * 96;

interface ActiveProject {
  id: string;
  organizationId: string | null; // null = supply chain
  backfillDays: number;
  launchedAt: Date;
  version: number;
  /** Zones/markets projects only. */
  rules: Rules | null;
  /** Semantic projects only. */
  buckets: PreparedBucket[] | null;
  /** Metadata projects only. */
  meta: MetadataRules | null;
}

@Injectable()
export class FetchService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger(FetchService.name);
  private timer?: NodeJS.Timeout;
  private running = false;
  private again = false;
  private latest: { stamp: string; at: number } | null = null;
  private rulesCache = new Map<string, { version: number; rules: Rules }>();
  private metaCache = new Map<
    string,
    { version: number; rules: MetadataRules }
  >();
  /** Buckets never change after creation, so a semantic project's are loaded once. */
  private bucketCache = new Map<string, PreparedBucket[]>();
  private embedder: Embedder = defaultEmbedder();

  constructor(
    private readonly stories: StoriesService,
    private readonly bursts: BurstsService,
    private readonly incidents: IncidentsService,
    private readonly supplyAlerts: SupplyAlertsService,
  ) {}

  /** Collection is switched per project (play/pause), not by env. */
  get enabled() {
    return process.env.NODE_ENV !== 'test';
  }

  onModuleInit() {
    if (process.env.NODE_ENV === 'test') return;
    this.log.log(
      'GDELT fetch on: unpaused projects backfill, then collect every 15 min',
    );
    this.kick();
    if (this.enabled) this.timer = setInterval(() => this.kick(), TICK_MS);
  }

  onModuleDestroy() {
    clearInterval(this.timer);
  }

  /** Start the loop now (new project, config change, timer). Safe to call anytime. */
  kick(): void {
    if (process.env.NODE_ENV === 'test') return;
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
          const queues: { p: ActiveProject; stamps: string[] }[] = [];
          for (const p of await this.activeProjects()) {
            const stamps = await this.nextFiles(p, latest, WORKERS);
            if (stamps.length) {
              queues.push({ p, stamps });
              // Dedup + labeling don't depend on order, so they run beside the backfill.
              this.labelInBackground(p.id);
              continue;
            }
            // Caught up: embed and attach what is still unattached, oldest first.
            // (During backfill files arrive newest first, so attaching waits for the end;
            // dedup + labeling already ran beside it, see labelInBackground.)
            // Then the burst detectors run over the slices that are new since last time.
            // If attaching failed (embedder down) they wait: story counts would be short.
            // Kept (filtered) headlines are first deduped (near copies linked to their
            // original), then the originals labeled incident / commentary (a capped batch per
            // pass).
            // Labeling waits for dedup: if dedup failed (embedder down), nothing is labeled.
            await this.dedupAndLabel(p.id);
            if (await this.stories.attachPending(p.id)) {
              await this.bursts.afterAttach(p.id);
              // Supply chains: stories that grew into events go through the graph alert pipeline.
              if (p.meta) await this.supplyAlerts.afterAttach(p.id);
            }
          }
          // Round-robin: each project's 1st file, then each one's 2nd, ... up to WORKERS.
          const jobs: [ActiveProject, string][] = [];
          for (let i = 0; jobs.length < WORKERS; i++) {
            const row = queues.filter((q) => i < q.stamps.length);
            if (!row.length) break;
            for (const q of row)
              if (jobs.length < WORKERS) jobs.push([q.p, q.stamps[i]]);
          }
          if (jobs.length) {
            await Promise.all(jobs.map(([p, s]) => this.processFile(p, s)));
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

  /** Projects whose dedup + labeling pass is running; one pass per project at a time. */
  private readonly labeling = new Map<string, Promise<void>>();

  /** Dedup then label (a capped batch). Joins a pass already running for the project. */
  private dedupAndLabel(projectId: string): Promise<void> {
    const running = this.labeling.get(projectId);
    if (running) return running;
    const run = (async () => {
      if (await this.stories.dedupPending(projectId))
        await this.incidents.label(projectId);
    })().finally(() => this.labeling.delete(projectId));
    this.labeling.set(projectId, run);
    return run;
  }

  /** Start a dedup + labeling pass without waiting, unless one is running. */
  private labelInBackground(projectId: string): void {
    if (!this.labeling.has(projectId)) void this.dedupAndLabel(projectId);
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
        launchedAt: schema.project.launchedAt,
        version: schema.projectConfig.version,
        zones: schema.projectConfig.zones,
        markets: schema.projectConfig.markets,
        metadata: schema.projectConfig.metadata,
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
          isNotNull(schema.project.launchedAt),
        ),
      )
      .orderBy(schema.project.createdAt, desc(schema.projectConfig.version));

    const unknown = [...new Set(rows.map((r) => r.id))].filter(
      (id) => !this.bucketCache.has(id),
    );
    for (const [id, bs] of await loadBuckets(unknown))
      this.bucketCache.set(id, bs);

    const out: ActiveProject[] = [];
    const seen = new Set<string>();
    for (const r of rows) {
      if (seen.has(r.id)) continue; // first row per project = latest version
      seen.add(r.id);
      if (r.metadata) {
        const hit = this.metaCache.get(r.id);
        let meta = hit?.version === r.version ? hit.rules : null;
        if (!meta) {
          try {
            meta = buildMetadataRules(r.metadata as MetadataConfig);
            this.metaCache.set(r.id, { version: r.version, rules: meta });
          } catch (e) {
            this.log.warn(
              `project ${r.id}: bad metadata config: ${(e as Error).message}`,
            );
            continue;
          }
        }
        out.push({
          ...r,
          launchedAt: r.launchedAt!,
          rules: null,
          buckets: null,
          meta,
        });
        continue;
      }
      const buckets = this.bucketCache.get(r.id);
      if (buckets) {
        out.push({
          ...r,
          launchedAt: r.launchedAt!,
          rules: null,
          buckets,
          meta: null,
        });
        continue;
      }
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
      out.push({
        ...r,
        launchedAt: r.launchedAt!,
        rules,
        buckets: null,
        meta: null,
      });
    }
    return out;
  }

  /** Up to `n` newest files in the window this project hasn't finished yet. */
  private async nextFiles(p: ActiveProject, latest: string, n: number) {
    const atLaunch = dateToStamp(
      new Date(Math.floor(p.launchedAt.getTime() / 900_000) * 900_000),
    );
    const end = this.enabled || atLaunch > latest ? latest : atLaunch;
    const wanted = recentStamps(end, p.backfillDays * 24);
    const done = await this.doneStamps(p.id, wanted);
    return wanted.filter((s) => !done.has(s)).slice(0, n);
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
            eq(l.status, 'ok'),
            // GDELT sometimes publishes a file late: a 404 is retried every 10 min until the file is 3h old
            and(
              eq(l.status, 'missing'),
              or(
                lt(l.fileTime, sql`now() - interval '3 hours'`),
                gte(l.updatedAt, sql`now() - interval '10 minutes'`),
              ),
            ),
            and(eq(l.status, 'error'), gte(l.attempts, MAX_ATTEMPTS)),
          ),
        ),
      );
    return new Set(rows.map((r) => r.s));
  }

  private async processFile(p: ActiveProject, stamp: string) {
    const startBytes = downloadedBytes();
    try {
      const lines = await openLines(gkgUrl(stamp));
      if (!lines) {
        await this.mark(p.id, stamp, 'missing');
        return;
      }
      if (p.meta) return await this.processMetadata(p, stamp, p.meta, lines);
      if (p.buckets)
        return await this.processSemantic(p, stamp, p.buckets, lines);
      // streamed line by line: only this slice's kept articles are held in memory
      const ex = new Extractor(p.id, stamp, p.rules!);
      for await (const line of lines) ex.push(line);
      await db.transaction(async (tx) => {
        for (let i = 0; i < ex.articles.length; i += CHUNK)
          await tx
            .insert(schema.article)
            .values(ex.articles.slice(i, i + CHUNK))
            .onConflictDoNothing();
      });
      await this.mark(p.id, stamp, 'ok', ex.articles.length);
      this.log.log(
        `project ${p.id} ${stamp}: ${ex.lines} lines, ${dropLine(ex.articles.length, ex.dropped)}`,
      );
      // Extras below never fail the slice: it is already saved and marked done.
      await this.saveDropped(p.id, stamp, ex);
      await this.linkEvents(p.id, stamp);
    } catch (e) {
      const msg = (e as Error).message;
      this.log.warn(`project ${p.id} ${stamp}: ${msg}`);
      await this.mark(p.id, stamp, 'error', null, msg);
    } finally {
      await this.saveBytes(p.id, stamp, downloadedBytes() - startBytes);
    }
  }

  /** Bandwidth this slice used (all three GDELT files); feeds the admin dashboard. */
  private async saveBytes(projectId: string, stamp: string, bytes: number) {
    const l = schema.ingestLog;
    try {
      await db
        .update(l)
        .set({ bytes: sql`coalesce(${l.bytes}, 0) + ${bytes}` })
        .where(and(eq(l.projectId, projectId), eq(l.fileStamp, stamp)));
    } catch (e) {
      this.log.warn(
        `project ${projectId} ${stamp}: bytes not saved: ${(e as Error).message}`,
      );
    }
  }

  /**
   * Semantic project: hold the file's English headlines (not the raw lines), embed them in one
   * go, keep the matches with their buckets. Errors go to processFile's catch (slice retried).
   */
  private async processSemantic(
    p: ActiveProject,
    stamp: string,
    buckets: PreparedBucket[],
    lines: AsyncIterable<string>,
  ) {
    const col = new SemanticCollector(p.id, stamp);
    for await (const line of lines) col.push(line);
    const kept = await matchFile(col.rows, buckets, this.embedder);
    const links = bucketRows(p.id, kept);
    await db.transaction(async (tx) => {
      for (let i = 0; i < kept.articles.length; i += CHUNK)
        await tx
          .insert(schema.article)
          .values(kept.articles.slice(i, i + CHUNK))
          .onConflictDoNothing();
      for (let i = 0; i < links.length; i += CHUNK)
        await tx
          .insert(schema.articleBucket)
          .values(links.slice(i, i + CHUNK))
          .onConflictDoNothing();
    });
    await this.mark(p.id, stamp, 'ok', kept.articles.length);
    this.log.log(
      `project ${p.id} ${stamp}: ${col.lines} lines, ${col.rows.length} English headlines, ${kept.articles.length} kept (semantic)`,
    );
    await this.linkEvents(p.id, stamp);
  }

  /** Metadata project: keep what passes the theme + location/entity filter, nothing embedded here. */
  private async processMetadata(
    p: ActiveProject,
    stamp: string,
    rules: MetadataRules,
    lines: AsyncIterable<string>,
  ) {
    const col = new MetadataCollector(p.id, stamp, rules);
    for await (const line of lines) col.push(line);
    await db.transaction(async (tx) => {
      for (let i = 0; i < col.articles.length; i += CHUNK)
        await tx
          .insert(schema.article)
          .values(col.articles.slice(i, i + CHUNK))
          .onConflictDoNothing();
    });
    await this.mark(p.id, stamp, 'ok', col.articles.length);
    this.log.log(
      `project ${p.id} ${stamp}: ${col.lines} lines, ${col.english} English, ${col.articles.length} kept (metadata)`,
    );
    await this.linkEvents(p.id, stamp);
  }

  /** Samples of what filter stages 2-4 dropped (see dropped_article). */
  private async saveDropped(projectId: string, stamp: string, ex: Extractor) {
    if (!ex.droppedSamples.length) return;
    try {
      const sliceTs = stampToDate(stamp);
      for (let i = 0; i < ex.droppedSamples.length; i += CHUNK)
        await db
          .insert(schema.droppedArticle)
          .values(
            ex.droppedSamples
              .slice(i, i + CHUNK)
              .map((d) => ({ ...d, projectId, sliceTs })),
          )
          .onConflictDoNothing();
    } catch (e) {
      this.log.warn(
        `project ${projectId} ${stamp}: dropped samples not saved: ${(e as Error).message}`,
      );
    }
  }

  /** Link this slice's Mentions/Events to the project's articles (see ./events.ts). */
  private async linkEvents(projectId: string, stamp: string) {
    try {
      const r = await linkSlice(pool, {
        projectId,
        stamp,
        open: openLines,
        warn: (m) => this.log.warn(`project ${projectId}: ${m}`),
      });
      if (r.links || r.eventsStored || r.mentions === 'missing')
        this.log.log(
          `project ${projectId} ${stamp}: mentions ${r.mentions} (${r.mentionRows} rows), ${r.links} links, events ${r.events}, ${r.eventsStored} stored (${r.pendingResolved} from pending), ${r.pendingAdded} pending`,
        );
    } catch (e) {
      this.log.warn(
        `project ${projectId} ${stamp}: event links failed: ${(e as Error).message}`,
      );
    }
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
