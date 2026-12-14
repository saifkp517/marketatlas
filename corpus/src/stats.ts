/** What the corpus holds right now: one read-only look at the database. */
import type { Pool } from 'pg';

export interface Stats {
  files: number;
  filesFrom: string | null;
  filesTo: string | null;
  titles: number;
  articles: number;
  embedded: number;
  pending: number;
  /** published_at range of the stored articles */
  articlesFrom: string | null;
  articlesTo: string | null;
  lastIngestAt: string | null;
  dbBytes: number;
  tableBytes: Record<string, number>;
}

const TABLES = [
  'corpus_title',
  'corpus_article',
  'corpus_ingest_log',
  'corpus_query',
];

export async function readStats(pool: Pool): Promise<Stats> {
  const iso = (d: Date | null) => (d ? d.toISOString() : null);
  const log = (
    await pool.query<{
      n: string;
      lo: string | null;
      hi: string | null;
      at: Date | null;
    }>(
      `SELECT count(*) AS n, min(file_stamp) AS lo, max(file_stamp) AS hi, max(finished_at) AS at
       FROM corpus_ingest_log`,
    )
  ).rows[0];
  const t = (
    await pool.query<{ n: string; emb: string }>(
      `SELECT count(*) AS n, count(embedding) AS emb FROM corpus_title`,
    )
  ).rows[0];
  const a = (
    await pool.query<{ n: string; lo: Date | null; hi: Date | null }>(
      `SELECT count(*) AS n, min(published_at) AS lo, max(published_at) AS hi FROM corpus_article`,
    )
  ).rows[0];
  const size = (
    await pool.query<Record<string, string>>(
      `SELECT pg_database_size(current_database())::text AS db,
              ${TABLES.map((x) => `pg_total_relation_size('${x}')::text AS ${x}`).join(', ')}`,
    )
  ).rows[0];
  const stampIso = (s: string | null) =>
    s
      ? `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}T${s.slice(8, 10)}:${s.slice(10, 12)}:${s.slice(12, 14)}Z`
      : null;
  return {
    files: Number(log.n),
    filesFrom: stampIso(log.lo),
    filesTo: stampIso(log.hi),
    titles: Number(t.n),
    articles: Number(a.n),
    embedded: Number(t.emb),
    pending: Number(t.n) - Number(t.emb),
    articlesFrom: iso(a.lo),
    articlesTo: iso(a.hi),
    lastIngestAt: iso(log.at),
    dbBytes: Number(size.db),
    tableBytes: Object.fromEntries(TABLES.map((x) => [x, Number(size[x])])),
  };
}
