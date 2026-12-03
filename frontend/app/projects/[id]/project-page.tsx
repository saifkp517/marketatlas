"use client";

import { Dashboard } from "@/components/analytics/dashboard";
import { ProjectFrame, type ProjectContext } from "./project-frame";

export function ProjectPage() {
  return <ProjectFrame>{(ctx) => <Overview {...ctx} />}</ProjectFrame>;
}

// Overview tab: an analytical workspace for the project's news. Collection status and play/pause
// on top, one time range for everything, then the aggregates (backend/src/pipeline/analytics).
function Overview({ orgId, project, refreshSummary }: ProjectContext) {
  return <Dashboard orgId={orgId} project={project} refreshSummary={refreshSummary} />;
}
