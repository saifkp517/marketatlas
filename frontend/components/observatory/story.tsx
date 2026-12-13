"use client";

import { useMemo, useRef, useState } from "react";
import { ArrowLeft, Search } from "lucide-react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ComposedChart,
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
import { CAT, GRID, Legend, NEUTRAL, NEUTRAL_SOFT, Seg, Skeleton, TICK, TIP } from "@/components/analytics/kit";
import { axisTime, num, pct } from "@/lib/analytics";
import { countIn, HOUR, hoursLabel, phaseAt, useShared, useStoryProfile, utcLabel, type Evidence, type Novelty, type StoryProfile } from "@/lib/observatory";
import { mono, textLink } from "@/lib/ui";
import { EmptyNote, Frame as Panel, HeadlineList, PhaseChip, Stat, short, MaybeLink } from "./parts";

// One story as an investigation workspace: what it measured at a moment (default: the project's
// now; from a replay: that frame's moment), with every headline one click away.

const NOV: Record<Novelty, { label: string; color: string; hint: string }> = {
  new: { label: "New development", color: CAT[0], hint: "Less similar than the new-information threshold to every earlier headline of the story." },
  related: { label: "Related follow-up", color: CAT[2], hint: "Similar to an earlier headline, below the near-duplicate threshold." },
  near: { label: "Near-duplicate", color: NEUTRAL, hint: "At least as similar as the dedup threshold to an earlier headline." },
  copy: { label: "Copy (dedup)", color: NEUTRAL_SOFT, hint: "Marked a near copy of an earlier headline when it was ingested." },
};
const NOV_ORDER: Novelty[] = ["new", "related", "near", "copy"];

type Ask = { title: string; ids: Set<string> } | null;

export function StoryWorkspace({ orgId, projectId, storyId, asOf, base }: { orgId: string; projectId: string; storyId: string; asOf: string | null; base: string }) {
  const { data, error } = useStoryProfile(orgId, projectId, storyId, asOf);
  const shared = useShared();
  const back = shared ? null : (
    <MaybeLink href={`${base}/stories${asOf ? `?at=${encodeURIComponent(asOf)}` : ""}`} className={`${textLink} mb-6 inline-flex items-center gap-1.5`}>
      <ArrowLeft size={14} strokeWidth={1.5} aria-hidden />
      All stories{asOf ? " at this moment" : ""}
    </MaybeLink>
  );
  if (error && !data)
    return (
      <>
        {back}
        <p role="alert" className="text-[14px] text-danger">
          {error}
        </p>
      </>
    );
  if (!data)
    return (
      <>
        {back}
        <Skeleton h={64} />
        <div className="mt-6">
          <Skeleton h={300} />
        </div>
      </>
    );
  if (data.status === "not-yet")
    return (
      <>
        {back}
        <EmptyNote title="Not yet reported at this moment">
          This story’s first headline arrived {utcLabel(data.firstAt)} UTC, after {utcLabel(data.asOf)} UTC.{" "}
          {!shared && (
            <MaybeLink href={`${base}/stories/${storyId}`} className="underline">
              Open it as of now
            </MaybeLink>
          )}
        </EmptyNote>
      </>
    );
  return (
    <>
      {back}
      <Workspace p={data} base={base} share={shared ? null : { orgId, projectId }} />
    </>
  );
}

