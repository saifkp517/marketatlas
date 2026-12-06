import { dayLabel } from "@/lib/intel";

export type WatchRow = {
  id: string;
  name: string;
  condition: string;
  status: "active" | "paused";
  projectId: string | null;
  accounts: number;
  lastAlertAt: string | null;
  createdAt: string;
};

export type WatchDetail = {
  id: string;
  name: string;
  condition: string;
  status: "active" | "paused";
  projectId: string | null;
  keywords: string[];
  minAccounts: number;
  windowMinutes: number;
  discord: boolean;
  createdAt: string;
  accounts: { did: string; handle: string; reason: string | null; followers: number | null }[];
};

export type WatchAlert = {
  id: string;
  summary: string;
  llmReason: string | null;
  createdAt: string;
  evidence: { handle: string; text: string; url: string | null }[];
};

export const watchesPath = (orgId: string) => `/api/workspaces/${orgId}/watches`;
export const when = (iso: string | null) => (iso ? `${dayLabel(iso, false)}, ${iso.slice(11, 16)} UTC` : "None yet");
export const statusDot = (s: WatchRow["status"]) => (s === "active" ? "bg-success" : "bg-fg-3");
