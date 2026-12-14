/**
 * Embeds corpus titles once: text-embedding-3-small at 512 dims, title text only. Each row gets
 * the unit vector as halfvec(512) and a 1-bit copy (bit i = 1 when component i > 0) as bit(512).
 *
 * A pass picks rows with embedding IS NULL inside the window, newest first_seen first, `embed`
 * titles per request and at most `inFlight` requests at once (both from ctx.sizing, read afresh
 * for every round so a memory shrink applies at once). 429 / 5xx / network errors are retried
 * with exponential backoff and jitter (Retry-After honoured), up to MAX_RETRIES times; a batch
 * that still fails stays NULL for the next run and the pass moves on. Each batch is written in
 * one UPDATE ... FROM (VALUES ...). Re-running a pass on an embedded corpus does nothing.
 *
 * Memory: before each round the MemoryGuard is checked (over -> halve the batches, pause, and if
 * still over the pass stops with `stopped` set). An allocation failure inside a batch halves the
 * batches and retries that batch once in smaller pieces; a second failure skips it.
 */
import type { Pool } from 'pg';
import type { RunCtx } from './ctx.ts';
import { isOomError, MemoryLimitError, relieve } from './memory.ts';

export const EMB_DIM = 512;
const MODEL = 'text-embedding-3-small';
const USD_PER_M_TOKENS = 0.02;
const MAX_RETRIES = 5;
const NORM_TOL = 1e-3;

export interface PassStats {
  embedded: number;
  batches: number;
  retries: number;
  failedBatches: number;
  /** batches that hit an allocation failure and were retried smaller */
  oomRetries: number;
  tokens: number;
  renormalized: number;
  costUsd: number;
  ms: number;
  lastError?: string;
  /** set when the pass ended early because memory stayed over the ceiling */
  stopped?: string;
}

/** The embeddings call; tests can swap it. Returns vectors in input order and tokens used. */
export type EmbedCall = (
  titles: string[],
  onRetry: () => void,
) => Promise<{ vectors: number[][]; tokens: number }>;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

class RetryableError extends Error {
  retryAfterMs?: number;
  constructor(msg: string, retryAfterMs?: number) {
    super(msg);
    this.retryAfterMs = retryAfterMs;
  }
}

export function openAIEmbed(apiKey: string): EmbedCall {
  return async (titles, onRetry) => {
    if (!apiKey) throw new Error('OPENAI_API_KEY is not set');
    for (let attempt = 0; ; attempt++) {
      try {
        return await callOnce(apiKey, titles);
      } catch (e) {
        if (!(e instanceof RetryableError) || attempt >= MAX_RETRIES) throw e;
        onRetry();
        const backoff = 1000 * 2 ** attempt * (0.5 + Math.random());
        await sleep(Math.max(backoff, e.retryAfterMs ?? 0));
      }
    }
  };
}

async function callOnce(apiKey: string, titles: string[]) {
  let res: Response;
  try {
    res = await fetch('https://api.openai.com/v1/embeddings', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: MODEL,
        input: titles,
        dimensions: EMB_DIM,
      }),
      signal: AbortSignal.timeout(120_000),
    });
  } catch (e) {
    throw new RetryableError(`network: ${(e as Error).message}`);
  }
  if (res.status === 429 || res.status >= 500) {
    await res.body?.cancel();
    const ra = Number(res.headers.get('retry-after'));
    throw new RetryableError(
      `HTTP ${res.status}`,
      Number.isFinite(ra) && ra > 0 ? ra * 1000 : undefined,
    );
  }
  if (!res.ok)
    throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const body = (await res.json()) as {
    data: { index: number; embedding: number[] }[];
    usage?: { prompt_tokens?: number; total_tokens?: number };
  };
  if (!Array.isArray(body.data) || body.data.length !== titles.length)
    throw new Error('unexpected response shape');
  const vectors = new Array<number[]>(titles.length);
  for (const d of body.data) vectors[d.index] = d.embedding;
  if (vectors.some((v) => !v || v.length !== EMB_DIM))
    throw new Error('unexpected vector length');
  return {
    vectors,
    tokens: body.usage?.prompt_tokens ?? body.usage?.total_tokens ?? 0,
  };
}

/** Unit length, re-normalized when off by more than NORM_TOL. Returns whether it was. */
export function unit(v: number[]): boolean {
  const n = Math.sqrt(v.reduce((s, x) => s + x * x, 0));
  if (Math.abs(n - 1) <= NORM_TOL || n === 0) return false;
  for (let i = 0; i < v.length; i++) v[i] /= n;
  return true;
}

/** '0101...': bit i = 1 when component i > 0. */
export const signBits = (v: number[]) =>
  v.map((x) => (x > 0 ? '1' : '0')).join('');

