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
  /** Creation steps after save; the domain step is tracked here (backend project-domain-step.ts). */
  setup?: { domain?: { state: "running" | "ok" | "fallback" | "failed"; error?: string; attempts?: number; at: string } } | null;
  /** supply_chain: the config has a metadata filter (GDELT themes + LNG graph); listed in its own section. */
  kind?: "news" | "supply_chain";
  /** null = a supply chain: shared with every user, owned by no workspace. */
  organizationId?: string | null;
  status: ProjectStatus;
  progress: number;
  createdAt: string;
  updatedAt: string;
};

// An unlaunched project's saved state: the agent's semantic spec (older drafts: zones/markets).
export type Draft = {
  semantic?: Spec;
  zones?: Record<string, unknown>;
  markets?: Record<string, unknown>;
  backfillDays?: number;
};

// A semantic project's spec: what the project dialog edits and the backend saves.
export type SpecBucket = {
  name: string;
  description: string;
  keywords: string[];
  examples: string[];
  negatives: string[];
  /** Set by hand; absent = computed from the headlines. */
  threshold?: number;
};
export type Spec = { name: string; description?: string; backfillDays?: number; buckets: SpecBucket[] };

export type BucketPreview = {
  name: string;
  threshold: number;
  suggestedThreshold: number;
  perDay: number;
  top: string[];
  borderline: string[];
  nearMisses: string[];
};
export type SimilarProject = { projectId: string; name: string; similarity: number; launched: boolean };
export type SpecPreview = {
  sample: { files: number; headlines: number; hours: number };
  perDay: number;
  buckets: BucketPreview[];
  similar: SimilarProject[];
  warnings: string[];
};
export const DEFAULT_BACKFILL_DAYS = 15;

/** The list route sends `kind`; a single project says it by having no org. */
export const isSupplyChain = (p: Pick<Project, "kind" | "organizationId">) => p.kind === "supply_chain" || p.organizationId === null;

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
