import { Suspense } from "react";
import { WatchPage } from "./watch-page";

export const metadata = { title: "Watch · MarketAtlas" };

// useParams is runtime-only, so the client part sits inside Suspense.
export default function Page() {
  return (
    <Suspense>
      <WatchPage />
    </Suspense>
  );
}
