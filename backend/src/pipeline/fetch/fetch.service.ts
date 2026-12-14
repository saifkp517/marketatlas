/**
 * Per-project ingest from the shared corpus (storage/). Projects no longer download GDELT: the
 * corpus job is the only downloader, and this loop classifies its files for each project.
 *
 *   for each active project:
 *     files it should have = corpus files in the project's last `backfillDays`
 *     minus the ones its ingest_log already has
 *     -> process the NEWEST missing ones, round-robin across projects, then go round again
 *
 * A file is read back as GKG records (storage/records.ts) and goes through the same keep/drop
 * rules as before (fetch/extract.ts: classify + filter stages), or, for semantic projects
 * (../semantic/), the bucket match. Kept articles carry the corpus title's vector cut to 384
 * dims, so dedup and stories make no embedding calls. A file whose titles are not embedded yet
 * waits (the corpus embeds right after ingest), unless it is over an hour old.
 * GDELT Mentions/Events are no longer linked (article_event gets no new rows).
 *
 * Once a project has every file in its window, its new articles are deduped, labeled, attached to
 * stories (oldest first, ../stories/attach.ts), then the burst detectors run (../bursts/detect.ts).
 * Users control each project (backfill days, pause/play); pausing is the only off switch.
 *
 * Metadata projects (config.metadata set, see ../metadata/filter.ts; the supply chains) skip
 * both rules and buckets: GDELT's own themes + locations/entities decide, deterministically.
 * They win over buckets and zones. After attach, their stories also go through the supply-chain
 * graph alert pipeline.
 */
