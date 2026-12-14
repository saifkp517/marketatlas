"use client";

import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { layerOrder, nodesOfEdges, type ChainDetail, type Edge } from "@/lib/chains";
import { mono } from "@/lib/ui";

// The chain as layered columns (one per graph layer, left to right). Nodes are text rows; lines
// are drawn only for the hovered or selected node/corridor, never at rest. A node's number is
// how many story-progression events named it in the window. Zero shows nothing.

type Graph = ChainDetail["graph"];
type Pos = { l: number; r: number; y: number; col: number };

export function Flow({
  graph,
  order,
  counts,
  linked,
  named,
  edges,
  selected,
  onHover,
  onSelect,
}: {
  graph: Graph;
  order: ReturnType<typeof layerOrder>;
  counts: Record<string, number>;
  /** Nodes on the traced path of events in the window (not named by them). */
  linked: Record<string, number>;
  /** Nodes the focused event names: drawn in amber. */
  named: Set<string>;
  /** Lines to draw (hover or selection); empty = rest state. */
  edges: Edge[];
  selected: string | null;
  onHover: (id: string | null) => void;
  onSelect: (id: string) => void;
}) {
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const lit = useMemo(() => nodesOfEdges(edges), [edges]);
  const focus = edges.length > 0;

  const columns = graph.layers.map((layer) => {
    const ids = Object.keys(graph.nodes)
      .filter((id) => graph.nodes[id].kind === layer.kind)
      .sort(order);
    // A layer with a "major" tier (chokepoints) folds its minor nodes, unless one has events
    // or sits on the highlighted path.
    const tiered = ids.some((id) => graph.nodes[id].major);
    const minor = tiered ? ids.filter((id) => !graph.nodes[id].major) : [];
    const open = expanded[layer.kind];
    const shown = ids.filter((id) => !minor.includes(id) || open || counts[id] || lit.has(id) || named.has(id) || selected === id);
    return { layer, ids, shown, folded: minor.filter((id) => !shown.includes(id)).length, tiered };
  });

  // Row positions for the lines, measured after layout and whenever the panel resizes.
  const box = useRef<HTMLDivElement>(null);
  const rows = useRef(new Map<string, HTMLElement>());
  const [pos, setPos] = useState<Record<string, Pos>>({});
  const [tick, setTick] = useState(0);
  const shownKey = columns.map((c) => c.shown.join(",")).join("|");
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setTick((t) => t + 1));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el || !focus) return;
    const b = el.getBoundingClientRect();
    const next: Record<string, Pos> = {};
    for (const [id, row] of rows.current) {
      if (!row.isConnected) continue;
      const r = row.getBoundingClientRect();
      next[id] = { l: r.left - b.left, r: r.right - b.left, y: r.top - b.top + r.height / 2, col: Number(row.dataset.col) };
    }
    setPos(next);
  }, [focus, shownKey, tick, edges]);

  return (
    <div ref={box} className="relative">
      {focus && (
        <svg aria-hidden className="pointer-events-none absolute inset-0 h-full w-full overflow-visible">
          {edges.map((e) => {
            const a = pos[e.from];
            const z = pos[e.to];
            if (!a || !z) return null;
            let d: string;
            if (a.col === z.col) {
              // Chokepoint to chokepoint: a loop out to the right of the column.
              const x = a.r + 4;
              d = `M ${x} ${a.y} C ${x + 28} ${a.y}, ${x + 28} ${z.y}, ${x} ${z.y}`;
            } else {
              const x1 = a.r + 4;
              const x2 = z.l - 4;
              const m = (x1 + x2) / 2;
              d = `M ${x1} ${a.y} C ${m} ${a.y}, ${m} ${z.y}, ${x2} ${z.y}`;
            }
            return <path key={`${e.from}>${e.to}`} d={d} fill="none" stroke="var(--amber)" strokeOpacity={0.55} strokeWidth={1.25} />;
          })}
        </svg>
      )}
      <div className="grid gap-x-7" style={{ gridTemplateColumns: `repeat(${columns.length}, minmax(0, 1fr))` }}>
        {columns.map(({ layer, ids, shown, folded, tiered }, col) => (
          <div key={layer.kind} className="min-w-0">
            <p className={`${mono} mb-2 border-b border-line pb-2`}>
              {layer.label} <span className="text-fg-4/70">{ids.length}</span>
            </p>
            <ul>
              {shown.map((id) => {
                const n = graph.nodes[id];
                const c = counts[id] ?? 0;
                const dim = focus && !lit.has(id) && selected !== id && !named.has(id);
                const l = linked[id] ?? 0;
                return (
                  <li key={id}>
                    <button
                      type="button"
                      ref={(el) => {
                        if (el) rows.current.set(id, el);
                        else rows.current.delete(id);
                      }}
                      data-col={col}
                      onMouseEnter={() => onHover(id)}
                      onMouseLeave={() => onHover(null)}
                      onFocus={() => onHover(id)}
                      onBlur={() => onHover(null)}
                      onClick={() => onSelect(id)}
                      aria-pressed={selected === id}
                      title={`${n.name}, ${n.country}${c ? ` · named by ${c} ${c === 1 ? "event" : "events"} in this window` : ""}${l ? ` · on the traced path of ${l} ${l === 1 ? "event" : "events"}` : ""}`}
                      className={`flex h-[24px] w-full min-w-0 items-center gap-2 rounded px-1.5 text-left transition-[opacity,background-color] duration-150 ${
                        selected === id ? "bg-surface-3" : "hover:bg-surface-2"
                      } ${dim ? "opacity-30" : ""}`}
                    >
                      <span className={`truncate text-[13px] ${named.has(id) ? "text-amber" : tiered && n.major ? "text-fg" : "text-fg-2"}`}>{n.name}</span>
                      <span className="min-w-0 flex-1 truncate text-[11.5px] text-fg-4">{n.country}</span>
                      {c === 0 && l > 0 && (
                        <span aria-hidden className="h-1.5 w-1.5 shrink-0 rounded-full border border-amber/70" />
                      )}
                      {c > 0 && (
                        <span className="flex shrink-0 items-center gap-1 font-mono text-[11px] text-amber tabular-nums">
                          <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-amber" />
                          {c}
                        </span>
                      )}
                    </button>
                  </li>
                );
              })}
              {(folded > 0 || (tiered && expanded[layer.kind])) && (
                <li>
                  <button
                    type="button"
                    onClick={() => setExpanded((x) => ({ ...x, [layer.kind]: !x[layer.kind] }))}
                    className="h-[24px] px-1.5 text-[12px] text-fg-4 transition-colors hover:text-fg-2"
                  >
                    {expanded[layer.kind] ? "Fold minor" : `+${folded} minor`}
                  </button>
                </li>
              )}
            </ul>
          </div>
        ))}
      </div>
    </div>
  );
}
