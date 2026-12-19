import "server-only";
import { q } from "@/lib/db";

// Stories: how embedded headlines are grouped (backend/src/storage/cluster.ts). A headline joins the
// closest story at cosine >= JOIN_AT, else starts one; a story with nothing new for ACTIVE_DAYS is
// closed. Vectors never leave Postgres: similarity to the centroid is computed in SQL.

export const JOIN_AT = 0.72;
export const ACTIVE_DAYS = 3;
export const PAGE = 50;
export const DETAIL_PAGE = 200;
export const SORTS = ["size", "recent"] as const;
export type Sort = (typeof SORTS)[number];

export const BUCKETS = ["1", "2–3", "4–9", "10–49", "50+"] as const;

export type ClusterSummary = {
  stories: number;
  multi: number;
  largest: number;
  active: number;
  clustered: number;
  waiting: number;
  created1h: number;
  created24h: number;
  histogram: { bucket: string; stories: number; headlines: number }[];
};

export type ClusterRow = {
  id: string;
  title: string;
  size: number;
  articles: number;
  sources: number;
  firstSeen: string;
  lastSeen: string;
  active: boolean;
};

export type ClusterList = { rows: ClusterRow[]; total: number; page: number; pages: number };

export type Filters = { sort: Sort; min: number; q: string; page: number };

const n = (v: unknown) => Number(v ?? 0);
const iso = (v: unknown) => new Date(v as string).toISOString();

export function parseFilters(sp: Record<string, string | string[] | undefined>): Filters {
  const one = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string) : undefined);
  const sort = (SORTS as readonly string[]).includes(one("sort") ?? "") ? (one("sort") as Sort) : "size";
  const min = Math.min(10000, Math.max(1, Math.floor(Number(one("min") ?? 2)) || 2));
  const page = Math.max(1, Math.floor(Number(one("page") ?? 1)) || 1);
  return { sort, min, q: (one("q") ?? "").trim().slice(0, 200), page };
}

export async function getClusterSummary(): Promise<ClusterSummary> {
  const [[s], [t], hist] = await Promise.all([
    q(`SELECT count(*)::int AS stories,
              count(*) FILTER (WHERE size > 1)::int AS multi,
              coalesce(max(size), 0)::int AS largest,
              count(*) FILTER (WHERE last_seen > now() - make_interval(days => $1))::int AS active,
              count(*) FILTER (WHERE created_at > now() - interval '1 hour')::int AS h1,
              count(*) FILTER (WHERE created_at > now() - interval '1 day')::int AS h24
         FROM corpus_cluster`, [ACTIVE_DAYS]),
    q(`SELECT count(*) FILTER (WHERE cluster_id IS NOT NULL)::int AS clustered,
              count(*) FILTER (WHERE cluster_id IS NULL AND embedding IS NOT NULL)::int AS waiting
         FROM corpus_title`),
    q(`SELECT CASE WHEN size = 1 THEN 0 WHEN size <= 3 THEN 1 WHEN size <= 9 THEN 2 WHEN size <= 49 THEN 3 ELSE 4 END AS b,
              count(*)::int AS stories, sum(size)::int AS headlines
         FROM corpus_cluster GROUP BY 1`),
  ]);
  return {
    stories: n(s.stories),
    multi: n(s.multi),
    largest: n(s.largest),
    active: n(s.active),
    created1h: n(s.h1),
    created24h: n(s.h24),
    clustered: n(t.clustered),
    waiting: n(t.waiting),
    histogram: BUCKETS.map((bucket, i) => {
      const h = hist.find((r) => n(r.b) === i);
      return { bucket, stories: n(h?.stories), headlines: n(h?.headlines) };
    }),
  };
}

const escapeLike = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

export async function getClusters(f: Filters): Promise<ClusterList> {
  const params: unknown[] = [f.min];
  let where = "c.size >= $1";
  if (f.q) {
    params.push(`%${escapeLike(f.q)}%`);
    where += ` AND c.title ILIKE $${params.length}`;
  }
  const order = f.sort === "recent" ? "c.last_seen DESC, c.id DESC" : "c.size DESC, c.last_seen DESC";
  const [[count], rows] = await Promise.all([
    q(`SELECT count(*)::int AS n FROM corpus_cluster c WHERE ${where}`, params),
    q(
      `SELECT c.id::text, c.title, c.size, c.first_seen, c.last_seen,
              c.last_seen > now() - make_interval(days => ${ACTIVE_DAYS}) AS active,
              coalesce(a.articles, 0)::int AS articles, coalesce(a.sources, 0)::int AS sources
         FROM (SELECT * FROM corpus_cluster c WHERE ${where} ORDER BY ${order} LIMIT ${PAGE} OFFSET ${(f.page - 1) * PAGE}) c
         LEFT JOIN LATERAL (
           SELECT count(*) AS articles, count(DISTINCT ar.source) AS sources
             FROM corpus_title t JOIN corpus_article ar ON ar.title_hash = t.title_hash
            WHERE t.cluster_id = c.id
         ) a ON true
        ORDER BY ${order}`,
      params,
    ),
  ]);
  const total = n(count.n);
  return {
    total,
    page: f.page,
    pages: Math.max(1, Math.ceil(total / PAGE)),
    rows: rows.map((r) => ({
      id: String(r.id),
      title: String(r.title),
      size: n(r.size),
      articles: n(r.articles),
      sources: n(r.sources),
      firstSeen: iso(r.first_seen),
      lastSeen: iso(r.last_seen),
      active: !!r.active,
    })),
  };
}

