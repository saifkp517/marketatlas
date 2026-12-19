/**
 * Groups corpus titles into stories by embedding similarity: online, single-pass clustering.
 *
 * A pass takes embedded titles that have no cluster yet, oldest first_seen first, BATCH at a time.
 * Each title joins the most similar cluster whose centroid has cosine similarity >= SIM_THRESHOLD
 * with it, or starts a new one. Candidates are the nearest cluster in the database (HNSW on the
 * centroid, among clusters seen in the last ACTIVE_DAYS) and every cluster touched earlier in the
 * same batch, so titles of one batch cluster with each other too. Joining moves the centroid to
 * the unit mean of its titles. Each batch is written in one transaction.
 *
 * SIM_THRESHOLD was read off the corpus: headlines of the same story are ~0.72 and above,
 * unrelated ones ~0.6 and below. CORPUS_CLUSTER_SIM overrides it.
 */
import type { Pool, PoolClient } from 'pg';
import { CORPUS_DAYS } from './ingest';

export const SIM_THRESHOLD = Number(process.env.CORPUS_CLUSTER_SIM) || 0.72;
/** a story silent this long is closed: a new headline starts a new cluster */
export const ACTIVE_DAYS = 3;
const BATCH = 500;

export interface PendingTitle {
  h: string;
  title: string;
  at: Date;
  v: number[];
  /** nearest active cluster in the database, if any */
  near?: ClusterState & { id: string };
}

export interface ClusterState {
  /** null for a cluster made in this batch */
  id: string | null;
  centroid: number[];
  size: number;
  title: string;
  firstSeen: Date;
  lastSeen: Date;
}

export interface ClusterStats {
  clustered: number;
  joined: number;
  created: number;
  ms: number;
}

const dot = (a: number[], b: number[]) => {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
};

function normalize(v: number[]) {
  const n = Math.sqrt(dot(v, v));
  if (n > 0) for (let i = 0; i < v.length; i++) v[i] /= n;
  return v;
}

/**
 * Assigns titles in order. Returns the clusters touched (keyed by db id, or `new:<n>`) and each
 * title's cluster key. Pure: the database part is in clusterPass.
 */
export function assign(titles: PendingTitle[], threshold = SIM_THRESHOLD) {
  const touched = new Map<string, ClusterState>();
  const of = new Map<string, string>(); // title hash -> cluster key
  let made = 0;
  for (const t of titles) {
    let bestKey: string | null = null;
    let best = -Infinity;
    if (t.near && !touched.has(t.near.id)) {
      best = dot(t.v, t.near.centroid);
      bestKey = t.near.id;
    }
    for (const [k, c] of touched) {
      const s = dot(t.v, c.centroid);
      if (s > best) [best, bestKey] = [s, k];
    }
    if (bestKey !== null && best >= threshold) {
      let c = touched.get(bestKey);
      if (!c) {
        c = { ...t.near!, centroid: [...t.near!.centroid] };
        touched.set(bestKey, c);
      }
      for (let i = 0; i < c.centroid.length; i++)
        c.centroid[i] = c.centroid[i] * c.size + t.v[i];
      normalize(c.centroid);
      c.size++;
      if (t.at < c.firstSeen) c.firstSeen = t.at;
      if (t.at > c.lastSeen) c.lastSeen = t.at;
      of.set(t.h, bestKey);
    } else {
      const k = `new:${made++}`;
      touched.set(k, {
        id: null,
        centroid: [...t.v],
        size: 1,
        title: t.title,
        firstSeen: t.at,
        lastSeen: t.at,
      });
      of.set(t.h, k);
    }
  }
  return { touched, of };
}

const parseVec = (s: string) => JSON.parse(s) as number[];
const vec = (v: number[]) => `[${v.join(',')}]`;

/** Clusters every embedded, unclustered title in the window. Re-running it does nothing. */
export async function clusterPass(
  pool: Pool,
  now = new Date(),
): Promise<ClusterStats> {
  const t0 = Date.now();
  const s: ClusterStats = { clustered: 0, joined: 0, created: 0, ms: 0 };
  const cutoff = new Date(now.getTime() - CORPUS_DAYS * 86_400_000);
  for (;;) {
    const client = await pool.connect();
    let n: number;
    try {
      await client.query('BEGIN');
      n = await clusterBatch(client, cutoff, s);
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw e;
    } finally {
      client.release();
    }
    if (n < BATCH) break;
  }
  s.ms = Date.now() - t0;
  return s;
}

