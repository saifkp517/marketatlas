import { Suspense } from "react";
import { SetupPage } from "./setup-editor";

// useParams is runtime-only, so the client part sits inside Suspense.
export default function Page() {
  return (
    <Suspense>
      <SetupPage />
    </Suspense>
  );
}
