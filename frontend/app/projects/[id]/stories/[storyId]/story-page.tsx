"use client";

import { useParams, useSearchParams } from "next/navigation";
import { StoryWorkspace } from "@/components/observatory/story";
import { ProjectFrame } from "../../project-frame";

export function StoryPage() {
  return <ProjectFrame>{({ orgId, project, base }) => <Story orgId={orgId} projectId={project.id} base={base} />}</ProjectFrame>;
}

// One story as an investigation workspace; ?asOf= (from a replay frame) shows it as it stood then.
function Story({ orgId, projectId, base }: { orgId: string; projectId: string; base: string }) {
  const { storyId } = useParams<{ storyId: string }>();
  const asOf = useSearchParams().get("asOf");
  return <StoryWorkspace key={`${storyId}|${asOf}`} orgId={orgId} projectId={projectId} storyId={storyId} asOf={asOf} base={base} />;
}
