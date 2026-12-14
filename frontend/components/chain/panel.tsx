"use client";

import Link from "next/link";
import { X } from "lucide-react";
import type { ReactNode } from "react";
import { agoLabel, timeLabel } from "@/lib/intel";
import { corridorNodes, corridorsOf, nodeEdges, nodesOfEdges, paths, type ChainDetail, type ChainEvent, type Corridor } from "@/lib/chains";
import { mono } from "@/lib/ui";

// The right column of the chain page: the corridors list at rest, a node or corridor panel when
// one is selected. Everything here is the static graph plus story-progression events; nothing is
// scored or predicted.

type Graph = ChainDetail["graph"];

const singular = (label: string) => label.replace(/s$/, "");
const kindLabel = (g: Graph, kind: string) => singular(g.layers.find((l) => l.kind === kind)?.label ?? kind);
const names = (g: Graph, ids: string[]) => ids.map((id) => g.nodes[id]?.name ?? id);

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="border-t border-line py-4">
      <h3 className={`${mono} mb-2.5`}>{title}</h3>
      {children}
    </section>
  );
}

export function CorridorList({
  graph,
  counts,
  onHover,
  onSelect,
}: {
  graph: Graph;
  counts: Record<string, number>;
  onHover: (id: string | null) => void;
  onSelect: (id: string) => void;
}) {
  return (
    <div>
      <p className={`${mono} mb-2 border-b border-line pb-2`}>
        Corridors <span className="text-fg-4/70">{graph.corridors.length}</span>
      </p>
      <ul>
        {graph.corridors.map((c) => {
          const n = corridorNodes(c).reduce((s, id) => s + (counts[id] ?? 0), 0);
          return (
            <li key={c.id}>
              <button
                type="button"
                onMouseEnter={() => onHover(c.id)}
                onMouseLeave={() => onHover(null)}
                onFocus={() => onHover(c.id)}
                onBlur={() => onHover(null)}
                onClick={() => onSelect(c.id)}
                className="flex w-full items-start gap-2 rounded px-1.5 py-1.5 text-left transition-colors hover:bg-surface-2"
              >
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13px] text-fg-2">{c.name}</span>
                  <span className="block truncate text-[11.5px] text-fg-4">
                    {c.primary.via.length ? `via ${names(graph, c.primary.via).join(" → ")}` : "no chokepoint"}
                  </span>
                </span>
                {n > 0 && (
                  <span
                    title="Sum of the events on this corridor's plants, chokepoints and terminals"
                    className="flex shrink-0 items-center gap-1 pt-0.5 font-mono text-[11px] text-amber tabular-nums"
                  >
                    <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-amber" />
                    {n}
                  </span>
                )}
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function PanelHead({ kicker, title, sub, onClose }: { kicker: string; title: string; sub?: string; onClose: () => void }) {
  return (
    <header className="flex items-start gap-3 pb-4">
      <div className="min-w-0 flex-1">
        <p className={mono}>{kicker}</p>
        <h2 className="mt-1 text-[18px] leading-snug tracking-[-0.015em] text-fg">{title}</h2>
        {sub && <p className="mt-0.5 text-[12.5px] text-fg-3">{sub}</p>}
      </div>
      <button
        type="button"
        onClick={onClose}
        aria-label="Close panel"
        className="grid h-7 w-7 shrink-0 place-items-center rounded-md text-fg-4 transition-colors hover:bg-surface-3 hover:text-fg"
      >
        <X size={15} strokeWidth={1.5} />
      </button>
    </header>
  );
}

function Bypasses({ graph, c, avoid }: { graph: Graph; c: Corridor; avoid?: string }) {
  const list = c.bypasses.filter((b) => !avoid || !b.via.includes(avoid));
  if (!list.length) return <p className="text-[12px] text-fg-4">No bypass on the graph{avoid ? " that avoids it" : ""}.</p>;
  return (
    <ul className="space-y-0.5">
      {list.map((b, i) => (
        <li key={i} className="text-[12px] text-fg-3">
          <span className="text-fg-4">Alternative: </span>
          {b.via.length ? `via ${names(graph, b.via).join(" → ")}` : "direct"}
          {b.transshipAt?.length ? `, transship at ${names(graph, b.transshipAt).join(", ")}` : ""}
          {b.when && <span className="text-fg-4"> · {b.when}</span>}
        </li>
      ))}
    </ul>
  );
}

function Events({ events, empty = "None matched yet." }: { events: ChainEvent[]; empty?: string }) {
  if (!events.length) return <p className="text-[12.5px] text-fg-4">{empty}</p>;
  return (
    <ol className="space-y-3">
      {events.map((e) => (
        <li key={e.id}>
          <p className="text-[13px] leading-snug text-fg">{e.title}</p>
          <p className="mt-0.5 text-[11.5px] text-fg-4">
            {e.eventAt && <time dateTime={e.eventAt} title={timeLabel(e.eventAt)}>{agoLabel(e.eventAt)}</time>}
            {" · "}
            {e.articleCount} articles
            {e.sources.slice(0, 2).map((s) => (
              <span key={s.url}>
                {" · "}
                <a href={s.url} target="_blank" rel="noreferrer" title={s.title} className="hover:text-fg-2 hover:underline">
                  {s.source}
                </a>
              </span>
            ))}
          </p>
        </li>
      ))}
    </ol>
  );
}

export function NodePanel({
  graph,
  id,
  events,
  counts,
  onSelect,
  onClose,
}: {
  graph: Graph;
  id: string;
  events: ChainEvent[];
  counts: Record<string, number>;
  onSelect: (id: string) => void;
  onClose: () => void;
}) {
  const n = graph.nodes[id];
  const layer = graph.layers.findIndex((l) => l.kind === n.kind);
  const last = layer === graph.layers.length - 1;
  const linked = nodesOfEdges(nodeEdges(graph, paths(graph), id));
  linked.delete(id);
  const side = (from: number, to: number) =>
    graph.layers
      .slice(from, to)
      .map((l) => [l, [...linked].filter((x) => graph.nodes[x]?.kind === l.kind).length] as const)
      .filter(([, k]) => k > 0)
      .map(([l, k]) => `${k} ${(k === 1 ? singular(l.label) : l.label).toLowerCase()}`)
      .join(" · ");
  const up = side(0, layer);
  const down = side(layer + 1, graph.layers.length);
  const corridors = corridorsOf(graph, id);
  const suppliers = last ? [...linked].filter((x) => graph.nodes[x]?.kind === graph.layers[1]?.kind) : [];
  const mine = events.filter((e) => e.seeds.some((s) => s.id === id));
  const ops = graph.operators[id];

  return (
    <div>
      <PanelHead
        kicker={`${kindLabel(graph, n.kind)}${n.major ? " · major" : ""}`}
        title={n.name}
        sub={`${n.country} · ${n.lat.toFixed(1)}°, ${n.lon.toFixed(1)}°`}
        onClose={onClose}
      />
      <Section title="Place in chain">
        <p className="text-[13px] text-fg-2">
          {up || "start"} <span className="text-fg-4">→</span> <span className="text-amber">◆</span> <span className="text-fg-4">→</span> {down || "end"}
        </p>
      </Section>
      {last ? (
        <Section title={`Supplied by · ${suppliers.length}`}>
          <p className="text-[12.5px] leading-relaxed text-fg-3">
            {suppliers.map((x, i) => (
              <span key={x}>
                {i > 0 && ", "}
                <button type="button" onClick={() => onSelect(x)} className="hover:text-fg hover:underline">
                  {graph.nodes[x].name}
                </button>
              </span>
            ))}
          </p>
          {corridors.length > 0 && <p className="mt-2 text-[12px] text-fg-4">On {corridors.map((c) => c.name).join(" · ")}</p>}
        </Section>
      ) : (
        <Section title={`Corridors · ${corridors.length}`}>
          {corridors.length ? (
            <ul className="space-y-3">
              {corridors.map((c) => (
                <li key={c.id}>
                  <button type="button" onClick={() => onSelect(c.id)} className="text-left text-[13px] text-fg-2 hover:text-fg hover:underline">
                    {c.name}
                  </button>
                  {c.primary.via.includes(id) && <Bypasses graph={graph} c={c} avoid={id} />}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-[12.5px] text-fg-4">On no corridor in the graph.</p>
          )}
        </Section>
      )}
      {(ops?.length || n.grid || n.sectors?.length || n.note) && (
        <Section title="Details">
          <dl className="space-y-1 text-[12.5px]">
            {ops?.length ? <Row k="Operator" v={ops.join(", ")} /> : null}
            {n.grid && <Row k="Grid" v={n.grid} />}
            {n.sectors?.length ? <Row k="Sectors" v={n.sectors.join(", ")} /> : null}
            {n.note && <Row k="Note" v={n.note} />}
          </dl>
        </Section>
      )}
      <Section title={`Events · ${mine.length}${counts[id] ? ` (${counts[id]} in window)` : ""}`}>
        <Events events={mine.slice(0, 12)} />
      </Section>
    </div>
  );
}

function Row({ k, v }: { k: string; v: string }) {
  return (
    <div className="grid grid-cols-[72px_1fr] gap-2">
      <dt className="text-fg-4">{k}</dt>
      <dd className="text-fg-2">{v}</dd>
    </div>
  );
}

export function CorridorPanel({
  graph,
  c,
  events,
  counts,
  onSelect,
  onClose,
}: {
  graph: Graph;
  c: Corridor;
  events: ChainEvent[];
  counts: Record<string, number>;
  onSelect: (id: string) => void;
  onClose: () => void;
}) {
  const route = [...c.from, ...c.primary.via, ...c.to];
  const onIt = new Set(route);
  const byNode = new Map<string, ChainEvent[]>();
  for (const e of events)
    for (const s of e.seeds)
      if (onIt.has(s.id)) {
        byNode.set(s.id, [...(byNode.get(s.id) ?? []), e]);
        break;
      }
  const stop = (ids: string[], label: string) => (
    <li key={`${label}:${ids.join(",")}`} className="grid grid-cols-[84px_1fr] gap-2 py-0.5">
      <span className="text-[11.5px] text-fg-4">{label}</span>
      <span className="text-[12.5px] text-fg-2">
        {ids.map((id, i) => (
          <span key={id}>
            {i > 0 && ", "}
            <button type="button" onClick={() => onSelect(id)} className="hover:text-fg hover:underline">
              {graph.nodes[id]?.name ?? id}
            </button>
            {counts[id] ? <span className="font-mono text-[11px] text-amber"> ●{counts[id]}</span> : null}
          </span>
        ))}
      </span>
    </li>
  );
  return (
    <div>
      <PanelHead kicker="Corridor" title={c.name} sub={`${c.from.length} ${c.from.length === 1 ? "plant" : "plants"} → ${c.to.length} ${c.to.length === 1 ? "terminal" : "terminals"}`} onClose={onClose} />
      <Section title="Primary route">
        <ol>
          {stop(c.from, "Loads at")}
          {c.primary.via.map((v) => stop([v], "Through"))}
          {stop(c.to, "Delivers to")}
        </ol>
        {c.note && <p className="mt-2 text-[12px] text-fg-4">{c.note}</p>}
      </Section>
      <Section title="Bypasses">
        <Bypasses graph={graph} c={c} />
      </Section>
      <Section title={`Events · ${[...byNode.values()].reduce((s, l) => s + l.length, 0)}`}>
        {byNode.size ? (
          <div className="space-y-4">
            {[...byNode.entries()].map(([id, list]) => (
              <div key={id}>
                <p className={`${mono} mb-1.5 text-amber`}>{graph.nodes[id]?.name ?? id}</p>
                <Events events={list.slice(0, 6)} />
              </div>
            ))}
          </div>
        ) : (
          <p className="text-[12.5px] text-fg-4">None matched yet.</p>
        )}
      </Section>
    </div>
  );
}

/** One event: what the headlines report, where it sits on the graph, what is connected to it. */
export function EventPanel({
  graph,
  e,
  progressionHref,
  onSelect,
  onClose,
}: {
  graph: Graph;
  e: ChainEvent;
  progressionHref: string;
  onSelect: (id: string) => void;
  onClose: () => void;
}) {
  const plain = (xs: string[]) => xs.filter((x) => !/^\+\d+ more$/.test(x)).map((x) => x.replace(/ \([^)]*\)$/, ""));
  const more = (xs: string[]) => xs.find((x) => /^\+\d+ more$/.test(x));
  return (
    <div>
      <PanelHead kicker={`Event · ${e.eventAt ? timeLabel(e.eventAt) : "undated"}`} title={e.title} onClose={onClose} />
      <p className="pb-4 text-[13px] leading-relaxed text-fg-2">{e.summary}</p>
      <Section title="Named on the graph">
        <p className="text-[13px]">
          {e.seeds.map((x, i) => (
            <span key={x.id}>
              {i > 0 && ", "}
              <button type="button" onClick={() => onSelect(x.id)} className="text-amber hover:underline">
                {x.name}
              </button>
              {x.kind && <span className="text-fg-4"> · {kindLabel(graph, x.kind).toLowerCase()}</span>}
            </span>
          ))}
        </p>
      </Section>
      {[
        ["Connected upstream", e.upstream],
        ["Connected downstream", e.downstream],
      ].map(([label, xs]) =>
        (xs as string[]).length ? (
          <Section key={label as string} title={label as string}>
            <p className="text-[12.5px] leading-relaxed text-fg-3">
              {plain(xs as string[]).join(", ")}
              {more(xs as string[]) && <span className="text-fg-4"> {more(xs as string[])}</span>}
            </p>
          </Section>
        ) : null,
      )}
      <Section title={`Sources · ${e.articleCount} articles`}>
        <ul className="space-y-1.5">
          {e.sources.map((x) => (
            <li key={x.url} className="text-[12.5px] leading-snug">
              <a href={x.url} target="_blank" rel="noreferrer" className="text-fg-2 hover:text-fg hover:underline">
                {x.title}
              </a>
              <span className="text-fg-4"> · {x.source}</span>
            </li>
          ))}
        </ul>
        <Link href={progressionHref} className="mt-3 inline-block text-[12px] text-fg-4 hover:text-fg-2 hover:underline">
          See it in Story progression →
        </Link>
      </Section>
    </div>
  );
}
