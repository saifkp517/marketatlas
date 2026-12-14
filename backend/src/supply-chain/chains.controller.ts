import {
  Controller,
  Get,
  NotFoundException,
  Param,
  Req,
  UnauthorizedException,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { fromNodeHeaders } from 'better-auth/node';
import type { Request } from 'express';
import { auth } from '../auth/auth';
import { pool } from '../db/client';
import type { MetadataConfig } from '../pipeline/metadata/filter';
import { GRAPHS, type ChainGraph } from './registry';

/**
 * Supply chains: shared with every signed-in user, so these routes sit outside any workspace.
 * Activity on the graph is counted in story-progression events (supply_chain_alert rows, one
 * per news cluster, placed at the cluster's median time), never by matching single articles.
 */

interface Chain {
  id: string;
  name: string;
  description: string | null;
  collecting: boolean;
  graph: ChainGraph;
  metadata: MetadataConfig;
}

interface EventRow {
  id: string;
  project_id: string;
  story_id: string | null;
  event_at: Date | null;
  article_count: number;
  seed_nodes: string[];
  title: string;
  summary: string;
  where: string[] | null;
  sources: { title: string; source: string; url: string }[] | null;
  upstream: string[] | null;
  downstream: string[] | null;
}

const EVENT_SQL = `SELECT id, project_id, story_id, event_at, article_count, seed_nodes, title, summary,
       ARRAY(SELECT jsonb_array_elements_text(payload->'alert'->'where')) AS where,
       payload->'alert'->'sources' AS sources,
       ARRAY(SELECT jsonb_array_elements_text(payload->'alert'->'upstream')) AS upstream,
       ARRAY(SELECT jsonb_array_elements_text(payload->'alert'->'downstream')) AS downstream
  FROM supply_chain_alert`;

function toEvent(c: Chain, r: EventRow) {
  return {
    id: r.id,
    chainId: r.project_id,
    storyId: r.story_id,
    eventAt: r.event_at ? r.event_at.toISOString() : null,
    articleCount: r.article_count,
    seeds: r.seed_nodes.map((n) => ({
      id: n,
      name: c.graph.nodes[n]?.name ?? n,
      kind: c.graph.nodes[n]?.kind ?? null,
    })),
    where: r.where ?? [],
    title: r.title,
    summary: r.summary,
    // The traced graph path, as "Name (kind)": what the event is connected to, not effects.
    upstream: r.upstream ?? [],
    downstream: r.downstream ?? [],
    sources: (r.sources ?? []).map((s) => ({
      title: s.title,
      source: s.source,
      url: s.url,
    })),
  };
}

async function lastArticleAt(projectId: string): Promise<string | null> {
  const { rows } = await pool.query<{ ts: Date | null }>(
    `SELECT max(ts) AS ts FROM article WHERE project_id = $1`,
    [projectId],
  );
  return rows[0]?.ts ? rows[0].ts.toISOString() : null;
}

async function loadChains(): Promise<Chain[]> {
  const { rows } = await pool.query<{
    id: string;
    name: string;
    description: string | null;
    fetch_paused: boolean;
    metadata: (MetadataConfig & { graph?: string }) | null;
  }>(
    `SELECT p.id, p.name, p.description, p.fetch_paused, c.metadata
       FROM project p
       JOIN LATERAL (
         SELECT metadata FROM project_config WHERE project_id = p.id ORDER BY version DESC LIMIT 1
       ) c ON true
      WHERE p.organization_id IS NULL AND p.archived_at IS NULL AND p.launched_at IS NOT NULL
        AND c.metadata IS NOT NULL
      ORDER BY p.created_at`,
  );
  const out: Chain[] = [];
  for (const r of rows) {
    const graph = GRAPHS[r.metadata?.graph ?? 'lng'];
    if (!graph || !r.metadata) continue;
    out.push({
      id: r.id,
      name: r.name,
      description: r.description,
      collecting: !r.fetch_paused,
      graph,
      metadata: r.metadata,
    });
  }
  return out;
}

@ApiTags('supply-chains')
@Controller('api/chains')
export class ChainsController {
  /** Every chain with its last-24h events, plus the newest events across chains (Overview). */
  @Get()
  async list(@Req() req: Request) {
    await this.requireUser(req);
    const chains = await loadChains();
    if (!chains.length) return { chains: [], recent: [] };
    const byId = new Map(chains.map((c) => [c.id, c]));
    const { rows } = await pool.query<EventRow>(
      `${EVENT_SQL} WHERE project_id = ANY($1::uuid[])
        ORDER BY event_at DESC NULLS LAST LIMIT 500`,
      [chains.map((c) => c.id)],
    );
    const day = Date.now() - 24 * 3600e3;
    const list = await Promise.all(
      chains.map(async (c) => {
        const mine = rows.filter((r) => r.project_id === c.id);
        const counts: Record<string, number> = {};
        for (const r of mine)
          if (r.event_at && r.event_at.getTime() >= day)
            for (const n of r.seed_nodes) counts[n] = (counts[n] ?? 0) + 1;
        const top = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
        const last = mine[0];
        return {
          id: c.id,
          name: c.name,
          graph: c.graph.key,
          collecting: c.collecting,
          nodesWithEvents: Object.keys(counts).length,
          eventsToday: mine.filter(
            (r) => r.event_at && r.event_at.getTime() >= day,
          ).length,
          top: top
            ? {
                id: top[0],
                name: c.graph.nodes[top[0]]?.name ?? top[0],
                count: top[1],
              }
            : null,
          lastEvent: last
            ? {
                at: last.event_at ? last.event_at.toISOString() : null,
                node: c.graph.nodes[last.seed_nodes[0]]?.name ?? null,
              }
            : null,
          lastArticleAt: await lastArticleAt(c.id),
        };
      }),
    );
    return {
      chains: list,
      recent: rows.slice(0, 8).map((r) => toEvent(byId.get(r.project_id)!, r)),
    };
  }

  /** The static graph, its operators, and how articles and events are selected. */
  @Get(':id')
  async get(@Req() req: Request, @Param('id') id: string) {
    await this.requireUser(req);
    const c = await this.requireChain(id);
    return {
      id: c.id,
      name: c.name,
      description: c.description,
      collecting: c.collecting,
      lastArticleAt: await lastArticleAt(c.id),
      graph: {
        key: c.graph.key,
        updated: c.graph.updated,
        layers: c.graph.layers,
        nodes: c.graph.nodes,
        operators: c.graph.operators,
        feedgas: c.graph.feedgas,
        corridors: c.graph.corridors,
      },
      filter: {
        keywords: c.metadata.keywords ?? [],
        domainThemes: c.metadata.domain_themes,
        disruptionThemes: c.metadata.disruption_themes,
      },
    };
  }

  /** Story progression: the chain's events, newest first, each at its cluster's median time. */
  @Get(':id/alerts')
  async alerts(@Req() req: Request, @Param('id') id: string) {
    await this.requireUser(req);
    const c = await this.requireChain(id);
    const { rows } = await pool.query<EventRow>(
      `${EVENT_SQL} WHERE project_id = $1 ORDER BY event_at DESC NULLS LAST LIMIT 500`,
      [c.id],
    );
    return rows.map((r) => toEvent(c, r));
  }

  private async requireChain(id: string) {
    if (!/^[0-9a-f-]{36}$/i.test(id))
      throw new NotFoundException({ message: 'Supply chain not found.' });
    const c = (await loadChains()).find((x) => x.id === id);
    if (!c) throw new NotFoundException({ message: 'Supply chain not found.' });
    return c;
  }

  private async requireUser(req: Request) {
    const session = await auth.api.getSession({
      headers: fromNodeHeaders(req.headers),
    });
    if (!session)
      throw new UnauthorizedException({ message: 'Sign in first.' });
    return session.user;
  }
}
