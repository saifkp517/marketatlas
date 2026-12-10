"use client";

import { useEffect, useState } from "react";
import { api } from "@/lib/auth-client";

// Supply chains (backend supply-chain/chains.controller.ts): a static graph shared with every
// user, and story-progression events (one per news cluster that named a node, at the
// cluster's median time). Activity on the graph is counted in events, never single articles.

export type ChainNode = {
  kind: string;
  name: string;
  country: string;
  lat: number;
  lon: number;
  major?: boolean;
  grid?: string;
  sectors?: string[];
  note?: string;
};
export type SeaRoute = { via: string[]; extraDays?: [number, number]; when?: string; transshipAt?: string[] };
export type Corridor = { id: string; name: string; from: string[]; to: string[]; primary: SeaRoute; bypasses: SeaRoute[]; note?: string };
export type Feedgas = { from: string[]; to: string[]; pipeline: string; note?: string };
export type Layer = { kind: string; label: string };

export type ChainDetail = {
  id: string;
  name: string;
  description: string | null;
  collecting: boolean;
  lastArticleAt: string | null;
  graph: {
    key: string;
    updated: string;
    layers: Layer[];
    nodes: Record<string, ChainNode>;
    operators: Record<string, string[] | undefined>;
    feedgas: Feedgas[];
    corridors: Corridor[];
  };
  filter: { keywords: string[]; domainThemes: string[]; disruptionThemes: string[] };
};

export type ChainEvent = {
  id: string;
  chainId: string;
  /** Null once the story's articles expired (60 days); the event itself is kept. */
  storyId: string | null;
  eventAt: string | null;
  articleCount: number;
  seeds: { id: string; name: string; kind: string | null }[];
  where: string[];
  title: string;
  summary: string;
  upstream: string[];
  downstream: string[];
  sources: { title: string; source: string; url: string }[];
};

export type ChainSummary = {
  id: string;
  name: string;
  graph: string;
  collecting: boolean;
  nodesWithEvents: number;
  eventsToday: number;
  top: { id: string; name: string; count: number } | null;
  lastEvent: { at: string | null; node: string | null } | null;
  lastArticleAt: string | null;
};

export const WINDOWS = [
  { id: "24h", label: "24h", hours: 24 },
  { id: "7d", label: "7d", hours: 24 * 7 },
  { id: "30d", label: "30d", hours: 24 * 30 },
  { id: "60d", label: "60d", hours: 24 * 60 },
] as const;
export type WindowId = (typeof WINDOWS)[number]["id"];

export const chainHref = (id: string) => `/chains/${id}`;

/** GET `path`; with `refreshMs`, again on that interval while the tab is visible. */
function useFetch<T>(path: string | null, refreshMs?: number) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!path) return;
    let live = true;
    const load = () =>
      void api<T>(path).then(({ data, error }) => {
        if (!live) return;
        if (data) {
          setData(data);
          setError(null);
        } else setError(error?.message ?? "That didn't load.");
      });
    load();
    const t = refreshMs ? setInterval(() => document.visibilityState === "visible" && load(), refreshMs) : undefined;
    return () => {
      live = false;
      clearInterval(t);
    };
  }, [path, refreshMs]);
  return { data, error };
}

// The sidebar, breadcrumb and Overview all read the list; fetch it once per page load.
let listCache: Promise<{ chains: ChainSummary[]; recent: ChainEvent[] } | null> | null = null;
export function useChains() {
  const [data, setData] = useState<{ chains: ChainSummary[]; recent: ChainEvent[] } | null>(null);
  useEffect(() => {
    let live = true;
    listCache ??= api<{ chains: ChainSummary[]; recent: ChainEvent[] }>("/api/chains").then((r) => {
      if (!r.data) listCache = null; // retry on the next mount
      return r.data;
    });
    void listCache.then((d) => live && setData(d));
    return () => {
      live = false;
    };
  }, []);
  return data;
}

export const useChain = (id: string) => useFetch<ChainDetail>(`/api/chains/${id}`);
// Ingest adds events every 15 minutes; a minute's polling shows them without a reload.
export const useChainEvents = (id: string) => useFetch<ChainEvent[]>(`/api/chains/${id}/alerts`, 60_000);

// ---------------------------------------------------------------- graph paths

/** One flow along a corridor from one plant: its feed fields, the plant, the sea route, the terminals. */
type Path = { corridor: string; fields: string[]; plant: string; via: string[]; terminals: string[] };
export type Edge = { from: string; to: string };

export function paths(g: ChainDetail["graph"]): Path[] {
  const out: Path[] = [];
  for (const c of g.corridors)
    for (const plant of c.from)
      out.push({
        corridor: c.id,
        fields: g.feedgas.filter((f) => f.to.includes(plant)).flatMap((f) => f.from),
        plant,
        via: c.primary.via,
        terminals: c.to,
      });
  return out;
}

