"use client";

import { useCallback, useEffect, useState } from "react";
import { api } from "@/lib/auth-client";
import type { ObsResp, ProfileResp } from "./observatory-frame";

export * from "./observatory-frame";

// Fetching for the Story Observatory (backend/src/projects/observatory.controller.ts).

export type Evidence = { total: number; shown: number; rows: { title: string; url: string; source: string; ts: string; copy: boolean }[] };

const root = (orgId: string, projectId: string) => `/api/workspaces/${orgId}/projects/${projectId}/observatory`;

/** GET once per key; keeps the previous result on screen while the next key loads. */
function useGet<T>(url: string | null) {
  const [state, setState] = useState<{ url: string; data?: T; error?: string }>({ url: "" });
  const load = useCallback(async () => {
    if (!url) return;
    const { data, error } = await api<T>(url);
    setState((s) => (error ? { url, data: s.data, error: error.message } : { url, data: data as T }));
  }, [url]);
  useEffect(() => {
    queueMicrotask(load);
  }, [load]);
  return { data: state.data, error: state.url === url ? state.error : undefined, loading: state.url !== url };
}

export const useObservatory = (orgId: string | undefined, projectId: string, range: string) =>
  useGet<ObsResp>(orgId ? `${root(orgId, projectId)}?range=${range}` : null);

export const useStoryProfile = (orgId: string | undefined, projectId: string, storyId: string, asOf: string | null) =>
  useGet<ProfileResp>(orgId ? `${root(orgId, projectId)}/stories/${storyId}${asOf ? `?asOf=${encodeURIComponent(asOf)}` : ""}` : null);

export function fetchEvidence(orgId: string, projectId: string, f: { story?: string; from: string; to: string; source?: string }, limit = 15) {
  const q = new URLSearchParams({ limit: String(limit) });
  for (const [k, v] of Object.entries(f)) if (v) q.set(k, v);
  return api<Evidence>(`${root(orgId, projectId)}/evidence?${q}`);
}

