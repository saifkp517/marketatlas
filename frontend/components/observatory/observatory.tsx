"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { Check, X } from "lucide-react";
import { Seg, Skeleton } from "@/components/analytics/kit";
import { RANGES, num, pct } from "@/lib/analytics";
import { buildModel, frameAt, HOUR, isActive, useObservatory, useShared, utcLabel, type Frame, type Model, type Observatory } from "@/lib/observatory";
import { ShareButton } from "@/components/share-button";
import { mono } from "@/lib/ui";
import { BrowsePanel } from "./browse";
import { DisplacementPanel, StreamPanel, streamData } from "./flows";
import { HeatmapPanel } from "./heatmap";
import { NetworkPanel } from "./network";
import { LifespanPanel, MomentumPanel, SurvivalPanel } from "./objects";
import { EmptyNote, Frame as Panel, Insufficient, Stat } from "./parts";
import { Scrubber, type Speed } from "./scrubber";

type RangeId = (typeof RANGES)[number]["id"];
const RANGE_KEY = "stories:range";
const STEP_MS = 650;

function useRangeParam(): [RangeId, (r: RangeId) => void] {
  const [range, setRange] = useState<RangeId>("all");
  useEffect(() => {
    try {
      const saved = new URLSearchParams(window.location.search).get("range") ?? window.localStorage.getItem(RANGE_KEY);
      if (saved && RANGES.some((r) => r.id === saved)) queueMicrotask(() => setRange(saved as RangeId));
    } catch {
      /* storage blocked: keep the default */
    }
  }, []);
  return [
    range,
    (r) => {
      setRange(r);
      try {
        window.localStorage.setItem(RANGE_KEY, r);
        const u = new URL(window.location.href);
        u.searchParams.set("range", r);
        u.searchParams.delete("at");
        window.history.replaceState(null, "", u);
      } catch {
        /* ignore */
      }
    },
  ];
}

/**
 * The Stories section: every story as a measurable object that emerges, grows, peaks and ends,
 * replayable frame by frame. One aggregate (GET observatory) feeds every panel; each frame is
 * derived from headlines before its moment only (lib/observatory-frame.ts).
 */
export function StoriesObservatory({ orgId, projectId, base }: { orgId: string; projectId: string; base: string }) {
  const [range, setRange] = useRangeParam();
  const { data, error, loading } = useObservatory(orgId, projectId, range);
  const d = data?.status === "ready" ? data : null;
  const m = useMemo(() => (d ? buildModel(d) : null), [d]);
  if (error && !data)
    return (
      <p role="alert" className="text-[13px] text-danger">
        {error}
      </p>
    );
  return (
    <div className="space-y-7">
      {!data ? (
        <>
          <Skeleton h={88} />
          <Skeleton h={320} />
        </>
      ) : data.status === "empty" ? (
        <EmptyNote title="No data">This project has no clustered headlines yet.</EmptyNote>
      ) : data.status === "insufficient" ? (
        <>
          <RangeBar range={range} setRange={setRange} />
          <Insufficient need={data.need} />
        </>
      ) : (
        m && <Replay key={`${range}|${d!.frame.asOf}`} m={m} range={range} setRange={setRange} loading={loading} orgId={orgId} projectId={projectId} base={base} />
      )}
    </div>
  );
}

function RangeBar({ range, setRange }: { range: RangeId; setRange: (r: RangeId) => void }) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
      <span className="text-[12px] text-fg-3">Time range</span>
      <Seg label="Time range" value={range} onChange={setRange} options={RANGES.map((r) => ({ id: r.id, label: r.label }))} />
    </div>
  );
}

