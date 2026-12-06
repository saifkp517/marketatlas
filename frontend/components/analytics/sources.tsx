"use client";

import { useState } from "react";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { minutesLabel, num, pct, useChart, type Sources } from "@/lib/analytics";
import { CAT, GRID, Panel, Seg, TICK, TIP, refreshMs, useAx, useDrill } from "./kit";

type View = "active" | "earliest" | "delay" | "syndicated";

interface Row {
  source: string;
  value: number;
  lines: string[];
}

export function SourcesPanel() {
  const ax = useAx();
  const [view, setView] = useState<View>("active");
  const chart = useChart<Sources>(ax.orgId, ax.projectId, "sources", ax.range, {}, refreshMs(ax));
  const drill = useDrill();
  return (
    <Panel
      id="sources"
      title="Source intelligence · who reports, first and most"
      basis={["measured", "inferred"]}
      chart={chart}
      height={320}
      controls={
        <Seg
          label="Source measure"
          value={view}
          onChange={setView}
          options={[
            { id: "active", label: "Most active" },
            { id: "earliest", label: "Earliest" },
            { id: "delay", label: "Reporting delay" },
            { id: "syndicated", label: "Near-copies" },
          ]}
        />
      }
      note={
        view === "active" ? (
          "Headlines kept per publisher domain in the range (measured)."
        ) : view === "syndicated" ? (
          "Share of a publisher’s headlines that nearly duplicate an earlier headline (embedding similarity), publishers with 8+ headlines (measured). High values suggest syndication or republishing."
        ) : (
          <>
            Across story clusters that began in the range and were covered by 3+ publishers, publishers with 3+ such clusters. “Earliest” is first{" "}
            <em className="not-italic text-fg-3">within this dataset</em> at 15-minute resolution (ties share credit), not the original reporter: GDELT may not
            have seen the true first publisher. Delay = median time behind the cluster’s first headline (inferred from those timestamps).
          </>
        )
      }
      below={drill.panel}
    >
      {(s) => {
        let rows: Row[] = [];
        let fmt = (v: number) => String(v);
        let unit = "";
        if (view === "active") {
          rows = s.active.map((r) => ({ source: r.source, value: r.headlines, lines: [`${num(r.headlines)} headlines`, `${pct(r.copyShare)} near-copies`] }));
          unit = "headlines";
        } else if (view === "syndicated") {
          rows = s.syndicated.map((r) => ({ source: r.source, value: r.copyShare * 100, lines: [`${pct(r.copyShare)} of ${num(r.headlines)} headlines`, `${r.copies} near-copies`] }));
          fmt = (v) => `${Math.round(v)}%`;
        } else if (view === "earliest") {
          rows = s.earliest.map((r) => ({ source: r.source, value: r.firstCredit, lines: [`First in ${r.firstCredit} of ${r.clusters} clusters (${pct(r.firstShare)})`, `median delay ${minutesLabel(r.medianDelayMin)}`] }));
          unit = "clusters led";
        } else {
          rows = s.delay.map((r) => ({ source: r.source, value: r.medianDelayMin, lines: [`Median ${minutesLabel(r.medianDelayMin)} behind the first headline`, `across ${r.clusters} clusters`] }));
          fmt = (v) => minutesLabel(Math.round(v));
        }
        if (!rows.length)
          return (
            <p className="rounded-xl border border-dashed border-line px-5 py-6 text-[13px] text-fg-2">
              Not enough data for this measure in this range: it needs story clusters covered by 3+ publishers that began inside the range
              ({s.clusters} found), with a publisher in 3+ of them. Try a longer range.
            </p>
          );
        return (
          <>
            <div role="img" aria-label={`Publishers ranked by ${view}`} style={{ height: Math.max(180, rows.length * 27 + 28) }}>
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={rows} layout="vertical" margin={{ top: 0, right: 40, bottom: 0, left: 0 }} barCategoryGap="24%">
                  <CartesianGrid stroke={GRID} horizontal={false} />
                  <XAxis type="number" tick={TICK} axisLine={false} tickLine={false} tickFormatter={view === "delay" ? (v: number) => minutesLabel(v) : view === "syndicated" ? (v: number) => `${v}%` : undefined} allowDecimals={false} />
                  <YAxis type="category" dataKey="source" width={132} tick={{ ...TICK, fontFamily: "var(--font-sans)", fontSize: 11.5 }} axisLine={{ stroke: "var(--line-strong)" }} tickLine={false} interval={0} tickFormatter={(x: string) => (x.length > 22 ? `${x.slice(0, 21)}…` : x)} />
                  <Tooltip
                    isAnimationActive={false}
                    cursor={{ fill: "rgba(255,255,255,0.04)" }}
                    content={({ active, payload }) => {
                      const p = payload?.[0]?.payload as Row | undefined;
                      if (!active || !p) return null;
                      return (
                        <div className={TIP}>
                          <p className="mb-1 text-fg">{p.source}</p>
                          {p.lines.map((l) => (
                            <p key={l} className="font-mono tabular-nums">
                              {l}
                            </p>
                          ))}
                          <p className="mt-1 text-fg-4">Click to see its headlines</p>
                        </div>
                      );
                    }}
                  />
                  <Bar
                    dataKey="value"
                    fill={CAT[0]}
                    radius={[0, 3, 3, 0]}
                    isAnimationActive={false}
                    cursor="pointer"
                    label={{ position: "right", fill: "var(--fg-3)", fontSize: 10.5, fontFamily: "var(--font-mono)", formatter: (v: unknown) => fmt(Number(v)) }}
                    onClick={(p) => {
                      const r = p as unknown as Row;
                      drill.open({ from: s.meta.from, to: s.meta.to, source: r.source, ...(view === "syndicated" ? { copies: "1" as const } : {}) }, view === "syndicated" ? `${r.source} · near-copies` : r.source);
                    }}
                  />
                </BarChart>
              </ResponsiveContainer>
            </div>
            <p className="mt-1 text-[12px] text-fg-4">
              {num(s.headlines)} headlines from {num(s.publishers)} publishers
              {view !== "active" && view !== "syndicated" ? `; ${s.clusters} qualifying clusters` : ""}
              {unit ? ` · bars show ${unit}` : ""}.
            </p>
          </>
        );
      }}
    </Panel>
  );
}
