"use client";

import { useState } from "react";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { pct, useChart, type StructDim, type Structure, type Verdict } from "@/lib/analytics";
import { mono } from "@/lib/ui";
import { BasisTag, CAT, GRID, Legend, NEUTRAL, Panel, Seg, TICK, TIP, refreshMs, useAx, useDrill } from "./kit";

const VERDICT: Record<Verdict, { head: string; text: (d: StructDim) => string }> = {
  stable: { head: "No material shift", text: () => "The makeup is within normal variation of the previous period (under 10 points, or not statistically distinguishable)." },
  reporting: {
    head: "Reporting-mix shift",
    text: (d) => `Mostly a change in who is reporting: the shift falls from ${pct(d.shift)} to ${pct(d.shiftHeldMix ?? 0)} when the publisher mix is held at today’s.`,
  },
  content: {
    head: "Coverage shift",
    text: (d) => `The shift persists with the publisher mix held fixed (${pct(d.shift)} → ${pct(d.shiftHeldMix ?? 0)}): the same publishers are covering different things.`,
  },
  shifted: { head: "Material shift", text: () => "The makeup changed materially, but there is too little publisher overlap between the periods to say whether who reports explains it." },
};

type DimKey = string;

export function StructurePanel() {
  const ax = useAx();
  const [dim, setDim] = useState<DimKey>("topics");
  const chart = useChart<Structure>(ax.orgId, ax.projectId, "structure", ax.range, {}, refreshMs(ax));
  const drill = useDrill();
  const d = chart.data?.status === "ready" ? chart.data : null;
  const tabs = [
    ...(d?.dims.map((x) => ({ id: x.key, label: x.label.replace(/ \(.*\)/, "") })) ?? [{ id: "topics", label: "Topics" }]),
    { id: "sources", label: "Publishers" },
  ];
  return (
    <Panel
      id="structure"
      title="Structural change · this period vs the one before"
      basis={["measured", "inferred"]}
      chart={chart}
      height={320}
      controls={<Seg label="Composition" value={dim} onChange={setDim} options={tabs} />}
      note={
        <>
          Shares of each period’s tags (themes, organisations, classifier types, countries mentioned, publishers). Shift = total variation distance
          (half the sum of share changes). “Material” needs 10+ points and p &lt; 0.01 on a chi-square test (approximate: one headline’s tags are not
          independent). Reporting vs coverage is inferred by re-weighting the previous period to today’s publisher mix over the 10 busiest publishers.
        </>
      }
      below={drill.panel}
    >
      {(r) => {
        const cur = dim === "sources" ? r.sources : r.dims.find((x) => x.key === dim);
        const cur2 = cur ?? r.dims[0];
        return (
          <>
            <p className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-[12.5px]">
              <span className={r.reportingShift ? "text-fg" : "text-fg-3"}>
                {r.reportingShift ? "Publisher mix shifted materially: reporting behaviour changed." : "Publisher mix is stable between the two periods."}
              </span>
              <span className="text-fg-4">
                {pct(r.sources.shift)} shift{r.sources.p !== null && `, p ${r.sources.p < 0.001 ? "< 0.001" : r.sources.p.toFixed(3)}`}
              </span>
            </p>
            {"status" in cur2 ? (
              <p className="rounded-xl border border-dashed border-line px-5 py-6 text-[13px] text-fg-2">
                <span className={mono}>Not enough data</span>
                <br />
                Needs {cur2.need}.
              </p>
            ) : (
              <Comparison d={cur2} r={r} onPick={(f, t) => drill.open({ from: r.meta.from, to: r.meta.to, ...f }, t)} />
            )}
          </>
        );
      }}
    </Panel>
  );
}

