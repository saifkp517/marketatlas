"use client";

import { Area, CartesianGrid, ComposedChart, Line, ResponsiveContainer, Tooltip, XAxis, YAxis, type DotItemDotProps } from "recharts";
import { axisTime, bucketLabel, useChart, type Anomalies, type AnomalyPoint, type Episode } from "@/lib/analytics";
import { timeLabel } from "@/lib/intel";
import { mono } from "@/lib/ui";
import { GRID, INK, Legend, NEUTRAL, Panel, SIGNAL, TICK, TIP, refreshMs, useAx, useDrill } from "./kit";

const HOUR = 3_600_000;
const STRENGTH = { moderate: "Moderate", strong: "Strong", extreme: "Extreme" } as const;
const AMBER = "var(--amber)";

type Row = AnomalyPoint & { band: [number, number] | null; i: number };

function Tip({ active, payload }: { active?: boolean; payload?: { payload: Row }[] }) {
  const p = payload?.[0]?.payload;
  if (!active || !p) return null;
  const dev = p.expected === null ? null : p.observed - p.expected;
  return (
    <div className={TIP}>
      <p className="mb-1 text-fg">{timeLabel(p.t)}</p>
      <p className="flex justify-between gap-5 font-mono tabular-nums">
        <span>Observed</span>
        <span className="text-fg">{p.observed}</span>
      </p>
      {p.expected !== null ? (
        <>
          <p className="flex justify-between gap-5 font-mono tabular-nums">
            <span>Expected</span>
            <span>{p.expected.toFixed(1)}</span>
          </p>
          <p className="flex justify-between gap-5 font-mono tabular-nums">
            <span>Deviation</span>
            <span>
              {dev! >= 0 ? "+" : "−"}
              {Math.abs(dev!).toFixed(1)} · z {p.z!.toFixed(1)}
            </span>
          </p>
        </>
      ) : (
        <p className="text-fg-4">No baseline yet (needs 12h before)</p>
      )}
      {p.flag === "spike" && <p className="mt-1 text-fg">{STRENGTH[p.strength!]} spike</p>}
      {p.flag === "drop" && <p className="mt-1 text-fg">Unusually quiet</p>}
      {p.alerts > 0 && <p style={{ color: AMBER }}>{p.alerts} burst alert{p.alerts > 1 ? "s" : ""} fired</p>}
      <p className="mt-1 text-fg-4">Click to see the headlines</p>
    </div>
  );
}

/** Dot for a flagged hour: red disc for a spike, hollow ring for a quiet hour, amber tick over alerts. */
function Marker(props: DotItemDotProps) {
  const { cx, cy, payload } = props as { cx?: number; cy?: number; payload?: Row };
  if (cx === undefined || cy === undefined || !payload) return <g />;
  return (
    <g>
      {payload.flag === "spike" && <circle cx={cx} cy={cy} r={4.5} fill={SIGNAL} stroke="var(--bg)" strokeWidth={2} />}
      {payload.flag === "drop" && <circle cx={cx} cy={cy} r={4} fill="var(--bg)" stroke={NEUTRAL} strokeWidth={1.8} />}
      {payload.alerts > 0 && <path d={`M${cx} ${cy - 15} l4 4 -4 4 -4 -4z`} fill={AMBER} />}
    </g>
  );
}

