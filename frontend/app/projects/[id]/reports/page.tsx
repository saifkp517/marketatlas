import { Suspense } from "react";
import { ReportsPage } from "./reports-page";

// useParams is runtime-only, so the client part sits inside Suspense.
export default function Page() {
  return (
    <Suspense>
      <ReportsPage />
    </Suspense>
  );
}