function Comparison({ d, r, onPick }: { d: StructDim; r: Structure; onPick: (f: Record<string, string>, title: string) => void }) {
  const v = VERDICT[d.verdict];
  const filterFor = (key: string): Record<string, string> =>
    d.key === "topics" ? { theme: key } : d.key === "entities" ? { entity: key, etype: "org" } : d.key === "types" ? { reason: key } : d.key === "geography" ? { country: key } : { source: key };
  const rows = d.items.map((i) => ({ ...i, prevPct: i.previous * 100, curPct: i.current * 100 }));
  return (
    <>
      <div className="grid gap-x-8 gap-y-3 lg:grid-cols-[minmax(0,1fr)_260px]">
        <div role="img" aria-label={`${d.label}: share of tags in the previous and current period`} style={{ height: Math.max(220, rows.length * 38 + 30) }}>
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={rows} layout="vertical" margin={{ top: 0, right: 12, bottom: 0, left: 0 }} barCategoryGap="22%" barGap={2}>
              <CartesianGrid stroke={GRID} horizontal={false} />
              <XAxis type="number" tick={TICK} axisLine={false} tickLine={false} tickFormatter={(x: number) => `${+x.toFixed(1)}%`} />
              <YAxis
                type="category"
                dataKey="label"
                width={150}
                tick={{ ...TICK, fontFamily: "var(--font-sans)", fontSize: 11.5 }}
                axisLine={{ stroke: "var(--line-strong)" }}
                tickLine={false}
                tickFormatter={(s: string) => (s.length > 24 ? `${s.slice(0, 23)}…` : s)}
              />
              <Tooltip
                isAnimationActive={false}
                cursor={{ fill: "rgba(255,255,255,0.04)" }}
                content={({ active, payload }) => {
                  const p = payload?.[0]?.payload as (typeof rows)[number] | undefined;
                  if (!active || !p) return null;
                  const dl = (p.current - p.previous) * 100;
                  return (
                    <div className={TIP}>
                      <p className="mb-1 text-fg">{p.label}</p>
                      <p className="font-mono tabular-nums">Before {pct(p.previous, 1)}</p>
                      <p className="font-mono tabular-nums">Now {pct(p.current, 1)}</p>
                      <p className="font-mono tabular-nums text-fg">
                        {dl >= 0 ? "+" : "−"}
                        {Math.abs(dl).toFixed(1)} points
                      </p>
                      <p className="mt-1 text-fg-4">Click to see the headlines</p>
                    </div>
                  );
                }}
              />
              <Bar dataKey="prevPct" name="Previous period" fill={NEUTRAL} radius={[0, 3, 3, 0]} isAnimationActive={false} cursor="pointer" onClick={(p) => onPick(filterFor((p as unknown as { key: string }).key), `${(p as unknown as { label: string }).label} (current period)`)} />
              <Bar dataKey="curPct" name="Current period" fill={CAT[0]} radius={[0, 3, 3, 0]} isAnimationActive={false} cursor="pointer" onClick={(p) => onPick(filterFor((p as unknown as { key: string }).key), `${(p as unknown as { label: string }).label} (current period)`)} />
            </BarChart>
          </ResponsiveContainer>
        </div>
        <aside className="self-start rounded-lg border border-line bg-sunk p-4 text-[12.5px]">
          <p className="flex items-center justify-between gap-2">
            <span className="text-[14px] text-fg">{v.head}</span>
            <BasisTag kind="inferred" />
          </p>
          <p className="mt-2 leading-relaxed text-fg-2">{v.text(d)}</p>
          <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 font-mono tabular-nums text-fg-3">
            <dt>Shift</dt>
            <dd className="text-right text-fg">{pct(d.shift, 1)}</dd>
            <dt>Mix held fixed</dt>
            <dd className="text-right text-fg">{d.shiftHeldMix === null ? "n/a" : pct(d.shiftHeldMix, 1)}</dd>
            <dt>p-value</dt>
            <dd className="text-right text-fg">{d.p === null ? "n/a" : d.p < 0.001 ? "< 0.001" : d.p.toFixed(3)}</dd>
            <dt>Headlines</dt>
            <dd className="text-right text-fg">
              {d.previousHeadlines} → {d.currentHeadlines}
            </dd>
          </dl>
          <p className="mt-3 text-fg-4">Previous period ends {r.previous.to.slice(0, 16).replace("T", " ")} UTC.</p>
        </aside>
      </div>
      <div className="mt-2">
        <Legend items={[{ label: "Previous period", color: NEUTRAL }, { label: "Current period", color: CAT[0] }]} />
      </div>
    </>
  );
}
