/**
 * Corpus ingest of one GKG file, and expiry. Every English headline is kept, no topic filter.
 * The file is streamed line by line (stream.ts) and written in batches of ctx.sizing.cur.ingest
 * records; dedup lives in Postgres (primary keys on url_hash and title_hash), so nothing is held
 * in app memory across batches. English = not machine-translated and a mostly Latin title.
 *
 * Memory: every CHECK_EVERY lines the MemoryGuard is asked; over the ceiling, the current batch
 * is written out, batch sizes are halved and the run pauses. Still over -> MemoryLimitError, and
 * the file is not logged as ingested, so the next run does it again (what was written stays,
 * repeats are deduplicated).
 */
import type { Pool } from 'pg';
import type { RunCtx } from './ctx.ts';
import { gkgUrl, stampToDate } from './gdelt.ts';
import { isLatinTitle, parseLine } from './gkg.ts';
import type { CorpusLocation, Location } from './gkg.ts';
import { relieve, isOomError } from './memory.ts';
import {
  hash64,
  normalizeTitle,
  normalizeUrl,
  wordCount,
} from './normalize.ts';
import type { OpenLines } from './stream.ts';

const MIN_WORDS = 4;
/** Lines between memory checks: process.memoryUsage() is a syscall, too slow per line. */
export const CHECK_EVERY = 100;

export interface FileCounts {
  rowsRead: number;
  english: number;
  articlesNew: number;
  urlsRepeated: number;
  titlesNew: number;
  titlesRepeated: number;
}

/**
 * One batch, deduplicated inside itself by hash. Rows are kept as JSON text: a field cut from a GKG
 * line would keep the whole (large) line alive until the batch is written.
 */
class Batch {
  /** title_hash -> title and the country codes of its articles in this batch */
  titles = new Map<string, { title: string; countries: Set<string> }>();
  articles = new Map<string, string>();
  records = 0;

  add(
    urlHash: string,
    titleHash: string,
    title: string,
    countries: string[],
    article: object,
  ) {
    this.records++;
    const t = this.titles.get(titleHash);
    if (t) for (const cc of countries) t.countries.add(cc);
    else this.titles.set(titleHash, { title, countries: new Set(countries) });
    if (!this.articles.has(urlHash))
      this.articles.set(
        urlHash,
        JSON.stringify({
          url_hash: urlHash,
          title_hash: titleHash,
          ...article,
        }),
      );
  }
}

const jsonArray = (xs: Iterable<string>) => `[${[...xs].join(',')}]`;

/** Geocoded places, one per name, plus adm1 and feature id so a classifier can match zones on
 * corpus rows exactly as on GKG lines. */
export function corpusLocations(locs: Location[]): CorpusLocation[] {
  const out = new Map<string, CorpusLocation>();
  for (const l of locs)
    if (l.lat !== null && l.lon !== null && !out.has(l.name))
      out.set(l.name, {
        name: l.name,
        cc: l.cc,
        type: l.type,
        lat: l.lat,
        lon: l.lon,
        ...(l.adm1 ? { adm1: l.adm1 } : {}),
        ...(l.feature_id ? { fid: l.feature_id } : {}),
      });
  return [...out.values()];
}

/** Distinct GDELT (FIPS) country codes of an article's locations. */
export const locationCountries = (locs: { cc?: string | null }[]) => [
  ...new Set(locs.map((l) => l.cc).filter((c): c is string => !!c)),
];

/** Ingests one file and logs it in corpus_ingest_log. null when GDELT has no such file yet. */
export async function ingestFile(
  pool: Pool,
  stamp: string,
  open: OpenLines,
  ctx: RunCtx,
): Promise<FileCounts | null> {
  const lines = await open(gkgUrl(stamp));
  if (!lines) return null;
  const at = stampToDate(stamp).toISOString();
  const c: FileCounts = {
    rowsRead: 0,
    english: 0,
    articlesNew: 0,
    urlsRepeated: 0,
    titlesNew: 0,
    titlesRepeated: 0,
  };
  let batch = new Batch();
  const flush = async () => {
    if (!batch.records) return;
    const b = batch;
    batch = new Batch(); // drop the reference first: the write may take a while
    await writeBatch(pool, b, at, c);
  };
  for await (const line of lines) {
    if (!line) continue;
    if (++c.rowsRead % CHECK_EVERY === 0)
      await relieve(ctx.guard, ctx.sizing, flush, ctx.log);
    const rec = parseLine(line);
    if (!rec || rec.translated || !isLatinTitle(rec.title)) continue;
    c.english++;
    const title = rec.title.trim();
    if (!title || wordCount(title) < MIN_WORDS || !rec.url) continue;
    const norm = normalizeTitle(title);
    if (!norm) continue;
    const locations = corpusLocations(rec.locations);
    batch.add(
      hash64(normalizeUrl(rec.url)),
      hash64(norm),
      title,
      locationCountries(locations),
      {
        url: rec.url,
        source: rec.source,
        locations,
        themes: [...rec.themes].filter(Boolean).sort(),
        gkg_record_id: rec.gkg_record_id,
        orgs: [...new Set(rec.orgs)].filter(Boolean).sort(),
        persons: [...new Set(rec.persons)].filter(Boolean).sort(),
        tone: rec.tone,
      },
    );
    if (batch.records >= ctx.sizing.cur.ingest) await flush();
  }
  await flush();
  await pool.query(
    `INSERT INTO corpus_ingest_log (file_stamp, rows_read, english, articles_new, urls_repeated,
       titles_new, titles_repeated) VALUES ($1,$2,$3,$4,$5,$6,$7)
     ON CONFLICT (file_stamp) DO NOTHING`,
    [
      stamp,
      c.rowsRead,
      c.english,
      c.articlesNew,
      c.urlsRepeated,
      c.titlesNew,
      c.titlesRepeated,
    ],
  );
  return c;
}

