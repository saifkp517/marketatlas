/**
 * Cluster → alert, in order: sample → bounce → trace → generate.
 *   sampler.ts          step 0  2–3 distinct headlines + median time
 *   bouncer.ts          step 1  LNG relevance + graph node gate → seed nodes
 *   graph-tracer.ts     step 2  upstream / downstream along the chain's corridors
 *   alert-generator.ts  step 3  facts-only alert (LLM writes title + what happened)
 * The graph and filter come from the chain (registry.ts + project_config.metadata).
 */
import type { Pool } from 'pg';
import {
  buildMetadataRules,
  type MetadataConfig,
  type MetadataRules,
} from '../../pipeline/metadata/filter';
import type { ChainGraph } from '../registry';
import { generateAlert, type Alert } from './alert-generator';
import { bounce, type SeedNode } from './bouncer';
import { trace, type Trace } from './graph-tracer';
import { sample, type Sample } from './sampler';
import type { Cluster, ClusterArticle } from './types';
import type { ClaudeCall, ClaudeReply } from '../../llm/claude-cli';

export type Outcome =
  | { cluster: string; status: 'dropped'; reason: string; sample: Sample }
  | {
      cluster: string;
      status: 'alert';
      sample: Sample;
      seeds: SeedNode[];
      trace: Trace;
      alert: Alert;
    };

export interface Chain {
  graph: ChainGraph;
  rules: MetadataRules;
}

export const chainOf = (graph: ChainGraph, cfg: MetadataConfig): Chain => ({
  graph,
  rules: buildMetadataRules(cfg),
});

export async function runCluster(
  chain: Chain,
  cluster: Cluster,
  llm?: (c: ClaudeCall) => Promise<ClaudeReply>,
): Promise<Outcome> {
  const s = sample(cluster);
  const v = bounce(s, chain.rules);
  if (!v.pass)
    return {
      cluster: cluster.id,
      status: 'dropped',
      reason: v.reason,
      sample: s,
    };
  const t = trace(
    chain.graph,
    v.seeds.map((x) => x.id),
  );
  const alert = await generateAlert(chain.graph, s, v.seeds, t, llm);
  return {
    cluster: cluster.id,
    status: 'alert',
    sample: s,
    seeds: v.seeds,
    trace: t,
    alert,
  };
}

interface ArticleRow {
  gkg_record_id: string;
  title: string;
  url: string;
  source: string;
  ts: Date | null;
  themes: string[];
  orgs: string[];
  locations: ClusterArticle['locations'] | null;
  duplicate_of: string | null;
  embedding: string | null;
  story_id: string;
}

const toArticle = (r: ArticleRow): ClusterArticle => ({
  id: r.gkg_record_id,
  title: r.title,
  url: r.url,
  source: r.source,
  ts: r.ts,
  themes: r.themes,
  orgs: r.orgs,
  locations: r.locations ?? [],
  duplicateOf: r.duplicate_of,
  embedding: r.embedding ? (JSON.parse(r.embedding) as number[]) : null,
});

/** Stories of a project as clusters, biggest first; `minSize`/`maxSize` bound the article count. */
export async function loadClusters(
  pool: Pool,
  projectId: string,
  opts: {
    storyIds?: string[];
    limit?: number;
    minSize?: number;
    maxSize?: number;
  } = {},
): Promise<Cluster[]> {
  const { rows: ids } = await pool.query<{ story_id: string }>(
    `SELECT story_id FROM article
      WHERE project_id = $1 AND story_id IS NOT NULL
        AND ($2::uuid[] IS NULL OR story_id = ANY($2::uuid[]))
      GROUP BY story_id
     HAVING count(*) BETWEEN $3 AND $4
      ORDER BY count(*) DESC, max(ts) DESC
      LIMIT $5`,
    [
      projectId,
      opts.storyIds ?? null,
      opts.minSize ?? 1,
      opts.maxSize ?? 100000,
      opts.limit ?? 20,
    ],
  );
  if (!ids.length) return [];
  const { rows } = await pool.query<ArticleRow>(
    `SELECT gkg_record_id, title, url, source, ts, themes, orgs, locations, duplicate_of,
            embedding::text AS embedding, story_id
       FROM article WHERE project_id = $1 AND story_id = ANY($2::uuid[])`,
    [projectId, ids.map((r) => r.story_id)],
  );
  return ids.map(({ story_id }) => ({
    id: story_id,
    articles: rows.filter((r) => r.story_id === story_id).map(toArticle),
  }));
}
