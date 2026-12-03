"use client";

import Link from "next/link";
import { RefreshCw } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ReferenceArea,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { SectionLabel } from "@/components/intel";
import { api } from "@/lib/auth-client";
import {
  agoLabel,
  dayLabel,
  type AgePill,
  type AliveStory,
  type BackfillProgress,
  type LifecycleBehaviour,
  type Overview,
  type WaveDay,
} from "@/lib/intel";
import { mono } from "@/lib/ui";

// Pieces of the project Overview tab (app/projects/[id]/project-page.tsx). Every number comes
// from GET overview and overview/backfill (backend/src/pipeline/overview).

// ---------- Backfill ----------

/** Backfill progress per day. Polls while a backfill runs; `onSettled` fires when it stops. */
export function useBackfill(orgId: string, projectId: string, onSettled: () => void) {
  const [data, setData] = useState<{ key: string; progress: BackfillProgress } | null>(null);
  const key = `${orgId}/${projectId}`;
  const running = data?.key === key && data.progress.state === "running";
  const was = useRef(false);
  const settled = useRef(onSettled);
  useEffect(() => {
    settled.current = onSettled;
  });

  useEffect(() => {
    let live = true;
    const load = async () => {
      const { data: p } = await api<BackfillProgress>(`/api/workspaces/${orgId}/projects/${projectId}/overview/backfill`);
      if (live && p) setData({ key, progress: p });
    };
    void load();
    const t = setInterval(load, running ? 4000 : 30_000);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, [orgId, projectId, key, running]);

  // A backfill just ended: the stories attach and rank a moment later, so look twice.
  useEffect(() => {
    if (was.current && !running) {
      settled.current();
      const t = setTimeout(() => settled.current(), 20_000);
      was.current = running;
      return () => clearTimeout(t);
    }
    was.current = running;
  }, [running]);

  return data?.key === key ? data.progress : null;
}

function timeLeft(seconds: number | null) {
  if (seconds === null) return "estimating time left…";
  if (seconds < 60) return "under a minute left";
  const m = Math.round(seconds / 60);
  if (m < 60) return `~${m} min left`;
  return `~${Math.floor(m / 60)} h ${m % 60} min left`;
}

/** "Backfilling day snapshots · 12 of 17" with one cell per day while it runs, else "Last synced …". */
export function BackfillStrip({ progress: p }: { progress: BackfillProgress | null }) {
  if (!p || p.state === "draft") return null;
  if (p.state !== "running") {
    const paused = p.state === "paused";
    return (
      <p className="flex items-center gap-2 text-[12px] text-fg-3">
        <span className="relative flex size-2" aria-hidden>
          {!paused && <span className="absolute inline-flex size-full animate-ping rounded-full bg-success opacity-75 motion-reduce:animate-none" />}
          <span className={`relative inline-flex size-2 rounded-full ${paused ? "bg-fg-4" : "bg-success"}`} />
        </span>
        <span className={paused ? "" : "text-success"}>{paused ? "Collection paused" : "Collecting live"}</span>
        {p.lastSyncedAt && <span className="text-fg-4">· last synced {agoLabel(p.lastSyncedAt)}</span>}
      </p>
    );
  }
  const last = p.days[p.days.length - 1];
  return (
    <section aria-label="Backfill progress" className="rounded-xl border border-line bg-surface px-6 py-5">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <p className="flex items-center gap-2.5 text-[15px] font-medium text-fg">
          <RefreshCw aria-hidden className="size-4 animate-spin [animation-duration:2.5s] motion-reduce:animate-none" />
          Backfilling day snapshots · {p.daysDone} of {p.days.length}
        </p>
        <p className="text-[13px] text-fg-3">{timeLeft(p.etaSeconds)}</p>
      </div>
      <ol className="mt-4 flex gap-1.5">
        {p.days.map((d) => (
          <li
            key={d.day}
            title={`${dayLabel(d.day)} · ${d.done} of ${d.files} files${d.partial ? " · partial day" : ""}`}
            className={`h-5 min-w-0 flex-1 rounded-[4px] ${
              d.state === "done"
                ? d.partial
                  ? "bg-amber-500/60"
                  : "bg-amber-500"
                : d.state === "active"
                  ? "animate-pulse bg-amber-500/40 motion-reduce:animate-none"
                  : "bg-white/10"
            }`}
          >
            <span className="sr-only">
              {dayLabel(d.day)}: {d.state === "done" ? "done" : d.state === "active" ? "in progress" : "pending"}
            </span>
          </li>
        ))}
      </ol>
      <div className="mt-3 flex justify-between text-[13px] text-fg-3">
        <span>{dayLabel(p.days[0].day, false)}</span>
        <span>
          {dayLabel(last.day, false)}
          {last.partial && " · partial"}
        </span>
      </div>
    </section>
  );
}

// ---------- Skeleton ----------

const bone = "animate-pulse bg-surface-2 motion-reduce:animate-none";

/** What the sections show while a backfill runs (or the first load): grey blocks in their places. */
export function OverviewSkeleton() {
  return (
    <div aria-busy="true" aria-label="Loading overview" className="space-y-6">
      <div className="grid grid-cols-2 gap-px border-y border-line bg-line md:grid-cols-4">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="bg-bg px-4 py-4">
            <div className={`h-3.5 w-24 ${bone}`} />
            <div className={`mt-3 h-6 w-14 ${bone}`} />
            <div className={`mt-3 h-3 w-28 ${bone}`} />
          </div>
        ))}
      </div>
      <div>
        <div className={`mb-4 h-3 w-40 ${bone}`} />
        <div className="divide-y divide-line border-y border-line">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="flex items-center justify-between gap-6 py-4">
              <div className="min-w-0 flex-1">
                <div className={`h-4 w-3/4 ${bone}`} />
                <div className={`mt-2 h-3 w-32 ${bone}`} />
              </div>
              <div className={`h-5 w-9 ${bone}`} />
              <div className={`h-5 w-24 ${bone}`} />
            </div>
          ))}
        </div>
      </div>
      <div className="grid gap-x-10 gap-y-8 lg:grid-cols-2">
        <div>
          <div className={`mb-4 h-3 w-36 ${bone}`} />
          <div className={`h-[250px] ${bone}`} />
        </div>
        <div>
          <div className={`mb-4 h-3 w-28 ${bone}`} />
          <div className={`h-[250px] ${bone}`} />
        </div>
      </div>
    </div>
  );
}