export type ClusterArticle = { source: string; url: string; publishedAt: string };
export type ClusterHeadline = { hash: string; title: string; firstSeen: string; countries: string[]; similarity: number | null; articles: ClusterArticle[]; moreArticles: number };
export type ClusterDetail = {
  id: string;
  title: string;
  size: number;
  firstSeen: string;
  lastSeen: string;
  createdAt: string;
  active: boolean;
  headlines: number;
  articles: number;
  sources: number;
  minSim: number | null;
  avgSim: number | null;
  belowJoin: number;
  page: number;
  pages: number;
  rows: ClusterHeadline[];
};

/** Articles shown under one headline; the rest are counted. */
const ARTICLES_PER_HEADLINE = 12;

export async function getCluster(id: string, page: number): Promise<ClusterDetail | null> {
  if (!/^\d{1,18}$/.test(id)) return null;
  const [[c]] = await Promise.all([
    q(
      `SELECT c.id::text, c.title, c.size, c.first_seen, c.last_seen, c.created_at,
              c.last_seen > now() - make_interval(days => ${ACTIVE_DAYS}) AS active,
              s.headlines, s.min_sim, s.avg_sim, s.below,
              (SELECT count(*) FROM corpus_title t JOIN corpus_article a ON a.title_hash = t.title_hash WHERE t.cluster_id = c.id)::int AS articles,
              (SELECT count(DISTINCT a.source) FROM corpus_title t JOIN corpus_article a ON a.title_hash = t.title_hash WHERE t.cluster_id = c.id)::int AS sources
         FROM corpus_cluster c
         LEFT JOIN LATERAL (
           SELECT count(*)::int AS headlines,
                  min(1 - (t.embedding <=> c.centroid))::float8 AS min_sim,
                  avg(1 - (t.embedding <=> c.centroid))::float8 AS avg_sim,
                  count(*) FILTER (WHERE 1 - (t.embedding <=> c.centroid) < $2)::int AS below
             FROM corpus_title t WHERE t.cluster_id = c.id
         ) s ON true
        WHERE c.id = $1`,
      [id, JOIN_AT],
    ),
  ]);
  if (!c) return null;
  const headlines = n(c.headlines);
  const pages = Math.max(1, Math.ceil(headlines / DETAIL_PAGE));
  const p = Math.min(page, pages);
  const rows = await q(
    `SELECT t.title_hash::text AS hash, t.title, t.first_seen, t.countries,
            round((1 - (t.embedding <=> c.centroid))::numeric, 3)::float8 AS sim,
            coalesce(a.list, '[]'::json) AS articles, coalesce(a.total, 0)::int AS total
       FROM corpus_title t
       JOIN corpus_cluster c ON c.id = t.cluster_id
       LEFT JOIN LATERAL (
         SELECT json_agg(json_build_object('source', x.source, 'url', x.url, 'publishedAt', x.published_at) ORDER BY x.published_at) AS list,
                (SELECT count(*) FROM corpus_article WHERE title_hash = t.title_hash) AS total
           FROM (SELECT source, url, published_at FROM corpus_article WHERE title_hash = t.title_hash ORDER BY published_at LIMIT ${ARTICLES_PER_HEADLINE}) x
       ) a ON true
      WHERE t.cluster_id = $1
      ORDER BY t.first_seen, t.title_hash
      LIMIT ${DETAIL_PAGE} OFFSET ${(p - 1) * DETAIL_PAGE}`,
    [id],
  );
  return {
    id: String(c.id),
    title: String(c.title),
    size: n(c.size),
    firstSeen: iso(c.first_seen),
    lastSeen: iso(c.last_seen),
    createdAt: iso(c.created_at),
    active: !!c.active,
    headlines,
    articles: n(c.articles),
    sources: n(c.sources),
    minSim: c.min_sim === null ? null : n(c.min_sim),
    avgSim: c.avg_sim === null ? null : n(c.avg_sim),
    belowJoin: n(c.below),
    page: p,
    pages,
    rows: rows.map((r) => {
      const articles = (r.articles as { source: string; url: string; publishedAt: string }[]).map((a) => ({ ...a, publishedAt: iso(a.publishedAt) }));
      return {
        hash: String(r.hash),
        title: String(r.title),
        firstSeen: iso(r.first_seen),
        countries: (r.countries as string[]) ?? [],
        similarity: r.sim === null ? null : n(r.sim),
        articles,
        moreArticles: Math.max(0, n(r.total) - articles.length),
      };
    }),
  };
}
