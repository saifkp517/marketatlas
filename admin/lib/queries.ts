import "server-only";
import { q } from "@/lib/db";

// The three live numbers the admin dashboard shows. Cheap aggregate queries: the stream
// route runs this every couple of seconds.

export type LiveStats = {
  at: string;
  ingested: { files: number; runs: number; lastHour: number };
  stored: { articles: number; dbBytes: number; projects: { name: string; articles: number }[] };
  bandwidth: { bytes: number; lastHour: number; untracked: number };
};

export async function getLiveStats(): Promise<LiveStats> {
  const [[ing], projects, [db]] = await Promise.all([
    // Files ingested: distinct GDELT 15-min files read OK (runs = per-project reads of them).
    // Bandwidth: compressed bytes the fetcher recorded per slice; older rows predate tracking.
    q(`SELECT count(DISTINCT file_stamp) FILTER (WHERE status = 'ok')::int AS files,
              count(*) FILTER (WHERE status = 'ok')::int AS runs,
              count(*) FILTER (WHERE status = 'ok' AND updated_at > now() - interval '1 hour')::int AS last_hour,
              coalesce(sum(bytes), 0)::float8 AS bytes,
              coalesce(sum(bytes) FILTER (WHERE updated_at > now() - interval '1 hour'), 0)::float8 AS bytes_hour,
              count(*) FILTER (WHERE bytes IS NULL)::int AS untracked
         FROM ingest_log`),
    // Files stored: articles kept, per project.
    q(`SELECT p.name, (SELECT count(*) FROM article a WHERE a.project_id = p.id)::int AS articles
         FROM project p WHERE p.archived_at IS NULL ORDER BY p.created_at`),
    q(`SELECT pg_database_size(current_database())::float8 AS size`),
  ]);
  const list = projects.map((p) => ({ name: String(p.name), articles: Number(p.articles) }));
  return {
    at: new Date().toISOString(),
    ingested: { files: Number(ing.files), runs: Number(ing.runs), lastHour: Number(ing.last_hour) },
    stored: { articles: list.reduce((a, p) => a + p.articles, 0), dbBytes: Number(db.size), projects: list },
    bandwidth: { bytes: Number(ing.bytes), lastHour: Number(ing.bytes_hour), untracked: Number(ing.untracked) },
  };
}
