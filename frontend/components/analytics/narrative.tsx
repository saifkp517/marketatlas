"use client";

import { useState } from "react";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { num, pct, useChart, type Narrative } from "@/lib/analytics";
import { CAT, GRID, Legend, NEUTRAL, Panel, Seg, TICK, TIP, refreshMs, useAx, useDrill } from "./kit";

type By = "publisher" | "region";
type Dim = "type" | "theme" | "tone";

export function NarrativePanel() {
  const ax = useAx();
  const [by, setBy] = useState<By>("publisher");
  const [dim, setDim] = useState<Dim>("type");
  const chart = useChart<Narrative>(ax.orgId, ax.projectId, "narrative", ax.range, { by, dim }, refreshMs(ax));
  const drill = useDrill();
  return (
    <Panel
      id="narrative"
      title="Narrative divergence · how coverage is weighted by publisher"
      basis={["measured", "estimate"]}
      chart={chart}
      height={320}
      controls={
        <>
          <Seg label="Group by" value={by} onChange={setBy} options={[{ id: "publisher", label: "Publisher" }, { id: "region", label: "Publisher country" }]} />
          <Seg label="Emphasis" value={dim} onChange={setDim} options={[{ id: "type", label: "Event type" }, { id: "theme", label: "Themes" }, { id: "tone", label: "Tone" }]} />
        </>
      }
      note={
        <>
          Each bar is 100% of a group’s tagged headlines: event type = classifier reason (estimate); themes = the most distinguishing GDELT themes; tone =
          GDELT’s article tone in four bands. “Differs” is the Jensen-Shannon divergence from all groups combined (0 = identical, 1 = nothing in common).
          A difference in emphasis describes coverage; it is not evidence of bias, since publishers also differ in what they cover at all.
          {by === "region" && " Publisher country is inferred from the domain’s country code; generic domains (.com, .org) have none."}
        </>
      }
      below={drill.panel}
    >
      {(n) => {
        const cats = n.categories;
        const color = (i: number) => (cats[i].key === "_other" ? NEUTRAL : CAT[i % CAT.length]);
        const rows = [
          { name: "All groups", n: n.groups.reduce((a, g) => a + g.n, 0), div: 0, ...Object.fromEntries(n.overall.map((v, i) => [`c${i}`, v * 100])), all: true },
          ...n.groups.map((g) => ({ name: g.name, n: g.n, div: g.divergence, ...Object.fromEntries(g.shares.map((v, i) => [`c${i}`, v * 100])), all: false })),
        ];
        return (
          <>
            <div role="img" aria-label="Share of each group’s coverage by category, 100% stacked" style={{ height: rows.length * 34 + 34 }}>
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={rows} layout="vertical" stackOffset="expand" margin={{ top: 0, right: 10, bottom: 0, left: 0 }} barCategoryGap="20%">
                  <CartesianGrid stroke={GRID} horizontal={false} />
                  <XAxis type="number" tick={TICK} axisLine={false} tickLine={false} tickFormatter={(v: number) => `${Math.round(v * 100)}%`} />
                  <YAxis type="category" dataKey="name" width={150} interval={0} tick={{ ...TICK, fontFamily: "var(--font-sans)", fontSize: 11.5 }} axisLine={{ stroke: "var(--line-strong)" }} tickLine={false} tickFormatter={(x: string) => (x.length > 24 ? `${x.slice(0, 23)}…` : x)} />
                  <Tooltip
                    isAnimationActive={false}
                    cursor={{ fill: "rgba(255,255,255,0.04)" }}
                    content={({ active, payload }) => {
                      const r = payload?.[0]?.payload as (typeof rows)[number] | undefined;
                      if (!active || !r) return null;
                      return (
                        <div className={TIP}>
                          <p className="mb-1 text-fg">{r.name}</p>
                          <p className="mb-1 text-fg-4">
                            {num(r.n)} tagged · {r.all ? "baseline" : `differs ${r.div.toFixed(2)}`}
                          </p>
                          {cats.map((c, i) => (
                            <p key={c.key} className="flex items-center justify-between gap-4 font-mono tabular-nums">
                              <span className="flex items-center gap-2">
                                <i className="inline-block h-2 w-2" style={{ background: color(i) }} />
                                {c.label}
                              </span>
                              {pct((r as unknown as Record<string, number>)[`c${i}`] / 100, 1)}
                            </p>
                          ))}
                        </div>
                      );
                    }}
                  />
                  {cats.map((c, i) => (
                    <Bar
                      key={c.key}
                      dataKey={`c${i}`}
                      stackId="s"
                      fill={color(i)}
                      stroke="var(--surface-2)"
                      strokeWidth={1.5}
                      isAnimationActive={false}
                      cursor="pointer"
                      onClick={(p) => {
                        const r = p as unknown as { name: string; all: boolean };
                        if (r.all || by !== "publisher") return;
                        drill.open(
                          { from: n.meta.from, to: n.meta.to, source: r.name, ...(dim === "type" && c.key !== "_other" ? { reason: c.key } : {}), ...(dim === "theme" ? { theme: c.key } : {}) },
                          `${r.name} · ${c.label}`,
                        );
                      }}
                    />
                  ))}
                </BarChart>
              </ResponsiveContainer>
            </div>
            <div className="mt-2">
              <Legend items={cats.map((c, i) => ({ label: c.label, color: color(i) }))} />
            </div>
            <p className="mt-2 text-[12px] text-fg-4">
              Groups with {n.minGroupN}+ tagged headlines; {num(n.excluded)} smaller groups left out. Most different from the whole:{" "}
              {[...n.groups].sort((a, b) => b.divergence - a.divergence).slice(0, 3).map((g) => `${g.name} (${g.divergence.toFixed(2)})`).join(", ")}.
              {by === "region" && " Drill-down is available when grouped by publisher."}
            </p>
          </>
        );
      }}
    </Panel>
  );
}
