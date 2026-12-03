"use client";

import {
  AliveNow,
  BackfillStrip,
  LifecycleChart,
  MetricRow,
  OverviewSkeleton,
  WavesChart,
  useBackfill,
} from "@/components/overview";
import { useEffect } from "react";
import { useIntel, type Overview as OverviewData } from "@/lib/intel";
import { ProjectFrame, type ProjectContext } from "./project-frame";

export function ProjectPage() {
  return <ProjectFrame>{(ctx) => <Overview {...ctx} />}</ProjectFrame>;
}

// Overview tab: how stories live, the daily waves of news and what is alive now, all computed
// from this project's own data. During a backfill they show what is in so far, refreshed as
// days land, under the strip with the real progress.
function Overview({ orgId, project, base, refreshSummary }: ProjectContext) {
  const { data, error, reload } = useIntel<OverviewData>(orgId, `/projects/${project.id}/overview`);
  const backfill = useBackfill(orgId, project.id, () => {
    reload();
    refreshSummary();
  });

  // Collecting live: pick up each new 15-minute file without a reload.
  const live = !!backfill && backfill.state !== "paused" && backfill.state !== "draft";
  useEffect(() => {
    if (!live) return;
    const t = setInterval(() => {
      reload();
      refreshSummary();
    }, 30_000);
    return () => clearInterval(t);
  }, [live, reload, refreshSummary]);

  return (
    <div className="space-y-6">
      <BackfillStrip progress={backfill} />
      {!data && !error ? (
        <OverviewSkeleton />
      ) : error ? (
        <p role="alert" className="text-[13px] text-danger">
          {error}
        </p>
      ) : !data || data.status === "empty" ? (
        <p className="py-10 text-center text-[13px] text-fg-3">Backfill hasn’t reached this project.</p>
      ) : (
        <>
          <MetricRow metrics={data.metrics} />
          <div className="grid gap-x-10 gap-y-8 lg:grid-cols-2">
            <LifecycleChart data={data.lifecycle} />
            <WavesChart waves={data.waves} meanNewInTop={data.meanNewInTop} asOf={data.asOf} />
          </div>
          <AliveNow stories={data.alive} alive={data.metrics.alive} base={base} />
        </>
      )}
    </div>
  );
}
