/**
 * Entity network: organisations, people and countries the headlines name (GDELT's own entity
 * extraction), sized by how many headlines name them and linked when two are named in the same
 * headline. Counts use original headlines only (near-copies are left out so a syndicated
 * article does not count twenty times), and publishers named as organisations are dropped.
 */
import type { Pool } from 'pg';
import { outletKey } from '../stories/sampler';
import { countryName } from './reference';
import { insufficient, meta, type Insufficient, type Meta, type Window } from './window';

type Q = Pick<Pool, 'query'>;

export const ENTITY_TYPES = ['org', 'person', 'location'] as const;
export type EntityType = (typeof ENTITY_TYPES)[number];

export const ENTITIES = { maxNodes: 40, minEdge: 2, maxEdges: 120, minNodeCount: 3 };

export interface Node {
  id: string;
  type: EntityType;
  name: string;
  count: number;
  /** Headlines naming it in the previous window of equal length (null: no previous window). */
  previous: number | null;
}
export interface Edge {
  source: string;
  target: string;
  weight: number;
}
export interface EntitiesResult {
  status: 'ready';
  meta: Meta;
  types: EntityType[];
  headlines: number;
  nodes: Node[];
  edges: Edge[];
}

export function parseTypes(raw: unknown): EntityType[] {
  const want = String(raw ?? '')
    .split(',')
    .filter((t): t is EntityType => (ENTITY_TYPES as readonly string[]).includes(t));
  return want.length ? want : [...ENTITY_TYPES];
}

const strip = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

export async function entities(
  pool: Q,
  projectId: string,
  w: Window,
  types: EntityType[] = [...ENTITY_TYPES],
): Promise<EntitiesResult | Insufficient> {
  const pFrom = w.prev?.from ?? w.from;
  // One row per (headline, entity); countries are decoded after the query.
  const ent = `
    SELECT a.gkg_record_id AS g, a.ts, 'org' AS t, x AS n FROM article a, unnest(a.orgs) x
     WHERE a.project_id = $1 AND a.duplicate_of IS NULL AND a.ts >= $4 AND a.ts < $3 AND 'org' = ANY($5::text[])
    UNION ALL
    SELECT a.gkg_record_id, a.ts, 'person', x FROM article a, unnest(a.persons) x
     WHERE a.project_id = $1 AND a.duplicate_of IS NULL AND a.ts >= $4 AND a.ts < $3 AND 'person' = ANY($5::text[])
    UNION ALL
    SELECT a.gkg_record_id, a.ts, 'location', x FROM article a, unnest(a.countries) x
     WHERE a.project_id = $1 AND a.duplicate_of IS NULL AND a.ts >= $4 AND a.ts < $3 AND 'location' = ANY($5::text[])`;
  const sources = await pool.query<{ source: string }>(
    `SELECT DISTINCT source FROM article WHERE project_id = $1 AND ts >= $2 AND ts < $3`,
    [projectId, w.from, w.to],
  );
  const publishers = new Set(sources.rows.map((r) => strip(outletKey(r.source))));

  const n = await pool.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM article WHERE project_id = $1 AND duplicate_of IS NULL AND ts >= $2 AND ts < $3`,
    [projectId, w.from, w.to],
  );
  const headlines = n.rows[0].n;
  if (headlines < 10) return insufficient('10+ original headlines in this time range');

  // Candidates: a wide pool by count, publishers removed, then the top nodes overall.
  const top = await pool.query<{ t: EntityType; n: string; c: number; p: number }>(
    `WITH e AS (${ent})
     SELECT t, n, count(DISTINCT g) FILTER (WHERE ts >= $2)::int AS c, count(DISTINCT g) FILTER (WHERE ts < $2)::int AS p
       FROM e GROUP BY t, n
     HAVING count(DISTINCT g) FILTER (WHERE ts >= $2) >= ${ENTITIES.minNodeCount}
      ORDER BY c DESC, t, n LIMIT 150`,
    [projectId, w.from, w.to, pFrom, types],
  );
  // An even share of nodes per type, so countries (named in almost everything) do not crowd out
  // people and organisations.
  const cap = Math.ceil(ENTITIES.maxNodes / types.length);
  const taken: Record<string, number> = {};
  const keep = top.rows
    .filter((r) => !(r.t === 'org' && publishers.has(strip(r.n))))
    .filter((r) => (taken[r.t] = (taken[r.t] ?? 0) + 1) <= cap)
    .slice(0, ENTITIES.maxNodes);
  if (keep.length < 2) return insufficient('entities named in 3+ headlines');

  const ids = keep.map((r) => `${r.t}:${r.n}`);
  const edges = await pool.query<{ a: string; b: string; w: number }>(
    `WITH e AS (${ent}),
     k AS (SELECT e.g, e.t || ':' || e.n AS id FROM e WHERE e.ts >= $2 AND (e.t || ':' || e.n) = ANY($6::text[]))
     SELECT k1.id AS a, k2.id AS b, count(*)::int AS w
       FROM k k1 JOIN k k2 ON k1.g = k2.g AND k1.id < k2.id
      GROUP BY 1, 2 HAVING count(*) >= ${ENTITIES.minEdge}
      ORDER BY w DESC, 1, 2 LIMIT ${ENTITIES.maxEdges}`,
    [projectId, w.from, w.to, pFrom, types, ids],
  );
  const nodes: Node[] = keep.map((r) => ({
    id: `${r.t}:${r.n}`,
    type: r.t,
    name: r.t === 'location' ? countryName(r.n) : r.n,
    count: r.c,
    previous: w.prev ? r.p : null,
  }));
  return {
    status: 'ready',
    meta: meta(w),
    types,
    headlines,
    nodes,
    edges: edges.rows.map((e) => ({ source: e.a, target: e.b, weight: e.w })),
  };
}
