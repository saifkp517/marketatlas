import { Suspense } from "react";
import { AlertsPage } from "@/app/projects/[id]/alerts/alerts-page";
import { SharedView } from "../shared-view";

// A project link's Alerts tab.
export default function Page() {
  return (
    <Suspense>
      <SharedView page={<AlertsPage />} />
    </Suspense>
  );
}
