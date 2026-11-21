import { api } from "@/lib/auth-client";

export type Member = {
  id: string;
  userId: string;
  role: string;
  createdAt: string;
  name: string;
  email: string;
  lastActiveAt: string | null;
};
export type Invite = {
  id: string;
  email: string;
  role: string | null;
  createdAt: string;
  expiresAt: string;
  invitedBy: string;
};
export type Overview = {
  me: { memberId: string; role: string };
  seats: { used: number; limit: number };
  members: Member[];
  invitations: Invite[];
};

export const loadOverview = (orgId: string) => api<Overview>(`/api/workspaces/${orgId}/overview`);

export const isManager = (role?: string) => role === "owner" || role === "admin";

export function ago(d: string | null) {
  if (!d) return "Never";
  const mins = Math.round((Date.now() - new Date(d).getTime()) / 60000);
  if (mins < 2) return "Just now";
  if (mins < 60) return `${mins}m ago`;
  if (mins < 60 * 24) return `${Math.round(mins / 60)}h ago`;
  const days = Math.round(mins / 1440);
  return days === 1 ? "Yesterday" : `${days} days ago`;
}

// Expiry pill: amber under 48h, red once expired. Always text, never color alone.
export function expiry(expiresAt: string) {
  const ms = new Date(expiresAt).getTime() - Date.now();
  if (ms <= 0) return { tone: "danger" as const, text: "Expired" };
  const hours = ms / 36e5;
  if (hours < 48) return { tone: "amber" as const, text: hours < 1 ? "Expires within the hour" : `Expires in ${Math.ceil(hours)}h` };
  return { tone: "muted" as const, text: `Expires in ${Math.ceil(hours / 24)} days` };
}
