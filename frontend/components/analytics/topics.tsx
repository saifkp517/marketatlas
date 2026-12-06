"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { axisTime, bucketLabel, num, useChart, type Topics, type TopicTag } from "@/lib/analytics";
import { mono } from "@/lib/ui";
import { CAT, GRID, NEUTRAL_SOFT, Panel, Seg, TICK, TIP, refreshMs, useAx, useDrill } from "./kit";

const TAG: Record<TopicTag, { label: string; cls: string; glyph: string }> = {
  emerging: { label: "Emerging", cls: "border-line bg-surface-3 text-fg", glyph: "▲" },
  accelerating: { label: "Accelerating", cls: "border-line bg-surface-3 text-fg", glyph: "▲" },
  steady: { label: "Steady", cls: "border-line text-fg-3", glyph: "–" },
  fading: { label: "Fading", cls: "border-line text-fg-4", glyph: "▼" },
  ended: { label: "Ended", cls: "border-line text-fg-4", glyph: "■" },
};

export function TagChip({ tag }: { tag: TopicTag }) {
  const t = TAG[tag];
  return (
    <span className={`inline-flex h-[22px] items-center gap-1.5 rounded-md border px-2 text-[12px] whitespace-nowrap ${t.cls}`}>
      <span aria-hidden className="text-[9px]">
        {t.glyph}
      </span>
      {t.label}
    </span>
  );
}

const short = (s: string, n = 78) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

