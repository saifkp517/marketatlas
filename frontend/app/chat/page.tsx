import { Suspense } from "react";
import { ChatScreen } from "./chat-screen";

// useSearchParams is runtime-only, so the client part sits inside Suspense.
export default function Page() {
  return (
    <Suspense>
      <ChatScreen />
    </Suspense>
  );
}
