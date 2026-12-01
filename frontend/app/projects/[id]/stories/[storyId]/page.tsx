import { Suspense } from "react";
import { StoryPage } from "./story-page";

// useParams is runtime-only, so the client part sits inside Suspense.
export default function Page() {
  return (
    <Suspense>
      <StoryPage />
    </Suspense>
  );
}
