import { Suspense } from "react";
import { ProjectPage } from "./project-page";

// useParams is runtime-only, so the client part sits inside Suspense.
export default function Page() {
  return (
    <Suspense>
      <ProjectPage />
    </Suspense>
  );
}
