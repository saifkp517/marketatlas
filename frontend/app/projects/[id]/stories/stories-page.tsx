"use client";

import { StoriesObservatory } from "@/components/observatory/observatory";
import { ProjectFrame } from "../project-frame";

export function StoriesPage() {
  return <ProjectFrame>{({ orgId, project, base }) => <StoriesObservatory orgId={orgId} projectId={project.id} base={base} />}</ProjectFrame>;
}
