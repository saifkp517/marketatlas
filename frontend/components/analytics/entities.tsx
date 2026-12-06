"use client";

import { useMemo, useRef, useState } from "react";
import { forceCenter, forceCollide, forceLink, forceManyBody, forceSimulation, forceX, forceY, type SimulationLinkDatum, type SimulationNodeDatum } from "d3-force";
import { num, useChart, type Entities, type EntityType } from "@/lib/analytics";
import { CAT, Panel, refreshMs, useAx, useDrill } from "./kit";

const W = 860;
const H = 520;
const TYPES: { id: EntityType; label: string; color: string }[] = [
  { id: "org", label: "Organisations", color: CAT[0] },
  { id: "person", label: "People", color: CAT[1] },
  { id: "location", label: "Countries", color: CAT[2] },
];

type N = SimulationNodeDatum & Entities["nodes"][number] & { r: number };
type L = SimulationLinkDatum<N> & { weight: number };

/** Deterministic force layout: same data, same picture. */
function layout(d: Entities) {
  // A node with no link of its own has no place in a network: hide it (it is counted in the footer).
  const linked = new Set(d.edges.flatMap((e) => [e.source, e.target]));
  const shown = d.nodes.filter((n) => linked.has(n.id));
  const maxC = Math.max(...shown.map((n) => n.count), 1);
  const nodes: N[] = shown.map((n, i) => ({ ...n, r: 5 + 17 * Math.sqrt(n.count / maxC), x: W / 2 + Math.cos(i * 2.4) * 40 * Math.sqrt(i + 1), y: H / 2 + Math.sin(i * 2.4) * 40 * Math.sqrt(i + 1) }));
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const links: L[] = d.edges.filter((e) => byId.has(e.source) && byId.has(e.target)).map((e) => ({ source: e.source, target: e.target, weight: e.weight }));
  const maxW = Math.max(...links.map((l) => l.weight), 1);
  const sim = forceSimulation(nodes)
    .force("link", forceLink<N, L>(links).id((n) => n.id).distance((l) => 140 - 80 * (l.weight / maxW)).strength((l) => 0.15 + 0.5 * (l.weight / maxW)))
    .force("charge", forceManyBody<N>().strength((n) => -60 - n.r * 9))
    .force("center", forceCenter(W / 2, H / 2))
    .force("x", forceX(W / 2).strength(0.06))
    .force("y", forceY(H / 2).strength(0.07))
    .force("collide", forceCollide<N>((n) => n.r + 10))
    .stop();
  for (let i = 0; i < 400; i++) sim.tick();
  const pad = 26;
  for (const n of nodes) {
    n.x = Math.min(W - pad, Math.max(pad, n.x ?? W / 2));
    n.y = Math.min(H - pad, Math.max(pad, n.y ?? H / 2));
  }
  return { nodes, links: links as { source: N; target: N; weight: number }[], maxW, hidden: d.nodes.length - shown.length };
}

export function EntitiesPanel() {
  const ax = useAx();
  const [types, setTypes] = useState<EntityType[]>(["org", "person", "location"]);
  const chart = useChart<Entities>(ax.orgId, ax.projectId, "entities", ax.range, { types: types.join(",") }, refreshMs(ax));
  const drill = useDrill();
  const toggle = (t: EntityType) => setTypes((cur) => (cur.includes(t) ? (cur.length > 1 ? cur.filter((x) => x !== t) : cur) : [...cur, t]));
  return (
    <Panel
      id="entities"
      title="Entity network · who and what appears together"
      basis={["measured"]}
      chart={chart}
      height={420}
      controls={
        <div role="group" aria-label="Entity types" className="inline-flex gap-0.5 rounded-lg border border-line bg-sunk p-0.5">
          {TYPES.map((t) => (
            <button
              key={t.id}
              type="button"
              aria-pressed={types.includes(t.id)}
              onClick={() => toggle(t.id)}
              className={`flex h-6 items-center gap-2 rounded-md px-2.5 text-[12px] whitespace-nowrap transition-colors ${types.includes(t.id) ? "bg-surface-4 text-fg" : "text-fg-3 hover:bg-surface-3"}`}
            >
              <i className="h-2 w-2 rounded-full" style={{ background: t.color, opacity: types.includes(t.id) ? 1 : 0.4 }} />
              {t.label}
            </button>
          ))}
        </div>
      }
      note={
        <>
          Entities as GDELT extracted them from original headlines (near-copies excluded, publishers named as organisations removed; countries are the
          GKG country of mention). Node size = headlines naming it; link thickness = headlines naming both (2+ to draw a link). Layout positions carry
          no meaning beyond closeness of strongly linked entities. Click a node for its headlines.
        </>
      }
      below={drill.panel}
    >
      {(d) => (
        <Network
          d={d}
          onPick={(n) => drill.open({ from: d.meta.from, to: d.meta.to, entity: n.etype === "location" ? n.key : n.name, etype: n.etype }, n.name)}
        />
      )}
    </Panel>
  );
}