async function clusterBatch(
  client: PoolClient,
  cutoff: Date,
  s: ClusterStats,
): Promise<number> {
  // the time filter on the HNSW scan needs iterative scans (pgvector >= 0.8) to find a match
  await client.query(`SET LOCAL hnsw.iterative_scan = relaxed_order`);
  const { rows } = await client.query<{
    h: string;
    title: string;
    at: Date;
    v: string;
    cid: string | null;
    cv: string | null;
    csize: number | null;
    ctitle: string | null;
    cfirst: Date | null;
    clast: Date | null;
  }>(
    `WITH p AS (
       SELECT title_hash, title, first_seen, embedding FROM corpus_title
       WHERE cluster_id IS NULL AND embedding IS NOT NULL AND last_seen >= $1
       ORDER BY first_seen, title_hash LIMIT $2 FOR UPDATE SKIP LOCKED)
     SELECT p.title_hash::text AS h, p.title, p.first_seen AS at, p.embedding::text AS v,
       c.id::text AS cid, c.centroid::text AS cv, c.size AS csize, c.title AS ctitle,
       c.first_seen AS cfirst, c.last_seen AS clast
     FROM p LEFT JOIN LATERAL (
       SELECT * FROM corpus_cluster c
       WHERE c.last_seen >= p.first_seen - make_interval(days => $3)
       ORDER BY c.centroid <=> p.embedding LIMIT 1) c ON true
     ORDER BY p.first_seen, p.title_hash`,
    [cutoff, BATCH, ACTIVE_DAYS],
  );
  if (!rows.length) return 0;
  const titles: PendingTitle[] = rows.map((r) => ({
    h: r.h,
    title: r.title,
    at: r.at,
    v: parseVec(r.v),
    near: r.cid
      ? {
          id: r.cid,
          centroid: parseVec(r.cv!),
          size: r.csize!,
          title: r.ctitle!,
          firstSeen: r.cfirst!,
          lastSeen: r.clast!,
        }
      : undefined,
  }));
  const { touched, of } = assign(titles);

  // ids for the new clusters, so titles can point at them in the same statement
  const fresh = [...touched].filter(([, c]) => c.id === null);
  const ids = fresh.length
    ? (
        await client.query<{ id: string }>(
          `SELECT nextval(pg_get_serial_sequence('corpus_cluster', 'id'))::text AS id
           FROM generate_series(1, $1)`,
          [fresh.length],
        )
      ).rows.map((r) => r.id)
    : [];
  const key2id = new Map<string, string>();
  fresh.forEach(([k], i) => key2id.set(k, ids[i]));
  for (const [k, c] of touched) if (c.id) key2id.set(k, c.id);

  const rec = [...touched].map(([k, c]) => ({
    id: key2id.get(k),
    centroid: vec(c.centroid),
    size: c.size,
    title: c.title,
    first_seen: c.firstSeen.toISOString(),
    last_seen: c.lastSeen.toISOString(),
  }));
  await client.query(
    `INSERT INTO corpus_cluster (id, centroid, size, title, first_seen, last_seen)
     SELECT r.id, r.centroid::halfvec(512), r.size, r.title, r.first_seen, r.last_seen
     FROM jsonb_to_recordset($1::jsonb)
       AS r(id bigint, centroid text, size int, title text, first_seen timestamptz, last_seen timestamptz)
     ON CONFLICT (id) DO UPDATE SET centroid = excluded.centroid, size = excluded.size,
       first_seen = excluded.first_seen, last_seen = excluded.last_seen`,
    [JSON.stringify(rec)],
  );
  await client.query(
    `UPDATE corpus_title t SET cluster_id = r.c
     FROM jsonb_to_recordset($1::jsonb) AS r(h bigint, c bigint)
     WHERE t.title_hash = r.h AND t.cluster_id IS NULL`,
    [JSON.stringify([...of].map(([h, k]) => ({ h, c: key2id.get(k) })))],
  );
  s.clustered += rows.length;
  s.created += fresh.length;
  s.joined += rows.length - fresh.length;
  return rows.length;
}

/** After expiry: drops clusters with no titles left and corrects the sizes of the rest. */
export async function pruneClusters(pool: Pool) {
  const d = await pool.query(
    `DELETE FROM corpus_cluster c
     WHERE NOT EXISTS (SELECT 1 FROM corpus_title t WHERE t.cluster_id = c.id)`,
  );
  await pool.query(
    `UPDATE corpus_cluster c SET size = n.n
     FROM (SELECT cluster_id, count(*)::int AS n FROM corpus_title
           WHERE cluster_id IS NOT NULL GROUP BY cluster_id) n
     WHERE c.id = n.cluster_id AND c.size <> n.n`,
  );
  return d.rowCount ?? 0;
}

export const clusterLine = (label: string, c: ClusterStats) =>
  `${label}: clustered ${c.clustered} titles, ${c.joined} joined a story, ` +
  `${c.created} new stories, ${(c.ms / 1000).toFixed(0)}s`;
