/**
 * The corpus jobs (port of backend storage/corpus.service.ts, minus Nest and the timer):
 *   ingest  catch-up embed, then every GKG file of the last CORPUS_DAYS not yet in
 *           corpus_ingest_log, newest first (normally the newest 1; after downtime or on a fresh
 *           database, everything missing). A file GDELT has not published yet is skipped and
 *           picked up next run. Then expire rows older than the window and VACUUM corpus_title.
 *   embed   embed pending titles only
 *   expire  expiry alone
 * New titles are embedded right after the file that brought them, in the same run.
 * One job at a time across processes (Postgres session advisory lock). A job that finds the lock
 * taken does nothing. Files are processed one by one: the VPS has 512 MB.
 */
import type { Pool } from 'pg';
import type { RunCtx } from './ctx.ts';
import { embedPass, passLine } from './embed.ts';
import type { EmbedCall } from './embed.ts';
import {
  LAST_UPDATE_URL,
  parseLastUpdate,
  recentStamps,
  stampToDate,
} from './gdelt.ts';
import { expire, ingestFile } from './ingest.ts';
import type { FileCounts } from './ingest.ts';
import { isOomError, MemoryLimitError } from './memory.ts';
import { openLines } from './stream.ts';
import type { OpenLines } from './stream.ts';

const LOCK_KEY = 'corpus_ingest';

export type RunStatus =
  | 'done' // finished (some files may have failed: see `failedFiles`)
  | 'locked' // another run holds the lock; nothing was done
  | 'memory' // stopped cleanly over the memory ceiling; the next run retries
  | 'failed'; // the run itself failed (GDELT unreachable, database down...)

export interface RunResult {
  status: RunStatus;
  files: number;
  failedFiles: number;
  skippedFiles: number;
  embedded: number;
  expired: { articles: number; titles: number };
  seconds: number;
  error?: string;
}

const empty = (): RunResult => ({
  status: 'done',
  files: 0,
  failedFiles: 0,
  skippedFiles: 0,
  embedded: 0,
  expired: { articles: 0, titles: 0 },
  seconds: 0,
});

/** Runs `job` under the advisory lock. Never throws: failures come back as status 'failed'. */
async function locked(
  pool: Pool,
  ctx: RunCtx,
  job: (r: RunResult) => Promise<void>,
): Promise<RunResult> {
  const t0 = Date.now();
  const r = empty();
  const lock = await pool.connect();
  try {
    const q = await lock.query<{ ok: boolean }>(
      'SELECT pg_try_advisory_lock(hashtext($1)) AS ok',
      [LOCK_KEY],
    );
    if (!q.rows[0].ok) {
      ctx.log('another corpus run holds the lock, skipping');
      r.status = 'locked';
      return r;
    }
    try {
      await job(r);
    } finally {
      await lock.query('SELECT pg_advisory_unlock(hashtext($1))', [LOCK_KEY]);
    }
  } catch (e) {
    if (e instanceof MemoryLimitError) {
      r.status = 'memory';
      r.error = e.message;
      ctx.log(
        `STOPPING for memory: ${e.message}. Unfinished work is picked up by the next run.`,
      );
    } else {
      r.status = 'failed';
      r.error = (e as Error).message;
      ctx.log(`corpus run failed: ${r.error}`);
    }
  } finally {
    lock.release();
    r.seconds = Math.round((Date.now() - t0) / 1000);
  }
  return r;
}

/** One embed pass; a pass stopped for memory ends the run through MemoryLimitError. */
async function embedStep(
  pool: Pool,
  embed: EmbedCall,
  ctx: RunCtx,
  r: RunResult,
  label: string,
  since?: Date,
) {
  const p = await embedPass(pool, embed, ctx, since);
  r.embedded += p.embedded;
  ctx.log(passLine(label, p));
  if (p.stopped) throw new MemoryLimitError(p.stopped);
}

