"use client";

import { useMemo, useState, type ReactNode } from "react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Line,
  LineChart,
  ReferenceArea,
  ReferenceLine,
  ResponsiveContainer,
  Scatter,
  ScatterChart,
  Tooltip,
  XAxis,
  YAxis,
  ZAxis,
} from "recharts";
import { GRID, Legend, NEUTRAL, Seg, TICK, TIP } from "@/components/analytics/kit";
import { axisTime } from "@/lib/analytics";
import { HOUR, hoursLabel, isActive, kaplanMeier, PHASE_LABEL, utcLabel, type Frame, type Model, type StoryState } from "@/lib/observatory";
import { useShared } from "@/lib/observatory";
import { EmptyNote, EvidencePanel, Frame as Panel, GapDefs, PhaseChip, short, storyColor, type EvidenceAsk } from "./parts";

const color = (m: Model, i: number) => storyColor(m.d.stories[i].color);

// ---------- momentum ----------

type Bubble = { i: number; x: number; y: number; z: number; st: StoryState };

export function MomentumPanel({ m, f, focus, orgId, projectId }: { m: Model; f: Frame; focus: number | null; orgId: string; projectId: string }) {
  const [ask, setAsk] = useState<EvidenceAsk | null>(null);
  const pts: Bubble[] = f.states
    .filter((s) => isActive(s.phase) && s.n >= 2 && s.v24 >= 1)
    .map((s) => ({ i: s.i, x: s.v24, y: s.growth, z: s.publishers, st: s }));
  const sorted = pts.map((p) => p.x).sort((a, b) => a - b);
  const midX = sorted.length ? sorted[Math.floor(sorted.length / 2)] : 1;
  const maxY = Math.max(1, ...pts.map((p) => Math.abs(p.y)));
  // whole-number growth ticks, symmetric around zero
  const yEdge = Math.ceil(maxY);
  const yStep = yEdge <= 4 ? 1 : 2;
  const yTicks = Array.from({ length: Math.floor(yEdge / yStep) * 2 + 1 }, (_, i) => (i - Math.floor(yEdge / yStep)) * yStep);
  const maxX = Math.max(4, ...pts.map((p) => p.x));
  // log axis: 1-2-5 ticks inside the domain (auto ticks repeat after rounding)
  const xTicks = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000].filter((v) => v <= maxX * 1.3);
  return (
    <Panel
      id="momentum"
      title="Momentum · volume against growth"
      basis={["measured", "inferred"]}
      note={
        <>
          Active stories with 2+ headlines. Across: headlines in the last 24h (log scale). Up: growth, log₂ of the last 12h over the 12h before
          (+1 each, so one headline is not a surge). Size: publishers so far. The split lines are the median volume and zero growth; the corner
          names are a reading of position (inferred), not a forecast. Click a bubble for its last 24h of headlines.
        </>
      }
    >
      {!pts.length ? (
        <EmptyNote>No story had a headline in the 24h before this moment.</EmptyNote>
      ) : (
        <>
          <div className="relative h-[300px] w-full">
            <span className="pointer-events-none absolute top-2 left-12 z-10 text-[11px] text-fg-4">Emerging ↑ small, rising</span>
            <span className="pointer-events-none absolute top-2 right-3 z-10 text-[11px] text-fg-4">Dominant ↑ large, rising</span>
            <span className="pointer-events-none absolute bottom-9 left-12 z-10 text-[11px] text-fg-4">Fading ↓ small, falling</span>
            <span className="pointer-events-none absolute right-3 bottom-9 z-10 text-[11px] text-fg-4">Cooling ↓ large, falling</span>
            <ResponsiveContainer width="100%" height="100%">
              <ScatterChart margin={{ top: 10, right: 16, bottom: 6, left: 0 }}>
                <CartesianGrid stroke={GRID} />
                <XAxis
                  dataKey="x"
                  type="number"
                  scale="log"
                  domain={[1, maxX * 1.3]}
                  ticks={xTicks}
                  tick={TICK}
                  axisLine={{ stroke: "var(--line-strong)" }}
                  tickLine={false}
                  allowDataOverflow
                  name="Headlines, last 24h"
                  label={{ value: "headlines, last 24h", position: "insideBottomRight", offset: -2, fill: "var(--fg-4)", fontSize: 10.5 }}
                />
                <YAxis dataKey="y" type="number" domain={[-yEdge - 0.4, yEdge + 0.4]} ticks={yTicks} tick={TICK} axisLine={false} tickLine={false} width={38} tickFormatter={(v: number) => (v > 0 ? `+${v}` : `${v}`)} />
                <ZAxis dataKey="z" type="number" range={[30, 520]} />
                <ReferenceLine y={0} stroke="var(--line-strong)" />
                <ReferenceLine x={midX} stroke="var(--line-strong)" strokeDasharray="3 3" />
                <Tooltip
                  isAnimationActive={false}
                  cursor={false}
                  content={({ active, payload }) => {
                    const p = payload?.[0]?.payload as Bubble | undefined;
                    if (!active || !p) return null;
                    const st = m.d.stories[p.i];
                    return (
                      <div className={`${TIP} max-w-[320px]`}>
                        <p className="mb-1 text-fg">{short(st.title, 90)}</p>
                        <p className="font-mono tabular-nums">
                          {p.x} in 24h · {p.st.recent12} last 12h vs {p.st.prior12} before
                        </p>
                        <p className="font-mono tabular-nums">
                          {p.st.n} headlines · {p.z} publishers · {PHASE_LABEL[p.st.phase].toLowerCase()}
                        </p>
                        <p className="mt-1 text-fg-4">Click for the headlines</p>
                      </div>
                    );
                  }}
                />
                <Scatter
                  data={pts}
                  isAnimationActive={false}
                  style={{ cursor: "pointer" }}
                  onClick={(p) => {
                    const b = (p as unknown as { payload: Bubble }).payload;
                    setAsk({
                      story: m.d.stories[b.i].id,
                      from: new Date(f.t - 24 * HOUR).toISOString(),
                      to: new Date(f.t).toISOString(),
                      title: short(m.d.stories[b.i].title, 60),
                    });
                  }}
                >
                  {pts.map((p) => (
                    <Cell key={p.i} fill={color(m, p.i)} fillOpacity={focus === null || focus === p.i ? 0.78 : 0.12} stroke="var(--surface-2)" strokeWidth={1.5} />
                  ))}
                </Scatter>
              </ScatterChart>
            </ResponsiveContainer>
          </div>
          <EvidencePanel orgId={orgId} projectId={projectId} ask={ask} onClose={() => setAsk(null)} />
        </>
      )}
    </Panel>
  );
}

