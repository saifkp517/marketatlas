/**
 * The shared corpus job: the only GDELT downloader. Runs at startup and then every 15 minutes:
 *   1. ingest every GKG file of the last CORPUS_DAYS not yet in corpus_ingest_log, newest first
 *      (normally the newest 1; after downtime or on a fresh database, everything missing).
 *      A file GDELT has not published yet is skipped and picked up next run.
 *   2. expire rows older than the window, then VACUUM corpus_title
 * Embeddings (embed.ts): a catch-up pass before step 1, and a pass after each file for its new
 * titles, so new data is embedded in the same run that ingested it.
 * Clustering (cluster.ts): after each embed pass, newly embedded titles join a story cluster or
 * start one; after expiry, clusters with no titles left are dropped.
 * One run at a time across processes (Postgres session advisory lock); a tick that finds a run
 * still going does nothing. Files are processed one by one: the VPS has 512 MB.
 */
import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { pool } from '../db/client';
import {
  LAST_UPDATE_URL,
  parseLastUpdate,
  recentStamps,
  stampToDate,
} from './gdelt';
import { openLines } from './stream';
import { embedPass, EmbedCall, openAIEmbed, passLine } from './embed';
import { CORPUS_DAYS, expire, ingestFile } from './ingest';
import { clusterLine, clusterPass, pruneClusters } from './cluster';

/** GDELT publishes a file every 15 minutes. */
const TICK_MS = 15 * 60 * 1000;
const LOCK_KEY = 'corpus_ingest';

@Injectable()
export class CorpusService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger(CorpusService.name);
  private timer?: NodeJS.Timeout;
  /** null without OPENAI_API_KEY: titles stay unembedded until a key is set */
  private readonly embed: EmbedCall | null = process.env.OPENAI_API_KEY
    ? openAIEmbed()
    : null;

  onModuleInit() {
    if (process.env.NODE_ENV === 'test' || process.env.CORPUS === 'off') return;
    void this.run();
    this.timer = setInterval(() => void this.run(), TICK_MS);
  }

  onModuleDestroy() {
    clearInterval(this.timer);
  }

  /** One run. Returns false when another run holds the lock. Never throws. */
  async run(): Promise<boolean> {
    const lock = await pool.connect();
    try {
      const r = await lock.query<{ ok: boolean }>(
        'SELECT pg_try_advisory_lock(hashtext($1)) AS ok',
        [LOCK_KEY],
      );
      if (!r.rows[0].ok) return false;
      try {
        await this.ingestAndExpire();
      } finally {
        await lock.query('SELECT pg_advisory_unlock(hashtext($1))', [LOCK_KEY]);
      }
      return true;
    } catch (e) {
      this.log.warn(`corpus run failed: ${(e as Error).message}`);
      return true;
    } finally {
      lock.release();
    }
  }

  /** A failed pass is logged, not thrown: the titles stay unclustered for the next one. */
  private async cluster(label: string) {
    try {
      this.log.log(clusterLine(label, await clusterPass(pool)));
    } catch (e) {
      this.log.warn(`${label}: ${(e as Error).message}`);
    }
  }

  private async ingestAndExpire() {
    const t0 = Date.now();
    // catch-up first: anything left unembedded (and, on a filled corpus, the initial backfill)
    if (this.embed)
      this.log.log(
        passLine('corpus embed catch-up', await embedPass(pool, this.embed)),
      );
    else this.log.warn('corpus embed: OPENAI_API_KEY not set, skipping');
    await this.cluster('corpus cluster catch-up');
    const res = await fetch(LAST_UPDATE_URL);
    if (!res.ok) throw new Error(`lastupdate.txt: HTTP ${res.status}`);
    const latest = parseLastUpdate(await res.text());
    if (!latest) throw new Error('no GKG file in lastupdate.txt');

    const want = recentStamps(latest, CORPUS_DAYS * 24); // newest first
    const have = new Set(
      (
        await pool.query<{ file_stamp: string }>(
          'SELECT file_stamp FROM corpus_ingest_log WHERE file_stamp >= $1',
          [want[want.length - 1]],
        )
      ).rows.map((r) => r.file_stamp),
    );
    let files = 0;
    for (const stamp of want) {
      if (have.has(stamp)) continue;
      try {
        const c = await ingestFile(pool, stamp, openLines);
        if (!c) continue; // not published (yet): next run
        files++;
        this.log.log(
          `corpus ${stamp}: read ${c.rowsRead}, english ${c.english}, new articles ${c.articlesNew}, ` +
            `repeated urls ${c.urlsRepeated}, new titles ${c.titlesNew}, repeated titles ${c.titlesRepeated}`,
        );
        if (this.embed && c.titlesNew)
          this.log.log(
            passLine(
              `corpus embed ${stamp}`,
              await embedPass(pool, this.embed, stampToDate(stamp)),
            ),
          );
        if (c.titlesNew) await this.cluster(`corpus cluster ${stamp}`);
      } catch (e) {
        this.log.warn(`corpus ${stamp}: ${(e as Error).message}`);
      }
    }
    const x = await expire(pool);
    const pruned = await pruneClusters(pool);
    // keeps the visibility map current, so the search scan stays index-only after new rows
    await pool.query('VACUUM corpus_title');
    this.log.log(
      `corpus run: ${files} files, expired ${x.articles} articles, ${x.titles} titles, ${pruned} clusters, ` +
        `${((Date.now() - t0) / 1000).toFixed(0)}s`,
    );
  }
}
