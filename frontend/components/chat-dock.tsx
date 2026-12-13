"use client";

import { usePathname } from "next/navigation";
import { useSyncExternalStore } from "react";
import { ChatPage } from "@/components/agent-chat";
import { authClient, needsSetup } from "@/lib/auth-client";

// The agent chat docked on the right. It lives in the root layout, so it survives page changes
// (each page builds its own AppShell). Open by default: the agent is the way in for people who
// would rather not use the UI. The choice is remembered per browser.
const KEY = "ma.chat.dock";
/** Off for now: the chat is the home page instead. Flip to bring the docked slider back. */
export const DOCK_ENABLED = false;
const listeners = new Set<() => void>();
let open: boolean | null = null;

function read() {
  if (open === null) {
    try {
      open = localStorage.getItem(KEY) !== "0";
    } catch {
      open = true;
    }
  }
  return open;
}

/** Open (true), close (false) or toggle (undefined) the docked chat. */
export function setDock(v?: boolean) {
  open = v ?? !read();
  try {
    localStorage.setItem(KEY, open ? "1" : "0");
  } catch {}
  listeners.forEach((l) => l());
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

/** Pages that get the app shell (and so the dock). */
export function dockRoute(pathname: string) {
  return !/^\/(auth|setup|share|invite|chat)(\/|$)/.test(pathname);
}

/** Whether the dock is showing here: AppShell reserves room for it. */
export function useDock() {
  const pathname = usePathname();
  const isOpen = useSyncExternalStore(subscribe, read, () => false);
  return DOCK_ENABLED && isOpen && dockRoute(pathname);
}

export const DOCK_WIDTH = 400;

export function ChatDock() {
  const showing = useDock();
  const pathname = usePathname();
  const { data: session } = authClient.useSession();
  if (!showing || !session || needsSetup(session.user)) return null;
  const project = /^\/projects\/([0-9a-f-]{36})/.exec(pathname)?.[1] ?? null;
  return (
    <aside aria-label="Chat" className="fixed inset-y-0 right-0 z-20 hidden flex-col py-2 pr-2 md:flex" style={{ width: DOCK_WIDTH }}>
      <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-line bg-surface">
        <ChatPage projectParam={project} docked />
      </div>
    </aside>
  );
}
