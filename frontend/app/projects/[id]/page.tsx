import { Suspense } from "react";
import { ProjectChat } from "./project-chat";

// A project is its chat: the steward opens with the latest brief, and charts show inside its
// replies. (project-page.tsx, the old Overview, now only renders on shared project links.)
export default function Page() {
  return (
    <Suspense>
      <ProjectChat />
    </Suspense>
  );
}