// ---------- lifespans ----------

const MIN_N = [
  { id: "3", label: "3+" },
  { id: "5", label: "5+" },
  { id: "10", label: "10+" },
] as const;
const MAX_ROWS = 48;

type Life = { i: number; label: string; span: [number, number]; st: StoryState; end: number };

const LIFE_VIEWS = [
  { id: "bars", label: "Lifespans" },
  { id: "survival", label: "Survival" },
] as const;

/** Lifespans and survival in one panel: the bars per story, or the Kaplan–Meier curve over them. */
export function LifespanPanel({ m, f, focus, onOpen }: { m: Model; f: Frame; focus: number | null; onOpen: (i: number) => void }) {
  const [view, setView] = useState<"bars" | "survival">("bars");
  const toggle = <Seg label="View" value={view} onChange={setView} options={[...LIFE_VIEWS]} />;
  return view === "bars" ? <LifespanBars m={m} f={f} focus={focus} onOpen={onOpen} toggle={toggle} /> : <SurvivalCurve m={m} f={f} toggle={toggle} />;
}

function LifespanBars({ m, f, focus, onOpen, toggle }: { m: Model; f: Frame; focus: number | null; onOpen: (i: number) => void; toggle: ReactNode }) {
  const [minN, setMinN] = useState<"3" | "5" | "10">("5");
  const spanH = (m.asOf - m.windowStart) / HOUR;
  const all = f.states.filter((s) => s.n >= Number(minN) && (s.lastAt >= m.windowStart || isActive(s.phase)));
  const picked = [...all].sort((a, b) => b.n - a.n || a.i - b.i).slice(0, MAX_ROWS);
  const rows: Life[] = picked
    .sort((a, b) => a.firstAt - b.firstAt || a.i - b.i)
    .map((s) => {
      const end = isActive(s.phase) ? f.t : Math.max(s.lastAt, s.firstAt + 15 * 60_000);
      return { i: s.i, label: short(m.d.stories[s.i].title, 42), span: [s.firstAt, end], st: s, end };
    });
  const gaps = useMemo(() => {
    const out: { x1: number; x2: number }[] = [];
    for (let t = m.windowStart; t < f.t; t += m.B) {
      const c = m.coverage(t, Math.min(t + m.B, m.asOf));
      if (c !== null && c < 0.999) out.push({ x1: t, x2: Math.min(t + m.B, m.asOf) });
    }
    return out;
  }, [m, f.t]);
  return (
    <Panel
      id="lifespans"
      title="Lifespans · first seen, peak, last seen"
      basis={["measured", "inferred"]}
      controls={
        <>
          {toggle}
          <Seg label="Minimum headlines" value={minN} onChange={setMinN} options={MIN_N} />
        </>
      }
      note={
        <>
          One bar per story from its first to its last headline before this moment, ordered by first headline; the white tick is the start of its
          busiest 12h. Active stories (a headline in the last {m.d.config.inactiveHours}h) continue as a dashed line to “now”; inactive ones stay
          on the chart, dimmed; a red dashed bar went quiet during an ingest gap (unobserved, not known to have ended). Stories stop taking new
          headlines {m.d.config.attachCapHours}h after their first one (the clustering’s attach cap), so no bar is much longer than that by
          construction. Showing the {rows.length} largest of {all.length}.{useShared() ? "" : " Click a bar to open the story."}
        </>
      }
    >
      {!rows.length ? (
        <EmptyNote>No story with {minN}+ headlines yet.</EmptyNote>
      ) : (
        <div style={{ height: rows.length * 19 + 40 }} className="w-full">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={rows} layout="vertical" margin={{ top: 4, right: 42, bottom: 0, left: 0 }} barCategoryGap={4}>
              <GapDefs id="gap-hatch-3" />
              <CartesianGrid stroke={GRID} horizontal={false} />
              <XAxis
                type="number"
                domain={[m.windowStart, m.asOf]}
                tickFormatter={(t: number) => axisTime(new Date(t).toISOString(), spanH)}
                tick={TICK}
                axisLine={{ stroke: "var(--line-strong)" }}
                tickLine={false}
                minTickGap={40}
                allowDataOverflow
                orientation="top"
              />
              <YAxis
                type="category"
                dataKey="label"
                width={250}
                axisLine={false}
                tickLine={false}
                interval={0}
                tick={(p: { x?: number | string; y?: number | string; payload?: { value?: unknown } }) => (
                  <text x={Number(p.x) - 6} y={Number(p.y)} dy={3.5} textAnchor="end" fontSize={11} fill="var(--fg-3)" fontFamily="var(--font-sans)">
                    {String(p.payload?.value ?? "")}
                  </text>
                )}
              />
              {gaps.map((g, k) => (
                <ReferenceArea key={k} x1={g.x1} x2={g.x2} fill="url(#gap-hatch-3)" fillOpacity={1} stroke="none" ifOverflow="hidden" />
              ))}
              <ReferenceLine x={f.t} stroke="var(--fg)" />
              <Tooltip
                isAnimationActive={false}
                cursor={{ fill: "rgba(255,255,255,0.03)" }}
                content={({ active, payload }) => {
                  const r = payload?.[0]?.payload as Life | undefined;
                  if (!active || !r) return null;
                  const s = r.st;
                  return (
                    <div className={`${TIP} max-w-[340px]`}>
                      <p className="mb-1 text-fg">{short(m.d.stories[r.i].title, 100)}</p>
                      <p className="font-mono tabular-nums">first {utcLabel(s.firstAt)} · last {utcLabel(s.lastAt)}</p>
                      <p className="font-mono tabular-nums">
                        busiest 12h from {utcLabel(s.peakAt)} ({s.peakN}) · {s.n} headlines
                      </p>
                      <p className="font-mono tabular-nums">active span {hoursLabel((s.lastAt - s.firstAt) / HOUR)}</p>
                      <p className="mt-1">
                        <PhaseChip phase={s.phase} />
                      </p>
                    </div>
                  );
                }}
              />
              <Bar
                dataKey="span"
                isAnimationActive={false}
                style={{ cursor: "pointer" }}
                onClick={(p) => {
                  onOpen((p as unknown as { payload: Life }).payload.i);
                }}
                shape={(props: unknown) => <LifeBar {...(props as BarShape)} m={m} focus={focus} />}
              />
            </BarChart>
          </ResponsiveContainer>
        </div>
      )}
    </Panel>
  );
}