function Network({ d, onPick }: { d: Entities; onPick: (n: { name: string; key: string; etype: EntityType }) => void }) {
  const g = useMemo(() => layout(d), [d]);
  const [hs, setHs] = useState<{ d: Entities; id: string } | null>(null);
  const hover = hs && hs.d === d ? hs.id : null;
  const setHover = (id: string | null) => setHs(id ? { d, id } : null);
  const box = useRef<HTMLDivElement>(null);
  const [tip, setTip] = useState<{ x: number; y: number; w: number } | null>(null);
  const adj = useMemo(() => {
    const m = new Map<string, Set<string>>();
    for (const l of g.links) {
      (m.get(l.source.id) ?? m.set(l.source.id, new Set()).get(l.source.id)!).add(l.target.id);
      (m.get(l.target.id) ?? m.set(l.target.id, new Set()).get(l.target.id)!).add(l.source.id);
    }
    return m;
  }, [g]);
  const hn = hover ? g.nodes.find((n) => n.id === hover) : null;
  const near = (id: string) => !hover || id === hover || adj.get(hover)?.has(id);
  const labelled = new Set([...g.nodes].sort((a, b) => b.count - a.count).slice(0, 18).map((n) => n.id));
  const color = (t: EntityType) => TYPES.find((x) => x.id === t)!.color;
  return (
    <div ref={box} className="relative">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Network of ${g.nodes.length} entities and ${g.links.length} co-occurrence links`} className="h-auto w-full rounded-lg bg-sunk">
        <g>
          {g.links.map((l, i) => {
            const on = !hover || l.source.id === hover || l.target.id === hover;
            return <line key={i} x1={l.source.x} y1={l.source.y} x2={l.target.x} y2={l.target.y} stroke="var(--fg-3)" strokeWidth={0.8 + 5 * (l.weight / g.maxW)} strokeOpacity={on ? 0.42 : 0.07} strokeLinecap="round" />;
          })}
        </g>
        <g>
          {g.nodes.map((n) => {
            const on = near(n.id);
            return (
              <g
                key={n.id}
                transform={`translate(${n.x},${n.y})`}
                opacity={on ? 1 : 0.18}
                style={{ cursor: "pointer" }}
                tabIndex={0}
                role="button"
                aria-label={`${n.name}, ${n.type}, ${n.count} headlines`}
                onMouseEnter={(e) => {
                  setHover(n.id);
                  const r = box.current!.getBoundingClientRect();
                  setTip({ x: e.clientX - r.left, y: e.clientY - r.top, w: r.width });
                }}
                onMouseMove={(e) => {
                  const r = box.current!.getBoundingClientRect();
                  setTip({ x: e.clientX - r.left, y: e.clientY - r.top, w: r.width });
                }}
                onMouseLeave={() => setHover(null)}
                onFocus={() => setHover(n.id)}
                onBlur={() => setHover(null)}
                onClick={() => onPick({ name: n.name, key: n.id.slice(n.id.indexOf(":") + 1), etype: n.type })}
                onKeyDown={(e) => e.key === "Enter" && onPick({ name: n.name, key: n.id.slice(n.id.indexOf(":") + 1), etype: n.type })}
              >
                <circle r={n.r} fill={color(n.type)} fillOpacity={0.9} stroke="var(--surface-2)" strokeWidth={2} />
                {(labelled.has(n.id) || hover === n.id) && (
                  <text y={n.r + 11} textAnchor="middle" fontSize="10.5" fill="var(--fg-2)" stroke="var(--surface-2)" strokeWidth="3" paintOrder="stroke" style={{ pointerEvents: "none" }}>
                    {n.name.length > 22 ? `${n.name.slice(0, 21)}…` : n.name}
                  </text>
                )}
              </g>
            );
          })}
        </g>
      </svg>
      {hn && tip && (
        <div className="pointer-events-none absolute z-10 rounded-lg border border-line-strong bg-surface-4 px-3 py-2 text-[12px] text-fg-2" style={{ left: Math.min(tip.x + 14, tip.w - 210), top: tip.y + 14 }}>
          <p className="text-fg">{hn.name}</p>
          <p className="font-mono tabular-nums">
            {TYPES.find((t) => t.id === hn.type)!.label.toLowerCase()} · {num(hn.count)} headlines
          </p>
          {hn.previous !== null && <p className="font-mono tabular-nums text-fg-4">{num(hn.previous)} in the previous period</p>}
          <p className="font-mono tabular-nums text-fg-4">linked to {adj.get(hn.id)?.size ?? 0} others</p>
        </div>
      )}
      <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1.5 text-[12px] text-fg-2">
        {TYPES.filter((t) => d.types.includes(t.id)).map((t) => (
          <li key={t.id} className="flex items-center gap-2">
            <i className="h-2.5 w-2.5 rounded-full" style={{ background: t.color }} />
            {t.label}
          </li>
        ))}
        <li className="text-fg-4">
          {g.nodes.length} entities · {g.links.length} links · {num(d.headlines)} original headlines
          {g.hidden > 0 && ` · ${g.hidden} frequent but unlinked ${g.hidden === 1 ? "entity" : "entities"} hidden`}
        </li>
      </ul>
    </div>
  );
}