function Replay({
  m,
  range,
  setRange,
  loading,
  orgId,
  projectId,
  base,
}: {
  m: Model;
  range: RangeId;
  setRange: (r: RangeId) => void;
  loading: boolean;
  orgId: string;
  projectId: string;
  base: string;
}) {
  const router = useRouter();
  const K = m.d.frame.frames;
  const [k, setK] = useState(() => {
    try {
      const at = Date.parse(new URLSearchParams(window.location.search).get("at") ?? "");
      if (!isNaN(at)) for (let i = 0; i < K; i++) if (m.frameEnd(i) >= at) return i;
    } catch {
      /* server render */
    }
    return K - 1;
  });
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState<Speed>(1);
  const [focus, setFocus] = useState<number | null>(null);

  useEffect(() => {
    if (!playing) return;
    const id = setInterval(() => {
      setK((x) => {
        if (x >= K - 1) {
          setPlaying(false);
          return x;
        }
        return x + 1;
      });
    }, STEP_MS / speed);
    return () => clearInterval(id);
  }, [playing, speed, K]);

  // keep the moment in the URL (not while playing) so a link reopens it
  useEffect(() => {
    if (playing) return;
    try {
      const u = new URL(window.location.href);
      if (k === K - 1) u.searchParams.delete("at");
      else u.searchParams.set("at", new Date(m.frameEnd(k)).toISOString());
      window.history.replaceState(null, "", u);
    } catch {
      /* ignore */
    }
  }, [k, K, m, playing]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (el.closest("input, textarea, select, [role=slider]")) return;
      if (e.key === " ") {
        e.preventDefault();
        setPlaying((p) => {
          if (!p && k === K - 1) setK(0);
          return !p;
        });
      } else if (e.key === "ArrowLeft") setK((x) => Math.max(0, x - 1));
      else if (e.key === "ArrowRight") setK((x) => Math.min(K - 1, x + 1));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [k, K]);

  const f = useMemo(() => frameAt(m, k), [m, k]);
  const s = useMemo(() => streamData(m, f), [m, f]);
  const latest = k === K - 1;
  const shared = useShared();
  // a shared view links nowhere else: it serves only itself
  const href = (i: number) => (shared ? null : `${base}/stories/${m.d.stories[i].id}${latest ? "" : `?asOf=${encodeURIComponent(new Date(f.t).toISOString())}`}`);
  const open = (i: number) => {
    const h = href(i);
    if (h) router.push(h);
  };

  return (
    <>
      <div className="sticky top-0 z-20 -mx-1 border-b border-line bg-bg/95 px-1 pt-2.5 pb-3 backdrop-blur">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
          {shared ? (
            <p className="text-[12px] text-fg-3">
              Shared view · range <span className="text-fg">{m.d.meta.range}</span> · frozen at {utcLabel(m.asOf)} UTC
            </p>
          ) : (
            <RangeBar range={range} setRange={setRange} />
          )}
          <p className="flex items-center text-[12px] text-fg-4">
            {loading ? "Loading range…" : `${utcLabel(m.windowStart)} to ${utcLabel(m.asOf)} UTC · ${m.d.stories.length.toLocaleString("en-GB")} stories in view`}
            <Link href="#browse" className="ml-3 text-fg-3 hover:text-fg">
              Browse ↓
            </Link>
            {!shared && (
              <span className="ml-3">
                <ShareButton
                  orgId={orgId}
                  projectId={projectId}
                  what="this dashboard"
                  target={{ type: "observatory", params: { range, at: latest ? null : new Date(f.t).toISOString() } }}
                />
              </span>
            )}
          </p>
        </div>
        <Scrubber m={m} k={k} setK={setK} playing={playing} setPlaying={setPlaying} speed={speed} setSpeed={setSpeed} />
      </div>

      <FrameKpis m={m} f={f} />
      <StreamPanel m={m} f={f} s={s} focus={focus} setFocus={setFocus} orgId={orgId} projectId={projectId} />
      <div className="grid gap-x-10 gap-y-8 xl:grid-cols-2">
        <MomentumPanel m={m} f={f} focus={focus} orgId={orgId} projectId={projectId} />
        <DisplacementPanel m={m} f={f} s={s} focus={focus} orgId={orgId} projectId={projectId} />
      </div>
      <LifespanPanel m={m} f={f} focus={focus} onOpen={open} />
      <div className="grid gap-x-10 gap-y-8 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <NetworkPanel m={m} f={f} focus={focus} onOpen={open} />
        <SurvivalPanel m={m} f={f} />
      </div>
      <HeatmapPanel m={m} f={f} focus={focus} orgId={orgId} projectId={projectId} />
      <div className="grid gap-x-10 gap-y-8 xl:grid-cols-2">
        <LeadLagPanel d={m.d} />
        <DataNotes m={m} f={f} />
      </div>
      <BrowsePanel m={m} f={f} href={href} />
    </>
  );
}

function FrameKpis({ m, f }: { m: Model; f: Frame }) {
  const real = f.states.filter((s) => s.phase !== "merged" && s.n >= 2);
  const active = real.filter((s) => isActive(s.phase));
  const emerging = real.filter((s) => s.phase === "emerging").length;
  const endedInRange = real.filter((s) => (s.phase === "inactive" || s.phase === "unobserved") && s.lastAt >= m.windowStart).length;
  const day = real.reduce((a, s) => a + s.v24, 0);
  const lead = [...active].sort((a, b) => b.v24 - a.v24)[0];
  const allDay = f.states.filter((s) => s.phase !== "merged").reduce((a, s) => a + s.v24, 0);
  const cov = m.coverage(m.windowStart, f.t);
  return (
    <section aria-label="This moment" className="grid grid-cols-2 gap-px border-y border-line bg-line md:grid-cols-3 xl:grid-cols-6">
      <Stat label="Active stories" value={num(active.length)} basis="inferred" hint={`2+ headlines, one in the last ${m.d.config.inactiveHours}h`} />
      <Stat label="Emerging" value={num(emerging)} basis="inferred" hint="first headline under 12h ago" />
      <Stat label="Ended in range" value={num(endedInRange)} basis="inferred" hint={`quiet ${m.d.config.inactiveHours}h+ with files ingested`} />
      <Stat label="Story headlines, 24h" value={num(day)} basis="measured" hint={`of ${num(allDay)}; the rest are single-headline clusters`} />
      <Stat label="Top story’s share, 24h" value={lead && allDay ? pct(lead.v24 / allDay) : "–"} basis="measured" hint={lead ? `“${m.d.stories[lead.i].title.slice(0, 40)}…”` : "no active story"} />
      <Stat
        label="Ingest coverage"
        value={cov === null ? "–" : pct(cov, cov < 0.995 ? 1 : 0)}
        basis="measured"
        hint={cov === null ? "not recorded for this project" : "of GDELT files in the range so far"}
      />
    </section>
  );
}

