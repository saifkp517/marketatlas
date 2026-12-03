import { Suspense } from "react";
import { SettingsPage } from "./settings-page";

// useParams is runtime-only, so the client part sits inside Suspense.
export default function Page() {
  return (
    <Suspense>
      <SettingsPage />
    </Suspense>
  );
}
