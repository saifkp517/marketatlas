"use client";

import type { RefObject } from "react";
import { change, num, pct, type Resp, type Summary, type Unavailable } from "@/lib/analytics";
import { BasisTag, Skeleton, type Basis } from "./kit";

function Delta({ value, previous, invert = false }: { value: number | null; previous: number | null; invert?: boolean }) {
  const c = change(value, previous);
  if (!c) return <span className="text-fg-4">no earlier period</span>;
  // Colour only says "moved", never good or bad: a rise in volume is neither.
  return (
    <span className="tabular-nums text-fg-3">
      <span aria-hidden>{c.dir > 0 ? "▲" : c.dir < 0 ? "▼" : "–"}</span> {c.text}
      <span className="text-fg-4"> vs previous period</span>
      {invert ? "" : ""}
    </span>
  );
}

function Tile({ label, value, basis, children }: { label: string; value: string; basis: Basis; children: React.ReactNode }) {
  return (
    <div className="min-w-0 rounded-xl border border-line bg-surface-2 px-4 py-3.5">
      <p className="flex items-center justify-between gap-2 text-[12.5px] text-fg-3">
        <span className="truncate">{label}</span>
        <BasisTag kind={basis}>{""}</BasisTag>
      </p>
      <p className="mt-3 font-mono text-[26px] leading-none text-fg tabular-nums">{value}</p>
      <p className="mt-2 text-[12px] leading-snug">{children}</p>
    </div>
  );
}

/** Five numbers that frame the window; each says what it was in the previous window of equal length. */
export function Kpis({ chart }: { chart: { data?: Resp<Summary> | Unavailable; ref: RefObject<HTMLDivElement | null> } }) {
  const { data, ref } = chart;
  const d = data && data.status === "ready" ? data : null;
  return (
    <section ref={ref} aria-label="Key figures">
      {!d ? (
        <Skeleton h={96} />
      ) : (
        <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
          <Tile label="Headlines" value={num(d.headlines.value ?? 0)} basis="measured">
            <Delta value={d.headlines.value} previous={d.headlines.previous} />
          </Tile>
          <Tile label="New incidents" value={num(d.newIncidents.value ?? 0)} basis="estimate">
            <Delta value={d.newIncidents.value} previous={d.newIncidents.previous} />
            <span className="mt-0.5 block text-fg-4">
              {d.labeledShare === null ? "" : `story clusters, ${pct(d.labeledShare)} of headlines classified`}
            </span>
          </Tile>
          <Tile label="Spike hours" value={d.spikeHours === null ? "–" : num(d.spikeHours)} basis="estimate">
            <span className="text-fg-3">{d.episodes === null ? "needs 48h of history" : `${d.episodes} ${d.episodes === 1 ? "episode" : "episodes"} above expected volume`}</span>
          </Tile>
          <Tile label="Publishers" value={num(d.publishers.value ?? 0)} basis="measured">
            <Delta value={d.publishers.value} previous={d.publishers.previous} />
          </Tile>
          <Tile label="Near-copies" value={d.copyShare.value === null ? "–" : pct(d.copyShare.value)} basis="measured">
            <span className="text-fg-3">of headlines repeat an earlier one</span>
            {d.copyShare.previous !== null && <span className="mt-0.5 block text-fg-4">was {pct(d.copyShare.previous)} in the previous period</span>}
          </Tile>
        </div>
      )}
    </section>
  );
}
