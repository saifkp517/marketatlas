/**
 * Projects read the corpus instead of downloading GDELT (pipeline/fetch/fetch.service.ts).
 * A corpus file (one GKG 15-minute stamp) comes back as the records the classifier takes, and
 * kept titles' vectors come back at the size stories use.
 *
 * Vectors: corpus titles are text-embedding-3-small at 512 dims; project articles use the same
 * model at 384 (pipeline/stories). That model's shortened embeddings are the leading components
 * renormalized, so the first 384 of the stored 512, rescaled to unit length, are the 384-dim
 * embedding (up to halfvec rounding).
 *
 * Rows ingested before the corpus kept them have no GKG record id, orgs, persons, tone, adm1 or
 * feature id: the id falls back to "c<url_hash>", a country-level place's feature id to its
 * country code (GDELT's own feature id for countries), the rest stay empty.
 */
import type { Pool } from 'pg';
import type { GkgRecord, Location } from '../pipeline/classify/classify';
import { stampToDate } from '../pipeline/fetch/gdelt';
import type { CorpusLocation } from './schema';

export const STORY_DIM = 384;

type Q = Pick<Pool, 'query'>;

export interface CorpusRecord {
  rec: GkgRecord;
  titleHash: string;
  /** false while the title is not embedded yet */
  embedded: boolean;
}

interface Row {
  url_hash: string;
  title_hash: string;
  url: string;
  source: string;
  published_at: Date;
  locations: CorpusLocation[];
  themes: string[];
  gkg_record_id: string | null;
  orgs: string[];
  persons: string[];
  tone: number | null;
  title: string;
  embedded: boolean;
}

const toLocation = (l: CorpusLocation): Location => ({
  type: l.type,
  name: l.name,
  cc: l.cc,
  adm1: l.adm1 ?? '',
  lat: l.lat,
  lon: l.lon,
  feature_id: l.fid ?? (l.type === 1 ? l.cc : ''),
});

/** Every article of one corpus file, as classifier records. */
export async function loadStamp(db: Q, stamp: string): Promise<CorpusRecord[]> {
  const { rows } = await db.query<Row>(
    `SELECT a.url_hash::text, a.title_hash::text, a.url, a.source, a.published_at, a.locations,
            a.themes, a.gkg_record_id, a.orgs, a.persons, a.tone, t.title,
            t.embedding IS NOT NULL AS embedded
       FROM corpus_article a JOIN corpus_title t USING (title_hash)
      WHERE a.published_at = $1`,
    [stampToDate(stamp)],
  );
  return rows.map((r) => ({
    titleHash: r.title_hash,
    embedded: r.embedded,
    rec: {
      gkg_record_id: r.gkg_record_id ?? `c${r.url_hash}`,
      ts: r.published_at,
      source: r.source,
      url: r.url,
      themes: new Set(r.themes),
      locations: (r.locations ?? []).map(toLocation),
      orgs: r.orgs ?? [],
      persons: r.persons ?? [],
      tone: r.tone,
      amounts: '',
      translated: false,
      title: r.title,
    },
  }));
}

/** First `dim` components, rescaled to unit length. */
export function shorten(v: number[], dim = STORY_DIM): number[] {
  const head = v.slice(0, dim);
  const n = Math.hypot(...head);
  return n > 0 ? head.map((x) => x / n) : head;
}

/** title_hash -> 384-dim unit vector, for the titles that are embedded. */
export async function storyVectors(
  db: Q,
  titleHashes: string[],
): Promise<Map<string, number[]>> {
  const out = new Map<string, number[]>();
  const uniq = [...new Set(titleHashes)];
  for (let i = 0; i < uniq.length; i += 1000) {
    const { rows } = await db.query<{ h: string; v: string }>(
      `SELECT title_hash::text AS h, embedding::text AS v FROM corpus_title
        WHERE title_hash = ANY($1::bigint[]) AND embedding IS NOT NULL`,
      [uniq.slice(i, i + 1000)],
    );
    for (const r of rows) out.set(r.h, shorten(JSON.parse(r.v) as number[]));
  }
  return out;
}

/** Corpus files ingested at or after `since` (stamp), newest first. */
export async function corpusStamps(db: Q, since: string): Promise<string[]> {
  const { rows } = await db.query<{ s: string }>(
    `SELECT file_stamp AS s FROM corpus_ingest_log WHERE file_stamp >= $1 ORDER BY file_stamp DESC`,
    [since],
  );
  return rows.map((r) => r.s);
}

/** Times (ms) of corpus files published since `since`: a backfill's real total, since GDELT skips some slots. */
export async function corpusFileTimes(db: Q, since: Date): Promise<number[]> {
  const { rows } = await db.query<{ s: string }>(
    `SELECT file_stamp AS s FROM corpus_ingest_log WHERE file_stamp >= $1`,
    [dateToStampUtc(since)],
  );
  return rows.map((r) => stampToDate(r.s).getTime());
}

function dateToStampUtc(d: Date): string {
  return d.toISOString().replace(/[-:T]/g, '').slice(0, 14);
}