function LeadLagPanel({ d }: { d: Observatory }) {
  const ll = d.leadLag;
  return (
    <Panel
      id="lead-lag"
      title="Lead–lag · which coverage moves first"
      basis={["estimate"]}
      note={`Checked over the whole range up to ${utcLabel(d.frame.asOf)} UTC, not per replay frame. A lead–lag matrix would cross-correlate stories’ headline counts at shifted hours. It is withheld, not approximated: a matrix from short, unvalidated groupings would read as findings it cannot support.`}
    >
      <div role="status" className="border border-dashed border-line-strong px-5 py-5">
        <p className={mono}>Insufficient data · not shown</p>
        <p className="mt-1.5 max-w-[62ch] text-[13px] leading-relaxed text-fg-2">Needs {ll.need}.</p>
        <ul className="mt-3 space-y-2.5">
          {ll.checks.map((c) => (
            <li key={c.label} className="flex gap-2.5 text-[12.5px] leading-relaxed">
              <span className={`mt-0.5 shrink-0 ${c.met ? "text-success" : "text-danger"}`} aria-label={c.met ? "met" : "not met"}>
                {c.met ? <Check size={14} strokeWidth={2} /> : <X size={14} strokeWidth={2} />}
              </span>
              <span>
                <span className="text-fg">{c.label}.</span> <span className="text-fg-3">{c.detail}</span>
              </span>
            </li>
          ))}
        </ul>
      </div>
    </Panel>
  );
}

function DataNotes({ m, f }: { m: Model; f: Frame }) {
  const cov = m.d.coverage;
  let gapHours = 0;
  let missing = 0;
  const hEnd = Math.min(cov.expected.length, Math.ceil((f.t - m.origin) / HOUR));
  const hStart = Math.max(0, Math.floor((m.windowStart - m.origin) / HOUR));
  for (let h = hStart; h < hEnd; h++) {
    gapHours += Math.max(0, cov.expected[h] - Math.min(cov.ok[h], cov.expected[h])) / 4;
    missing += cov.missing[h];
  }
  return (
    <Panel id="data" title="How this is measured" basis={["measured"]}>
      <ul className="space-y-2.5 text-[12.5px] leading-relaxed text-fg-3">
        <li>
          <span className="text-fg">No hindsight.</span> Each frame is rebuilt from the headlines published before its moment: a story’s size,
          phase, colour and position never use later headlines. Story membership is what the clustering assigned when each headline arrived; a
          nightly merge only counts from the moment it happened.
        </li>
        <li>
          <span className="text-fg">Missing data vs silence.</span>{" "}
          {cov.recorded
            ? `${num(Math.round(gapHours * 10) / 10)} hours of GDELT files are missing in the range so far (${num(missing)} files GDELT did not have, the rest not ingested). They are hatched in red; a story that goes quiet across them is “unobserved”, not ended.`
            : "This project did not record which GDELT files were ingested, so gaps cannot be told from quiet periods."}
        </li>
        {m.d.reconstruction.map((r) => (
          <li key={r.id}>
            <span className="text-fg">Merge history.</span> “{r.title.slice(0, 70)}” was merged into another story at {utcLabel(r.mergedAt)} UTC.{" "}
            {r.exact
              ? `All ${r.recovered} of its headlines were recovered from the saved rankings and hourly snapshots, so before the merge both stories are shown as they were.`
              : `${r.recovered} of its ${r.expected ?? "?"} headlines were recovered from the saved rankings and hourly snapshots; the other ${Math.max(0, (r.expected ?? r.recovered) - r.recovered)} are shown under the surviving story before the merge.`}
          </li>
        ))}
        <li>
          <span className="text-fg">Volume is not frequency.</span> Headline counts measure how much was written, including near-copies of syndicated
          wire stories, not how many events occurred. Similarity is wording, not causality.
        </li>
        <li>
          <span className="text-fg">Known limits of the clusters.</span> A story stops taking headlines {m.d.config.attachCapHours}h after its first,
          so a long-running situation appears as a series of stories; large stories can absorb follow-up developments. Each story page shows its
          drift from the founding headline so this is visible, not hidden.
        </li>
      </ul>
    </Panel>
  );
}