// ---------- Metrics ----------

function Tile({ label, value, unit, hint }: { label: string; value: ReactNode; unit?: string; hint: string }) {
  return (
    <div className="min-w-0 bg-bg px-4 py-4">
      <p className="text-[13px] text-fg-3">{label}</p>
      <p className="mt-2 font-mono text-[26px] leading-none text-fg tabular-nums">
        <AnimatePresence mode="popLayout" initial={false}>
          <motion.span
            key={String(value)}
            initial={{ y: -14, opacity: 0, color: "var(--success)" }}
            animate={{ y: 0, opacity: 1, color: "var(--fg)", transition: { color: { delay: 1.2, duration: 1.5 } } }}
            exit={{ y: 14, opacity: 0 }}
            className="inline-block"
          >
            {value}
          </motion.span>
        </AnimatePresence>
        {unit && <span className="ml-1.5 text-[13px] text-fg-4">{unit}</span>}
      </p>
      <p className="mt-2 text-[12px] leading-snug text-fg-4">{hint}</p>
    </div>
  );
}

export function MetricRow({ metrics: m }: { metrics: Overview["metrics"] }) {
  const span = m.medianLifespanDays === null ? null : m.medianLifespanDays;
  return (
    <div className="grid grid-cols-2 gap-px border-y border-line bg-line md:grid-cols-4">
      <Tile label="Stories alive" value={m.alive} hint="headline in the last 72 hours" />
      <Tile label="New stories · 24h" value={m.newToday} hint="stories whose first headline is in the last 24 hours (not headlines per day)" />
      <Tile
        label="Median lifespan"
        value={span ?? "–"}
        unit={span === null ? undefined : "days"}
        hint={
          span === null
            ? "no finished story has 10+ headlines yet"
            : `first to last headline, ${m.lifespanStories} finished ${m.lifespanStories === 1 ? "story" : "stories"} with 10+ headlines`
        }
      />
      <Tile label="Alerts" value={m.alerts} hint={`${m.alertsAlive} in the last 72 hours`} />
    </div>
  );
}

