/**
 * Search the corpus: a plain-English question -> the K closest headlines in its time window.
 * No summary: the caller reads the headlines.
 *
 *   1. window   parseWindow (code only): days 1..CORPUS_DAYS, topic = question minus the date phrase
 *   2. save     a corpus_query row, before searching; filled in at the end
 *   3. embed    the topic exactly as titles are (embed.ts): 512 dims, unit length, sign bits
 *   4. scan     brute-force Hamming on emb_bits in Postgres, within hammingMax, nearest maxCandidates
 *   5. rerank   cosine on the full halfvec, top K, then drop hits under minCosine when it is set
 *   6. join     newest article per title (url, source, date) and its number of copies
 */
import type { Pool } from 'pg';
import type { SearchSettings } from './config.ts';
import { EMB_DIM, signBits, unit } from './embed.ts';
import type { EmbedCall } from './embed.ts';
import { parseWindow } from './window.ts';

export interface SearchHit {
  n: number;
  /** corpus_title.title_hash (bigint as text). */
  hash: string;
  title: string;
  source: string;
  url: string;
  published_at: string;
  copies: number;
  hamming: number;
  cosine: number;
}

export interface SearchResult {
  question: string;
  topic: string;
  days: number;
  from: string;
  to: string;
  settings: SearchSettings;
  results: SearchHit[];
  timings_ms: {
    parse: number;
    embed: number;
    candidates: number;
    rerank: number;
  };
  candidates: number;
  query_id?: string;
  error?: string;
}

export interface SearchOpts {
  pool: Pool;
  embed: EmbedCall;
  /** D, K, MAX_CANDIDATES, min cosine: env values with the CLI flags applied */
  settings: SearchSettings;
  /** corpus size in days: the window is clamped to 1..maxDays */
  maxDays: number;
  /** overrides the window read from the question (still 1..maxDays) */
  days?: number;
  /** only titles with an article located in one of these GDELT (FIPS) country codes */
  countries?: string[];
  now?: Date;
}

interface HitRow {
  h: string;
  title: string;
  cos: number;
  url: string;
  source: string;
  published_at: Date;
  copies: string;
}

export async function searchCorpus(
  question: string,
  opts: SearchOpts,
): Promise<SearchResult> {
  const { pool, settings } = opts;
  const now = opts.now ?? new Date();
  const t = { parse: 0, embed: 0, candidates: 0, rerank: 0 };
  let t0 = performance.now();
  const lap = () => {
    const x = performance.now() - t0;
    t0 = performance.now();
    return Math.round(x);
  };

  // 1. window
  const w = parseWindow(question, now, opts.maxDays);
  t.parse = lap();
  const base = (days: number, topic: string) => ({
    question,
    topic,
    days,
    from: new Date(now.getTime() - days * 86_400_000).toISOString(),
    to: now.toISOString(),
    settings,
  });
  if (!w.ok)
    return {
      ...base(0, ''),
      results: [],
      timings_ms: t,
      candidates: 0,
      error: w.error,
    };
  const days = Math.min(
    opts.maxDays,
    Math.max(1, Math.round(opts.days ?? w.days)),
  );

  // 2. save before searching
  const { rows: q } = await pool.query<{ id: string }>(
    `INSERT INTO corpus_query (question, topic, days, source) VALUES ($1, $2, $3, 'cli') RETURNING id`,
    [question, w.topic, days],
  );
  const id = q[0].id;
  const out: SearchResult = {
    ...base(days, w.topic),
    results: [],
    timings_ms: t,
    candidates: 0,
    query_id: id,
  };

  try {
    // 3. embed the topic like a title
    t0 = performance.now();
    const [v] = (await opts.embed([w.topic], () => undefined)).vectors;
    unit(v);
    const vec = `[${v.join(',')}]`;
    const bits = signBits(v);
    t.embed = lap();

    // 4. candidates: Hamming scan in Postgres
    const { rows: cand } = await pool.query<{ h: string; d: number }>(
      `SELECT title_hash::text AS h, emb_bits <~> $1::bit(${EMB_DIM}) AS d
       FROM corpus_title
       WHERE last_seen >= $2::timestamptz - $3 * interval '1 day'
         AND emb_bits IS NOT NULL
         AND (emb_bits <~> $1::bit(${EMB_DIM})) <= $4
         AND ($6::text[] IS NULL OR countries && $6::text[])
       ORDER BY d LIMIT $5`,
      [
        bits,
        now,
        days,
        settings.hammingMax,
        settings.maxCandidates,
        opts.countries?.length ? opts.countries : null,
      ],
    );
    out.candidates = cand.length;
    t.candidates = lap();

    // 5 + 6. rerank by cosine, then the newest article per title and its copies
    const ham = new Map(cand.map((c) => [c.h, Number(c.d)]));
    const hits: HitRow[] = !cand.length
      ? []
      : (
          await pool.query<HitRow>(
            `WITH top AS (
             SELECT title_hash, title, 1 - (embedding <=> $1::halfvec(${EMB_DIM})) AS cos
             FROM corpus_title WHERE title_hash = ANY($2::bigint[])
             ORDER BY embedding <=> $1::halfvec(${EMB_DIM}) LIMIT $3)
           SELECT top.title_hash::text AS h, top.title, top.cos, a.url, a.source,
                  a.published_at, a.copies
           FROM top CROSS JOIN LATERAL (
             SELECT url, source, published_at, count(*) OVER () AS copies
             FROM corpus_article WHERE title_hash = top.title_hash
             ORDER BY published_at DESC LIMIT 1) a
           ORDER BY top.cos DESC`,
            [vec, cand.map((c) => c.h), settings.k],
          )
        ).rows;
    // rows come best first, so a floor on cosine only trims the tail of the top K
    const kept =
      settings.minCosine === null
        ? hits
        : hits.filter((r) => Number(r.cos) >= settings.minCosine!);
    out.results = kept.map((r, i) => ({
      n: i + 1,
      hash: String(r.h),
      title: r.title,
      source: r.source,
      url: r.url,
      published_at: r.published_at.toISOString(),
      copies: Number(r.copies),
      hamming: ham.get(r.h) ?? -1,
      cosine: Math.round(Number(r.cos) * 10_000) / 10_000,
    }));
    t.rerank = lap();

    await pool.query(
      `UPDATE corpus_query SET candidates = $2, results = $3, result_hashes = $4::bigint[],
         timings_ms = $5 WHERE id = $1`,
      [
        id,
        out.candidates,
        out.results.length,
        kept.map((r) => r.h),
        JSON.stringify(t),
      ],
    );
    return out;
  } catch (e) {
    out.error = (e as Error).message;
    await pool
      .query(
        'UPDATE corpus_query SET error = $2, timings_ms = $3 WHERE id = $1',
        [id, out.error, JSON.stringify(t)],
      )
      .catch(() => undefined);
    return out;
  }
}
