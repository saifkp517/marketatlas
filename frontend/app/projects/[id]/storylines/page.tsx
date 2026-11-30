import { Suspense } from "react";
import { StorylinesPage } from "./storylines-page";

// useParams is runtime-only, so the client part sits inside Suspense.
export default function Page() {
  return (
    <Suspense>
      <StorylinesPage />
    </Suspense>
  );
}
