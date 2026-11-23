"use client";

import { useEffect } from "react";
import { apiUrl } from "./auth-client";

// One live connection per tab to GET /api/events (backend/src/realtime), shared by every
// component that listens. EventSource reconnects on its own after drops.
export type LiveEvent =
  | { type: "activity"; organizationId: string; event: ActivityEvent }
  | { type: "notification"; notification: Notice }
  | { type: "ping" };
export type ActivityEvent = {
  id: string;
  action: string;
  targetEmail: string | null;
  data: { role?: string } | null;
  createdAt: string;
  actor: string;
};
export type Notice = {
  id: string;
  organizationId: string | null;
  kind: "member.role_changed" | "member.removed" | "owner.transferred";
  title: string;
  body: string | null;
  readAt: string | null;
  createdAt: string;
};

type Listener = (event: LiveEvent) => void;
const listeners = new Set<Listener>();
let source: EventSource | null = null;

function connect() {
  if (source || typeof window === "undefined") return;
  source = new EventSource(`${apiUrl}/api/events`, { withCredentials: true });
  source.onmessage = (message) => {
    try {
      const event = JSON.parse(message.data as string) as LiveEvent;
      listeners.forEach((fn) => fn(event));
    } catch {
      /* ignore malformed frames */
    }
  };
}

function disconnect() {
  source?.close();
  source = null;
}

// Listen while mounted. Pass a stable (useCallback) handler.
export function useLive(handler: Listener, enabled = true) {
  useEffect(() => {
    if (!enabled) return;
    listeners.add(handler);
    connect();
    return () => {
      listeners.delete(handler);
      if (!listeners.size) disconnect();
    };
  }, [handler, enabled]);
}
