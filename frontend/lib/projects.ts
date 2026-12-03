"use client";

import { useCallback, useEffect, useState } from "react";
import { api, authClient } from "@/lib/auth-client";

export type ProjectStatus = "draft" | "paused" | "backfilling" | "running";

export type Project = {
  id: string;
  name: string;
  description: string | null;
  backfillDays: number;
  fetchPaused: boolean;
  launchedAt: string | null;
  draft: Draft | null;
  status: ProjectStatus;
  progress: number;
  createdAt: string;
  updatedAt: string;
};

// What the setup editor autosaves. Shapes match the backend's zones/markets config.
export type Draft = {
  zones?: Record<string, unknown>;
  markets?: Record<string, unknown>;
  backfillDays?: number;
};

export const projectsPath = (orgId: string) => `/api/workspaces/${orgId}/projects`;

// Sidebar and Overview share one list; anyone who changes it calls refreshProjects().
const CHANGED = "projects:changed";
export const refreshProjects = () => window.dispatchEvent(new Event(CHANGED));

export function useProjects() {
  const { data: org } = authClient.useActiveOrganization();
  const orgId = org?.id;
  const [state, setState] = useState<{ orgId?: string; list: Project[] | null }>({ list: null });

  const load = useCallback(async () => {
    if (!orgId) return;
    const { data } = await api<Project[]>(projectsPath(orgId));
    if (data) setState({ orgId, list: data });
  }, [orgId]);

  useEffect(() => {
    queueMicrotask(load); // async load; keeps setState out of the effect body
    window.addEventListener(CHANGED, load);
    return () => window.removeEventListener(CHANGED, load);
  }, [load]);

  // Keep the dots and progress fresh while something is backfilling.
  const busy = state.list?.some((p) => p.status === "backfilling");
  useEffect(() => {
    if (!busy) return;
    const t = setInterval(load, 5000);
    return () => clearInterval(t);
  }, [busy, load]);

  // Hide a list that belongs to the previous workspace.
  return { orgId, projects: state.orgId === orgId ? state.list : null };
}

export async function createDraft(orgId: string, name: string, draft?: Draft) {
  const res = await api<Project>(`${projectsPath(orgId)}/drafts`, { method: "POST", body: { name } });
  if (res.data && draft) await api(`${projectsPath(orgId)}/${res.data.id}/draft`, { method: "PUT", body: { draft } });
  refreshProjects();
  return res;
}

export async function deleteProject(orgId: string, id: string) {
  const res = await api(`${projectsPath(orgId)}/${id}`, { method: "DELETE" });
  refreshProjects();
  return res;
}

export const STATUS_DOT: Record<ProjectStatus, string> = {
  draft: "border border-fg-3 bg-transparent",
  paused: "bg-fg-3",
  backfilling: "bg-amber",
  running: "bg-success",
};

export const statusLabel = (p: Pick<Project, "status" | "progress" | "backfillDays">) =>
  p.status === "backfilling"
    ? `Backfilling ${p.backfillDays}d · ${Math.floor(p.progress * 100)}%`
    : p.status.charAt(0).toUpperCase() + p.status.slice(1);

/** Play/pause data collection for one project. */
export async function setCollecting(orgId: string, id: string, on: boolean) {
  const res = await api(`${projectsPath(orgId)}/${id}/${on ? "resume" : "pause"}`, { method: "POST" });
  refreshProjects();
  return res;
}