/** Titles first (articles reference them), then articles, in one transaction. */
async function writeBatch(pool: Pool, b: Batch, at: string, c: FileCounts) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // first_seen also takes the least: the backfill runs newest first
    const t = await client.query<{ inserted: boolean }>(
      `INSERT INTO corpus_title (title_hash, title, first_seen, last_seen, countries)
       SELECT r.title_hash, r.title, $2::timestamptz, $2::timestamptz, r.countries
       FROM jsonb_to_recordset($1::jsonb) AS r(title_hash bigint, title text, countries text[])
       ON CONFLICT (title_hash) DO UPDATE
         SET last_seen = greatest(corpus_title.last_seen, excluded.last_seen),
             first_seen = least(corpus_title.first_seen, excluded.first_seen),
             countries = ARRAY(SELECT DISTINCT c FROM unnest(corpus_title.countries || excluded.countries) AS c ORDER BY c)
         -- skip no-op updates: each would write a new row version (bloat, and pages the
         -- search scan can no longer answer from the index alone until the next VACUUM)
         WHERE excluded.last_seen > corpus_title.last_seen
            OR excluded.first_seen < corpus_title.first_seen
            OR NOT excluded.countries <@ corpus_title.countries
       RETURNING (xmax = 0) AS inserted`,
      [
        jsonArray(
          [...b.titles].map(([h, t]) =>
            JSON.stringify({
              title_hash: h,
              title: t.title,
              countries: [...t.countries].sort(),
            }),
          ),
        ),
        at,
      ],
    );
    const a = await client.query(
      `INSERT INTO corpus_article (url_hash, title_hash, url, source, published_at, locations, themes,
         gkg_record_id, orgs, persons, tone)
       SELECT r.url_hash, r.title_hash, r.url, r.source, $2::timestamptz, r.locations, r.themes,
              r.gkg_record_id, coalesce(r.orgs, '{}'), coalesce(r.persons, '{}'), r.tone
       FROM jsonb_to_recordset($1::jsonb)
         AS r(url_hash bigint, title_hash bigint, url text, source text, locations jsonb, themes text[],
              gkg_record_id text, orgs text[], persons text[], tone real)
       ON CONFLICT (url_hash) DO NOTHING`,
      [jsonArray(b.articles.values()), at],
    );
    await client.query('COMMIT');
    const newTitles = t.rows.filter((x) => x.inserted).length;
    c.titlesNew += newTitles;
    c.titlesRepeated += b.records - newTitles;
    c.articlesNew += a.rowCount ?? 0;
    c.urlsRepeated += b.records - (a.rowCount ?? 0);
  } catch (e) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw e;
  } finally {
    client.release();
  }
}

/**
 * Deletes articles, then titles, older than the window, ctx.sizing.cur.expire rows per statement.
 * A Postgres out-of-memory error shrinks the batch and retries that statement once; a second one
 * ends that delete loop (the rest is expired next run).
 */
export async function expire(pool: Pool, ctx: RunCtx, now = new Date()) {
  const cutoff = new Date(now.getTime() - ctx.days * 86_400_000).toISOString();
  const loop = async (sql: string) => {
    let n = 0;
    let retried = false;
    for (;;) {
      const size = ctx.sizing.cur.expire;
      try {
        const r = await pool.query(sql, [cutoff, size]);
        n += r.rowCount ?? 0;
        if ((r.rowCount ?? 0) < size) return n;
        retried = false;
      } catch (e) {
        if (!isOomError(e)) throw e;
        ctx.sizing.shrink();
        ctx.log(
          `expire: out of memory at batch ${size}: ${(e as Error).message}; batch now ${ctx.sizing.cur.expire}${retried ? ', giving up on this step' : ', retrying'}`,
        );
        if (retried) return n;
        retried = true;
        await ctx.guard.recovered();
      }
    }
  };
  const articles = await loop(
    `DELETE FROM corpus_article WHERE url_hash IN
       (SELECT url_hash FROM corpus_article WHERE published_at < $1 LIMIT $2)`,
  );
  // a title's last_seen is never older than its newest article, so none is still referenced;
  // NOT EXISTS keeps it safe if one ever is
  const titles = await loop(
    `DELETE FROM corpus_title WHERE title_hash IN
       (SELECT t.title_hash FROM corpus_title t WHERE t.last_seen < $1
          AND NOT EXISTS (SELECT 1 FROM corpus_article a WHERE a.title_hash = t.title_hash)
        LIMIT $2)`,
  );
  return { articles, titles };
}
