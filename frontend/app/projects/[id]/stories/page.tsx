import { Suspense } from "react";
import { StoriesPage } from "./stories-page";

// useParams is runtime-only, so the client part sits inside Suspense.
export default function Page() {
  return (
    <Suspense>
      <StoriesPage />
    </Suspense>
  );
}
