"use client";

import { useState } from "react";
import { CartesianGrid, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { axisTime, bucketLabel, change, num, useChart, type History, type HistoryMetric } from "@/lib/analytics";
import { CAT, GRID, INK, Legend, Panel, Seg, TICK, TIP, refreshMs, useAx, useDrill } from "./kit";

const METRICS: { id: HistoryMetric; label: string; unit: string }[] = [
  { id: "volume", label: "Headlines", unit: "headlines" },
  { id: "incidents", label: "New incidents", unit: "new incidents" },
  { id: "topics", label: "Active topics", unit: "active story clusters" },
];

export function HistoryPanel() {
  const ax = useAx();
  const [metric, setMetric] = useState<HistoryMetric>("volume");
  const [cmp, setCmp] = useState("previous");
  const [index, setIndex] = useState(false);
  const chart = useChart<History>(ax.orgId, ax.projectId, "history", ax.range, { metric }, refreshMs(ax));
  const drill = useDrill();
  const d = chart.data?.status === "ready" ? chart.data : null;
  const options = (d?.comparisons ?? [{ key: "previous", label: "Previous period", available: true, reason: undefined }]).map((c) => ({
    id: c.key,
    label: c.label,
    disabled: !c.available,
    title: c.available ? undefined : `Unavailable: ${c.reason}`,
  }));
  const unavailable = d?.comparisons.filter((c) => !c.available) ?? [];
  return (
    <Panel
      id="history"
      title="Historical comparison · now vs earlier"
      basis={["measured"]}
      chart={chart}
      height={300}
      controls={
        <>
          <Seg label="Metric" value={metric} onChange={setMetric} options={METRICS.map((m) => ({ id: m.id, label: m.label }))} />
          <Seg label="Compare with" value={cmp} onChange={setCmp} options={options} />
          <Seg label="Scale" value={index ? "idx" : "raw"} onChange={(v) => setIndex(v === "idx")} options={[{ id: "raw", label: "Counts" }, { id: "idx", label: "Index" }]} />
        </>
      }
      note={
        <>
          Same elapsed time, bucket for bucket. Index = each value ÷ the comparison period’s average per bucket × 100 (100 = as busy as that period
          on average). New incidents and active topics are story-cluster counts (the former uses classifier labels).
          {unavailable.length > 0 && <> Not offered: {unavailable.map((u) => `${u.label.toLowerCase()} (${u.reason})`).join("; ")}.</>}
        </>
      }
      below={drill.panel}
    >
      {(r) => {
        const c = r.comparisons.find((x) => x.key === cmp && x.available) ?? r.comparisons.find((x) => x.available);
        if (!c)
          return <p className="rounded-xl border border-dashed border-line px-5 py-6 text-[13px] text-fg-2">No comparison period has enough data: {unavailable.map((u) => u.reason).join("; ")}.</p>;
        const norm = (v: number) => (index ? (c.mean > 0 ? (v / c.mean) * 100 : 0) : v);
        const rows = r.timeline.map((t, i) => ({ t, i, now: norm(r.current.counts[i]), then: norm(c.counts[i]), rawNow: r.current.counts[i], rawThen: c.counts[i] }));
        const span = r.meta.buckets * r.meta.bucketHours;
        const ch = change(r.current.total, c.total);
        const unit = METRICS.find((m) => m.id === r.metric)!.unit;
        const shiftMs = new Date(r.timeline[0]).getTime() - new Date(c.from).getTime();
        return (
          <>
            <div role="img" aria-label={`${unit} per period now and in the ${c.label.toLowerCase()}`} className="h-[250px] w-full">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart
                  data={rows}
                  margin={{ top: 8, right: 8, bottom: 0, left: 0 }}
                  style={{ cursor: "pointer" }}
                  onClick={(s) => {
                    const i = Number(s?.activeTooltipIndex);
                    if (!Number.isInteger(i) || !r.timeline[i]) return;
                    const from = r.timeline[i];
                    drill.open({ from, to: new Date(new Date(from).getTime() + r.meta.bucketHours * 3_600_000).toISOString() }, `now, ${bucketLabel(from, r.meta.bucketHours)} UTC`);
                  }}
                >
                  <CartesianGrid stroke={GRID} vertical={false} />
                  <XAxis dataKey="t" tickFormatter={(x: string) => axisTime(x, span)} tick={TICK} axisLine={{ stroke: "var(--line-strong)" }} tickLine={false} minTickGap={32} />
                  <YAxis tick={TICK} axisLine={false} tickLine={false} width={38} allowDecimals={false} tickFormatter={(v: number) => (index ? `${Math.round(v)}` : String(v))} />
                  {index && <ReferenceLine y={100} stroke="var(--line-strong)" strokeDasharray="2 3" />}
                  <Tooltip
                    isAnimationActive={false}
                    cursor={{ stroke: "var(--line-strong)" }}
                    content={({ active, payload }) => {
                      const p = payload?.[0]?.payload as (typeof rows)[number] | undefined;
                      if (!active || !p) return null;
                      const then = new Date(new Date(p.t).getTime() - shiftMs).toISOString();
                      return (
                        <div className={TIP}>
                          <p className="font-mono tabular-nums text-fg">
                            {bucketLabel(p.t, r.meta.bucketHours)} · {p.rawNow}
                            {index && ` (${Math.round(p.now)})`}
                          </p>
                          <p className="font-mono tabular-nums">
                            {c.label} · {bucketLabel(then, r.meta.bucketHours)} · {p.rawThen}
                            {index && ` (${Math.round(p.then)})`}
                          </p>
                        </div>
                      );
                    }}
                  />
                  <Line dataKey="then" stroke={CAT[1]} strokeWidth={1.6} strokeDasharray="5 4" dot={false} activeDot={{ r: 3, fill: CAT[1], stroke: "var(--surface-2)" }} isAnimationActive={false} />
                  <Line dataKey="now" stroke={INK} strokeWidth={2} dot={false} activeDot={{ r: 3.5, fill: INK, stroke: "var(--surface-2)" }} isAnimationActive={false} />
                </LineChart>
              </ResponsiveContainer>
            </div>
            <div className="mt-2 flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
              <Legend items={[{ label: "Now", color: "#e8e5de" }, { label: c.label, color: CAT[1], dashed: true }]} />
              <p className="text-[12.5px] text-fg-3">
                <b className="font-mono font-normal text-fg">{num(r.current.total)}</b> {unit} vs <b className="font-mono font-normal text-fg">{num(c.total)}</b>
                {ch && <span className="ml-2 font-mono tabular-nums text-fg-2">{ch.text}</span>}
              </p>
            </div>
          </>
        );
      }}
    </Panel>
  );
}
