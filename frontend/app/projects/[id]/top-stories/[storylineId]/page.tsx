import { Suspense } from "react";
import { StorylinePage } from "./storyline-page";

// useParams is runtime-only, so the client part sits inside Suspense.
export default function Page() {
  return (
    <Suspense>
      <StorylinePage />
    </Suspense>
  );
}