export function TopicsPanel() {
  const ax = useAx();
  const [kind, setKind] = useState<"cluster" | "theme">("cluster");
  const chart = useChart<Topics>(ax.orgId, ax.projectId, "topics", ax.range, { kind }, refreshMs(ax));
  const drill = useDrill();
  const router = useRouter();
  return (
    <Panel
      id="topics"
      title="Topic lifecycle · what is rising and fading"
      basis={["measured", "inferred"]}
      chart={chart}
      height={330}
      controls={
        <Seg
          label="Topic type"
          value={kind}
          onChange={setKind}
          options={[
            { id: "cluster", label: "Story clusters" },
            { id: "theme", label: "GDELT themes" },
          ]}
        />
      }
      note={
        <>
          Headlines per period for the largest topics in the range (measured). Tags are rules over those counts (inferred):{" "}
          <em className="not-italic text-fg-3">emerging</em> = first headline ever in the last third of the range;{" "}
          <em className="not-italic text-fg-3">accelerating</em> = latest quarter ≥ 1.5× the one before;{" "}
          <em className="not-italic text-fg-3">fading</em> = peaked earlier, now under half the peak;{" "}
          <em className="not-italic text-fg-3">ended</em> = nothing in the latest quarter.
          {kind === "theme" && " Themes on over 40% of headlines are left out: they do not tell topics apart."}
        </>
      }
      below={drill.panel}
    >
      {(d) => {
        const span = d.meta.buckets * d.meta.bucketHours;
        const rows = d.timeline.map((t, i) => ({
          t,
          i,
          ...Object.fromEntries(d.topics.map((x, k) => [`s${k}`, x.counts[i]])),
          other: d.other[i],
        }));
        return (
          <>
            <div role="img" aria-label={`Headlines per period for ${d.topics.length} topics`} className="h-[270px] w-full">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart
                  data={rows}
                  margin={{ top: 8, right: 8, bottom: 0, left: 0 }}
                  onClick={(s) => {
                    const i = Number(s?.activeTooltipIndex);
                    if (!Number.isInteger(i) || !d.timeline[i]) return;
                    const from = d.timeline[i];
                    const to = new Date(new Date(from).getTime() + d.meta.bucketHours * 3_600_000).toISOString();
                    drill.open({ from, to }, `all headlines, ${bucketLabel(from, d.meta.bucketHours)} UTC`);
                  }}
                  style={{ cursor: "pointer" }}
                >
                  <CartesianGrid stroke={GRID} vertical={false} />
                  <XAxis dataKey="t" tickFormatter={(t: string) => axisTime(t, span)} tick={TICK} axisLine={{ stroke: "var(--line-strong)" }} tickLine={false} minTickGap={32} />
                  <YAxis tick={TICK} axisLine={false} tickLine={false} width={34} allowDecimals={false} />
                  <Tooltip
                    isAnimationActive={false}
                    cursor={{ stroke: "var(--line-strong)" }}
                    content={({ active, payload }) => {
                      const r = payload?.[0]?.payload as (typeof rows)[number] | undefined;
                      if (!active || !r) return null;
                      return (
                        <div className={TIP}>
                          <p className="mb-1 text-fg">{bucketLabel(r.t, d.meta.bucketHours)} UTC</p>
                          {d.topics.map((x, k) => (
                            <p key={x.id} className="flex items-center justify-between gap-4 font-mono tabular-nums">
                              <span className="flex items-center gap-2">
                                <i className="inline-block h-2 w-2" style={{ background: CAT[k] }} />
                                {short(x.name, 34)}
                              </span>
                              {x.counts[r.i]}
                            </p>
                          ))}
                          <p className="flex justify-between gap-4 font-mono tabular-nums text-fg-4">
                            <span>Everything else</span>
                            {d.other[r.i]}
                          </p>
                        </div>
                      );
                    }}
                  />
                  <Area dataKey="other" stackId="a" stroke="var(--surface-2)" strokeWidth={1.5} fill={NEUTRAL_SOFT} isAnimationActive={false} />
                  {d.topics.map((x, k) => (
                    <Area key={x.id} dataKey={`s${k}`} stackId="a" stroke="var(--surface-2)" strokeWidth={1.5} fill={CAT[k]} fillOpacity={0.92} isAnimationActive={false} />
                  ))}
                </AreaChart>
              </ResponsiveContainer>
            </div>
            <div className="tbl-wrap mt-4">
            <table className="tbl w-full table-fixed text-left text-[12.5px]">
              <caption className="sr-only">Largest topics in the range with their lifecycle tag</caption>
              <colgroup>
                <col className="w-8" />
                <col />
                <col className="w-[90px]" />
                <col className="w-[110px]" />
                <col className="w-[140px]" />
              </colgroup>
              <thead>
                <tr className={mono}>
                  <th className="py-2 font-normal" />
                  <th className="py-2 pr-3 font-normal">Topic</th>
                  <th className="px-3 py-2 text-right font-normal">Headlines</th>
                  <th className="px-3 py-2 text-right font-normal" title="Latest quarter of the range vs the quarter before">
                    Recent trend
                  </th>
                  <th className="py-2 pl-3 font-normal">Lifecycle</th>
                </tr>
              </thead>
              <tbody>
                {d.topics.map((x, k) => (
                  <tr
                    key={x.id}
                    className="cursor-pointer transition-colors hover:bg-surface-3"
                    onClick={() =>
                      d.kind === "cluster"
                        ? router.push(`${ax.base}/stories/${x.id}`)
                        : drill.open({ from: d.meta.from, to: d.meta.to, theme: x.id }, short(x.name, 60))
                    }
                  >
                    <td className="py-2">
                      <i className="block h-2.5 w-2.5 rounded-[2px]" style={{ background: CAT[k] }} />
                    </td>
                    <td className="py-2 pr-3">
                      <span className="block truncate text-fg-2" title={x.name}>
                        {x.name}
                      </span>
                    </td>
                    <td className="px-3 py-2 text-right font-mono tabular-nums text-fg">{num(x.total)}</td>
                    <td className="px-3 py-2 text-right font-mono tabular-nums text-fg-3">
                      {x.tag === "ended" ? "gone" : x.ratio === null ? "–" : `×${x.ratio.toFixed(1)}`}
                    </td>
                    <td className="py-2 pl-3">
                      <TagChip tag={x.tag} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            </div>
          </>
        );
      }}
    </Panel>
  );
}