type BarShape = { x: number; y: number; width: number; height: number; payload: Life };

function LifeBar({ x, y, width, height, payload: r, m, focus }: BarShape & { m: Model; focus: number | null }) {
  const [s0, s1] = r.span;
  const px = (v: number) => x + ((v - s0) / Math.max(1, s1 - s0)) * width;
  const c = color(m, r.i);
  const s = r.st;
  const active = isActive(s.phase);
  const dim = focus !== null && focus !== r.i;
  const h = Math.max(4, height - 6);
  const cy = y + height / 2;
  const lastX = px(s.lastAt);
  const fresh = active && r.end - s.firstAt < 12 * HOUR;
  return (
    <g opacity={dim ? 0.2 : 1}>
      <rect x={x} y={cy - h / 2} width={Math.max(2, lastX - x)} height={h} rx={2} fill={c} fillOpacity={active ? 0.9 : s.phase === "merged" ? 0.25 : 0.35} stroke={s.phase === "unobserved" ? "var(--danger)" : "none"} strokeDasharray="3 2" />
      {active && <line x1={lastX} x2={x + width} y1={cy} y2={cy} stroke={c} strokeWidth={1.25} strokeDasharray="2 3" />}
      {active && <circle cx={x + width} cy={cy} r={fresh ? 3.5 : 2.5} fill={c} className={fresh ? "animate-pulse" : undefined} />}
      {s.peakN > 0 && <line x1={Math.min(Math.max(px(s.peakAt), x), lastX)} x2={Math.min(Math.max(px(s.peakAt), x), lastX)} y1={cy - h / 2 - 1} y2={cy + h / 2 + 1} stroke="var(--fg)" strokeWidth={1.5} />}
      {s.phase === "merged" && (
        <text x={lastX + 4} y={cy + 3.5} fontSize={10} fill="var(--fg-4)">
          ↳ merged
        </text>
      )}
    </g>
  );
}

