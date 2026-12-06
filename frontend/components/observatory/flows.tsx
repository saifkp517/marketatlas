"use client";

import { useMemo, useRef, useState } from "react";
import { Area, AreaChart, CartesianGrid, ReferenceArea, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { GRID, Legend, NEUTRAL, NEUTRAL_SOFT, Seg, TICK, TIP } from "@/components/analytics/kit";
import { axisTime, pct } from "@/lib/analytics";
import { rootAt, utcLabel, type Frame, type Model } from "@/lib/observatory";
import { EmptyNote, EvidencePanel, Frame as Panel, GapDefs, short, storyColor, type EvidenceAsk } from "./parts";

// Lifecycle streamgraph and attention displacement: the same bucketed headline counts, as a
// centred stream (thickness = headlines) and as shares of all the project's headlines.

const TOP = 9;

type Row = { x: number; b: number; other: number; single: number; total: number; [k: string]: number };

export type StreamData = { rows: Row[]; top: number[]; gaps: { x1: number; x2: number; c: number }[] };

/** Rows up to the frame's bucket. Top stories (by headlines in the range so far) get a stream each. */
export function streamData(m: Model, f: Frame): StreamData {
  const fb = m.d.frame.firstBucket;
  const bk = fb + f.k;
  const t = f.t;
  const inRange = (i: number) => {
    let s = 0;
    for (let b = fb; b <= bk; b++) s += m.buckets[i][b];
    return s;
  };
  // single = arrival stories whose story has one headline as of t; they are not stories yet
  const single = new Set<number>();
  m.d.stories.forEach((_, i) => {
    const st = f.byIdx.get(rootAt(m, i, t));
    if (st && st.n === 1) single.add(i);
  });
  const top = m.d.stories
    .map((_, i) => ({ i, n: single.has(i) ? 0 : inRange(i) }))
    .filter((x) => x.n > 0)
    .sort((a, b) => b.n - a.n || a.i - b.i)
    .slice(0, TOP)
    .map((x) => x.i);
  const rows: Row[] = [];
  const gaps: StreamData["gaps"] = [];
  for (let b = fb; b <= bk; b++) {
    const total = m.d.totals[b] ?? 0;
    const row: Row = { x: m.origin + (b + 1) * m.B, b, other: 0, single: 0, total };
    let used = 0;
    top.forEach((i, j) => {
      row[`s${j}`] = m.buckets[i][b];
      used += m.buckets[i][b];
    });
    for (const i of single) row.single += m.buckets[i][b];
    row.other = Math.max(0, total - used - row.single);
    rows.push(row);
    const start = m.origin + b * m.B;
    const c = m.coverage(start, Math.min(start + m.B, m.asOf));
    if (c !== null && c < 0.999) gaps.push({ x1: start, x2: Math.min(start + m.B, m.asOf), c });
  }
  return { rows, top, gaps };
}

function useAsk() {
  return useState<EvidenceAsk | null>(null);
}

function rowAsk(m: Model, r: Row, story: number | null, label: string): EvidenceAsk {
  const from = new Date(r.x - m.B).toISOString();
  const to = new Date(Math.min(r.x, m.asOf)).toISOString();
  return { story: story === null ? undefined : m.d.stories[story].id, from, to, title: label };
}

export function StreamPanel({ m, f, s, focus, setFocus, orgId, projectId }: { m: Model; f: Frame; s: StreamData; focus: number | null; setFocus: (i: number | null) => void; orgId: string; projectId: string }) {
  const [ask, setAsk] = useAsk();
  const hover = useRef<number | null>(null);
  const spanH = (m.asOf - m.windowStart) / 3_600_000;
  const legend = s.top.map((i, j) => ({ i, j, st: m.d.stories[i] }));
  return (
    <Panel
      id="lifecycle"
      title="Lifecycle · how stories emerge, swell and disappear"
      basis={["measured"]}
      note={
        <>
          Stream thickness = headlines per {m.d.frame.bucketHours}h, centred (a streamgraph: thickness is the value, vertical position carries no
          meaning). The {TOP} stories with most headlines in the range so far get a stream each, in their own colour for life; “other stories” and
          single-headline clusters are grey. Headline volume is how much was written, not how many things happened. Hatched spans had GDELT files
          missing: low volume there is missing data. Click a stream for its headlines.
        </>
      }
    >
      {!s.rows.length ? (
        <EmptyNote>No headlines in the range before this moment.</EmptyNote>
      ) : (
        <>
          <div className="h-[300px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={s.rows} stackOffset="silhouette" margin={{ top: 8, right: 42, bottom: 0, left: 0 }} onMouseMove={(st) => (hover.current = Number(st?.activeTooltipIndex ?? -1))}>
                <GapDefs />
                <CartesianGrid stroke={GRID} vertical={false} horizontal={false} />
                <XAxis
                  dataKey="x"
                  type="number"
                  domain={[m.windowStart, m.asOf]}
                  tickFormatter={(t: number) => axisTime(new Date(t).toISOString(), spanH)}
                  tick={TICK}
                  axisLine={{ stroke: "var(--line-strong)" }}
                  tickLine={false}
                  minTickGap={40}
                  allowDataOverflow
                />
                <YAxis hide />
                {s.gaps.map((g, i) => (
                  <ReferenceArea key={i} x1={g.x1} x2={g.x2} fill="url(#gap-hatch)" fillOpacity={1} stroke="none" ifOverflow="hidden" />
                ))}
                <Tooltip
                  isAnimationActive={false}
                  cursor={{ stroke: "var(--line-strong)" }}
                  content={({ active, payload }) => {
                    const r = payload?.[0]?.payload as Row | undefined;
                    if (!active || !r) return null;
                    return (
                      <div className={TIP}>
                        <p className="mb-1 text-fg">
                          {utcLabel(r.x - m.B)} – {utcLabel(r.x)} UTC
                        </p>
                        {legend.map(({ i, j, st }) => (
                          <p key={i} className="flex items-center justify-between gap-4 font-mono tabular-nums">
                            <span className="flex items-center gap-2">
                              <i className="inline-block h-2 w-2" style={{ background: storyColor(st.color) }} />
                              {short(st.title, 40)}
                            </span>
                            {r[`s${j}`]}
                          </p>
                        ))}
                        <p className="flex justify-between gap-4 font-mono tabular-nums text-fg-4">
                          <span>Other stories</span>
                          {r.other}
                        </p>
                        <p className="flex justify-between gap-4 font-mono tabular-nums text-fg-4">
                          <span>Single-headline clusters</span>
                          {r.single}
                        </p>
                        <p className="mt-1 text-fg-4">Click a stream for its headlines</p>
                      </div>
                    );
                  }}
                />
                <Area dataKey="single" stackId="a" type="monotone" stroke="var(--surface-2)" strokeWidth={1} fill={NEUTRAL_SOFT} isAnimationActive={false} />
                <Area dataKey="other" stackId="a" type="monotone" stroke="var(--surface-2)" strokeWidth={1} fill={NEUTRAL} fillOpacity={0.55} isAnimationActive={false} />
                {legend.map(({ i, j, st }) => (
                  <Area
                    key={st.id}
                    dataKey={`s${j}`}
                    stackId="a"
                    type="monotone"
                    stroke="var(--surface-2)"
                    strokeWidth={1}
                    fill={storyColor(st.color)}
                    fillOpacity={focus === null || focus === i ? 0.92 : 0.18}
                    isAnimationActive={false}
                    style={{ cursor: "pointer" }}
                    onClick={() => {
                      const r = s.rows[hover.current ?? -1] ?? s.rows[s.rows.length - 1];
                      setAsk(rowAsk(m, r, i, short(st.title, 60)));
                    }}
                  />
                ))}
                <ReferenceLine x={f.t} stroke="var(--fg)" strokeWidth={1} ifOverflow="extendDomain" />
              </AreaChart>
            </ResponsiveContainer>
          </div>
          <StoryLegend m={m} items={legend.map((l) => l.i)} focus={focus} setFocus={setFocus} counts={f} />
          <EvidencePanel orgId={orgId} projectId={projectId} ask={ask} onClose={() => setAsk(null)} />
        </>
      )}
    </Panel>
  );
}

/** Legend that doubles as focus control: clicking a story dims the others in every chart. */
export function StoryLegend({ m, items, focus, setFocus, counts }: { m: Model; items: number[]; focus: number | null; setFocus: (i: number | null) => void; counts: Frame }) {
  return (
    <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1.5 text-[12px]">
      {items.map((i) => {
        const st = m.d.stories[i];
        const state = counts.byIdx.get(rootAt(m, i, counts.t));
        const on = focus === null || focus === i;
        return (
          <li key={st.id}>
            <button
              type="button"
              onClick={() => setFocus(focus === i ? null : i)}
              aria-pressed={focus === i}
              title={`${st.title}${state ? ` · ${state.n} headlines` : ""} — click to focus this story in every chart`}
              className={`flex max-w-[280px] items-center gap-2 transition-opacity ${on ? "text-fg-2" : "text-fg-4 opacity-60"}`}
            >
              <i aria-hidden className="h-2.5 w-2.5 shrink-0 rounded-[2px]" style={{ background: storyColor(st.color) }} />
              <span className="truncate">{st.title}</span>
            </button>
          </li>
        );
      })}
      <li className="flex items-center gap-2 text-fg-4">
        <i aria-hidden className="h-2.5 w-2.5 rounded-[2px]" style={{ background: NEUTRAL, opacity: 0.55 }} />
        Other stories
      </li>
      <li className="flex items-center gap-2 text-fg-4">
        <i aria-hidden className="h-2.5 w-2.5 rounded-[2px]" style={{ background: NEUTRAL_SOFT }} />
        Single-headline clusters
      </li>
      {focus !== null && (
        <li>
          <button type="button" onClick={() => setFocus(null)} className="text-fg-3 underline-offset-2 hover:text-fg hover:underline">
            Clear focus
          </button>
        </li>
      )}
    </ul>
  );
}

export function DisplacementPanel({ m, f, s, focus, orgId, projectId }: { m: Model; f: Frame; s: StreamData; focus: number | null; orgId: string; projectId: string }) {
  const [ask, setAsk] = useAsk();
  const hover = useRef<number | null>(null);
  const [mode, setMode] = useState<"share" | "count">("share");
  const spanH = (m.asOf - m.windowStart) / 3_600_000;
  const legend = s.top.map((i, j) => ({ i, j, st: m.d.stories[i] }));
  // the top story's share of the latest frame: how concentrated attention is now
  const last = s.rows[s.rows.length - 1];
  const lead = useMemo(() => {
    if (!last || !last.total) return null;
    let best = 0;
    let bj = -1;
    legend.forEach(({ j }) => {
      if (last[`s${j}`] > best) {
        best = last[`s${j}`];
        bj = j;
      }
    });
    return { st: bj < 0 ? null : legend[bj].st, share: best / last.total, total: last.total };
  }, [last, legend]);
  return (
    <Panel
      id="attention"
      title="Attention displacement · share of all coverage"
      basis={["measured"]}
      controls={
        <Seg
          label="Scale"
          value={mode}
          onChange={setMode}
          options={[
            { id: "share", label: "Share" },
            { id: "count", label: "Headlines" },
          ]}
        />
      }
      note={
        <>
          Each story’s share of every headline the project kept in that {m.d.frame.bucketHours}h period; a story gaining share takes it from the
          others. Same colours and selection as the lifecycle. Shares in hatched (ingest-gap) periods rest on partial data.
        </>
      }
    >
      {!s.rows.length ? (
        <EmptyNote>No headlines yet.</EmptyNote>
      ) : (
        <>
          {lead && (
            <p className="mb-2 text-[12.5px] text-fg-3">
              {lead.st ? (
                <>
                  Latest {m.d.frame.bucketHours}h: <span className="text-fg">{pct(lead.share)}</span> of {lead.total} headlines went to “{short(lead.st.title, 56)}”,
                  the largest coloured story.
                </>
              ) : (
                <>
                  Latest {m.d.frame.bucketHours}h: none of the {lead.total} headlines went to a coloured story; all were other stories or
                  single-headline clusters.
                </>
              )}
            </p>
          )}
          <div className="h-[240px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart
                data={s.rows}
                stackOffset={mode === "share" ? "expand" : "none"}
                margin={{ top: 4, right: 42, bottom: 0, left: 0 }}
                onMouseMove={(st) => (hover.current = Number(st?.activeTooltipIndex ?? -1))}
              >
                <GapDefs id="gap-hatch-2" />
                <CartesianGrid stroke={GRID} vertical={false} />
                <XAxis
                  dataKey="x"
                  type="number"
                  domain={[m.windowStart, m.asOf]}
                  tickFormatter={(t: number) => axisTime(new Date(t).toISOString(), spanH)}
                  tick={TICK}
                  axisLine={{ stroke: "var(--line-strong)" }}
                  tickLine={false}
                  minTickGap={40}
                  allowDataOverflow
                />
                {mode === "share" ? (
                  <YAxis tick={TICK} axisLine={false} tickLine={false} width={38} domain={[0, 1]} ticks={[0, 0.25, 0.5, 0.75, 1]} allowDataOverflow tickFormatter={(v: number) => `${Math.round(v * 100)}%`} />
                ) : (
                  <YAxis tick={TICK} axisLine={false} tickLine={false} width={38} allowDecimals={false} />
                )}
                {s.gaps.map((g, i) => (
                  <ReferenceArea key={i} x1={g.x1} x2={g.x2} fill="url(#gap-hatch-2)" fillOpacity={1} stroke="none" ifOverflow="hidden" />
                ))}
                <Tooltip
                  isAnimationActive={false}
                  cursor={{ stroke: "var(--line-strong)" }}
                  content={({ active, payload }) => {
                    const r = payload?.[0]?.payload as Row | undefined;
                    if (!active || !r) return null;
                    const sh = (n: number) => (r.total ? pct(n / r.total, 1) : "–");
                    return (
                      <div className={TIP}>
                        <p className="mb-1 text-fg">
                          {utcLabel(r.x - m.B)} – {utcLabel(r.x)} UTC · {r.total} headlines
                        </p>
                        {legend.map(({ j, st }) => (
                          <p key={st.id} className="flex items-center justify-between gap-4 font-mono tabular-nums">
                            <span className="flex items-center gap-2">
                              <i className="inline-block h-2 w-2" style={{ background: storyColor(st.color) }} />
                              {short(st.title, 40)}
                            </span>
                            {sh(r[`s${j}`])}
                          </p>
                        ))}
                        <p className="flex justify-between gap-4 font-mono tabular-nums text-fg-4">
                          <span>Other stories</span>
                          {sh(r.other)}
                        </p>
                        <p className="flex justify-between gap-4 font-mono tabular-nums text-fg-4">
                          <span>Single-headline clusters</span>
                          {sh(r.single)}
                        </p>
                      </div>
                    );
                  }}
                />
                <Area dataKey="single" stackId="a" type="linear" stroke="var(--surface-2)" strokeWidth={1} fill={NEUTRAL_SOFT} isAnimationActive={false} />
                <Area dataKey="other" stackId="a" type="linear" stroke="var(--surface-2)" strokeWidth={1} fill={NEUTRAL} fillOpacity={0.55} isAnimationActive={false} />
                {legend.map(({ i, j, st }) => (
                  <Area
                    key={st.id}
                    dataKey={`s${j}`}
                    stackId="a"
                    type="linear"
                    stroke="var(--surface-2)"
                    strokeWidth={1}
                    fill={storyColor(st.color)}
                    fillOpacity={focus === null || focus === i ? 0.92 : 0.18}
                    isAnimationActive={false}
                    style={{ cursor: "pointer" }}
                    onClick={() => {
                      const r = s.rows[hover.current ?? -1] ?? s.rows[s.rows.length - 1];
                      setAsk(rowAsk(m, r, i, short(st.title, 60)));
                    }}
                  />
                ))}
                <ReferenceLine x={f.t} stroke="var(--fg)" strokeWidth={1} ifOverflow="extendDomain" />
              </AreaChart>
            </ResponsiveContainer>
          </div>
          <Legend items={[{ label: "Hatched: ingest gap (missing GDELT files)", color: "var(--danger)", dashed: true }]} />
          <EvidencePanel orgId={orgId} projectId={projectId} ask={ask} onClose={() => setAsk(null)} />
        </>
      )}
    </Panel>
  );
}
