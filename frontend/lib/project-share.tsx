"use client";

import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { setApiRewrite } from "./auth-client";

// A whole project opened through a share link (/share/:token): the project pages render as they do
// in the app, read-only, and read the project's routes through the link (backend
// src/shares/share-read.ts). Inside the app this is null.

const ProjectShare = createContext<string | null>(null);
export const useProjectShare = () => useContext(ProjectShare);

const WORKSPACE_PROJECT = /^\/api\/workspaces\/[^/]+\/projects\/[^/?]+/;

export function ProjectShareRoot({ token, children }: { token: string; children: ReactNode }) {
  // set before the first child fetch, which runs in the children's effects
  useState(() => setApiRewrite((p) => p.replace(WORKSPACE_PROJECT, `/api/shares/${encodeURIComponent(token)}/project`)));
  useEffect(() => {
    setApiRewrite((p) => p.replace(WORKSPACE_PROJECT, `/api/shares/${encodeURIComponent(token)}/project`));
    return () => setApiRewrite(null);
  }, [token]);
  return <ProjectShare.Provider value={token}>{children}</ProjectShare.Provider>;
}
