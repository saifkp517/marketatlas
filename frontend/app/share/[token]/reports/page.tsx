import { Suspense } from "react";
import { ReportsPage } from "@/app/projects/[id]/reports/reports-page";
import { SharedView } from "../shared-view";

// A project link's Reports tab.
export default function Page() {
  return (
    <Suspense>
      <SharedView page={<ReportsPage />} />
    </Suspense>
  );
}
