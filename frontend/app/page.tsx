"use client";

import { AppShell } from "@/components/app-shell";
import { ChatPage } from "@/components/agent-chat";

// The home page is the chat: people ask for news and get the headlines back, with a CSV export.
export default function Home() {
  return <AppShell bleed>{() => <ChatPage />}</AppShell>;
}
