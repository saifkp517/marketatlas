import { Suspense } from "react";
import { StoryPage } from "@/app/projects/[id]/stories/[storyId]/story-page";
import { SharedView } from "../../shared-view";

// One story inside a project link.
export default function Page() {
  return (
    <Suspense>
      <SharedView page={<StoryPage />} />
    </Suspense>
  );
}
