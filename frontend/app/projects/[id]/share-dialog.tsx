"use client";

import { useCallback, useEffect, useState } from "react";
import { Check, Globe, Link2, Lock } from "lucide-react";
import { Dialog } from "@/components/dialog";
import { shareUrl } from "@/components/share-button";
import { api } from "@/lib/auth-client";
import type { Project } from "@/lib/projects";

// Share the whole project, laid out like Google Docs: one link per project, a "General access"
// choice (workspace only, or anyone with the link) and Copy link. The link opens a live, read-only
// copy of Overview, Stories and Alerts (backend src/shares/share-read.ts).

type Access = "private" | "public";
type ShareLink = { id: string; token: string; visibility: Access };

const ACCESS: Record<Access, { label: string; hint: string; Icon: typeof Lock }> = {
  private: { label: "Restricted", hint: "Only members of this workspace can open it with the link", Icon: Lock },
  public: { label: "Anyone with the link", hint: "Anyone on the internet with the link can view", Icon: Globe },
};

export function ProjectShareButton({ orgId, project }: { orgId: string; project: Project }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="inline-flex h-9 shrink-0 items-center gap-2 bg-solid px-4 text-[13.5px] text-solid-fg transition-colors hover:bg-white"
      >
        <Link2 size={15} strokeWidth={1.75} /> Share
      </button>
      <Dialog open={open} onClose={() => setOpen(false)} title={`Share “${project.name}”`}>
        <SharePanel orgId={orgId} projectId={project.id} onDone={() => setOpen(false)} />
      </Dialog>
    </>
  );
}

function SharePanel({ orgId, projectId, onDone }: { orgId: string; projectId: string; onDone: () => void }) {
  const path = `/api/workspaces/${orgId}/projects/${projectId}/shares`;
  const [link, setLink] = useState<ShareLink | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const load = useCallback(async () => {
    const { data, error } = await api<ShareLink[]>(`${path}?targetType=project`);
    if (data) setLink(data[0] ?? null);
    else setError(error?.message ?? "Couldn't load the link.");
  }, [path]);
  useEffect(() => {
    queueMicrotask(load);
  }, [load]);

  async function ensure(visibility: Access): Promise<ShareLink | null> {
    if (link) return link;
    const { data, error } = await api<ShareLink>(path, { method: "POST", body: { targetType: "project", visibility } });
    if (!data) setError(error?.message ?? "Couldn't create the link.");
    else setLink(data);
    return data;
  }

  async function setAccess(v: Access) {
    setBusy(true);
    setError(null);
    if (!link) await ensure(v);
    else if (link.visibility !== v) {
      const { data, error } = await api<ShareLink>(`${path}/${link.id}`, { method: "PATCH", body: { visibility: v } });
      if (data) setLink(data);
      else setError(error?.message ?? "Couldn't change access.");
    }
    setBusy(false);
  }

  async function copy() {
    setBusy(true);
    setError(null);
    const l = await ensure("private");
    setBusy(false);
    if (!l) return;
    try {
      await navigator.clipboard.writeText(shareUrl(l.token));
    } catch {
      /* clipboard blocked: nothing else to do */
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  }

  const access: Access = link?.visibility ?? "private";
  const { Icon, hint } = ACCESS[access];

  return (
    <div className="text-[13.5px]">
      <p className="text-[12.5px] leading-relaxed text-fg-3">Viewers get a live, read-only view of Overview, Stories and Alerts.</p>

      <p className="mt-5 mb-2 text-fg">General access</p>
      <div className="flex items-center gap-3">
        <span className={`grid h-9 w-9 shrink-0 place-items-center rounded-full ${access === "public" ? "bg-[#1e3a2a] text-[#6fcf97]" : "bg-surface-2 text-fg-2"}`}>
          <Icon size={16} strokeWidth={1.75} />
        </span>
        <div className="min-w-0">
          <select
            aria-label="General access"
            value={access}
            disabled={busy || link === undefined}
            onChange={(e) => void setAccess(e.target.value as Access)}
            className="-ml-1 cursor-pointer bg-transparent px-1 py-0.5 text-[13.5px] text-fg hover:bg-surface-2 disabled:opacity-50"
          >
            {(Object.keys(ACCESS) as Access[]).map((a) => (
              <option key={a} value={a} className="bg-surface-4">
                {ACCESS[a].label}
              </option>
            ))}
          </select>
          <p className="text-[12px] text-fg-3">{hint}</p>
        </div>
      </div>

      {error && (
        <p role="alert" className="mt-3 text-[12px] text-danger">
          {error}
        </p>
      )}

      <div className="mt-6 flex items-center justify-between gap-3">
        <button
          type="button"
          disabled={busy || link === undefined}
          onClick={() => void copy()}
          className="inline-flex h-9 items-center gap-2 rounded-full border border-line-strong px-4 text-[13px] text-fg transition-colors hover:bg-surface-2 disabled:opacity-50"
        >
          {copied ? <Check size={15} /> : <Link2 size={15} strokeWidth={1.75} />} {copied ? "Link copied" : "Copy link"}
        </button>
        <button type="button" onClick={onDone} className="h-9 rounded-full bg-solid px-5 text-[13px] text-solid-fg transition-colors hover:bg-white">
          Done
        </button>
      </div>
    </div>
  );
}