function edgesOf(p: Path, only?: { field?: string; terminal?: string }): Edge[] {
  const e: Edge[] = [];
  for (const f of p.fields) if (!only?.field || only.field === f) e.push({ from: f, to: p.plant });
  const seq = [p.plant, ...p.via];
  for (let i = 0; i + 1 < seq.length; i++) e.push({ from: seq[i], to: seq[i + 1] });
  const last = seq[seq.length - 1];
  for (const t of p.terminals) if (!only?.terminal || only.terminal === t) e.push({ from: last, to: t });
  return e;
}

const dedupe = (es: Edge[]) => {
  const seen = new Set<string>();
  return es.filter((e) => {
    const k = `${e.from}>${e.to}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
};

/**
 * Edges through a node, corridor-aware: a terminal shows only the routes into it, a field only
 * the plants it feeds and their corridors, a plant or chokepoint every corridor it is on.
 */
export function nodeEdges(g: ChainDetail["graph"], ps: Path[], id: string): Edge[] {
  const kind = g.nodes[id]?.kind;
  const es: Edge[] = [];
  for (const p of ps) {
    if (p.fields.includes(id)) es.push(...edgesOf(p, { field: id }));
    else if (p.terminals.includes(id)) es.push(...edgesOf(p, { terminal: id }));
    else if (p.plant === id || p.via.includes(id)) es.push(...edgesOf(p));
  }
  // A field that feeds a plant on no corridor still shows its feed line.
  if (kind && !es.length)
    for (const f of g.feedgas) if (f.from.includes(id)) for (const t of f.to) es.push({ from: id, to: t });
  return dedupe(es);
}

export const corridorEdges = (ps: Path[], corridor: string) => dedupe(ps.filter((p) => p.corridor === corridor).flatMap((p) => edgesOf(p)));

export const nodesOfEdges = (es: Edge[]) => new Set(es.flatMap((e) => [e.from, e.to]));

/** Every node on a corridor (feed fields excluded: the corridor starts at the plant). */
export const corridorNodes = (c: Corridor) => [...new Set([...c.from, ...c.primary.via, ...c.to])];

/** Corridors a node sits on. */
export function corridorsOf(g: ChainDetail["graph"], id: string) {
  const plants = g.feedgas.filter((f) => f.from.includes(id)).flatMap((f) => f.to);
  return g.corridors.filter(
    (c) => c.from.includes(id) || c.to.includes(id) || c.primary.via.includes(id) || c.from.some((p) => plants.includes(p)),
  );
}

/** Event counts per node in a window (an event naming two nodes counts once for each). */
export function eventCounts(events: ChainEvent[], hours: number, now = Date.now()) {
  const since = now - hours * 3600e3;
  const counts: Record<string, number> = {};
  for (const e of events) if (e.eventAt && new Date(e.eventAt).getTime() >= since) for (const s of e.seeds) counts[s.id] = (counts[s.id] ?? 0) + 1;
  return counts;
}

/** Order of nodes in a layer: by the first corridor they appear on, so lines cross less. */
export function layerOrder(g: ChainDetail["graph"], ps: Path[]) {
  const rank: Record<string, number> = {};
  g.corridors.forEach((c, i) => {
    for (const id of corridorNodes(c)) rank[id] ??= i;
  });
  for (const p of ps) for (const f of p.fields) rank[f] = Math.min(rank[f] ?? Infinity, rank[p.plant] ?? Infinity);
  return (a: string, b: string) => (rank[a] ?? 999) - (rank[b] ?? 999) || g.nodes[a].name.localeCompare(g.nodes[b].name);
}

/** The nodes and lines an event lights: each named node plus its corridor-aware path. */
export function eventEdges(g: ChainDetail["graph"], ps: Path[], e: ChainEvent): Edge[] {
  return dedupe(e.seeds.filter((x) => g.nodes[x.id]).flatMap((x) => nodeEdges(g, ps, x.id)));
}

/** Per node, how many events in the window have it on their traced path (named nodes excluded). */
export function linkedCounts(g: ChainDetail["graph"], ps: Path[], events: ChainEvent[], hours: number, now = Date.now()) {
  const since = now - hours * 3600e3;
  const out: Record<string, number> = {};
  for (const e of events) {
    if (!e.eventAt || new Date(e.eventAt).getTime() < since) continue;
    const named = new Set(e.seeds.map((x) => x.id));
    for (const id of nodesOfEdges(eventEdges(g, ps, e))) if (!named.has(id)) out[id] = (out[id] ?? 0) + 1;
  }
  return out;
}

export const inWindow = (e: ChainEvent, hours: number, now = Date.now()) => !!e.eventAt && new Date(e.eventAt).getTime() >= now - hours * 3600e3;