const chunks = <T>(xs: T[], n: number): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n));
  return out;
};

type Row = { h: string; title: string };

/**
 * One pass over pending rows. `since` limits it to rows first seen at or after that time (the
 * per-file pass); without it, every pending row in the window (the catch-up pass).
 */
export async function embedPass(
  pool: Pool,
  call: EmbedCall,
  ctx: RunCtx,
  since?: Date,
  now = new Date(),
): Promise<PassStats> {
  const t0 = Date.now();
  const s: PassStats = {
    embedded: 0,
    batches: 0,
    retries: 0,
    failedBatches: 0,
    oomRetries: 0,
    tokens: 0,
    renormalized: 0,
    costUsd: 0,
    ms: 0,
  };
  const cutoff = new Date(now.getTime() - ctx.days * 86_400_000);
  const failed: string[] = []; // hashes of failed batches: skipped for the rest of this pass

  /** embed and write one batch; throws on any failure */
  const embedRows = async (b: Row[]) => {
    s.batches++;
    const r = await call(
      b.map((x) => x.title),
      () => s.retries++,
    );
    s.tokens += r.tokens;
    for (const v of r.vectors) if (unit(v)) s.renormalized++;
    const n = await writeRows(pool, b, r.vectors); // not `+= await`: two batches race
    s.embedded += n;
  };

  const runBatch = async (b: Row[]) => {
    try {
      await embedRows(b);
    } catch (e) {
      let err = e;
      if (isOomError(e)) {
        // shrink, then once more in pieces of the new size; a second failure skips the batch
        s.oomRetries++;
        ctx.sizing.shrink();
        ctx.log(
          `embed: out of memory on a batch of ${b.length} (${(e as Error).message}); retrying in pieces of ${ctx.sizing.cur.embed}`,
        );
        await ctx.guard.recovered();
        try {
          for (const piece of chunks(b, ctx.sizing.cur.embed))
            await embedRows(piece);
          return;
        } catch (e2) {
          err = e2;
          if (isOomError(e2))
            ctx.log(
              `embed: out of memory again, skipping ${b.length} titles until the next run`,
            );
        }
      }
      s.failedBatches++;
      s.lastError = (err as Error).message;
      for (const x of b) failed.push(x.h);
    }
  };

  for (;;) {
    try {
      await relieve(ctx.guard, ctx.sizing, async () => undefined, ctx.log);
    } catch (e) {
      if (!(e instanceof MemoryLimitError)) throw e;
      s.stopped = e.message;
      break;
    }
    const { embed, inFlight } = ctx.sizing.cur;
    const limit = embed * inFlight;
    const { rows } = await pool.query<Row>(
      `SELECT title_hash::text AS h, title FROM corpus_title
       WHERE embedding IS NULL AND last_seen >= $1 AND first_seen >= $2
         AND NOT (title_hash = ANY($3::bigint[]))
       ORDER BY first_seen DESC LIMIT $4`,
      [cutoff, since ?? new Date(0), failed, limit],
    );
    if (!rows.length) break;
    await Promise.all(chunks(rows, embed).map(runBatch));
    if (rows.length < limit) break;
  }
  s.costUsd = (s.tokens / 1e6) * USD_PER_M_TOKENS;
  s.ms = Date.now() - t0;
  return s;
}

async function writeRows(
  pool: Pool,
  rows: { h: string }[],
  vectors: number[][],
): Promise<number> {
  const params: string[] = [];
  const values = rows.map((r, i) => {
    params.push(r.h, `[${vectors[i].join(',')}]`, signBits(vectors[i]));
    const k = i * 3;
    return `($${k + 1}::bigint, $${k + 2}::halfvec(${EMB_DIM}), $${k + 3}::bit(${EMB_DIM}))`;
  });
  const r = await pool.query(
    `UPDATE corpus_title t SET embedding = v.e, emb_bits = v.b, embedded_at = now()
     FROM (VALUES ${values.join(',')}) AS v(h, e, b)
     WHERE t.title_hash = v.h AND t.embedding IS NULL`,
    params,
  );
  return r.rowCount ?? 0;
}

export const passLine = (label: string, p: PassStats) =>
  `${label}: embedded ${p.embedded} titles, ${p.batches} batches, ${p.retries} retries, ` +
  `${p.failedBatches} failed batches, ${p.tokens} tokens, ~$${p.costUsd.toFixed(4)}, ` +
  `${(p.ms / 1000).toFixed(0)}s` +
  (p.renormalized ? `, ${p.renormalized} re-normalized` : '') +
  (p.oomRetries ? `, ${p.oomRetries} memory retries` : '') +
  (p.lastError ? ` (last error: ${p.lastError})` : '') +
  (p.stopped ? ` STOPPED: ${p.stopped}` : '');
