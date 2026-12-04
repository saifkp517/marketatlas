/**
 * Everything the Story Observatory derives its charts from, loaded once per project and cached
 * while the project's headlines are unchanged: every clustered headline (time, publisher,
 * arrival story, original-or-copy, unit title embedding for originals), the merges, and which
 * 15-minute GDELT files were ingested. No stored story aggregate (stories.article_count,
 * first_seen, last_seen, status, centroid) is read: those hold the latest state and would leak
 * the future into a historical view. Everything is recomputed from the headlines instead.
 */
import type { Pool } from 'pg';
import { cached } from '../analytics/cache';
import { FILE_MS } from './config';
import {
  reconstructArrival,
  type Merge,
  type Reconstruction,
} from './identity';

type Q = Pick<Pool, 'query'>;

export interface Headline {
  id: string;
  ts: number;
  source: string;
  title: string;
  url: string;
  /** gkg_record_id of the headline this one is a near copy of (dedup), else null. */
  copyOf: string | null;
  /** The story it joined when it arrived (before any later merge). */
  story: string;
  /** Unit title embedding; originals only. */
  emb: Float32Array | null;
}

export interface Corpus {
  /** Oldest first (ts, then id). */
  headlines: Headline[];
  merges: Map<string, Merge>;
  reconstruction: Reconstruction['merges'];
  /** Start times (ms) of ingested files, by status. */
  filesOk: number[];
  filesMissing: number[];
  dim: number;
}

function unit(text: string): Float32Array {
  const v = JSON.parse(text) as number[];
  let n = 0;
  for (const x of v) n += x * x;
  n = Math.sqrt(n) || 1;
  const out = new Float32Array(v.length);
  for (let i = 0; i < v.length; i++) out[i] = v[i] / n;
  return out;
}

export async function loadCorpus(pool: Q, projectId: string): Promise<Corpus> {
  const [arts, stories, files] = await Promise.all([
    pool.query<{
      id: string;
      ts: Date;
      source: string;
      title: string;
      url: string;
      copy_of: string | null;
      story: string;
      emb: string | null;
    }>(
      `SELECT gkg_record_id AS id, ts, source, title, url, duplicate_of AS copy_of, story_id AS story,
              CASE WHEN duplicate_of IS NULL THEN embedding::text END AS emb
         FROM article
        WHERE project_id = $1 AND ts IS NOT NULL AND story_id IS NOT NULL
        ORDER BY ts, gkg_record_id`,
      [projectId],
    ),
    pool.query<{
      id: string;
      merged_into: string | null;
      merged_at: Date | null;
    }>(`SELECT id, merged_into, merged_at FROM stories WHERE project_id = $1`, [
      projectId,
    ]),
    pool.query<{ t: Date; status: string }>(
      `SELECT file_time AS t, status::text AS status FROM ingest_log WHERE project_id = $1 ORDER BY file_time`,
      [projectId],
    ),
  ]);

  const merges = new Map<string, Merge>();
  for (const s of stories.rows)
    if (s.merged_into && s.merged_at)
      merges.set(s.id, { into: s.merged_into, at: s.merged_at.getTime() });

  // Headlines a merge moved: recover their arrival story from the membership saved before it.
  const saved = await Promise.all(
    [...merges].map(async ([id, m]) => {
      const r = await pool.query<{ ids: string[]; as_of: Date }>(
        `SELECT article_ids AS ids, as_of FROM story_rank_day
          WHERE project_id = $1 AND story_id = $2 AND scope = 'all' AND as_of < $3
          ORDER BY day DESC LIMIT 1`,
        [projectId, id, new Date(m.at)],
      );
      // saved at the day's last instant: it holds the headlines before the next midnight
      const savedAt = r.rows[0] ? r.rows[0].as_of.getTime() + 1 : -Infinity;
      const snap = await pool.query<{ at: Date; n: number }>(
        `SELECT taken_at AS at, article_count + dup_count AS n FROM story_snapshot
          WHERE story_id = $1 AND taken_at <= $2 ORDER BY taken_at`,
        [id, new Date(m.at)],
      );
      return {
        id,
        mergedAt: m.at,
        saved: r.rows[0]?.ids ?? null,
        savedAt,
        snapshots: snap.rows.map((x) => ({ at: x.at.getTime(), n: x.n })),
      };
    }),
  );
  const current = new Map(arts.rows.map((r) => [r.id, r.story]));
  const times = new Map(arts.rows.map((r) => [r.id, r.ts.getTime()]));
  const rec = reconstructArrival(saved, merges, current, times);

  let dim = 0;
  const headlines: Headline[] = arts.rows.map((r) => {
    const emb = r.emb ? unit(r.emb) : null;
    if (emb) dim = emb.length;
    return {
      id: r.id,
      ts: r.ts.getTime(),
      source: r.source,
      title: r.title,
      url: r.url,
      copyOf: r.copy_of,
      story: rec.arrival.get(r.id) ?? r.story,
      emb,
    };
  });

  return {
    headlines,
    merges,
    reconstruction: rec.merges,
    filesOk: files.rows
      .filter((f) => f.status === 'ok')
      .map((f) => f.t.getTime()),
    filesMissing: files.rows
      .filter((f) => f.status !== 'ok')
      .map((f) => f.t.getTime()),
    dim,
  };
}

/** The corpus, memoised like every analytics result (same fingerprint and TTL). */
export const corpusOf = (pool: Q, projectId: string) =>
  cached(pool, projectId, 'observatory:corpus', () =>
    loadCorpus(pool, projectId),
  );

/**
 * Ingested-file coverage per hour from `origin` for `hours` hours: files ok, files GDELT did not
 * have (missing), and files expected (four per hour, fewer in the hour that holds `asOf`).
 */
export function hourlyCoverage(
  c: Pick<Corpus, 'filesOk' | 'filesMissing'>,
  origin: number,
  hours: number,
  asOf: number,
): { ok: number[]; missing: number[]; expected: number[] } {
  const H = 3_600_000;
  const ok = Array<number>(hours).fill(0);
  const missing = Array<number>(hours).fill(0);
  // Before the project's first file nothing was being collected: no file is expected there.
  const firstFile = Math.min(
    c.filesOk[0] ?? Infinity,
    c.filesMissing[0] ?? Infinity,
  );
  const expected = Array.from({ length: hours }, (_, h) => {
    const start = Math.max(origin + h * H, firstFile);
    const end = Math.min(origin + (h + 1) * H, asOf);
    return Math.max(0, Math.min(4, Math.floor((end - start) / FILE_MS)));
  });
  const put = (arr: number[], t: number) => {
    const h = Math.floor((t - origin) / H);
    if (h >= 0 && h < hours && t + FILE_MS <= asOf) arr[h]++;
  };
  for (const t of c.filesOk) put(ok, t);
  for (const t of c.filesMissing) put(missing, t);
  return { ok, missing, expected };
}
