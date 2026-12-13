"use client";

import { useMemo } from "react";
import { AnomalyPanel } from "@/components/analytics/anomaly";
import { EntitiesPanel } from "@/components/analytics/entities";
import { EventsPanel } from "@/components/analytics/events";
import { GeographyPanel } from "@/components/analytics/geography";
import { AxProvider, Skeleton, type Ax } from "@/components/analytics/kit";
import { SourcesPanel } from "@/components/analytics/sources";
import { StreamPanel, streamData } from "@/components/observatory/flows";
import { MomentumPanel } from "@/components/observatory/objects";
import { EmptyNote } from "@/components/observatory/parts";
import { StoryInline } from "@/components/observatory/story";
import { RANGES, type RangeId } from "@/lib/analytics";
import type { ChartSpec } from "@/lib/chat";
import { buildModel, frameAt, useObservatory } from "@/lib/observatory";

// The app's chart panels drawn inside a chat reply: the steward's chart tools say which panel and
// window (ChartSpec), and the panel loads its own data as it does on a project page.

const asRange = (r?: string): RangeId => (RANGES.some((x) => x.id === r) ? (r as RangeId) : r === "14d" || r === "30d" ? "all" : "7d");

export function ChatChart({ c, orgId, projectId }: { c: ChartSpec; orgId: string; projectId: string }) {
  const base = `/projects/${projectId}`;
  const ax: Ax = { orgId, projectId, range: asRange(c.range), live: false, base };
  return (
    <figure className="not-prose my-4 min-w-0 [&_a]:text-inherit">
      {c.panel === "story" && c.storyId ? (
        <StoryInline orgId={orgId} projectId={projectId} storyId={c.storyId} base={base} />
      ) : c.panel === "momentum" || c.panel === "lifecycle" ? (
        <ObservatoryChart panel={c.panel} orgId={orgId} projectId={projectId} range={ax.range} />
      ) : (
        <AxProvider value={ax}>
          {c.panel === "anomaly" && <AnomalyPanel />}
          {c.panel === "events" && <EventsPanel />}
          {c.panel === "entities" && <EntitiesPanel />}
          {c.panel === "geography" && <GeographyPanel />}
          {c.panel === "sources" && <SourcesPanel />}
        </AxProvider>
      )}
    </figure>
  );
}

/** Momentum and lifecycle read the stories aggregate; drawn at its latest moment. */
function ObservatoryChart({ panel, orgId, projectId, range }: { panel: "momentum" | "lifecycle"; orgId: string; projectId: string; range: RangeId }) {
  const { data, error } = useObservatory(orgId, projectId, range);
  const d = data?.status === "ready" ? data : null;
  const m = useMemo(() => (d ? buildModel(d) : null), [d]);
  const f = useMemo(() => (m ? frameAt(m, m.d.frame.frames - 1) : null), [m]);
  const s = useMemo(() => (m && f ? streamData(m, f) : null), [m, f]);
  if (error && !data) return <p className="text-[12.5px] text-fg-4">Couldn&apos;t load this chart.</p>;
  if (!data) return <Skeleton h={260} />;
  if (!m || !f || !s) return <EmptyNote title="Not enough data">This project has too few clustered headlines for this chart yet.</EmptyNote>;
  return panel === "momentum" ? (
    <MomentumPanel m={m} f={f} focus={null} orgId={orgId} projectId={projectId} />
  ) : (
    <StreamPanel m={m} f={f} s={s} focus={null} setFocus={() => {}} orgId={orgId} projectId={projectId} />
  );
}
