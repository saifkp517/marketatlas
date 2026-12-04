import { Suspense } from "react";
import { SharedView } from "./shared-view";

// useParams is runtime-only, so the client part sits inside Suspense.
export default function Page() {
  return (
    <Suspense>
      <SharedView />
    </Suspense>
  );
}
