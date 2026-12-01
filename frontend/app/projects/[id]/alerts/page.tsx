import { Suspense } from "react";
import { AlertsPage } from "./alerts-page";

// useParams is runtime-only, so the client part sits inside Suspense.
export default function Page() {
  return (
    <Suspense>
      <AlertsPage />
    </Suspense>
  );
}