// ---------- Alive now ----------

const PILL = "inline-flex h-[22px] shrink-0 items-center border px-2 text-[12px] whitespace-nowrap";

function Pill({ age }: { age: AgePill }) {
  if (age.kind === "surging") return <span className={`${PILL} border-amber/40 bg-amber-dim text-amber`}>Surging</span>;
  if (age.kind === "new") return <span className={`${PILL} border-line-strong text-fg`}>New</span>;
  return <span className={`${PILL} border-line text-fg-3`}>{`Day ${age.day}${age.fading ? " · fading" : ""}`}</span>;
}

/** Headlines in each of the last three 24-hour blocks: three bars on a shared baseline. */
function ThreeBars({ spark }: { spark: [number, number, number] }) {
  const max = Math.max(...spark, 1);
  const H = 22;
  return (
    <svg
      role="img"
      aria-label={`Headlines per day, last three days: ${spark.join(", ")}`}
      width="34"
      height={H}
      viewBox={`0 0 34 ${H}`}
      className="shrink-0 text-fg-3"
    >
      {spark.map((v, i) => {
        const h = v === 0 ? 1 : Math.max(2, (v / max) * (H - 2));
        return <rect key={i} x={i * 12} y={H - h} width="10" height={h} fill="currentColor" opacity={i === 2 ? 1 : 0.6} />;
      })}
    </svg>
  );
}

function AliveRow({ story: s, href, fed }: { story: AliveStory; href: string; fed?: { n: number; moved: number } }) {
  return (
    <motion.li
      layout
      initial={{ opacity: 0, x: -12 }}
      animate={{ opacity: 1, x: 0 }}
      exit={{ opacity: 0 }}
      transition={{ type: "spring", stiffness: 380, damping: 34 }}
      className="relative"
    >
      {fed && (
        <motion.span
          aria-hidden
          initial={{ opacity: 0.35 }}
          animate={{ opacity: 0 }}
          transition={{ duration: 4, ease: "easeOut" }}
          className="pointer-events-none absolute inset-0 bg-success/20"
        />
      )}
      <Link
        href={href}
        className="relative grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-x-5 py-3.5 pr-1 pl-1 transition-colors hover:bg-surface-2"
      >
        <span className="min-w-0">
          <span className="line-clamp-2 text-[15px] leading-snug text-fg">{s.title ?? "Headline not found"}</span>
          <span className="mt-1 block text-[12px] text-fg-4">
            {s.headlines} {s.headlines === 1 ? "headline" : "headlines"} · {s.outlets} {s.outlets === 1 ? "outlet" : "outlets"}
            {fed && fed.moved > 0 && <span className="ml-2 text-success">▲ {fed.moved}</span>}
          </span>
          <AnimatePresence>
            {fed && (
              <motion.span
                initial={{ height: 0, opacity: 0 }}
                animate={{ height: "auto", opacity: 1 }}
                exit={{ height: 0, opacity: 0 }}
                className="mt-1.5 flex items-center gap-2 overflow-hidden text-[12px] text-success"
              >
                <span className="relative flex size-1.5 shrink-0">
                  <span className="absolute inline-flex size-full animate-ping rounded-full bg-success opacity-75" />
                  <span className="relative inline-flex size-1.5 rounded-full bg-success" />
                </span>
                <span className="shrink-0 font-medium">+{fed.n}</span>
                <span className="truncate text-fg-3">fed by “{s.latest.title ?? "a headline"}”</span>
              </motion.span>
            )}
          </AnimatePresence>
        </span>
        <ThreeBars spark={s.spark} />
        <span className="flex w-[116px] justify-end">
          <Pill age={s.age} />
        </span>
      </Link>
    </motion.li>
  );
}

