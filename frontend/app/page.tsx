"use client";

import { useSearchParams } from "next/navigation";
import { Suspense } from "react";
import { AppShell } from "@/components/app-shell";
import { ChatPage } from "@/components/agent-chat";

// The home page is the chat: people say what they want to follow and the steward plans it with
// them. (The docked chat slider is switched off for now: DOCK_ENABLED in chat-dock.tsx.)
export default function Home() {
  return (
    <Suspense>
      <HomeChat />
    </Suspense>
  );
}

function HomeChat() {
  const project = useSearchParams().get("project");
  return <AppShell bleed>{() => <ChatPage projectParam={project} />}</AppShell>;
}