import { OpeningService } from '../agent/opening.service';
import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { and, desc, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
import { db, pool, schema } from '../../db/client';
import { buildRules } from '../classify/classify';
import type { MarketsConfig, Rules, ZonesConfig } from '../classify/classify';
import { BurstsService } from '../bursts/bursts.service';
import { IncidentsService } from '../incidents/incidents.service';
import { StoriesService } from '../stories/stories.service';
import { dropLine } from '../filters/filters';
import { Extractor, articleFromRecord } from './extract';
import type { Article } from './extract';
import { dateToStamp, stampToDate } from './gdelt';
import { defaultEmbedder } from '../stories/embedder';
import type { Embedder } from '../stories/embedder';
import type { PreparedBucket } from '../semantic/match';
import { bucketRows, loadBuckets, matchFile } from '../semantic/ingest';
import { isLatinTitle } from '../classify/classify';
import { buildMetadataRules, MetadataCollector } from '../metadata/filter';
import type { MetadataConfig, MetadataRules } from '../metadata/filter';
import { SupplyAlertsService } from '../../supply-chain/alerts/alerts.service';
import { corpusStamps, loadStamp, storyVectors } from '../../storage/records';
import type { CorpusRecord } from '../../storage/records';

/** How often the loop looks for new corpus files (the corpus itself runs every 15 min). */
const TICK_MS = 2 * 60 * 1000;
const CHUNK = 500;
/** A file whose titles are still unembedded is processed anyway once this old. */
const EMBED_WAIT_MS = 60 * 60 * 1000;
/** Files processed at once across all projects (FETCH_WORKERS overrides). */
const WORKERS = Math.max(1, Number(process.env.FETCH_WORKERS) || 4);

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
  private rulesCache = new Map<string, { version: number; rules: Rules }>();
  private metaCache = new Map<
    string,
    { version: number; rules: MetadataRules }
  >();
  /** Buckets never change after creation, so a semantic project's are loaded once. */
  private bucketCache = new Map<string, PreparedBucket[]>();
  /** Only for titles the corpus has not embedded (old files). */
  private embedder: Embedder = defaultEmbedder();

  constructor(
    private readonly stories: StoriesService,
    private readonly bursts: BurstsService,
    private readonly incidents: IncidentsService,
    private readonly opening: OpeningService,
    private readonly supplyAlerts: SupplyAlertsService,
  ) {}

  /** Ingest runs everywhere but tests (the status route reports it). */
  get enabled() {
    return process.env.NODE_ENV !== 'test';
  }

  onModuleInit() {
    if (process.env.NODE_ENV === 'test') return;
    this.log.log(
      'project ingest from the corpus: backfill, then new corpus files',
    );
    this.kick();
    this.timer = setInterval(() => this.kick(), TICK_MS);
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
          const queues: { p: ActiveProject; stamps: string[] }[] = [];
          for (const p of await this.activeProjects()) {
            const stamps = await this.nextFiles(p, WORKERS);
            if (stamps.length) {
              queues.push({ p, stamps });
              // Dedup + labeling don't depend on order, so they run beside the backfill.
              void this.dedup(p.id).then(() => this.labelInBackground(p.id));
              continue;
            }
            // Caught up: dedup, then attach what is still unattached (oldest first: files
            // arrive newest first, so attaching waits for the end), then bursts. Labeling
            // (an LLM call, minutes) runs beside it and never holds up ingest.
            await this.dedup(p.id);
            this.labelInBackground(p.id);
            if (await this.stories.attachPending(p.id)) {
              await this.bursts.afterAttach(p.id);
              // Supply chains: stories that grew into events go through the graph alert pipeline.
              if (p.meta) await this.supplyAlerts.afterAttach(p.id);
            }
            this.opening.refresh(p.id); // the chat's opening message, in the background when stale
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
            const done = await Promise.all(
              jobs.map(([p, s]) => this.processFile(p, s)),
            );
            worked = done.some(Boolean);
          }
        }
      } while (this.again);
    } catch (e) {
      this.log.error(`ingest loop failed: ${(e as Error).message}`);
    } finally {
      this.running = false;
    }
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

  /** Up to `n` newest corpus files in the window this project hasn't finished yet. */
  private async nextFiles(p: ActiveProject, n: number) {
    const from = new Date(
      Math.floor((Date.now() - p.backfillDays * 86_400_000) / 900_000) *
        900_000,
    );
    const wanted = await corpusStamps(pool, dateToStamp(from));
    if (!wanted.length) return [];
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
          eq(l.status, 'ok'),
        ),
      );
    return new Set(rows.map((r) => r.s));
  }

  /** One corpus file for one project. False when it has to wait for embeddings. */
  private async processFile(p: ActiveProject, stamp: string): Promise<boolean> {
    try {
      const recs = await loadStamp(pool, stamp);
      const young = Date.now() - stampToDate(stamp).getTime() < EMBED_WAIT_MS;
      if (young && recs.some((r) => !r.embedded)) return false;
      const n = p.meta
        ? await this.processMetadata(p, stamp, p.meta, recs)
        : p.buckets
        ? await this.processSemantic(p, stamp, p.buckets, recs)
        : await this.processRules(p, stamp, p.rules!, recs);
      await this.mark(p.id, stamp, 'ok', n);
      return true;
    } catch (e) {
      const msg = (e as Error).message;
      this.log.warn(`project ${p.id} ${stamp}: ${msg}`);
      await this.mark(p.id, stamp, 'error', null, msg);
      return false;
    }
  }

  private async processRules(
    p: ActiveProject,
    stamp: string,
    rules: Rules,
    recs: CorpusRecord[],
  ): Promise<number> {
    const ex = new Extractor(p.id, stamp, rules);
    for (const r of recs) ex.pushRecord(r.rec);
    const hashOf = new Map(recs.map((r) => [r.rec.gkg_record_id, r.titleHash]));
    const vecs = await storyVectors(
      pool,
      ex.articles.map((a) => hashOf.get(a.gkgRecordId)!),
    );
    const articles = ex.articles.map((a) => ({
      ...a,
      embedding: vecs.get(hashOf.get(a.gkgRecordId)!) ?? null,
    }));
    await this.insert(articles);
    this.log.log(
      `project ${p.id} ${stamp}: ${recs.length} corpus rows, ${dropLine(articles.length, ex.dropped)}`,
    );
    await this.saveDropped(p.id, stamp, ex);
    return articles.length;
  }

  /** Metadata project: GDELT themes + locations/entities decide; kept articles carry the corpus vectors. */
  private async processMetadata(
    p: ActiveProject,
    stamp: string,
    rules: MetadataRules,
    recs: CorpusRecord[],
  ): Promise<number> {
    const col = new MetadataCollector(p.id, stamp, rules);
    for (const r of recs) col.pushRecord(r.rec);
    const hashOf = new Map(recs.map((r) => [r.rec.gkg_record_id, r.titleHash]));
    const vecs = await storyVectors(
      pool,
      col.articles.map((a) => hashOf.get(a.gkgRecordId)!),
    );
    await this.insert(
      col.articles.map((a) => ({
        ...a,
        embedding: vecs.get(hashOf.get(a.gkgRecordId)!) ?? null,
      })),
    );
    this.log.log(
      `project ${p.id} ${stamp}: ${recs.length} corpus rows, ${col.english} English, ${col.articles.length} kept (metadata)`,
    );
    return col.articles.length;
  }

  /** Semantic project: bucket match on the corpus vectors (the embedder only for unembedded titles). */
  private async processSemantic(
    p: ActiveProject,
    stamp: string,
    buckets: PreparedBucket[],
    recs: CorpusRecord[],
  ): Promise<number> {
    const seen = new Set<string>();
    const pick = recs.filter(
      (r) =>
        r.rec.title.trim() &&
        isLatinTitle(r.rec.title) &&
        !seen.has(r.rec.gkg_record_id) &&
        seen.add(r.rec.gkg_record_id),
    );
    const vecs = await storyVectors(
      pool,
      pick.map((r) => r.titleHash),
    );
    const byTitle = new Map<string, number[]>();
    for (const r of pick) {
      const v = vecs.get(r.titleHash);
      if (v) byTitle.set(r.rec.title, v);
    }
    const embedder: Embedder = {
      embed: async (titles) => {
        const missing = titles.filter((t) => !byTitle.has(t));
        if (missing.length) {
          const got = await this.embedder.embed(missing);
          missing.forEach((t, i) => byTitle.set(t, got[i]));
        }
        return titles.map((t) => byTitle.get(t)!);
      },
    };
    const rows: Article[] = pick.map((r) =>
      articleFromRecord(p.id, stamp, r.rec),
    );
    const kept = await matchFile(rows, buckets, embedder);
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
    this.log.log(
      `project ${p.id} ${stamp}: ${recs.length} corpus rows, ${pick.length} English headlines, ${kept.articles.length} kept (semantic)`,
    );
    return kept.articles.length;
  }

  private async insert(articles: Article[]) {
    await db.transaction(async (tx) => {
      for (let i = 0; i < articles.length; i += CHUNK)
        await tx
          .insert(schema.article)
          .values(articles.slice(i, i + CHUNK))
          .onConflictDoNothing();
    });
  }

  /** Running dedup / labeling passes, one of each per project at a time. */
  private readonly deduping = new Map<string, Promise<void>>();
  private readonly labeling = new Map<string, Promise<void>>();

  /** Dedup pending articles. Joins a pass already running for the project; never throws. */
  private dedup(projectId: string): Promise<void> {
    const running = this.deduping.get(projectId);
    if (running) return running;
    const run = this.stories
      .dedupPending(projectId)
      .then(() => undefined)
      .catch((e: Error) =>
        this.log.warn(`project ${projectId}: dedup failed: ${e.message}`),
      )
      .finally(() => this.deduping.delete(projectId));
    this.deduping.set(projectId, run);
    return run;
  }

  /** Label in capped batches without waiting, until a batch finds nothing new; one run per project. */
  private labelInBackground(projectId: string): void {
    if (this.labeling.has(projectId)) return;
    const run = (async () => {
      for (;;) {
        const s = await this.incidents.label(projectId);
        if (!s || !s.labeled || s.failed) break; // done, or retry on the next tick
      }
      this.opening.refresh(projectId); // labels change the brief's ranking
    })().finally(() => this.labeling.delete(projectId));
    this.labeling.set(projectId, run);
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