/** Stories that gained headlines since the previous load, how many, and how far they moved up. */
function useFed(stories: AliveStory[]) {
  const prev = useRef<Map<string, { n: number; i: number }> | null>(null);
  const [fed, setFed] = useState<Map<string, { n: number; moved: number }>>(new Map());
  useEffect(() => {
    const before = prev.current;
    prev.current = new Map(stories.map((s, i) => [s.id, { n: s.headlines, i }]));
    if (!before) return;
    const next = new Map<string, { n: number; moved: number }>();
    stories.forEach((s, i) => {
      const b = before.get(s.id);
      const gained = s.headlines - (b?.n ?? 0);
      if (gained > 0) next.set(s.id, { n: gained, moved: b ? b.i - i : 0 });
    });
    if (!next.size) return;
    setFed(next);
    const t = setTimeout(() => setFed(new Map()), 12_000);
    return () => clearTimeout(t);
  }, [stories]);
  return fed;
}

export function AliveNow({ stories, alive, base }: { stories: AliveStory[]; alive: number; base: string }) {
  const fed = useFed(stories);
  return (
    <section>
      <SectionLabel
        action={
          <Link href={`${base}/stories`} className="text-[13px] text-fg-4 transition-colors hover:text-fg-2">
            View all in Stories
          </Link>
        }
      >
        Alive now · last 72 hours
      </SectionLabel>
      {stories.length ? (
        <>
          <ul className="divide-y divide-line border-y border-line">
            <AnimatePresence initial={false}>
              {stories.map((s) => (
                <AliveRow key={s.id} story={s} href={`${base}/stories/${s.id}`} fed={fed.get(s.id)} />
              ))}
            </AnimatePresence>
          </ul>
          {alive > stories.length && (
            <p className="mt-2 text-[12px] text-fg-4">
              Showing {stories.length} of {alive} alive stories, ranked by headlines in the last 24 hours.
            </p>
          )}
        </>
      ) : (
        <p className="border-y border-line py-8 text-center text-[13px] text-fg-3">No story has had a headline in the last 72 hours.</p>
      )}
    </section>
  );
}

// ---------- Charts (Recharts, styled for the dark theme) ----------

// Real colour in the charts. Amber stays reserved for "surging" and alerts.
const INCIDENT = "#1f66b3";
const COMMENTARY = "#b9d7f6";
const UNCLASSIFIED = "#3fb3a6";
const TICK = { fill: "var(--fg-3)", fontSize: 10.5, fontFamily: "var(--font-mono)" };
const TOOLTIP_BOX = "border border-line-strong bg-surface-4 px-3 py-2 text-[12px] text-fg-2 shadow-none";

// ---------- How long stories live ----------

const LINES: Record<LifecycleBehaviour["id"], { color: string }> = {
  spike: { color: "#f472b6" },
  burst: { color: "#2dd4bf" },
  tail: { color: "#a78bfa" },
};

type LifeTip = { active?: boolean; label?: number | string; payload?: { name?: string; value?: number; color?: string }[] };

function LifecycleTip({ active, label, payload }: LifeTip) {
  if (!active || !payload?.length) return null;
  return (
    <div className={TOOLTIP_BOX}>
      <p className="mb-1 text-fg">Day {label} since the first headline</p>
      {payload.map((p) => (
        <p key={p.name} className="flex justify-between gap-4 font-mono tabular-nums">
          <span style={{ color: p.color }}>{p.name}</span>
          <span>{Math.round((p.value ?? 0) * 100)}% of peak</span>
        </p>
      ))}
    </div>
  );
}

