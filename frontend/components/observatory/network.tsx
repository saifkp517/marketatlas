"use client";

import { useMemo, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { forceCollide, forceLink, forceManyBody, forceSimulation, forceX, forceY, type SimulationLinkDatum, type SimulationNodeDatum } from "d3-force";
import { HOUR, PHASE_LABEL, type Frame, type Model } from "@/lib/observatory";
import { useShared } from "@/lib/observatory";
import { EmptyNote, Frame as Panel, short, storyColor } from "./parts";

const W = 760;
const H = 430;

type N = SimulationNodeDatum & { id: string; i: number; n: number; recent: number; r: number };
type L = SimulationLinkDatum<N> & { sim: number };

/**
 * Lay out one frame, starting every node where it stood in the previous frame (a new node starts
 * next to its most similar neighbour), so playback moves nodes instead of reshuffling them.
 */
function layout(nodes: N[], edges: { a: number; b: number; sim: number }[], prev: Map<string, { x: number; y: number }>) {
  const byI = new Map(nodes.map((n) => [n.i, n]));
  for (const n of nodes) {
    const p = prev.get(n.id);
    if (p) {
      n.x = p.x;
      n.y = p.y;
      continue;
    }
    const nb = edges
      .filter((e) => e.a === n.i || e.b === n.i)
      .sort((x, y) => y.sim - x.sim)
      .map((e) => prev.get(byI.get(e.a === n.i ? e.b : e.a)!.id))
      .find(Boolean);
    const ang = (n.i * 2.399) % (2 * Math.PI);
    n.x = (nb?.x ?? W / 2) + Math.cos(ang) * (nb ? 24 : 120);
    n.y = (nb?.y ?? H / 2) + Math.sin(ang) * (nb ? 24 : 90);
  }
  const links: L[] = edges.map((e) => ({ source: byI.get(e.a)!, target: byI.get(e.b)!, sim: e.sim }));
  const sim = forceSimulation(nodes)
    .force("link", forceLink<N, L>(links).distance((l) => 30 + 240 * (1 - l.sim)).strength((l) => 0.25 + 0.6 * (l.sim - 0.7) / 0.3))
    .force("charge", forceManyBody<N>().strength((n) => -40 - n.r * 6))
    .force("x", forceX(W / 2).strength(0.05))
    .force("y", forceY(H / 2).strength(0.08))
    .force("collide", forceCollide<N>((n) => n.r + 4))
    .alpha(prev.size ? 0.5 : 1)
    .stop();
  for (let i = 0; i < (prev.size ? 80 : 300); i++) sim.tick();
  for (const n of nodes) {
    n.x = Math.min(W - n.r - 4, Math.max(n.r + 4, n.x ?? W / 2));
    n.y = Math.min(H - n.r - 14, Math.max(n.r + 4, n.y ?? H / 2));
  }
  return links as (L & { source: N; target: N })[];
}

type Laid = { nodes: N[]; links: (L & { source: N; target: N })[] };

/** Layouts already computed, per loaded model (a new response gets a fresh cache). */
const layouts = new WeakMap<Model, Map<number, Laid>>();

/**
 * Lay out frame k, seeded by frame k − 1 when that one is already laid out (playback and stepping
 * therefore move nodes smoothly). Jumping straight to a frame lays it out fresh, so only the frames
 * actually viewed are ever computed.
 */
function layoutFrame(m: Model, k: number): Laid | null {
  const net = m.d.network.frames[k];
  if (!net) return null;
  let cache = layouts.get(m);
  if (!cache) layouts.set(m, (cache = new Map()));
  const hit = cache.get(k);
  if (hit) return hit;
  const before = cache.get(k - 1);
  const prev = new Map((before?.nodes ?? []).map((n) => [n.id, { x: n.x!, y: n.y! }]));
  const maxN = Math.max(1, ...net.nodes.map((x) => x[2]));
  const nodes: N[] = net.nodes.map(([i, n, recent]) => ({ id: m.d.stories[i].id, i, n, recent, r: 4 + 14 * Math.sqrt(recent / maxN) }));
  const links = layout(
    nodes,
    net.edges.map(([a, b, s]) => ({ a, b, sim: s / 1000 })),
    prev,
  );
  const laid = { nodes, links };
  cache.set(k, laid);
  return laid;
}

const LABEL = 30;
/** Label the busiest nodes whose label box does not collide with a node or an earlier label (at most 7). */
function placeLabels(g: Laid | null, m: Model): Set<number> {
  const out = new Set<number>();
  if (!g) return out;
  const boxes: [number, number, number, number][] = [];
  const hit = (b: [number, number, number, number]) => boxes.some((o) => b[0] < o[2] && b[2] > o[0] && b[1] < o[3] && b[3] > o[1]);
  const nodeHit = (b: [number, number, number, number], self: N) =>
    g.nodes.some((n) => n !== self && n.x! + n.r > b[0] && n.x! - n.r < b[2] && n.y! + n.r > b[1] && n.y! - n.r < b[3]);
  for (const n of [...g.nodes].sort((a, b) => b.recent - a.recent || a.i - b.i)) {
    if (out.size >= 7) break;
    const w = short(m.d.stories[n.i].title, LABEL).length * 5.4;
    const b: [number, number, number, number] = [n.x! - w / 2, n.y! + n.r + 2, n.x! + w / 2, n.y! + n.r + 14];
    if (hit(b) || nodeHit(b, n)) continue;
    boxes.push(b);
    out.add(n.i);
  }
  return out;
}

export function NetworkPanel({ m, f, focus, onOpen }: { m: Model; f: Frame; focus: number | null; onOpen: (i: number) => void }) {
  const g = useMemo(() => layoutFrame(m, f.k), [m, f.k]);
  const [hover, setHover] = useState<number | null>(null);
  const hn = g?.nodes.find((n) => n.i === hover) ?? null;
  const near = (i: number) => hover === null || i === hover || g!.links.some((l) => (l.source.i === hover && l.target.i === i) || (l.target.i === hover && l.source.i === i));
  const labelled = useMemo(() => placeLabels(g, m), [g, m]);
  const state = hn ? f.byIdx.get(hn.i) : null;
  return (
    <Panel
      id="network"
      title="Similarity network · active stories at this moment"
      basis={["measured"]}
      note={
        <>
          Nodes are stories active at this moment (a headline in the last {m.d.config.inactiveHours}h, 2+ headlines; the {m.d.network.maxNodes} busiest).
          Size = headlines in the last {m.d.config.inactiveHours}h. A line joins two stories whose headline-wording centroids (mean title embedding
          of their headlines so far) have cosine ≥ {m.d.network.edgeMin.toFixed(2)}, each keeping its {m.d.network.topK} closest. Lines mean
          similar wording, <em className="not-italic text-fg-3">not</em> that one story caused or followed another.{useShared() ? "" : " Click a node to open the story."}
        </>
      }
    >
      {!g || !g.nodes.length ? (
        <EmptyNote>No active story with 2+ headlines at this moment.</EmptyNote>
      ) : (
        <div className="relative">
          <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${g.nodes.length} active stories and ${g.links.length} similarity links`} className="h-auto w-full rounded-lg bg-sunk">
            <AnimatePresence initial={false}>
              {g.links.map((l) => {
                const on = hover === null || l.source.i === hover || l.target.i === hover;
                return (
                  <motion.line
                    key={`${l.source.id}-${l.target.id}`}
                    initial={{ opacity: 0, x1: l.source.x, y1: l.source.y, x2: l.target.x, y2: l.target.y }}
                    animate={{ opacity: on ? 0.25 + 0.6 * ((l.sim - 0.7) / 0.3) : 0.05, x1: l.source.x, y1: l.source.y, x2: l.target.x, y2: l.target.y }}
                    exit={{ opacity: 0 }}
                    transition={{ duration: 0.45, ease: [0.32, 0.72, 0, 1] }}
                    stroke="var(--fg-3)"
                    strokeWidth={0.8 + 3 * ((l.sim - 0.7) / 0.3)}
                    strokeLinecap="round"
                  />
                );
              })}
            </AnimatePresence>
            <AnimatePresence initial={false}>
              {g.nodes.map((n) => {
                const c = storyColor(m.d.stories[n.i].color);
                const dim = (focus !== null && focus !== n.i) || !near(n.i);
                return (
                  <motion.g
                    key={n.id}
                    initial={{ opacity: 0, scale: 0, x: n.x, y: n.y }}
                    animate={{ opacity: dim ? 0.2 : 1, scale: 1, x: n.x, y: n.y }}
                    exit={{ opacity: 0, scale: 0.2, transition: { duration: 0.5 } }}
                    transition={{ duration: 0.45, ease: [0.32, 0.72, 0, 1] }}
                    style={{ cursor: "pointer" }}
                    tabIndex={0}
                    role="button"
                    aria-label={`${m.d.stories[n.i].title}, ${n.recent} headlines in the last ${m.d.config.inactiveHours} hours`}
                    onMouseEnter={() => setHover(n.i)}
                    onMouseLeave={() => setHover(null)}
                    onFocus={() => setHover(n.i)}
                    onBlur={() => setHover(null)}
                    onClick={() => onOpen(n.i)}
                    onKeyDown={(e) => e.key === "Enter" && onOpen(n.i)}
                  >
                    {f.byIdx.get(n.i)?.phase === "emerging" && <circle r={n.r + 5} fill="none" stroke={c} strokeOpacity={0.5} strokeWidth={1} className="animate-ping motion-reduce:animate-none" style={{ transformBox: "fill-box", transformOrigin: "center" }} />}
                    <circle r={n.r} fill={c} fillOpacity={0.9} stroke="var(--surface-2)" strokeWidth={2} />
                    {(labelled.has(n.i) || hover === n.i) && (
                      <text y={n.r + 11} textAnchor="middle" fontSize="10.5" fill="var(--fg-2)" stroke="var(--surface-2)" strokeWidth="3" paintOrder="stroke" style={{ pointerEvents: "none" }}>
                        {short(m.d.stories[n.i].title, LABEL)}
                      </text>
                    )}
                  </motion.g>
                );
              })}
            </AnimatePresence>
          </svg>
          {hn && (
            <div className="pointer-events-none absolute top-2 left-2 z-10 max-w-[340px] rounded-lg border border-line bg-surface-4 px-3 py-2 text-[12px] text-fg-2">
              <p className="text-fg">{short(m.d.stories[hn.i].title, 110)}</p>
              <p className="font-mono tabular-nums">
                {hn.n} headlines · {hn.recent} in the last {m.d.config.inactiveHours}h
                {state ? ` · ${PHASE_LABEL[state.phase].toLowerCase()}` : ""}
              </p>
              {state && state.drift !== null && (
                <p className="font-mono tabular-nums text-fg-4">
                  drift {state.drift.toFixed(2)} · coherence {state.coherence?.toFixed(2)} · first seen {Math.round((f.t - state.firstAt) / HOUR)}h ago
                </p>
              )}
              <p className="font-mono tabular-nums text-fg-4">
                {g.links.filter((l) => l.source.i === hn.i || l.target.i === hn.i).length} similarity links
              </p>
            </div>
          )}
          <p className="mt-2 text-[12px] text-fg-4">
            {g.nodes.length} active stories · {g.links.length} links · pulsing ring: emerging (first headline under 12h ago)
          </p>
        </div>
      )}
    </Panel>
  );
}