/** One file; on an allocation failure shrinks the batches and tries it once more. */
export async function ingestOne(
  pool: Pool,
  stamp: string,
  open: OpenLines,
  ctx: RunCtx,
): Promise<FileCounts | null | 'skipped'> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await ingestFile(pool, stamp, open, ctx);
    } catch (e) {
      if (e instanceof MemoryLimitError || !isOomError(e)) throw e;
      ctx.sizing.shrink();
      ctx.log(
        `corpus ${stamp}: out of memory (${(e as Error).message}); batches now ingest ${ctx.sizing.cur.ingest}` +
          (attempt === 0
            ? ', retrying once'
            : ', skipping the file until the next run'),
      );
      if (attempt > 0) return 'skipped';
      await ctx.guard.recovered();
    }
  }
}

export async function runIngest(
  pool: Pool,
  ctx: RunCtx,
  embed: EmbedCall | null,
  open: OpenLines = openLines,
): Promise<RunResult> {
  return locked(pool, ctx, async (r) => {
    // catch-up first: anything left unembedded (and, on a filled corpus, the initial backfill)
    if (embed) await embedStep(pool, embed, ctx, r, 'corpus embed catch-up');
    else ctx.log('WARN corpus embed: OPENAI_API_KEY not set, skipping');
    const res = await fetch(LAST_UPDATE_URL, {
      signal: AbortSignal.timeout(60_000),
    });
    if (!res.ok) throw new Error(`lastupdate.txt: HTTP ${res.status}`);
    const latest = parseLastUpdate(await res.text());
    if (!latest) throw new Error('no GKG file in lastupdate.txt');

    const want = recentStamps(latest, ctx.days * 24); // newest first
    const have = new Set(
      (
        await pool.query<{ file_stamp: string }>(
          'SELECT file_stamp FROM corpus_ingest_log WHERE file_stamp >= $1',
          [want[want.length - 1]],
        )
      ).rows.map((x) => x.file_stamp),
    );
    for (const stamp of want) {
      if (have.has(stamp)) continue;
      try {
        const c = await ingestOne(pool, stamp, open, ctx);
        if (c === 'skipped') {
          r.skippedFiles++;
          continue;
        }
        if (!c) continue; // not published (yet): next run
        r.files++;
        ctx.log(
          `corpus ${stamp}: read ${c.rowsRead}, english ${c.english}, new articles ${c.articlesNew}, ` +
            `repeated urls ${c.urlsRepeated}, new titles ${c.titlesNew}, repeated titles ${c.titlesRepeated}`,
        );
        if (embed && c.titlesNew)
          await embedStep(
            pool,
            embed,
            ctx,
            r,
            `corpus embed ${stamp}`,
            stampToDate(stamp),
          );
      } catch (e) {
        if (e instanceof MemoryLimitError) throw e;
        r.failedFiles++;
        ctx.log(`WARN corpus ${stamp}: ${(e as Error).message}`);
      }
    }
    r.expired = await expire(pool, ctx);
    // keeps the visibility map current, so the search scan stays index-only after new rows
    await pool.query('VACUUM corpus_title');
    ctx.log(
      `corpus run: ${r.files} files${r.failedFiles ? `, ${r.failedFiles} failed` : ''}${r.skippedFiles ? `, ${r.skippedFiles} skipped` : ''}, ` +
        `expired ${r.expired.articles} articles, ${r.expired.titles} titles`,
    );
  });
}

export function runEmbed(
  pool: Pool,
  ctx: RunCtx,
  embed: EmbedCall,
): Promise<RunResult> {
  return locked(pool, ctx, (r) =>
    embedStep(pool, embed, ctx, r, 'corpus embed'),
  );
}

export function runExpire(pool: Pool, ctx: RunCtx): Promise<RunResult> {
  return locked(pool, ctx, async (r) => {
    r.expired = await expire(pool, ctx);
    await pool.query('VACUUM corpus_title');
    ctx.log(
      `corpus expire: ${r.expired.articles} articles, ${r.expired.titles} titles older than ${ctx.days} days`,
    );
  });
}
