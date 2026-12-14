import { Suspense } from "react";
import { ChainGraphPage } from "./chain-page";

// useParams is runtime-only, so the client part sits inside Suspense.
export default function Page() {
  return (
    <Suspense>
      <ChainGraphPage />
    </Suspense>
  );
}