export function AnomalyPanel() {
  const ax = useAx();
  const chart = useChart<Anomalies>(ax.orgId, ax.projectId, "anomalies", ax.range, {}, refreshMs(ax));
  const drill = useDrill();
  return (
    <Panel
      id="anomalies"
      title="Unusual activity · observed vs expected volume"
      basis={["measured", "estimate"]}
      chart={chart}
      height={340}
      note={(() => {
        const d = chart.data;
        if (!d || d.status !== "ready") return null;
        const m = d.model;
        return (
          <>
            Observed = headlines per hour (measured). Expected = rolling {m.trailingHours}-hour median × typical hour-of-day
            {m.mode === "hour_weekday" ? " and weekday" : ""} pattern from {m.completeDays} complete days
            {m.mode === "flat" ? " (too little history for a daily pattern, so flat)" : ""}; the band is ±3 robust standard deviations (estimate).
            A spike is z ≥ {m.zThreshold} with {m.minObserved}+ headlines.
            {d.partialHourExcluded && " The hour still in progress is left out."}
          </>
        );
      })()}
      below={drill.panel}
    >
      {(d) => {
        const rows: Row[] = d.series.map((p, i) => ({ ...p, i, band: p.lower === null || p.upper === null ? null : [p.lower, p.upper] }));
        const spanH = d.series.length;
        const step = Math.max(1, Math.round(spanH / 7));
        const openHour = (p: AnomalyPoint) => {
          const from = new Date(p.t).getTime();
          drill.open({ from: p.t, to: new Date(from + HOUR).toISOString() }, `${timeLabel(p.t)} (1 hour)`);
        };
        return (
          <>
            <div role="img" aria-label={`Observed and expected headlines per hour; ${d.totals.spikeHours} spike hours in ${d.episodes.length} episodes`} className="h-[300px] w-full">
              <ResponsiveContainer width="100%" height="100%">
                <ComposedChart
                  data={rows}
                  margin={{ top: 18, right: 8, bottom: 0, left: 0 }}
                  onClick={(s) => {
                    const i = Number(s?.activeTooltipIndex);
                    if (Number.isInteger(i) && rows[i]) openHour(rows[i]);
                  }}
                  style={{ cursor: "pointer" }}
                >
                  <CartesianGrid stroke={GRID} vertical={false} />
                  <XAxis
                    dataKey="t"
                    tickFormatter={(t: string) => axisTime(t, spanH)}
                    interval={step - 1}
                    tick={TICK}
                    axisLine={{ stroke: "var(--line-strong)" }}
                    tickLine={false}
                    minTickGap={28}
                  />
                  <YAxis tick={TICK} axisLine={false} tickLine={false} width={34} allowDecimals={false} />
                  <Tooltip content={<Tip />} cursor={{ stroke: "var(--line-strong)" }} isAnimationActive={false} />
                  <Area dataKey="band" stroke="none" fill={NEUTRAL} fillOpacity={0.22} isAnimationActive={false} activeDot={false} legendType="none" />
                  <Line dataKey="expected" stroke="var(--fg-3)" strokeWidth={1.5} strokeDasharray="5 4" dot={false} activeDot={false} isAnimationActive={false} connectNulls={false} />
                  <Line dataKey="observed" stroke={INK} strokeWidth={1.6} dot={(p: DotItemDotProps) => <Marker key={p.index} {...p} />} activeDot={{ r: 3.5, fill: INK, stroke: "var(--bg)" }} isAnimationActive={false} />
                </ComposedChart>
              </ResponsiveContainer>
            </div>
            <div className="mt-2">
              <Legend
                items={[
                  { label: "Observed", color: "#e8e5de" },
                  { label: "Expected", color: "#8f8c87", dashed: true },
                  { label: "±3σ band", color: NEUTRAL },
                  { label: "Spike", color: SIGNAL },
                  { label: "Burst alert fired", color: "#e0a030", hint: "The existing 15-minute burst detector fired for the project" },
                ]}
              />
            </div>
            <EpisodeTable
              episodes={d.episodes}
              onPick={(e) => drill.open({ from: e.start, to: e.end }, `${bucketLabel(e.start, 1)} to ${bucketLabel(e.end, 1)} UTC`)}
              bucket={d.meta.bucketHours}
            />
          </>
        );
      }}
    </Panel>
  );
}

function EpisodeTable({ episodes, onPick }: { episodes: Episode[]; onPick: (e: Episode) => void; bucket: number }) {
  if (!episodes.length)
    return <p className="mt-4 border-y border-line py-4 text-center text-[13px] text-fg-3">No hour in this range stood out from its expected volume.</p>;
  return (
    <div className="mt-4 overflow-x-auto">
      <table className="w-full min-w-[560px] text-left text-[12.5px]">
        <caption className="sr-only">Largest spike episodes, strongest first</caption>
        <thead>
          <tr className={`${mono} border-b border-line`}>
            <th className="py-2 pr-3 font-normal">Episode (UTC)</th>
            <th className="px-3 py-2 text-right font-normal">Observed</th>
            <th className="px-3 py-2 text-right font-normal">Expected</th>
            <th className="px-3 py-2 text-right font-normal">Deviation</th>
            <th className="px-3 py-2 text-right font-normal">Peak z</th>
            <th className="py-2 pl-3 font-normal">Strength</th>
          </tr>
        </thead>
        <tbody>
          {episodes.map((e) => (
            <tr key={e.start} className="cursor-pointer border-b border-line transition-colors hover:bg-surface-2" onClick={() => onPick(e)}>
              <td className="py-2 pr-3">
                <button type="button" className="text-left text-fg-2 hover:text-fg" onClick={() => onPick(e)}>
                  {timeLabel(e.start)} · {e.hours}h
                </button>
              </td>
              <td className="px-3 py-2 text-right font-mono tabular-nums text-fg">{e.observed}</td>
              <td className="px-3 py-2 text-right font-mono tabular-nums text-fg-3">{e.expected.toFixed(0)}</td>
              <td className="px-3 py-2 text-right font-mono tabular-nums text-fg-2">×{(e.observed / Math.max(e.expected, 1)).toFixed(1)}</td>
              <td className="px-3 py-2 text-right font-mono tabular-nums text-fg-2">{e.peakZ.toFixed(1)}</td>
              <td className="py-2 pl-3 text-fg-2">{STRENGTH[e.strength]}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
