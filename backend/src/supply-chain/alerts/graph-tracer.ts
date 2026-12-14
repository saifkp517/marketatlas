/**
 * Step 2: trace the supply chain up and down from the seed nodes.
 *
 * Edges come from the chain's graph (lng-graph.ts via registry.ts, never edited here):
 *   FEEDGAS   field → plant
 *   CORRIDORS plant → chokepoint → … → terminal (primary route, sailing order)
 *
 * Traversal is corridor-aware: from Hormuz we follow only corridors that sail through
 * Hormuz, so we don't wander from Suez into terminals of an unrelated corridor that also
 * passes Suez. Feedgas edges join every corridor at its plant. A visited set keeps it
 * cycle-safe even if a future graph has loops.
 */
import type { ChainGraph } from '../registry';

/** A directed edge; `corridor` is null for feedgas. */
export interface Edge {
  from: string;
  to: string;
  corridor: string | null;
}

export interface TracedNode {
  id: string;
  name: string;
  kind: string;
  /** Hops from the nearest seed. */
  depth: number;
}

export interface CorridorThrough {
  id: string;
  name: string;
  /** The primary route, nodes in order (plants, chokepoints, terminals collapsed to counts). */
  route: string;
  /** Routes around a seed chokepoint on this corridor (ones that skip it): "via Cape of Good Hope (+10–14 days)". */
  bypasses: string[];
}

export interface Trace {
  seeds: TracedNode[];
  upstream: TracedNode[];
  downstream: TracedNode[];
  corridors: CorridorThrough[];
}

export function buildEdges(g: ChainGraph): Edge[] {
  const edges: Edge[] = [];
  const seen = new Set<string>();
  const add = (from: string, to: string, corridor: string | null) => {
    const k = `${from}>${to}>${corridor ?? ''}`;
    if (seen.has(k)) return;
    seen.add(k);
    edges.push({ from, to, corridor });
  };
  for (const f of g.feedgas)
    for (const a of f.from) for (const b of f.to) add(a, b, null);
  for (const c of g.corridors) {
    const via = c.primary.via;
    for (const plant of c.from) add(plant, via[0] ?? '', c.id);
    for (let i = 0; i + 1 < via.length; i++) add(via[i], via[i + 1], c.id);
    for (const term of c.to)
      for (const src of via.length ? [via[via.length - 1]] : c.from)
        add(src, term, c.id);
  }
  return edges.filter((e) => e.from && e.to);
}

/**
 * BFS in one direction. Starting from a seed, any edge may be taken; after that we stay on
 * the corridor we entered by (feedgas edges are corridor-free and always allowed).
 */
function walk(
  edges: Edge[],
  seeds: string[],
  dir: 'down' | 'up',
): Map<string, number> {
  const out = new Map<string, number>();
  const next = (e: Edge) => (dir === 'down' ? e.to : e.from);
  const here = (e: Edge) => (dir === 'down' ? e.from : e.to);
  type Step = { node: string; corridor: string | null; depth: number };
  const queue: Step[] = seeds.map((s) => ({
    node: s,
    corridor: null,
    depth: 0,
  }));
  const visited = new Set<string>(); // node|corridor
  while (queue.length) {
    const s = queue.shift()!;
    const key = `${s.node}|${s.corridor ?? '*'}`;
    if (visited.has(key)) continue;
    visited.add(key);
    for (const e of edges) {
      if (here(e) !== s.node) continue;
      if (s.corridor && e.corridor && e.corridor !== s.corridor) continue;
      const n = next(e);
      if (seeds.includes(n)) continue;
      const d = s.depth + 1;
      if (!out.has(n) || out.get(n)! > d) out.set(n, d);
      queue.push({ node: n, corridor: e.corridor ?? s.corridor, depth: d });
    }
  }
  return out;
}

const routeText = (g: ChainGraph, ids: string[], max = 3) => {
  const names = ids.map((id) => g.nodes[id]?.name ?? id);
  return names.length > max
    ? `${names.slice(0, max).join(', ')} +${names.length - max}`
    : names.join(', ');
};

export function trace(g: ChainGraph, seedIds: string[]): Trace {
  const edges = buildEdges(g);
  const node = (id: string, depth: number): TracedNode => ({
    id,
    name: g.nodes[id]?.name ?? id,
    kind: g.nodes[id]?.kind ?? 'unknown',
    depth,
  });
  const sorted = (m: Map<string, number>) =>
    [...m.entries()]
      .sort((a, b) => a[1] - b[1] || a[0].localeCompare(b[0]))
      .map(([id, d]) => node(id, d));

  const seedSet = new Set(seedIds);
  const corridors: CorridorThrough[] = g.corridors
    .filter(
      (c) =>
        c.from.some((x) => seedSet.has(x)) ||
        c.to.some((x) => seedSet.has(x)) ||
        c.primary.via.some((x) => seedSet.has(x)),
    )
    .map((c) => {
      const chokeSeed = c.primary.via.some((x) => seedSet.has(x));
      return {
        id: c.id,
        name: c.name,
        route: [
          routeText(g, c.from),
          ...c.primary.via.map((v) => g.nodes[v]?.name ?? v),
          routeText(g, c.to),
        ].join(' → '),
        bypasses: chokeSeed
          ? c.bypasses
              // Only routes that avoid the seed chokepoint(s) are a way around it.
              .filter((b) => !b.via.some((x) => seedSet.has(x)))
              .map((b) => {
                const via = b.via.length
                  ? `via ${b.via.map((v) => g.nodes[v]?.name ?? v).join(' → ')}`
                  : 'open ocean';
                const days = b.extraDays
                  ? ` (+${b.extraDays[0]}–${b.extraDays[1]} days)`
                  : '';
                return `${via}${days}${b.when ? `: ${b.when}` : ''}`;
              })
          : [],
      };
    });

  return {
    seeds: seedIds.map((id) => node(id, 0)),
    upstream: sorted(walk(edges, seedIds, 'up')),
    downstream: sorted(walk(edges, seedIds, 'down')),
    corridors,
  };
}
