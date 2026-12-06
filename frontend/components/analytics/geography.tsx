"use client";

import { useState } from "react";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { bucketLabel, num, pct, useChart, type Geography } from "@/lib/analytics";
import { mono } from "@/lib/ui";
import { CAT, GRID, Legend, Panel, Seg, TICK, TIP, refreshMs, useAx, useDrill } from "./kit";

type Mode = "countries" | "places";

/** Cell colour: one hue, opacity by the row's own peak. */
function cell(v: number, max: number) {
  if (v <= 0 || max <= 0) return "transparent";
  return `color-mix(in srgb, ${CAT[0]} ${Math.round(12 + (v / max) * 83)}%, transparent)`;
}

export function GeographyPanel() {
  const ax = useAx();
  const [mode, setMode] = useState<Mode>("countries");
  const chart = useChart<Geography>(ax.orgId, ax.projectId, "geography", ax.range, {}, refreshMs(ax));
  const drill = useDrill();
  return (
    <Panel
      id="geography"
      title="Geographic concentration · where it is reported and where it happens"
      basis={["measured", "inferred"]}
      chart={chart}
      height={360}
      controls={
        <Seg
          label="Geography level"
          value={mode}
          onChange={setMode}
          options={[
            { id: "countries", label: "Countries" },
            { id: "places", label: "Named places" },
          ]}
        />
      }
      note={
        <>
          <b className="font-normal text-fg-3">Mentioned</b> = share of headlines whose GDELT geocoding names the place (where coverage points).{" "}
          <b className="font-normal text-fg-3">Event location</b> = share of the linked GDELT events whose action was geocoded there (where it is
          said to have happened); the two differ, for example when a capital is named in coverage of events elsewhere. Hotspots (inferred) are
          places whose share of headlines rose against the previous period (two-proportion z ≥ 2, 5+ headlines).
        </>
      }
      below={drill.panel}
    >
      {(g) => {
        const top = g.countries.slice(0, 10);
        const rows =
          mode === "countries"
            ? top.map((c) => ({ key: c.cc, label: c.name, mentioned: c.share * 100, event: c.eventShare * 100, n: c.mentions, events: c.events }))
            : g.places.slice(0, 10).map((p) => ({ key: p.name, label: p.name.split(",")[0], full: p.name, mentioned: p.share * 100, event: 0, n: p.mentions, events: 0 }));
        const heat = g.heatmap;
        const span = g.meta.buckets;
        return (
          <>
            <div className="grid gap-x-8 gap-y-6 xl:grid-cols-2">
              <div>
                <div role="img" aria-label="Share of headlines mentioning each place, and share of events located there" style={{ height: Math.max(200, rows.length * (mode === "countries" ? 40 : 28) + 30) }}>
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={rows} layout="vertical" margin={{ top: 0, right: 12, bottom: 0, left: 0 }} barCategoryGap="22%" barGap={2}>
                      <CartesianGrid stroke={GRID} horizontal={false} />
                      <XAxis type="number" tick={TICK} axisLine={false} tickLine={false} tickFormatter={(x: number) => `${Math.round(x)}%`} />
                      <YAxis type="category" dataKey="label" width={118} tick={{ ...TICK, fontFamily: "var(--font-sans)", fontSize: 11.5 }} axisLine={{ stroke: "var(--line-strong)" }} tickLine={false} />
                      <Tooltip
                        isAnimationActive={false}
                        cursor={{ fill: "rgba(255,255,255,0.04)" }}
                        content={({ active, payload }) => {
                          const p = payload?.[0]?.payload as (typeof rows)[number] & { full?: string } | undefined;
                          if (!active || !p) return null;
                          return (
                            <div className={TIP}>
                              <p className="mb-1 text-fg">{p.full ?? p.label}</p>
                              <p className="font-mono tabular-nums">
                                Mentioned in {num(p.n)} headlines · {p.mentioned.toFixed(1)}%
                              </p>
                              {mode === "countries" && (
                                <p className="font-mono tabular-nums">
                                  Event location of {num(p.events)} events · {p.event.toFixed(1)}%
                                </p>
                              )}
                              <p className="mt-1 text-fg-4">Click to see the headlines</p>
                            </div>
                          );
                        }}
                      />
                      <Bar
                        dataKey="mentioned"
                        name="Mentioned"
                        fill={CAT[0]}
                        radius={[0, 3, 3, 0]}
                        isAnimationActive={false}
                        cursor="pointer"
                        onClick={(p) => {
                          const r = p as unknown as { key: string; label: string; full?: string };
                          drill.open(mode === "countries" ? { from: g.meta.from, to: g.meta.to, country: r.key } : { from: g.meta.from, to: g.meta.to, place: r.key }, `mentioning ${r.full ?? r.label}`);
                        }}
                      />
                      {mode === "countries" && (
                        <Bar
                          dataKey="event"
                          name="Event location"
                          fill={CAT[1]}
                          radius={[0, 3, 3, 0]}
                          isAnimationActive={false}
                          cursor="pointer"
                          onClick={(p) => {
                            const r = p as unknown as { key: string; label: string };
                            drill.open({ from: g.meta.from, to: g.meta.to, eventCountry: r.key }, `linked to events located in ${r.label}`);
                          }}
                        />
                      )}
                    </BarChart>
                  </ResponsiveContainer>
                </div>
                <div className="mt-1">
                  <Legend items={mode === "countries" ? [{ label: "Mentioned in headlines", color: CAT[0] }, { label: "Event location (GDELT)", color: CAT[1] }] : [{ label: "Mentioned in headlines", color: CAT[0] }]} />
                </div>
                <p className="mt-2 text-[12px] text-fg-4">
                  {num(g.headlines)} headlines; {num(g.locatedEvents)} located events in range.
                </p>
              </div>

              <div className="min-w-0">
                <p className={`${mono} mb-2`}>Emerging hotspots · vs previous period</p>
                {g.hotspots === null ? (
                  <p className="rounded-xl border border-dashed border-line px-4 py-4 text-[12.5px] leading-relaxed text-fg-2">Not available: {g.hotspotsNote}</p>
                ) : g.hotspots.length === 0 ? (
                  <p className="rounded-lg border border-dashed border-line py-4 text-center text-[13px] text-fg-3">No place gained share significantly.</p>
                ) : (
                  <ul className="divide-y divide-line/60 overflow-hidden rounded-lg border border-line bg-sunk text-[12.5px]">
                    {g.hotspots.slice(0, 7).map((h) => (
                      <li key={`${h.kind}:${h.key}`}>
                        <button
                          type="button"
                          className="grid w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-3 px-3 py-2 text-left transition-colors hover:bg-surface-3"
                          onClick={() => drill.open(h.kind === "country" ? { from: g.meta.from, to: g.meta.to, country: h.key } : { from: g.meta.from, to: g.meta.to, place: h.key }, `mentioning ${h.name}`)}
                        >
                          <span className="min-w-0">
                            <span className="block truncate text-fg-2" title={h.name}>
                              {h.name}
                            </span>
                            <span className="text-[11.5px] text-fg-4">{h.kind === "country" ? "country" : "place"}</span>
                          </span>
                          <span className="text-right font-mono tabular-nums text-fg-3">
                            {pct(h.previousShare)} → <span className="text-fg">{pct(h.share)}</span>
                            <span className="block text-[11.5px] text-fg-4">{h.isNew ? "new" : `z ${h.z.toFixed(1)}`}</span>
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>

            <div className="mt-6">
              <p className={`${mono} mb-2`}>Where × when · headlines mentioning each country</p>
              <div className="overflow-x-auto">
                <div role="img" aria-label="Heatmap of headlines mentioning each country per period" className="min-w-[520px]" style={{ ["--n" as string]: span }}>
                  {heat.rows.map((row) => {
                    const max = Math.max(...row.counts);
                    const tot = row.counts.reduce((a, b) => a + b, 0);
                    return (
                      <div key={row.cc} className="grid grid-cols-[110px_repeat(var(--n),minmax(0,1fr))_44px] items-center gap-px">
                        <span className="truncate pr-2 text-[11.5px] text-fg-3" title={row.name}>
                          {row.name}
                        </span>
                        {row.counts.map((v, i) => (
                          <button
                            key={i}
                            type="button"
                            aria-label={`${row.name}, ${bucketLabel(heat.timeline[i], g.meta.bucketHours)}: ${v}`}
                            title={`${row.name} · ${bucketLabel(heat.timeline[i], g.meta.bucketHours)} UTC · ${v} headlines (row peak ${max})`}
                            className="h-[18px] rounded-[3px] border border-line/60 transition-[outline] hover:outline hover:outline-1 hover:outline-fg-3"
                            style={{ background: cell(v, max) }}
                            onClick={() => {
                              const from = heat.timeline[i];
                              drill.open({ from, to: new Date(new Date(from).getTime() + g.meta.bucketHours * 3_600_000).toISOString(), country: row.cc }, `mentioning ${row.name}, ${bucketLabel(from, g.meta.bucketHours)} UTC`);
                            }}
                          />
                        ))}
                        <span className="pl-2 text-right font-mono text-[11px] tabular-nums text-fg-4">{num(tot)}</span>
                      </div>
                    );
                  })}
                  <div className="mt-1 grid grid-cols-[110px_1fr_44px] text-[11px] text-fg-4">
                    <span />
                    <span className="flex justify-between">
                      <span>{bucketLabel(heat.timeline[0], g.meta.bucketHours)}</span>
                      <span>{bucketLabel(heat.timeline[heat.timeline.length - 1], g.meta.bucketHours)}</span>
                    </span>
                    <span />
                  </div>
                </div>
              </div>
              <p className="mt-1.5 text-[12px] text-fg-4">Each row is scaled to its own busiest period (darker = more); the number at the end is the row total.</p>
            </div>
          </>
        );
      }}
    </Panel>
  );
}
