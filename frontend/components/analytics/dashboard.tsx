"use client";

import { useEffect, useState } from "react";
import { Pause, Play } from "lucide-react";
import { BackfillStrip, useBackfill } from "@/components/overview";
import { BucketStrip } from "@/components/bucket-strip";
import { RANGES, useChart, type RangeId, type Summary } from "@/lib/analytics";
import { dayLabel } from "@/lib/intel";
import { setCollecting, type Project } from "@/lib/projects";
import { AnomalyPanel } from "./anomaly";
import { ConfigDrawer } from "./config-drawer";
import { EntitiesPanel } from "./entities";
import { EventsPanel } from "./events";
import { GeographyPanel } from "./geography";
import { HistoryPanel } from "./history";
import { Kpis } from "./kpis";
import { AxProvider, Seg, refreshMs, type Ax } from "./kit";
import { NarrativePanel } from "./narrative";
import { SourcesPanel } from "./sources";
import { StructurePanel } from "./structure";
import { TopicsPanel } from "./topics";

const RANGE_KEY = "overview:range";

function useRange(): [RangeId, (r: RangeId) => void] {
  const [range, setRange] = useState<RangeId>("7d");
  // Restore the last choice after mount (storage is not there on the server).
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
        window.history.replaceState(null, "", u);
      } catch {
        /* ignore */
      }
    },
  ];
}

const utc = (iso: string) => `${dayLabel(iso, false)}, ${iso.slice(11, 16)} UTC`;

/**
 * The Overview of a project: collection status, one global time range, key figures, and ten
 * analytical panels in order of importance. Every panel loads its own aggregate from
 * GET analytics/* (never raw headlines) and says what it is measuring, estimating or inferring.
 */
export function Dashboard({
  orgId,
  project,
  base,
  readOnly,
  refreshSummary,
}: {
  orgId: string;
  project: Project;
  base: string;
  readOnly: boolean;
  refreshSummary: () => void;
}) {
  const [range, setRange] = useRange();
  const [progress, reloadProgress] = useBackfill(orgId, project.id, refreshSummary);
  const live = !!progress && progress.state !== "paused" && progress.state !== "draft";
  const ax: Ax = { orgId, projectId: project.id, range, live, base };
  const summary = useChart<Summary>(orgId, project.id, "summary", range, {}, refreshMs(ax));
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!live) return;
    const t = setInterval(refreshSummary, 60_000);
    return () => clearInterval(t);
  }, [live, refreshSummary]);

  const paused = progress?.state === "paused";
  const s = summary.data?.status === "ready" ? summary.data : null;
  const toggle = !readOnly && progress && progress.state !== "draft" && (
    <button
      type="button"
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        await setCollecting(orgId, project.id, paused);
        reloadProgress();
        setBusy(false);
      }}
      aria-label={paused ? "Resume collection" : "Pause collection"}
      title={paused ? "Resume collection" : "Pause collection"}
      className="grid h-6 w-6 place-items-center rounded-md border border-line text-fg-3 transition-colors hover:border-line-strong hover:text-fg disabled:opacity-50"
    >
      {paused ? <Play size={11} strokeWidth={2} /> : <Pause size={11} strokeWidth={2} />}
    </button>
  );

  return (
    <AxProvider value={ax}>
      <div className="space-y-4">
        <BackfillStrip progress={progress} action={toggle} />
        <BucketStrip orgId={orgId} projectId={project.id} />

        <div className="sticky top-0 z-20 -mx-1 flex flex-wrap items-center justify-between gap-x-6 gap-y-2 rounded-xl bg-surface/90 px-1 py-2 backdrop-blur">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <span className="text-[12px] text-fg-3" id="range-label">
              Time range
            </span>
            <Seg label="Time range" value={range} onChange={setRange} options={RANGES.map((r) => ({ id: r.id, label: r.label }))} />
          </div>
          <p className="text-[12px] text-fg-4" aria-live="polite">
            {s ? `${utc(s.meta.from)} to ${utc(s.meta.to)}` : "Loading range…"}
            {s?.meta.prev && ` · compared with the ${Math.round((new Date(s.meta.to).getTime() - new Date(s.meta.from).getTime()) / 3_600_000)} hours before`}
          </p>
        </div>

        {!readOnly && <ConfigDrawer orgId={orgId} project={project} progress={progress} reloadProgress={reloadProgress} />}

        <Kpis chart={summary} />
        <AnomalyPanel />
        <TopicsPanel />
        <div className="grid gap-4 xl:grid-cols-2">
          <EventsPanel />
          <HistoryPanel />
        </div>
        <StructurePanel />
        <GeographyPanel />
        <EntitiesPanel />
        <div className="grid gap-4 xl:grid-cols-2">
          <SourcesPanel />
          <NarrativePanel />
        </div>
      </div>
    </AxProvider>
  );
}