export function LifecycleChart({ data }: { data: Overview["lifecycle"] }) {
  const lines = data.behaviours.filter((b) => b.stories > 0);
  const DAYS = data.behaviours[0]?.curve.length ? data.behaviours[0].curve.length - 1 : 5;
  const rows = Array.from({ length: DAYS + 1 }, (_, age) => ({
    age,
    ...Object.fromEntries(data.behaviours.map((b) => [b.id, b.curve[age]])),
  }));
  const name = (b: LifecycleBehaviour) => `${b.label} · ${b.stories} ${b.stories === 1 ? "story" : "stories"}`;
  return (
    <section>
      <SectionLabel>How long stories live</SectionLabel>
      {!lines.length ? (
        <p className="border-y border-line py-8 text-center text-[13px] text-fg-3">No story has 10+ headlines yet.</p>
      ) : (
        <>
          <div
            role="img"
            aria-label={`Headlines per day since a story’s first headline, as a share of its peak day, for ${lines.map(name).join(", ")}`}
            className="h-[300px] w-full"
          >
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={rows} margin={{ top: 8, right: 8, bottom: 22, left: 0 }}>
                <CartesianGrid stroke="var(--line)" vertical={false} />
                {/* day 5: usually gone */}
                <ReferenceArea
                  x1={DAYS - 0.5}
                  x2={DAYS + 0.5}
                  fill="#7c8cc8"
                  fillOpacity={0.12}
                  ifOverflow="visible"
                  label={{ value: "usually gone", position: "insideTop", fill: "var(--fg-3)", fontSize: 10.5, fontFamily: "var(--font-mono)" }}
                />
                <XAxis
                  dataKey="age"
                  type="number"
                  domain={[0, DAYS + 0.5]}
                  ticks={rows.map((r) => r.age)}
                  tick={TICK}
                  axisLine={{ stroke: "var(--line-strong)" }}
                  tickLine={false}
                  label={{ value: "days since first headline", position: "bottom", offset: 2, fill: "var(--fg-4)", fontSize: 11 }}
                />
                <YAxis
                  domain={[0, 1]}
                  ticks={[0, 0.5, 1]}
                  tickFormatter={(v: number) => `${Math.round(v * 100)}%`}
                  tick={TICK}
                  axisLine={false}
                  tickLine={false}
                  width={40}
                />
                <Tooltip content={<LifecycleTip />} cursor={{ stroke: "var(--line-strong)" }} isAnimationActive={false} />
                <Legend
                  verticalAlign="bottom"
                  align="left"
                  iconType="plainline"
                  wrapperStyle={{ paddingTop: 14, paddingLeft: 40, fontSize: 12 }}
                  formatter={(v: string) => <span className="text-fg-2">{v}</span>}
                />
                {data.behaviours.map((b) => {
                  const c = LINES[b.id].color;
                  return (
                    <Line
                      key={b.id}
                      name={name(b)}
                      dataKey={b.id}
                      stroke={c}
                      strokeWidth={2}
                      dot={{ r: 3, fill: c, stroke: c }}
                      activeDot={{ r: 4.5, fill: c, stroke: "var(--bg)" }}
                      hide={!b.stories}
                      isAnimationActive={false}
                    />
                  );
                })}
              </LineChart>
            </ResponsiveContainer>
          </div>
          <p className="mt-2 text-[12px] text-fg-4">
            Headlines per day as a share of each story’s peak day. Stories with 10+ headlines only ({data.shaped} of {data.stories}).
          </p>
        </>
      )}
    </section>
  );
}

// ---------- News waves ----------

const PLOT_H = 160;
const utcTime = (iso: string) => `${iso.slice(11, 16)} UTC`;

/** "13 to 29 Nov", or "28 Nov to 3 Dec" across months. */
function rangeLabel(first: string, last: string) {
  const [d1, m1] = dayLabel(first, false).split(" ");
  const [d2, m2] = dayLabel(last, false).split(" ");
  if (first === last) return `${d1} ${m1}`;
  return m1 === m2 ? `${d1} to ${d2} ${m2}` : `${d1} ${m1} to ${d2} ${m2}`;
}

function WaveTip({ active, payload, asOf }: { active?: boolean; payload?: { payload: WaveDay }[]; asOf: string | null }) {
  const w = payload?.[0]?.payload;
  if (!active || !w) return null;
  const total = w.incident + w.commentary + w.unlabeled;
  return (
    <div className={TOOLTIP_BOX}>
      <p className="mb-1 text-fg">
        {dayLabel(w.day)}
        {w.partial && asOf && <span className="text-fg-4"> · data until {utcTime(asOf)}</span>}
      </p>
      <p className="font-mono tabular-nums">{total} headlines</p>
      <p className="font-mono tabular-nums">
        {w.incident} incident · {w.commentary} commentary
        {w.unlabeled > 0 && ` · ${w.unlabeled} not classified`}
      </p>
    </div>
  );
}

/** Left label of a row under the bars. */
const ROW_LABEL = "pr-3 text-[13px] text-fg-3";

