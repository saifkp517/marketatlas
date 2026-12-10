import { Suspense } from "react";
import { ProgressionPage } from "./progression-page";

// useParams is runtime-only, so the client part sits inside Suspense.
export default function Page() {
  return (
    <Suspense>
      <ProgressionPage />
    </Suspense>
  );
}
