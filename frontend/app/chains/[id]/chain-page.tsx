"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { ChainFrame, type ChainContext } from "@/components/chain/frame";
import { Flow } from "@/components/chain/flow";
import { CorridorList, CorridorPanel, EventPanel, NodePanel } from "@/components/chain/panel";
import { agoLabel } from "@/lib/intel";
import {
  chainHref,
  corridorEdges,
  eventCounts,
  eventEdges,
  inWindow,
  layerOrder,
  linkedCounts,
  nodeEdges,
  paths,
  WINDOWS,
  type ChainEvent,
  type WindowId,
} from "@/lib/chains";
import { mono } from "@/lib/ui";

// A supply chain's main page. Events (one per news cluster that named a node) light the graph:
// the named node in amber with its count, the nodes on its traced path with a ring. Picking an
// event draws its path and opens it on the right. New events arrive without a reload.
export function ChainGraphPage() {
  const [win, setWin] = useState<WindowId>("7d");
  return (
    <ChainFrame
      aside={() => (
        <div role="radiogroup" aria-label="Window" className="flex gap-0.5">
          {WINDOWS.map((w) => (
            <button
              key={w.id}
              type="button"
              role="radio"
              aria-checked={win === w.id}
              onClick={() => setWin(w.id)}
              className={`rounded-md px-2 py-1 font-mono text-[11.5px] transition-colors ${win === w.id ? "bg-surface-3 text-fg" : "text-fg-4 hover:text-fg-2"}`}
            >
              {w.label}
            </button>
          ))}
        </div>
      )}
    >
      {(ctx) => <Graph {...ctx} hours={WINDOWS.find((w) => w.id === win)!.hours} win={win} />}
    </ChainFrame>
  );
}

const EV = "event:";

function Graph({ chain, events, hours, win }: ChainContext & { hours: number; win: WindowId }) {
  const g = chain.graph;
  const ps = useMemo(() => paths(g), [g]);
  const order = useMemo(() => layerOrder(g, ps), [g, ps]);
  const counts = useMemo(() => (events ? eventCounts(events, hours) : {}), [events, hours]);
  const linked = useMemo(() => (events ? linkedCounts(g, ps, events, hours) : {}), [g, ps, events, hours]);
  const shown = useMemo(() => (events ?? []).filter((e) => inWindow(e, hours)), [events, hours]);

  // ?event=<id> (from Story progression) opens that event.
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const [hover, setHover] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(() => (params.get("event") ? EV + params.get("event") : null));

  // Events that arrive while the page is open are marked new; the first lights up by itself
  // when nothing else is picked.
  const seen = useRef<Set<string> | null>(null);
  const [fresh, setFresh] = useState<Set<string>>(new Set());
  useEffect(() => {
    if (!events) return;
    if (!seen.current) {
      seen.current = new Set(events.map((e) => e.id));
      return;
    }
    const added = events.filter((e) => !seen.current!.has(e.id));
    if (!added.length) return;
    for (const e of added) seen.current.add(e.id);
    setFresh((f) => new Set([...f, ...added.map((e) => e.id)]));
    setSelected((s) => s ?? EV + added[0].id);
  }, [events]);

  const eventOf = (id: string | null) => (id?.startsWith(EV) ? events?.find((e) => e.id === id.slice(EV.length)) : undefined);
  const isCorridor = (id: string) => g.corridors.some((c) => c.id === id);
  const edgesFor = (id: string | null) => {
    if (!id) return [];
    const ev = eventOf(id);
    if (ev) return eventEdges(g, ps, ev);
    return isCorridor(id) ? corridorEdges(ps, id) : g.nodes[id] ? nodeEdges(g, ps, id) : [];
  };
  // Hover previews; otherwise the selection stays lit.
  const edges = useMemo(() => edgesFor(hover ?? selected), [hover, selected, ps, events]); // eslint-disable-line react-hooks/exhaustive-deps
  const focusEvent = eventOf(hover ?? selected);
  const named = useMemo(() => new Set(focusEvent?.seeds.map((s) => s.id) ?? []), [focusEvent]);

  const select = (id: string) => {
    setSelected((s) => (s === id ? null : id));
    if (params.get("event")) router.replace(pathname, { scroll: false });
  };
  const active = Object.entries(counts).sort((a, b) => b[1] - a[1]);
  const lastEvent = events?.find((e) => e.eventAt);
  const corridor = selected ? g.corridors.find((c) => c.id === selected) : undefined;
  const event = eventOf(selected);

  return (
    <div className="grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,1fr)_280px]">
      <div className="min-w-0">
        <EventRail
          events={shown}
          win={win}
          fresh={fresh}
          selected={event?.id ?? null}
          lastEvent={lastEvent}
          onHover={(id) => setHover(id ? EV + id : null)}
          onSelect={(id) => select(EV + id)}
        />
        <Flow
          graph={g}
          order={order}
          counts={counts}
          linked={linked}
          named={named}
          edges={edges}
          selected={selected && g.nodes[selected] ? selected : null}
          onHover={setHover}
          onSelect={select}
        />
        <p className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11.5px] text-fg-4">
          <span className="inline-flex items-center gap-1.5">
            <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-amber" /> named by events
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span aria-hidden className="h-1.5 w-1.5 rounded-full border border-amber/70" /> on an event&apos;s traced path
          </span>
          <span>Pick an event, node or corridor to draw its links.</span>
        </p>
        {active.length > 0 && (
          <p className="mt-3 border-t border-line pt-3 text-[13px] leading-relaxed text-fg-3">
            <span className={`${mono} mr-2`}>Activity · {win}</span>
            {active.map(([id, n], i) => (
              <span key={id}>
                {i > 0 && <span className="text-fg-4"> · </span>}
                <button type="button" onClick={() => setSelected(id)} className="text-fg-2 hover:text-fg hover:underline">
                  {g.nodes[id]?.name ?? id}
                </button>{" "}
                <span className="font-mono text-[11.5px] text-amber tabular-nums">{n}</span>
              </span>
            ))}
          </p>
        )}
      </div>
      <aside className="min-w-0 xl:border-l xl:border-line xl:pl-5">
        {event ? (
          <EventPanel
            graph={g}
            e={event}
            progressionHref={`${chainHref(chain.id)}/progression`}
            onSelect={select}
            onClose={() => setSelected(null)}
          />
        ) : corridor ? (
          <CorridorPanel graph={g} c={corridor} events={events ?? []} counts={counts} onSelect={select} onClose={() => setSelected(null)} />
        ) : selected && g.nodes[selected] ? (
          <NodePanel graph={g} id={selected} events={events ?? []} counts={counts} onSelect={select} onClose={() => setSelected(null)} />
        ) : (
          <CorridorList graph={g} counts={counts} onHover={setHover} onSelect={select} />
        )}
      </aside>
    </div>
  );
}

