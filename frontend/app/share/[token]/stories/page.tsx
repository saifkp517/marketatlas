import { Suspense } from "react";
import { StoriesPage } from "@/app/projects/[id]/stories/stories-page";
import { SharedView } from "../shared-view";

// A project link's Stories tab.
export default function Page() {
  return (
    <Suspense>
      <SharedView page={<StoriesPage />} />
    </Suspense>
  );
}