export function WavesChart({ waves, meanNewInTop, asOf }: { waves: WaveDay[]; meanNewInTop: number | null; asOf: string | null }) {
  const n = waves.length;
  const step = n > 20 ? 2 : 1;
  const anyUnlabeled = waves.some((w) => w.unlabeled > 0);
  const partial = waves.find((w) => w.partial);
  // One grid for the label column and one column per day: the bars and the rows line up.
  const grid = "grid grid-cols-[var(--lab)_repeat(var(--n),minmax(0,1fr))]";
  const vars = { "--n": n } as CSSProperties;
  return (
    <section>
      <SectionLabel>{n ? `News waves · ${rangeLabel(waves[0].day, waves[n - 1].day)}` : "News waves"}</SectionLabel>
      <div className="relative [--lab:84px] sm:[--lab:100px]" style={vars}>
        <div
          role="img"
          aria-label={`Headlines per day, ${n} days, split into incident and commentary`}
          className="ml-[var(--lab)]"
          style={{ height: PLOT_H }}
        >
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={waves} margin={{ top: 4, right: 0, bottom: 0, left: 0 }} barCategoryGap="10%">
              <YAxis hide width={0} domain={[0, "dataMax"]} />
              <XAxis dataKey="day" hide />
              <Tooltip content={<WaveTip asOf={asOf} />} cursor={{ fill: "rgba(255,255,255,0.04)" }} isAnimationActive={false} />
              <Bar dataKey="incident" name="Incident" stackId="n" fill={INCIDENT} isAnimationActive={false} />
              <Bar dataKey="commentary" name="Commentary" stackId="n" fill={COMMENTARY} isAnimationActive={false} />
              <Bar dataKey="unlabeled" name="Not classified yet" stackId="n" fill={UNCLASSIFIED} isAnimationActive={false} />
            </BarChart>
          </ResponsiveContainer>
        </div>
        <p className={`pointer-events-none absolute left-0 w-[var(--lab)] text-[13px] text-fg-3`} style={{ top: PLOT_H - 22, ...vars }}>
          Headlines
        </p>

        <div className={`${grid} mt-2 items-center border-t border-line`} style={vars}>
          <p className={`${ROW_LABEL} py-2`}>Day</p>
          {waves.map((w, i) => (
            <p key={w.day} className="py-2 text-center font-mono text-[11.5px] text-fg-3 tabular-nums">
              {i % step === 0 || i === n - 1 ? `${Number(w.day.slice(8))}${w.partial ? "*" : ""}` : ""}
            </p>
          ))}
          <p className={ROW_LABEL}>Alerts</p>
          {waves.map((w) => (
            <p key={w.day} className="flex justify-center py-1 text-center font-mono text-[11.5px] tabular-nums">
              {w.alerts ? (
                <span className="min-w-[1.6em] max-w-full bg-amber-dim px-1 py-0.5 text-amber">{w.alerts}</span>
              ) : (
                <span className="py-0.5 text-fg-4">–</span>
              )}
            </p>
          ))}
          <p className={`${ROW_LABEL} py-2`}>New in top 10</p>
          {waves.map((w) => (
            <p key={w.day} className={`py-2 text-center font-mono text-[11.5px] tabular-nums ${w.newInTop === null ? "text-fg-4" : "text-fg-2"}`}>
              {w.newInTop === null ? "–" : Math.round(w.newInTop * 100)}
            </p>
          ))}
        </div>
      </div>

      <ul className="mt-3 flex flex-wrap gap-x-5 gap-y-1.5 text-[12px] text-fg-2">
        <li className="flex items-center gap-2">
          <span className="h-3 w-3" style={{ background: INCIDENT }} /> Incident headlines
        </li>
        <li className="flex items-center gap-2">
          <span className="h-3 w-3" style={{ background: COMMENTARY }} /> Commentary
        </li>
        {anyUnlabeled && (
          <li className="flex items-center gap-2">
            <span className="h-3 w-3" style={{ background: UNCLASSIFIED }} /> Not classified yet
          </li>
        )}
        {partial && (
          <li>
            * {dayLabel(partial.day, false)} is a partial day{asOf && `, data until ${utcTime(asOf)}`}
          </li>
        )}
      </ul>
      {meanNewInTop !== null && (
        <p className="mt-2 text-[12px] text-fg-4">On average {Math.round(meanNewInTop * 100)}% of the daily top 10 is new.</p>
      )}
    </section>
  );
}
