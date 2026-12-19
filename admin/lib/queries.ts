import "server-only";
import { q } from "@/lib/db";

// Everything the overview shows. The stream route runs this every few seconds, so each query is
// an aggregate over an indexed column or a small table (corpus_ingest_log: one row per 15-min file).

export type IngestFile = { stamp: string; rows: number; english: number; articles: number; titles: number; finishedAt: string };
export type Search = { at: string; question: string; source: string | null; results: number | null; ms: number | null; error: string | null };

export type LiveStats = {
  at: string;
  ingest: {
    files: number;
    lastHour: number;
    lastStamp: string | null;
    lastFinishedAt: string | null;
    articlesLastHour: number;
    rows24h: number;
    english24h: number;
  };
  corpus: { articles: number; titles: number; stories: number; pendingEmbed: number; unclustered: number; oldest: string | null; dbBytes: number };
  search: { day: number; errors: number; avgMs: number | null; sources: { source: string; n: number }[] };
  spend: { usd: number; turns: number; guestTurns: number };
  /** Articles and new headlines per hour, oldest first, the last 48 hours, in IST hours. */
  hourly: { hour: string; articles: number; titles: number }[];
  files: IngestFile[];
  searches: Search[];
  outlets: { name: string; n: number }[];
};

const stampTs = `(to_timestamp(file_stamp, 'YYYYMMDDHH24MISS')::timestamp AT TIME ZONE 'UTC')`;
const num = (v: unknown) => Number(v ?? 0);
const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : null);

export async function getLiveStats(): Promise<LiveStats> {
  const [[ing], [corpus], [db], [search], sources, [spend], hourly, files, searches, outlets] = await Promise.all([
    q(`SELECT count(*)::int AS files,
              count(*) FILTER (WHERE finished_at > now() - interval '1 hour')::int AS last_hour,
              max(file_stamp) AS last_stamp,
              max(finished_at) AS last_finished,
              coalesce(sum(articles_new) FILTER (WHERE finished_at > now() - interval '1 hour'), 0)::int AS articles_hour,
              coalesce(sum(rows_read) FILTER (WHERE finished_at > now() - interval '1 day'), 0)::int AS rows_day,
              coalesce(sum(english) FILTER (WHERE finished_at > now() - interval '1 day'), 0)::int AS english_day
         FROM corpus_ingest_log`),
    q(`SELECT (SELECT count(*) FROM corpus_article)::int AS articles,
              (SELECT min(published_at) FROM corpus_article) AS oldest,
              (SELECT count(*) FROM corpus_title)::int AS titles,
              (SELECT count(*) FROM corpus_cluster)::int AS stories,
              (SELECT count(*) FROM corpus_title WHERE embedding IS NULL)::int AS pending,
              (SELECT count(*) FROM corpus_title WHERE cluster_id IS NULL AND embedding IS NOT NULL)::int AS unclustered`),
    q(`SELECT pg_database_size(current_database())::float8 AS size`),
    q(`SELECT count(*)::int AS n,
              count(*) FILTER (WHERE error IS NOT NULL)::int AS errors,
              avg((SELECT sum(v::numeric) FROM jsonb_each_text(timings_ms) AS t(k, v)))::float8 AS avg_ms
         FROM corpus_query WHERE created_at > now() - interval '1 day'`),
    q(`SELECT coalesce(source, 'unknown') AS source, count(*)::int AS n
         FROM corpus_query WHERE created_at > now() - interval '1 day' GROUP BY 1 ORDER BY 2 DESC`),
    q(`SELECT (SELECT coalesce(sum(cost_usd), 0) FROM chat_message WHERE created_at > now() - interval '1 day')
            + (SELECT coalesce(sum(cost_usd), 0) FROM guest_turn WHERE created_at > now() - interval '1 day') AS usd,
              (SELECT count(*) FROM chat_message WHERE role = 'assistant' AND created_at > now() - interval '1 day')::int AS turns,
              (SELECT count(*) FROM guest_turn WHERE created_at > now() - interval '1 day')::int AS guest`),
    q(`SELECT h.hour, coalesce(sum(l.articles_new), 0)::int AS articles, coalesce(sum(l.titles_new), 0)::int AS titles
         FROM generate_series(date_trunc('hour', now(), 'Asia/Kolkata') - interval '47 hours', date_trunc('hour', now(), 'Asia/Kolkata'), interval '1 hour') AS h(hour)
         LEFT JOIN corpus_ingest_log l ON date_trunc('hour', ${stampTs}, 'Asia/Kolkata') = h.hour
        GROUP BY h.hour ORDER BY h.hour`),
    q(`SELECT file_stamp, rows_read, english, articles_new, titles_new, finished_at
         FROM corpus_ingest_log ORDER BY file_stamp DESC LIMIT 8`),
    q(`SELECT created_at, question, source, results, error,
              (SELECT sum(v::numeric) FROM jsonb_each_text(timings_ms) AS t(k, v))::float8 AS ms
         FROM corpus_query ORDER BY created_at DESC LIMIT 8`),
    q(`SELECT source AS name, count(*)::int AS n FROM corpus_article
        WHERE published_at > now() - interval '1 day' GROUP BY 1 ORDER BY 2 DESC LIMIT 8`),
  ]);

  return {
    at: new Date().toISOString(),
    ingest: {
      files: num(ing.files),
      lastHour: num(ing.last_hour),
      lastStamp: (ing.last_stamp as string | null) ?? null,
      lastFinishedAt: iso(ing.last_finished),
      articlesLastHour: num(ing.articles_hour),
      rows24h: num(ing.rows_day),
      english24h: num(ing.english_day),
    },
    corpus: {
      articles: num(corpus.articles),
      titles: num(corpus.titles),
      stories: num(corpus.stories),
      pendingEmbed: num(corpus.pending),
      unclustered: num(corpus.unclustered),
      oldest: iso(corpus.oldest),
      dbBytes: num(db.size),
    },
    search: {
      day: num(search.n),
      errors: num(search.errors),
      avgMs: search.avg_ms === null ? null : num(search.avg_ms),
      sources: sources.map((s) => ({ source: String(s.source), n: num(s.n) })),
    },
    spend: { usd: num(spend.usd), turns: num(spend.turns), guestTurns: num(spend.guest) },
    hourly: hourly.map((h) => ({ hour: iso(h.hour)!, articles: num(h.articles), titles: num(h.titles) })),
    files: files.map((f) => ({
      stamp: String(f.file_stamp),
      rows: num(f.rows_read),
      english: num(f.english),
      articles: num(f.articles_new),
      titles: num(f.titles_new),
      finishedAt: iso(f.finished_at)!,
    })),
    searches: searches.map((s) => ({
      at: iso(s.created_at)!,
      question: String(s.question),
      source: (s.source as string | null) ?? null,
      results: s.results === null ? null : num(s.results),
      ms: s.ms === null ? null : num(s.ms),
      error: (s.error as string | null) ?? null,
    })),
    outlets: outlets.map((o) => ({ name: String(o.name), n: num(o.n) })),
  };
}
