/**
 * Embeds corpus titles once: text-embedding-3-small at 512 dims, title text only. Each row gets
 * the unit vector as halfvec(512) and a 1-bit copy (bit i = 1 when component i > 0) as bit(512).
 *
 * A pass picks rows with embedding IS NULL inside the window, newest first_seen first, BATCH
 * titles per request and at most IN_FLIGHT requests at once. 429 / 5xx / network errors are
 * retried with exponential backoff and jitter (Retry-After honoured), up to MAX_RETRIES times; a
 * batch that still fails stays NULL for the next run and the pass moves on. Each batch is written
 * in one UPDATE ... FROM (VALUES ...). Re-running a pass on an embedded corpus does nothing.
 */
import type { Pool } from 'pg';
import { CORPUS_DAYS } from './ingest';

export const EMB_DIM = 512;
const MODEL = 'text-embedding-3-small';
const USD_PER_M_TOKENS = 0.02;
const BATCH = 1000;
const IN_FLIGHT = 2;
const MAX_RETRIES = 5;
const NORM_TOL = 1e-3;

export interface PassStats {
  embedded: number;
  batches: number;
  retries: number;
  failedBatches: number;
  tokens: number;
  renormalized: number;
  costUsd: number;
  ms: number;
  lastError?: string;
}

/** The embeddings call; tests can swap it. Returns vectors in input order and tokens used. */
export type EmbedCall = (
  titles: string[],
  onRetry: () => void,
) => Promise<{ vectors: number[][]; tokens: number }>;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

class RetryableError extends Error {
  constructor(
    msg: string,
    readonly retryAfterMs?: number,
  ) {
    super(msg);
  }
}

export function openAIEmbed(
  apiKey = process.env.OPENAI_API_KEY ?? '',
): EmbedCall {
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

/**
 * One pass over pending rows. `since` limits it to rows first seen at or after that time (the
 * per-file pass); without it, every pending row in the window (the catch-up pass).
 */
export async function embedPass(
  pool: Pool,
  call: EmbedCall,
  since?: Date,
  now = new Date(),
): Promise<PassStats> {
  const t0 = Date.now();
  const s: PassStats = {
    embedded: 0,
    batches: 0,
    retries: 0,
    failedBatches: 0,
    tokens: 0,
    renormalized: 0,
    costUsd: 0,
    ms: 0,
  };
  const cutoff = new Date(now.getTime() - CORPUS_DAYS * 86_400_000);
  const failed: string[] = []; // hashes of failed batches: skipped for the rest of this pass
  for (;;) {
    const { rows } = await pool.query<{ h: string; title: string }>(
      `SELECT title_hash::text AS h, title FROM corpus_title
       WHERE embedding IS NULL AND last_seen >= $1 AND first_seen >= $2
         AND NOT (title_hash = ANY($3::bigint[]))
       ORDER BY first_seen DESC LIMIT $4`,
      [cutoff, since ?? new Date(0), failed, BATCH * IN_FLIGHT],
    );
    if (!rows.length) break;
    const batches: (typeof rows)[] = [];
    for (let i = 0; i < rows.length; i += BATCH)
      batches.push(rows.slice(i, i + BATCH));
    await Promise.all(
      batches.map(async (b) => {
        s.batches++;
        try {
          const r = await call(
            b.map((x) => x.title),
            () => s.retries++,
          );
          s.tokens += r.tokens;
          for (const v of r.vectors) if (unit(v)) s.renormalized++;
          const n = await writeBatch(pool, b, r.vectors); // not `+= await`: two batches race
          s.embedded += n;
        } catch (e) {
          s.failedBatches++;
          s.lastError = (e as Error).message;
          for (const x of b) failed.push(x.h);
        }
      }),
    );
    if (rows.length < BATCH * IN_FLIGHT) break;
  }
  s.costUsd = (s.tokens / 1e6) * USD_PER_M_TOKENS;
  s.ms = Date.now() - t0;
  return s;
}

async function writeBatch(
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
  (p.lastError ? ` (last error: ${p.lastError})` : '');
