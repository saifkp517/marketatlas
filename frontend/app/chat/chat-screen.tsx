"use client";

import { useSearchParams } from "next/navigation";
import { AppShell } from "@/components/app-shell";
import { ChatPage } from "@/components/agent-chat";

export function ChatScreen() {
  const project = useSearchParams().get("project");
  return <AppShell bleed>{() => <ChatPage projectParam={project} />}</AppShell>;
}
