"use client";

import { AppShell } from "@/components/app-shell";
import { ChatPage } from "@/components/agent-chat";
import { FeedbackBot } from "@/components/feedback-bot";

// The home page is the chat: people ask for news and get the headlines back, with a CSV export.
// No account needed; signing in saves chats.
export default function Home() {
  return (
    <AppShell
      bleed
      guest={
        <>
          <ChatPage guest />
          <FeedbackBot />
        </>
      }
    >
      {(user) => (
        <>
          <ChatPage />
          <FeedbackBot email={user.email} />
        </>
      )}
    </AppShell>
  );
}