function Workspace({ p, base, share }: { p: StoryProfile; base: string; share: { orgId: string; projectId: string } | null }) {
  const asOf = Date.parse(p.asOf);
  const replay = Date.parse(p.asOf) < Date.parse(p.projectAsOf) && !p.merged;
  const times = useMemo(() => p.headlines.map((h) => Date.parse(h.at)), [p]);
  const B = p.bucketHours * HOUR;
  const coverage = (from: number, to: number): number | null => {
    if (!p.coverage.recorded) return null;
    let s = 0;
    let n = 0;
    for (const x of p.series) {
      const t = Date.parse(x.t);
      if (t + B <= from || t >= to || x.coverage === null) continue;
      s += x.coverage;
      n++;
    }
    return n ? s / n : null;
  };
  const phase = p.merged ? "merged" : phaseAt({ t: asOf, times, inactiveHours: p.thresholds.inactiveHours, minQuietCoverage: 0.75, coverage });
  const first = Date.parse(p.firstAt);
  const last = Date.parse(p.lastAt);
  const originals = p.headlines.filter((h) => h.novelty !== "copy").length;
  const copies = p.headlines.length - originals;
  const novel = p.headlines.filter((h) => h.novelty === "new").length;
  const v = (t: number) => countIn(times, t - 6 * HOUR, t) / 6;
  const vel = v(asOf);
  const acc = (vel - v(asOf - 6 * HOUR)) / 6;
  const peak = p.series.reduce((a, b) => (b.all > a.all ? b : a), p.series[0]);
  const lastDrift = p.drift[p.drift.length - 1];
  const [ask, setAsk] = useState<Ask>(null);
  const show = (title: string, pick: (h: StoryProfile["headlines"][number]) => boolean) =>
    setAsk({ title, ids: new Set(p.headlines.filter(pick).map((h) => h.id)) });
  const evidence: Evidence | undefined = ask
    ? (() => {
        const rows = p.headlines
          .filter((h) => ask.ids.has(h.id))
          .reverse()
          .map((h) => ({ title: h.title, url: h.url, source: h.source, ts: h.at, copy: h.novelty === "copy" }));
        return { total: rows.length, shown: rows.length, rows };
      })()
    : undefined;
  const drawer = ask && <HeadlineList title={ask.title} data={evidence} onClose={() => setAsk(null)} />;

  return (
    <div className="space-y-4">
      {replay && (
        <p role="status" className="rounded-xl border border-amber/40 bg-amber-dim/40 px-4 py-2.5 text-[13px] text-fg-2">
          <span className="text-amber">Replay.</span> This is the story as it stood at {utcLabel(p.asOf)} UTC: nothing published after that moment is
          used.{" "}
          {share && (
            <MaybeLink href={`${base}/stories/${p.id}`} className="text-fg underline-offset-2 hover:underline">
              See it as of now
            </MaybeLink>
          )}
        </p>
      )}
      {p.merged && (
        <p role="status" className="rounded-xl border border-line bg-surface-2 px-4 py-2.5 text-[13px] text-fg-2">
          Merged at {utcLabel(p.merged.at)} UTC into “<MaybeLink href={`${base}/stories/${p.merged.into}`} className="text-fg hover:underline">{short(p.merged.title, 90)}</MaybeLink>” by the
          nightly merge; this page shows the story up to that moment.
        </p>
      )}
      <header>
        <h2 className="max-w-[40em] text-[22px] leading-[1.25] tracking-[-0.015em] text-fg">
          <a href={p.url} target="_blank" rel="noreferrer" className="hover:underline">
            {p.title}
          </a>
        </h2>
        <p className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[13px] text-fg-3">
          {phase && <PhaseChip phase={phase} />}
          <span>
            first reported in this dataset by <span className="text-fg-2">{p.source}</span>, {utcLabel(p.firstAt)} UTC
          </span>
          <span>· last headline {utcLabel(p.lastAt)} UTC</span>
        </p>
        {p.absorbed.length > 0 && (
          <p className="mt-2 text-[12.5px] text-fg-4">
            Absorbed by merge:{" "}
            {p.absorbed.map((a, i) => (
              <span key={a.id}>
                {i > 0 && "; "}
                <MaybeLink href={`${base}/stories/${a.id}`} className="text-fg-3 hover:text-fg hover:underline">
                  “{short(a.title, 60)}”
                </MaybeLink>{" "}
                ({a.headlines} headlines, {utcLabel(a.at)} UTC)
              </span>
            ))}
            . Its headlines count here from the merge on.
          </p>
        )}
      </header>

      <section aria-label="Properties" className="grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-5">
        <Stat label="Age" value={hoursLabel((asOf - first) / HOUR)} basis="measured" hint={`since the first headline`} />
        <Stat label="Active lifespan" value={hoursLabel((last - first) / HOUR)} basis="measured" hint={`first to last headline · cap ${p.thresholds.attachCapHours}h`} />
        <Stat label="Headlines" value={num(p.headlines.length)} basis="measured" hint={`${num(originals)} original · ${num(copies)} copies`} />
        <Stat label="Publishers" value={num(p.publishers.length)} basis="measured" hint={`top: ${p.publishers[0]?.source ?? "–"}`} />
        <Stat label="Peak" value={`${peak.all}`} basis="measured" hint={`headlines in ${p.bucketHours}h from ${utcLabel(peak.t)}`} />
        <Stat label="Velocity" value={`${vel.toFixed(2)}/h`} basis="measured" hint="headlines per hour, last 6h" />
        <Stat label="Acceleration" value={`${acc >= 0 ? "+" : "−"}${Math.abs(acc).toFixed(2)}/h²`} basis="measured" hint="change in velocity vs the 6h before" />
        <Stat label="Coherence" value={lastDrift ? lastDrift.coherence.toFixed(2) : "–"} basis="measured" hint="mean cosine of originals to their centroid" />
        <Stat label="Novelty" value={originals ? pct(novel / originals) : "–"} basis="estimate" hint={`${novel} of ${originals} originals add new wording`} />
        <Stat label="Drift" value={lastDrift ? lastDrift.drift.toFixed(2) : "–"} basis="measured" hint="1 − cosine(centroid, founding headline)" />
      </section>

      <CoveragePanel p={p} onPick={show} drawer={ask?.title.startsWith("Coverage") ? drawer : null} />
      <VelocityPanel p={p} times={times} />
      <div className="grid gap-4 xl:grid-cols-2">
        <DevelopmentsPanel p={p} onPick={show} drawer={ask?.title.startsWith("Development") ? drawer : null} />
        <NoveltyPanel p={p} onPick={show} drawer={ask?.title.startsWith("Headline") ? drawer : null} />
      </div>
      <DriftPanel p={p} />
      <div className="grid gap-4 xl:grid-cols-2">
        <SimilarPanel p={p} base={base} />
        <EntitiesPanel p={p} />
      </div>
      <PublishersPanel p={p} />
      <AllHeadlines p={p} />
    </div>
  );
}

