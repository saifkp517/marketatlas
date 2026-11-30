import { Suspense } from "react";
import { AskPage } from "./ask-page";

// useParams is runtime-only, so the client part sits inside Suspense.
export default function Page() {
  return (
    <Suspense>
      <AskPage />
    </Suspense>
  );
}
