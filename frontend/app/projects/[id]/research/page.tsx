import { Suspense } from "react";
import { ResearchPage } from "./research-page";

// useParams is runtime-only, so the client part sits inside Suspense.
export default function Page() {
  return (
    <Suspense>
      <ResearchPage />
    </Suspense>
  );
}