// ---------- survival ----------

function SurvivalCurve({ m, f, toggle }: { m: Model; f: Frame; toggle: ReactNode }) {
  const [minN, setMinN] = useState<"3" | "5" | "10">("3");
  const cohort = f.states.filter((s) => s.firstAt >= m.windowStart && s.n >= Number(minN));
  const items = cohort.map((s) => ({ d: (s.lastAt - s.firstAt) / HOUR, event: s.phase === "inactive" }));
  const km = kaplanMeier(items);
  const events = items.filter((x) => x.event).length;
  const cap = m.d.config.attachCapHours;
  const pts = km.curve.map((p) => ({ t: p.t, s: p.s, atRisk: p.atRisk, events: p.events }));
  const maxT = Math.max(cap + 12, ...items.map((x) => x.d));
  if (pts.length && pts[pts.length - 1].t < maxT) pts.push({ ...pts[pts.length - 1], t: maxT, events: 0 });
  const sAt = (d: number) => {
    let s = 1;
    for (const p of km.curve) if (p.t <= d) s = p.s;
    return s;
  };
  const marks = km.censored.map((d) => ({ t: d, s: sAt(d) }));
  return (
    <Panel
      id="lifespans"
      title="Survival · how long stories stay active"
      basis={["estimate"]}
      controls={
        <>
          {toggle}
          <Seg label="Minimum headlines" value={minN} onChange={setMinN} options={MIN_N} />
        </>
      }
      note={
        <>
          Kaplan–Meier estimate over stories first seen in the range with {minN}+ headlines. Lifetime = first to last headline. A story counts as
          ended once it has had no headline for {m.d.config.inactiveHours}h; stories still active, merged, or silent during an ingest gap are
          censored (ticks): they lived at least that long. The dashed line is the {cap}h attach cap, after which a story cannot take new headlines:
          survival past it is structurally near zero, a property of the clustering rule, not of the news.
        </>
      }
    >
      {items.length < 5 ? (
        <EmptyNote title="Not enough stories yet">Needs 5 or more stories with {minN}+ headlines first seen in the range; there are {items.length}.</EmptyNote>
      ) : (
        <>
          <p className="mb-2 flex flex-wrap gap-x-5 gap-y-1 text-[12.5px] text-fg-3">
            <span>
              <span className="font-mono text-fg tabular-nums">{items.length}</span> stories
            </span>
            <span>
              <span className="font-mono text-fg tabular-nums">{events}</span> ended · <span className="font-mono text-fg tabular-nums">{items.length - events}</span> censored
            </span>
            <span>
              median lifetime <span className="font-mono text-fg tabular-nums">{km.median === null ? "not reached" : hoursLabel(km.median)}</span>
            </span>
          </p>
          <div className="h-[240px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={pts} margin={{ top: 6, right: 14, bottom: 4, left: 0 }}>
                <CartesianGrid stroke={GRID} vertical={false} />
                <XAxis dataKey="t" type="number" domain={[0, maxT]} tick={TICK} axisLine={{ stroke: "var(--line-strong)" }} tickLine={false} tickFormatter={(h: number) => `${Math.round(h)}h`} />
                <YAxis dataKey="s" type="number" domain={[0, 1]} tick={TICK} axisLine={false} tickLine={false} width={38} tickFormatter={(v: number) => `${Math.round(v * 100)}%`} />
                <ReferenceLine x={cap} stroke="var(--line-strong)" strokeDasharray="4 3" label={{ value: `attach cap ${cap}h`, position: "insideTopRight", fill: "var(--fg-4)", fontSize: 10.5 }} />
                <Tooltip
                  isAnimationActive={false}
                  cursor={{ stroke: "var(--line-strong)" }}
                  content={({ active, payload }) => {
                    const p = payload?.[0]?.payload as (typeof pts)[number] | undefined;
                    if (!active || !p) return null;
                    return (
                      <div className={TIP}>
                        <p className="text-fg">{Math.round(p.t)}h after the first headline</p>
                        <p className="font-mono tabular-nums">{Math.round(p.s * 100)}% still active (estimate)</p>
                        <p className="font-mono tabular-nums text-fg-4">
                          {p.atRisk} at risk · {p.events} ended here
                        </p>
                      </div>
                    );
                  }}
                />
                <Line dataKey="s" type="stepAfter" stroke="var(--fg)" strokeWidth={2} dot={false} isAnimationActive={false} />
                <Line
                  data={marks}
                  dataKey="s"
                  stroke="none"
                  isAnimationActive={false}
                  legendType="none"
                  dot={(p: { cx?: number; cy?: number; index?: number }) => <line key={p.index} x1={p.cx} x2={p.cx} y1={(p.cy ?? 0) - 4} y2={(p.cy ?? 0) + 4} stroke="var(--fg-3)" strokeWidth={1.25} />}
                  activeDot={false}
                />
              </LineChart>
            </ResponsiveContainer>
          </div>
          <Legend
            items={[
              { label: "Share still active (Kaplan–Meier)", color: "var(--fg)" },
              { label: "Censored story (still active, merged or unobserved)", color: "var(--fg-3)" },
              { label: "Attach cap", color: NEUTRAL, dashed: true },
            ]}
          />
        </>
      )}
    </Panel>
  );
}
