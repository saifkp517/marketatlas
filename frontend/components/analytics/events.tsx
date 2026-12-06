"use client";

import { useState } from "react";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { axisTime, bucketLabel, num, useChart, type Events, type Stack } from "@/lib/analytics";
import { CAT, GRID, Legend, NEUTRAL, Panel, Seg, TICK, TIP, refreshMs, useAx, useDrill } from "./kit";

type Mode = "status" | "type" | "cameo";

const STATUS_COLOR: Record<string, string> = {
  new: CAT[0],
  continuing: CAT[2],
  commentary: "#7c828c",
  unclassified: "#363b43",
};
const MAX_SERIES = 7;

/** Top categories keep their colour in rank order; the rest fold into "All other". */
function fold(stacks: Stack[], n: number): (Stack & { color: string })[] {
  const top: (Stack & { color: string })[] = stacks.slice(0, MAX_SERIES).map((s, i) => ({ ...s, color: CAT[i] }));
  const rest = stacks.slice(MAX_SERIES);
  if (rest.length)
    top.push({
      key: "_rest",
      label: "All other",
      color: NEUTRAL,
      counts: Array.from({ length: n }, (_, i) => rest.reduce((a, s) => a + s.counts[i], 0)),
    });
  return top;
}

export function EventsPanel() {
  const ax = useAx();
  const [mode, setMode] = useState<Mode>("status");
  const chart = useChart<Events>(ax.orgId, ax.projectId, "events", ax.range, {}, refreshMs(ax));
  const drill = useDrill();
  return (
    <Panel
      id="events"
      title="Event frequency · unique incidents over time"
      basis={["estimate", "measured"]}
      chart={chart}
      height={300}
      controls={
        <Seg
          label="Group events by"
          value={mode}
          onChange={setMode}
          options={[
            { id: "status", label: "Incident vs commentary" },
            { id: "type", label: "Classifier type" },
            { id: "cameo", label: "GDELT event type" },
          ]}
        />
      }
      note={
        <>
          Each unit is a story cluster, not a headline: forty outlets repeating one strike count once. Incident = at least one headline the
          classifier labeled incident (confidence 0.7+) (estimate). “New” clusters first appeared in the period; “continuing” are earlier
          incidents still reported; commentary has labels but none is an incident.
          {mode !== "status" && " Types count new incidents only; GDELT event type is the most common CAMEO root among a cluster’s linked events."}
        </>
      }
      below={drill.panel}
    >
      {(d) => {
        const series =
          mode === "status"
            ? d.byStatus.map((s) => ({ ...s, color: STATUS_COLOR[s.key] }))
            : fold(mode === "type" ? d.byType : d.byCameo, d.timeline.length);
        const rows = d.timeline.map((t, i) => ({ t, i, ...Object.fromEntries(series.map((s) => [s.key, s.counts[i]])) , copies: d.copies[i] }));
        const span = d.meta.buckets * d.meta.bucketHours;
        const open = (i: number, s: (typeof series)[number]) => {
          const from = d.timeline[i];
          const to = new Date(new Date(from).getTime() + d.meta.bucketHours * 3_600_000).toISOString();
          const when = `${bucketLabel(from, d.meta.bucketHours)} UTC`;
          if (mode === "status") {
            const label = s.key === "commentary" ? "commentary" : s.key === "unclassified" ? "unlabeled" : "incident";
            drill.open({ from, to, label }, `${s.label} · ${when}`);
          } else if (mode === "type" && s.key !== "_rest") drill.open({ from, to, reason: s.key, label: "incident" }, `${s.label} incidents · ${when}`);
          else if (mode === "cameo" && s.key !== "_rest" && s.key !== "none") drill.open({ from, to, cameo: s.key }, `${s.label} events · ${when}`);
          else drill.open({ from, to, label: "incident" }, `incident headlines · ${when}`);
        };
        const t = d.totals;
        return (
          <>
            <div role="img" aria-label="Unique incidents per period, stacked" className="h-[250px] w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={rows} margin={{ top: 8, right: 8, bottom: 0, left: 0 }} barCategoryGap="14%">
                  <CartesianGrid stroke={GRID} vertical={false} />
                  <XAxis dataKey="t" tickFormatter={(x: string) => axisTime(x, span)} tick={TICK} axisLine={{ stroke: "var(--line-strong)" }} tickLine={false} minTickGap={28} />
                  <YAxis tick={TICK} axisLine={false} tickLine={false} width={30} allowDecimals={false} />
                  <Tooltip
                    isAnimationActive={false}
                    cursor={{ fill: "rgba(255,255,255,0.04)" }}
                    content={({ active, payload }) => {
                      const r = payload?.[0]?.payload as (typeof rows)[number] | undefined;
                      if (!active || !r) return null;
                      return (
                        <div className={TIP}>
                          <p className="mb-1 text-fg">{bucketLabel(r.t, d.meta.bucketHours)} UTC</p>
                          {[...series].reverse().map((s) => (
                            <p key={s.key} className="flex items-center justify-between gap-4 font-mono tabular-nums">
                              <span className="flex items-center gap-2">
                                <i className="inline-block h-2 w-2" style={{ background: s.color }} />
                                {s.label}
                              </span>
                              {s.counts[r.i]}
                            </p>
                          ))}
                          <p className="mt-1 text-fg-4">{r.copies} near-copy headlines this period</p>
                        </div>
                      );
                    }}
                  />
                  {series.map((s) => (
                    <Bar
                      key={s.key}
                      dataKey={s.key}
                      name={s.label}
                      stackId="e"
                      fill={s.color}
                      stroke="var(--surface-2)"
                      strokeWidth={1.5}
                      isAnimationActive={false}
                      cursor="pointer"
                      onClick={(p) => open((p as unknown as { i: number }).i, s)}
                    />
                  ))}
                </BarChart>
              </ResponsiveContainer>
            </div>
            <div className="mt-2">
              <Legend items={series.map((s) => ({ label: s.label, color: s.color }))} />
            </div>
            <p className="mt-3 text-[12.5px] text-fg-3">
              In range: <b className="font-mono font-normal text-fg">{num(t.newIncidents)}</b> new incidents,{" "}
              <b className="font-mono font-normal text-fg">{num(t.continuing)}</b> continuing, <b className="font-mono font-normal text-fg">{num(t.commentary)}</b> commentary
              clusters; {num(t.copies)} of {num(t.headlines)} headlines are near-copies of earlier ones.
            </p>
          </>
        );
      }}
    </Panel>
  );
}