// The window's events, newest first, as a row above the graph: hover previews the path, click
// keeps it lit. Quiet windows say when the last one was.
function EventRail({
  events,
  win,
  fresh,
  selected,
  lastEvent,
  onHover,
  onSelect,
}: {
  events: ChainEvent[];
  win: WindowId;
  fresh: Set<string>;
  selected: string | null;
  lastEvent: ChainEvent | undefined;
  onHover: (id: string | null) => void;
  onSelect: (id: string) => void;
}) {
  return (
    <section aria-label="Events on the graph" className="mb-5">
      <p className={`${mono} mb-2`}>
        Events · {win} <span className="text-fg-4/70">{events.length}</span>
      </p>
      {events.length ? (
        <ol className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1">
          {events.map((e) => (
            <li key={e.id} className="w-[240px] shrink-0">
              <button
                type="button"
                onMouseEnter={() => onHover(e.id)}
                onMouseLeave={() => onHover(null)}
                onFocus={() => onHover(e.id)}
                onBlur={() => onHover(null)}
                onClick={() => onSelect(e.id)}
                aria-pressed={selected === e.id}
                className={`block h-full w-full rounded-lg border px-3 py-2 text-left transition-colors ${
                  selected === e.id ? "border-amber/60 bg-surface-3" : "border-line bg-surface-2 hover:border-line-strong"
                }`}
              >
                <span className="flex items-center gap-1.5 font-mono text-[10.5px] tracking-[0.06em] text-fg-4 uppercase">
                  <span className="text-amber">{e.seeds.map((s) => s.name).join(" · ")}</span>
                  <span className="ml-auto shrink-0 normal-case">{e.eventAt ? agoLabel(e.eventAt) : ""}</span>
                </span>
                <span className="mt-1 line-clamp-2 text-[12.5px] leading-snug text-fg">
                  {fresh.has(e.id) && <span className="mr-1.5 rounded bg-amber-dim px-1 py-px font-mono text-[10px] text-amber uppercase">New</span>}
                  {e.title}
                </span>
              </button>
            </li>
          ))}
        </ol>
      ) : (
        <p className="text-[13px] text-fg-4">
          No events on the graph in the last {win}.
          {lastEvent?.eventAt && ` Last one: ${lastEvent.seeds.map((s) => s.name).join(", ")}, ${agoLabel(lastEvent.eventAt)}.`}
        </p>
      )}
    </section>
  );
}