const gapAreas = (p: StoryProfile) =>
  p.series.filter((x) => x.coverage !== null && x.coverage < 0.999).map((x) => ({ x1: Date.parse(x.t), x2: Date.parse(x.t) + p.bucketHours * HOUR }));

function Hatch({ id }: { id: string }) {
  return (
    <defs>
      <pattern id={id} width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
        <rect width="6" height="6" fill="var(--danger)" fillOpacity="0.06" />
        <line x1="0" y1="0" x2="0" y2="6" stroke="var(--danger)" strokeOpacity="0.45" strokeWidth="1.2" />
      </pattern>
    </defs>
  );
}

function CoveragePanel({ p, onPick, drawer }: { p: StoryProfile; onPick: (t: string, f: (h: StoryProfile["headlines"][number]) => boolean) => void; drawer: React.ReactNode }) {
  const B = p.bucketHours * HOUR;
  const rows = p.series.map((x) => ({ ...x, x: Date.parse(x.t) + B / 2, copy: x.copies }));
  const span = (Date.parse(p.series[p.series.length - 1].t) + B - Date.parse(p.series[0].t)) / HOUR;
  const gaps = gapAreas(p);
  const hover = useRef(-1);
  const peakI = rows.reduce((a, r, i) => (r.all > rows[a].all ? i : a), 0);
  const cumRows = rows.map((r, i) => ({ ...r, cum: rows.slice(0, i + 1).reduce((a, x) => a + x.all, 0) }));
  return (
    <Panel
      id="coverage"
      title="Coverage volume · headlines per period, by information novelty"
      basis={["measured", "estimate"]}
      note={
        <>
          Headlines per {p.bucketHours}h, stacked by how new each one is against the story’s earlier headlines (title embeddings): new development
          (cosine &lt; {p.thresholds.newBelow}), related follow-up, near-duplicate (≥ {p.thresholds.nearAtLeast}) and copies flagged at ingest.
          Volume is how much was written, not how many things happened. Hatched periods had GDELT files missing. Click a bar for its headlines.
        </>
      }
    >
      <div className="h-[260px] w-full">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={cumRows} margin={{ top: 18, right: 42, bottom: 0, left: 0 }} barCategoryGap="12%" onMouseMove={(s) => (hover.current = Number(s?.activeTooltipIndex ?? -1))}>
            <Hatch id="gap-story" />
            <CartesianGrid stroke={GRID} vertical={false} />
            <XAxis dataKey="x" type="number" domain={[Date.parse(p.series[0].t), Date.parse(p.series[p.series.length - 1].t) + B]} tickFormatter={(t: number) => axisTime(new Date(t).toISOString(), span)} tick={TICK} axisLine={{ stroke: "var(--line-strong)" }} tickLine={false} minTickGap={36} />
            <YAxis tick={TICK} axisLine={false} tickLine={false} width={34} allowDecimals={false} />
            {gaps.map((g, i) => (
              <ReferenceArea key={i} x1={g.x1} x2={g.x2} fill="url(#gap-story)" fillOpacity={1} stroke="none" />
            ))}
            <ReferenceLine x={rows[peakI].x} stroke="var(--line-strong)" strokeDasharray="3 3" label={{ value: "peak", position: "top", fill: "var(--fg-4)", fontSize: 10.5 }} />
            <Tooltip
              isAnimationActive={false}
              cursor={{ fill: "rgba(255,255,255,0.04)" }}
              content={({ active, payload }) => {
                const r = payload?.[0]?.payload as (typeof cumRows)[number] | undefined;
                if (!active || !r) return null;
                return (
                  <div className={TIP}>
                    <p className="mb-1 text-fg">
                      {utcLabel(r.t)} – {utcLabel(Date.parse(r.t) + B)} UTC
                    </p>
                    <p className="font-mono tabular-nums">
                      {r.all} headlines · {r.cum} so far · {r.newPublishers} new publishers
                    </p>
                    {NOV_ORDER.map((k) => (
                      <p key={k} className="flex items-center justify-between gap-4 font-mono tabular-nums">
                        <span className="flex items-center gap-2">
                          <i className="inline-block h-2 w-2" style={{ background: NOV[k].color }} />
                          {NOV[k].label}
                        </span>
                        {k === "new" ? r.novel : k === "copy" ? r.copies : k === "related" ? r.related : r.near - r.copies}
                      </p>
                    ))}
                    {r.coverage !== null && r.coverage < 0.999 && <p className="mt-1 text-danger">Only {pct(r.coverage)} of GDELT files ingested</p>}
                  </div>
                );
              }}
            />
            {(["novel", "related", "nearOnly", "copy"] as const).map((k, i) => (
              <Bar
                key={k}
                dataKey={k === "nearOnly" ? (r: (typeof cumRows)[number]) => r.near - r.copies : k}
                stackId="a"
                fill={NOV[NOV_ORDER[i]].color}
                isAnimationActive={false}
                cursor="pointer"
                onClick={() => {
                  const r = cumRows[hover.current];
                  if (!r) return;
                  const from = Date.parse(r.t);
                  onPick(`Coverage ${utcLabel(from)} – ${utcLabel(from + B)} UTC`, (h) => {
                    const t = Date.parse(h.at);
                    return t >= from && t < from + B;
                  });
                }}
              />
            ))}
          </BarChart>
        </ResponsiveContainer>
      </div>
      <Legend items={NOV_ORDER.map((k) => ({ label: NOV[k].label, color: NOV[k].color, hint: NOV[k].hint }))} />
      {drawer}
    </Panel>
  );
}

function VelocityPanel({ p, times }: { p: StoryProfile; times: number[] }) {
  const B = p.bucketHours * HOUR;
  const v = (t: number) => countIn(times, t - 6 * HOUR, t) / 6;
  const rows = p.series.map((x) => {
    const t = Math.min(Date.parse(x.t) + B, Date.parse(p.asOf));
    return { t, vel: v(t), acc: (v(t) - v(t - 6 * HOUR)) / 6 };
  });
  const span = (rows[rows.length - 1].t - rows[0].t) / HOUR;
  const xAxis = (
    <XAxis dataKey="t" type="number" domain={["dataMin", "dataMax"]} tickFormatter={(t: number) => axisTime(new Date(t).toISOString(), span)} tick={TICK} axisLine={{ stroke: "var(--line-strong)" }} tickLine={false} minTickGap={36} />
  );
  return (
    <Panel
      id="velocity"
      title="Velocity and acceleration"
      basis={["measured"]}
      note="Velocity: headlines per hour over the trailing 6h at each period end. Acceleration: the change in velocity against the 6h before, per hour. Two charts, two units: they are not drawn on one axis."
    >
      <div className="grid gap-6 md:grid-cols-2">
        <div>
          <p className="mb-1 text-[12px] text-fg-3">Velocity · headlines / hour</p>
          <div className="h-[150px]">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={rows} margin={{ top: 6, right: 42, bottom: 0, left: 0 }}>
                <CartesianGrid stroke={GRID} vertical={false} />
                {xAxis}
                <YAxis tick={TICK} axisLine={false} tickLine={false} width={34} />
                <Tooltip isAnimationActive={false} cursor={{ stroke: "var(--line-strong)" }} content={({ active, payload }) => (active && payload?.[0] ? <div className={TIP}>{utcLabel(payload[0].payload.t)} UTC · {Number(payload[0].payload.vel).toFixed(2)}/h</div> : null)} />
                <Line dataKey="vel" type="monotone" stroke={CAT[0]} strokeWidth={2} dot={false} isAnimationActive={false} />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </div>
        <div>
          <p className="mb-1 text-[12px] text-fg-3">Acceleration · headlines / hour²</p>
          <div className="h-[150px]">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={rows} margin={{ top: 6, right: 42, bottom: 0, left: 0 }}>
                <CartesianGrid stroke={GRID} vertical={false} />
                {xAxis}
                <YAxis tick={TICK} axisLine={false} tickLine={false} width={42} tickFormatter={(v: number) => (Math.abs(v) >= 10 ? v.toFixed(0) : v.toFixed(2))} />
                <ReferenceLine y={0} stroke="var(--line-strong)" />
                <Tooltip isAnimationActive={false} cursor={{ fill: "rgba(255,255,255,0.04)" }} content={({ active, payload }) => (active && payload?.[0] ? <div className={TIP}>{utcLabel(payload[0].payload.t)} UTC · {Number(payload[0].payload.acc).toFixed(3)}/h²</div> : null)} />
                <Bar dataKey="acc" isAnimationActive={false}>
                  {rows.map((r, i) => (
                    <Cell key={i} fill={r.acc >= 0 ? CAT[0] : NEUTRAL} />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      </div>
    </Panel>
  );
}

function DevelopmentsPanel({ p, onPick, drawer }: { p: StoryProfile; onPick: (t: string, f: (h: StoryProfile["headlines"][number]) => boolean) => void; drawer: React.ReactNode }) {
  const [all, setAll] = useState(false);
  const devs = all ? p.developments : p.developments.slice(0, 8);
  const maxS = Math.max(1, ...p.developments.map((d) => d.support));
  return (
    <Panel
      id="developments"
      title={`Developments · ${p.developments.length} distinct headlines`}
      basis={["estimate"]}
      note={
        <>
          A development is a headline whose wording is unlike every earlier headline of the story (cosine &lt; {p.thresholds.newBelow}); every later
          headline is counted as support for the development it is closest to. It marks a change in what is being reported, not a verified event.
          Click one for its supporting headlines.
        </>
      }
    >
      <ol className="relative border-l border-line pl-5">
        {devs.map((d) => (
          <li key={d.i} className="relative pb-4 last:pb-0">
            <span aria-hidden className="absolute top-[5px] -left-[25px] h-[9px] w-[9px] rounded-full border-2 border-bg" style={{ background: CAT[0] }} />
            <p className="font-mono text-[11px] text-fg-4 tabular-nums">
              {utcLabel(d.at)} UTC · {d.source}
            </p>
            <button type="button" onClick={() => onPick(`Development ${d.i + 1}: ${short(d.title, 60)}`, (h) => h.dev === d.i)} className="mt-0.5 block text-left text-[13.5px] leading-snug text-fg-2 hover:text-fg hover:underline">
              {d.title}
            </button>
            <p className="mt-1 flex items-center gap-2 text-[11.5px] text-fg-4">
              <span className="inline-block h-1 bg-fg-3" style={{ width: `${Math.max(2, (d.support / maxS) * 120)}px` }} />
              {d.support} supporting · {d.publishers} {d.publishers === 1 ? "publisher" : "publishers"}
            </p>
          </li>
        ))}
      </ol>
      {p.developments.length > 8 && (
        <button type="button" onClick={() => setAll(!all)} className={`${textLink} mt-3`}>
          {all ? "Show fewer" : `${p.developments.length - 8} more developments`}
        </button>
      )}
      {drawer}
    </Panel>
  );
}

function NoveltyPanel({ p, onPick, drawer }: { p: StoryProfile; onPick: (t: string, f: (h: StoryProfile["headlines"][number]) => boolean) => void; drawer: React.ReactNode }) {
  const pts = p.headlines.filter((h) => h.sim !== null && h.novelty !== "copy").map((h) => ({ x: Date.parse(h.at), y: h.sim!, h }));
  const span = pts.length ? (pts[pts.length - 1].x - pts[0].x) / HOUR : 1;
  return (
    <Panel
      id="novelty"
      title="Information novelty · each headline against what came before"
      basis={["measured", "estimate"]}
      note={
        <>
          One dot per original headline after the first: its highest cosine to any earlier headline of the story (1 = same wording). Below the lower
          line it adds new wording; above the upper line it repeats. Copies flagged at ingest are left out ({p.headlines.filter((h) => h.novelty === "copy").length}).
        </>
      }
    >
      {!pts.length ? (
        <EmptyNote>Only one original headline so far.</EmptyNote>
      ) : (
        <>
          <div className="h-[260px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <ScatterChart margin={{ top: 8, right: 42, bottom: 0, left: 0 }}>
                <CartesianGrid stroke={GRID} />
                <XAxis dataKey="x" type="number" domain={["dataMin", "dataMax"]} tickFormatter={(t: number) => axisTime(new Date(t).toISOString(), Math.max(span, 1))} tick={TICK} axisLine={{ stroke: "var(--line-strong)" }} tickLine={false} minTickGap={36} />
                <YAxis dataKey="y" type="number" domain={[0.3, 1]} tick={TICK} axisLine={false} tickLine={false} width={34} />
                <ZAxis range={[36, 36]} />
                <ReferenceLine y={p.thresholds.newBelow} stroke="var(--line-strong)" strokeDasharray="4 3" label={{ value: `new < ${p.thresholds.newBelow}`, position: "insideBottomRight", fill: "var(--fg-4)", fontSize: 10.5 }} />
                <ReferenceLine y={p.thresholds.nearAtLeast} stroke="var(--line-strong)" strokeDasharray="4 3" label={{ value: `near-duplicate ≥ ${p.thresholds.nearAtLeast}`, position: "insideTopRight", fill: "var(--fg-4)", fontSize: 10.5 }} />
                <Tooltip
                  isAnimationActive={false}
                  cursor={false}
                  content={({ active, payload }) => {
                    const d = payload?.[0]?.payload as (typeof pts)[number] | undefined;
                    if (!active || !d) return null;
                    return (
                      <div className={`${TIP} max-w-[320px]`}>
                        <p className="mb-1 text-fg">{short(d.h.title, 110)}</p>
                        <p className="font-mono tabular-nums">
                          {utcLabel(d.x)} UTC · {d.h.source}
                        </p>
                        <p className="font-mono tabular-nums">
                          closest earlier {d.y.toFixed(3)} · {NOV[d.h.novelty].label.toLowerCase()}
                        </p>
                      </div>
                    );
                  }}
                />
                <Scatter data={pts} isAnimationActive={false} style={{ cursor: "pointer" }} onClick={(d) => {
                  const h = (d as unknown as { payload: (typeof pts)[number] }).payload.h;
                  onPick(`Headline ${utcLabel(h.at)}: ${short(h.title, 60)}`, (x) => x.id === h.id);
                }}>
                  {pts.map((d) => (
                    <Cell key={d.h.id} fill={NOV[d.h.novelty].color} fillOpacity={0.85} stroke="var(--surface-2)" strokeWidth={1} />
                  ))}
                </Scatter>
              </ScatterChart>
            </ResponsiveContainer>
          </div>
          <Legend items={(["new", "related", "near"] as const).map((k) => ({ label: NOV[k].label, color: NOV[k].color, hint: NOV[k].hint }))} />
        </>
      )}
      {drawer}
    </Panel>
  );
}

function DriftPanel({ p }: { p: StoryProfile }) {
  const rows = p.drift.map((d) => ({ ...d, x: Date.parse(d.t) }));
  const span = rows.length > 1 ? (rows[rows.length - 1].x - rows[0].x) / HOUR : 1;
  const maxD = Math.max(0.2, ...rows.map((r) => r.drift));
  return (
    <Panel
      id="drift"
      title="Semantic drift · distance from the founding headline"
      basis={["measured"]}
      note={
        <>
          After each period that added an original headline: drift = 1 − cosine between the centroid of the story’s originals so far and its first
          headline (0 = still about what it started as). Step = how far the centroid moved since the previous point. Coherence = mean cosine of the
          originals to their centroid (1 = all worded alike). Rising drift with falling coherence is the signature of a story absorbing other
          developments; the clustering bounds drift by requiring new headlines to stay close to the founding one.
        </>
      }
    >
      {rows.length < 2 ? (
        <EmptyNote>Needs two or more periods with original headlines.</EmptyNote>
      ) : (
        <div className="grid gap-6 md:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
          <div>
            <p className="mb-1 text-[12px] text-fg-3">Drift and step (1 − cosine)</p>
            <div className="h-[200px]">
              <ResponsiveContainer width="100%" height="100%">
                <ComposedChart data={rows} margin={{ top: 6, right: 42, bottom: 0, left: 0 }}>
                  <CartesianGrid stroke={GRID} vertical={false} />
                  <XAxis dataKey="x" type="number" domain={["dataMin", "dataMax"]} tickFormatter={(t: number) => axisTime(new Date(t).toISOString(), span)} tick={TICK} axisLine={{ stroke: "var(--line-strong)" }} tickLine={false} minTickGap={36} />
                  <YAxis tick={TICK} axisLine={false} tickLine={false} width={38} domain={[0, Math.ceil(maxD * 20) / 20]} tickFormatter={(v: number) => v.toFixed(2)} />
                  <Tooltip
                    isAnimationActive={false}
                    cursor={{ stroke: "var(--line-strong)" }}
                    content={({ active, payload }) => {
                      const r = payload?.[0]?.payload as (typeof rows)[number] | undefined;
                      if (!active || !r) return null;
                      return (
                        <div className={TIP}>
                          <p className="mb-1 text-fg">{utcLabel(r.x)} UTC · {r.originals} originals</p>
                          <p className="font-mono tabular-nums">drift {r.drift.toFixed(3)}</p>
                          <p className="font-mono tabular-nums">step {r.step === null ? "–" : r.step.toFixed(3)}</p>
                          <p className="font-mono tabular-nums">coherence {r.coherence.toFixed(3)}</p>
                        </div>
                      );
                    }}
                  />
                  <Bar dataKey="step" fill={NEUTRAL} isAnimationActive={false} barSize={6} />
                  <Line dataKey="drift" type="monotone" stroke={CAT[1]} strokeWidth={2} dot={{ r: 2.5, fill: CAT[1], strokeWidth: 0 }} isAnimationActive={false} />
                </ComposedChart>
              </ResponsiveContainer>
            </div>
            <Legend items={[{ label: "Drift from founding headline", color: CAT[1] }, { label: "Step since previous point", color: NEUTRAL }]} />
          </div>
          <div>
            <p className="mb-1 text-[12px] text-fg-3">Coherence (mean cosine to centroid)</p>
            <div className="h-[200px]">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={rows} margin={{ top: 6, right: 42, bottom: 0, left: 0 }}>
                  <CartesianGrid stroke={GRID} vertical={false} />
                  <XAxis dataKey="x" type="number" domain={["dataMin", "dataMax"]} tickFormatter={(t: number) => axisTime(new Date(t).toISOString(), span)} tick={TICK} axisLine={{ stroke: "var(--line-strong)" }} tickLine={false} minTickGap={36} />
                  <YAxis tick={TICK} axisLine={false} tickLine={false} width={38} domain={[0.5, 1]} tickFormatter={(v: number) => v.toFixed(2)} />
                  <Tooltip isAnimationActive={false} cursor={{ stroke: "var(--line-strong)" }} content={({ active, payload }) => (active && payload?.[0] ? <div className={TIP}>{utcLabel(payload[0].payload.x)} UTC · {Number(payload[0].payload.coherence).toFixed(3)}</div> : null)} />
                  <Line dataKey="coherence" type="monotone" stroke={CAT[2]} strokeWidth={2} dot={false} isAnimationActive={false} />
                </LineChart>
              </ResponsiveContainer>
            </div>
          </div>
        </div>
      )}
    </Panel>
  );
}

const REL: Record<StoryProfile["similar"][number]["relation"], string> = { earlier: "Ended before", concurrent: "Overlapped", later: "Started after" };

function SimilarPanel({ p, base }: { p: StoryProfile; base: string }) {
  const replay = Date.parse(p.asOf) < Date.parse(p.projectAsOf);
  return (
    <Panel
      id="similar"
      title="Historical similarity · stories worded most alike"
      basis={["measured"]}
      note="Cosine between this story’s centroid and every other story’s (2+ headlines, known by this moment), highest first. Similar wording can mean a repeat incident, a follow-up or a parallel event: it is not evidence that one caused the other."
    >
      {!p.similar.length ? (
        <EmptyNote>No other story is worded similarly (cosine ≥ 0.5).</EmptyNote>
      ) : (
        <ul className="divide-y divide-line/60">
          {p.similar.map((s) => (
            <li key={s.id} className="grid grid-cols-[52px_minmax(0,1fr)] gap-3 py-2.5">
              <span className="pt-0.5">
                <span className="block font-mono text-[13px] text-fg tabular-nums">{s.sim.toFixed(2)}</span>
                <span className="mt-1 block h-1 overflow-hidden rounded-full bg-surface-3">
                  <span className="block h-1" style={{ width: `${Math.max(0, (s.sim - 0.5) / 0.5) * 100}%`, background: CAT[0] }} />
                </span>
              </span>
              <span className="min-w-0">
                <MaybeLink href={`${base}/stories/${s.id}${replay ? `?asOf=${encodeURIComponent(p.asOf)}` : ""}`} className="block truncate text-[13px] text-fg-2 hover:text-fg hover:underline" title={s.title}>
                  {s.title}
                </MaybeLink>
                <span className="mt-0.5 block font-mono text-[11px] text-fg-4 tabular-nums">
                  {REL[s.relation]} · {utcLabel(s.firstAt)} – {utcLabel(s.lastAt)} · {s.headlines} headlines
                </span>
              </span>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

function EntitiesPanel({ p }: { p: StoryProfile }) {
  const [kind, setKind] = useState<"places" | "orgs" | "persons" | "countries">("places");
  const list = p.entities[kind];
  const max = Math.max(1, ...list.map((e) => e.n));
  return (
    <Panel
      id="entities"
      title="Entities and locations"
      basis={["measured"]}
      controls={
        <Seg
          label="Entity type"
          value={kind}
          onChange={setKind}
          options={[
            { id: "places", label: "Places" },
            { id: "countries", label: "Countries" },
            { id: "orgs", label: "Organisations" },
            { id: "persons", label: "People" },
          ]}
        />
      }
      note="As GDELT extracted them from each headline’s article (copies included); a count is headlines naming the entity."
    >
      {!list.length ? (
        <EmptyNote>None extracted for this story.</EmptyNote>
      ) : (
        <ul className="space-y-1.5">
          {list.map((e) => (
            <li key={e.name} className="grid grid-cols-[minmax(0,1fr)_140px_36px] items-center gap-3 text-[12.5px]">
              <span className="truncate text-fg-2" title={e.name}>
                {e.name}
              </span>
              <span className="h-1.5 overflow-hidden rounded-full bg-surface-3">
                <span className="block h-1.5" style={{ width: `${(e.n / max) * 100}%`, background: CAT[0] }} />
              </span>
              <span className="text-right font-mono text-fg-3 tabular-nums">{e.n}</span>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

function PublishersPanel({ p }: { p: StoryProfile }) {
  const [all, setAll] = useState(false);
  const list = all ? p.publishers : p.publishers.slice(0, 12);
  const first = Date.parse(p.firstAt);
  return (
    <Panel id="publishers" title={`Publishers · ${p.publishers.length}`} basis={["measured"]} note="Earliest within this dataset at 15-minute resolution, never proof of who reported first. Copies are near-identical to an earlier headline (syndication).">
      <div className="tbl-wrap">
        <table className="tbl w-full min-w-[560px] table-fixed text-left text-[12.5px]">
          <colgroup>
            <col />
            <col className="w-[90px]" />
            <col className="w-[80px]" />
            <col className="w-[150px]" />
            <col className="w-[110px]" />
          </colgroup>
          <thead>
            <tr className={mono}>
              <th className="py-2 font-normal">Publisher</th>
              <th className="py-2 text-right font-normal">Headlines</th>
              <th className="py-2 text-right font-normal">Copies</th>
              <th className="py-2 pl-4 font-normal">First headline</th>
              <th className="py-2 text-right font-normal">After first</th>
            </tr>
          </thead>
          <tbody>
            {list.map((x) => (
              <tr key={x.source}>
                <td className="truncate py-2 text-fg-2">{x.source}</td>
                <td className="py-2 text-right font-mono text-fg tabular-nums">{x.headlines}</td>
                <td className="py-2 text-right font-mono text-fg-3 tabular-nums">{x.copies}</td>
                <td className="py-2 pl-4 font-mono text-fg-3 tabular-nums">{utcLabel(x.firstAt)}</td>
                <td className="py-2 text-right font-mono text-fg-3 tabular-nums">{Date.parse(x.firstAt) === first ? "first" : `+${hoursLabel((Date.parse(x.firstAt) - first) / HOUR)}`}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {p.publishers.length > 12 && (
        <button type="button" onClick={() => setAll(!all)} className={`${textLink} mt-3`}>
          {all ? "Show fewer" : `All ${p.publishers.length} publishers`}
        </button>
      )}
    </Panel>
  );
}

function AllHeadlines({ p }: { p: StoryProfile }) {
  const [q, setQ] = useState("");
  const [kind, setKind] = useState<"all" | Novelty>("all");
  const [order, setOrder] = useState<"old" | "new">("old");
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const list = p.headlines
    .filter((h) => kind === "all" || h.novelty === kind)
    .filter((h) => words.every((w) => `${h.title} ${h.source}`.toLowerCase().includes(w)));
  const rows = order === "old" ? list : [...list].reverse();
  return (
    <Panel
      id="headlines"
      title={`Every headline · ${p.headlines.length}`}
      basis={["measured"]}
      controls={
        <label className="relative flex items-center">
          <Search size={13} strokeWidth={1.75} className="pointer-events-none absolute left-2 text-fg-4" aria-hidden />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search headlines or publishers" aria-label="Search headlines" className="h-7 w-[240px] rounded-lg border border-line bg-surface-3 pr-2 pl-7 text-[12.5px] text-fg outline-none placeholder:text-fg-4 focus:border-line-strong" />
        </label>
      }
    >
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <Seg
          label="Novelty"
          value={kind}
          onChange={setKind}
          options={[{ id: "all", label: "All" }, ...NOV_ORDER.map((k) => ({ id: k, label: NOV[k].label }))]}
        />
        <Seg
          label="Order"
          value={order}
          onChange={setOrder}
          options={[
            { id: "old", label: "Oldest first" },
            { id: "new", label: "Newest first" },
          ]}
        />
        <span className="text-[12px] text-fg-4">{list.length} shown</span>
      </div>
      <ul className="max-h-[640px] divide-y divide-line/60 overflow-y-auto">
        {rows.map((h) => (
          <li key={h.id} className="grid grid-cols-[110px_minmax(0,1fr)] gap-x-4 py-2.5 pr-2">
            <span className="pt-0.5 font-mono text-[11px] whitespace-nowrap text-fg-4 tabular-nums">{utcLabel(h.at)}</span>
            <span className="min-w-0">
              <a href={h.url} target="_blank" rel="noreferrer" className={`block text-[13px] leading-snug hover:text-fg hover:underline ${h.novelty === "copy" ? "text-fg-3" : "text-fg-2"}`}>
                {h.title}
              </a>
              <span className="mt-1 flex flex-wrap items-center gap-x-2 text-[11.5px] text-fg-4">
                <span>{h.source}</span>
                <span className="flex items-center gap-1.5">
                  · <i className="inline-block h-2 w-2 rounded-[2px]" style={{ background: NOV[h.novelty].color }} />
                  {NOV[h.novelty].label.toLowerCase()}
                  {h.sim !== null && ` (${h.sim.toFixed(2)})`}
                </span>
                <span>· development {h.dev + 1}</span>
                {h.label && <span>· {h.label}</span>}
                {h.via && <span>· joined via merge</span>}
              </span>
            </span>
          </li>
        ))}
      </ul>
    </Panel>
  );
}

/** One story's coverage chart alone, for a chat reply (agent-chat.tsx). Links to the story page. */
export function StoryInline({ orgId, projectId, storyId, base }: { orgId: string; projectId: string; storyId: string; base: string }) {
  const { data, error } = useStoryProfile(orgId, projectId, storyId, null);
  if (error && !data) return <p className="text-[12.5px] text-fg-4">Couldn&apos;t load this story&apos;s chart.</p>;
  if (!data) return <Skeleton h={220} />;
  if (data.status !== "ready") return <p className="text-[12.5px] text-fg-4">This story has no headlines yet.</p>;
  return (
    <div className="space-y-2">
      <MaybeLink href={`${base}/stories/${storyId}`} className="text-[13px] font-medium text-fg hover:underline">
        {data.title}
      </MaybeLink>
      <CoveragePanel p={data} onPick={() => {}} drawer={null} />
    </div>
  );
}

