"use client";

import { useCallback, useEffect, useState } from "react";
import { Check, Copy, Globe, Link2, Lock } from "lucide-react";
import { Seg } from "@/components/analytics/kit";
import { Popover } from "@/components/popover";
import { api } from "@/lib/auth-client";
import { mono } from "@/lib/ui";

// Read-only links to one view (backend src/projects/shares.controller.ts). The view's parameters
// are frozen when the link is made; private links open for members of this workspace, public ones
// for anyone with the link.

export type ShareTarget = { type: "observatory" | "story" | "chat" | "report"; id?: string | null; params?: Record<string, unknown> };
type Link = {
  id: string;
  token: string;
  targetType: ShareTarget["type"];
  targetId: string | null;
  params: Record<string, unknown>;
  visibility: "private" | "public";
  createdAt: string;
};

const utc = (iso: unknown) =>
  typeof iso === "string"
    ? `${new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "UTC" })} UTC`
    : "";

function describe(l: Pick<Link, "targetType" | "params">) {
  if (l.targetType === "observatory") return `Range ${String(l.params.range)} · as of ${utc(l.params.at)}`;
  if (l.targetType === "story") return `As of ${utc(l.params.asOf)}`;
  if (l.targetType === "chat") return `Up to message ${String(l.params.uptoSeq)} · ${utc(l.params.at)}`;
  return "The finished report";
}

export const shareUrl = (token: string) => `${typeof window === "undefined" ? "" : window.location.origin}/share/${token}`;

export function ShareButton({ orgId, projectId, target, what }: { orgId: string; projectId: string; target: ShareTarget; what: string }) {
  return (
    <Popover
      align="right"
      label={`Share ${what}`}
      className="w-[min(420px,calc(100vw-2rem))]"
      trigger={({ toggle, open }) => (
        <button
          type="button"
          onClick={toggle}
          aria-expanded={open}
          className={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-[12.5px] transition-colors ${open ? "border-line-strong bg-surface-3 text-fg" : "border-line bg-surface-2 text-fg-2 hover:border-line-strong hover:bg-surface-3 hover:text-fg"}`}
        >
          <Link2 size={14} strokeWidth={1.75} /> Share
        </button>
      )}
    >
      {() => <SharePanel orgId={orgId} projectId={projectId} target={target} what={what} />}
    </Popover>
  );
}

function SharePanel({ orgId, projectId, target, what }: { orgId: string; projectId: string; target: ShareTarget; what: string }) {
  const base = `/api/workspaces/${orgId}/projects/${projectId}/shares`;
  const [links, setLinks] = useState<Link[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);

  const load = useCallback(async () => {
    const q = new URLSearchParams({ targetType: target.type });
    if (target.id) q.set("targetId", target.id);
    const { data, error } = await api<Link[]>(`${base}?${q}`);
    if (data) setLinks(data);
    else setError(error?.message ?? "Couldn't load the links.");
  }, [base, target.type, target.id]);
  useEffect(() => {
    queueMicrotask(load);
  }, [load]);

  async function create(visibility: Link["visibility"]) {
    setBusy(true);
    setError(null);
    const { data, error } = await api<Link>(base, { method: "POST", body: { targetType: target.type, targetId: target.id ?? null, params: target.params ?? {}, visibility } });
    setBusy(false);
    if (!data) return setError(error?.message ?? "Couldn't create the link.");
    await copy(data.token);
    await load();
  }
  async function setVisibility(l: Link, visibility: Link["visibility"]) {
    const { error } = await api<Link>(`${base}/${l.id}`, { method: "PATCH", body: { visibility } });
    if (error) setError(error.message);
    await load();
  }
  async function revoke(l: Link) {
    const { error } = await api<Link>(`${base}/${l.id}/revoke`, { method: "POST" });
    if (error) setError(error.message);
    await load();
  }
  async function copy(token: string) {
    try {
      await navigator.clipboard.writeText(shareUrl(token));
    } catch {
      /* clipboard blocked: the link is still shown */
    }
    setCopied(token);
    setTimeout(() => setCopied((c) => (c === token ? null : c)), 1500);
  }

  return (
    <div className="px-4 py-3 text-[13px]" role="presentation">
      <p className="text-fg">Share {what}</p>
      <p className="mt-1 text-[12px] leading-relaxed text-fg-3">
        A read-only copy of this view, frozen as it is now. <Lock size={11} className="inline" /> Private: members of this workspace (signed in).{" "}
        <Globe size={11} className="inline" /> Public: anyone with the link, no sign-in.
      </p>
      <div className="mt-3 flex gap-2">
        <button type="button" disabled={busy} onClick={() => void create("private")} className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line px-2.5 text-[12.5px] text-fg-2 hover:border-line-strong hover:text-fg disabled:opacity-50">
          <Lock size={13} /> Create private link
        </button>
        <button type="button" disabled={busy} onClick={() => void create("public")} className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line px-2.5 text-[12.5px] text-fg-2 hover:border-line-strong hover:text-fg disabled:opacity-50">
          <Globe size={13} /> Create public link
        </button>
      </div>
      {error && (
        <p role="alert" className="mt-2 text-[12px] text-danger">
          {error}
        </p>
      )}
      <p className={`${mono} mt-4 mb-1.5`}>Links to this {target.type === "observatory" ? "dashboard" : target.type}</p>
      {links === null ? (
        <p className="text-[12px] text-fg-4">Loading…</p>
      ) : !links.length ? (
        <p className="text-[12px] text-fg-4">None yet.</p>
      ) : (
        <ul className="max-h-[260px] divide-y divide-line/60 overflow-y-auto border-y border-line/60">
          {links.map((l) => (
            <li key={l.id} className="py-2">
              <div className="flex items-center gap-2">
                <Seg
                  label="Visibility"
                  value={l.visibility}
                  onChange={(v) => void setVisibility(l, v)}
                  options={[
                    { id: "private", label: "Private" },
                    { id: "public", label: "Public" },
                  ]}
                />
                <button type="button" onClick={() => void copy(l.token)} className="inline-flex h-7 items-center gap-1 px-1.5 text-[12px] text-fg-3 hover:text-fg" aria-label="Copy link">
                  {copied === l.token ? <Check size={13} /> : <Copy size={13} />} {copied === l.token ? "Copied" : "Copy"}
                </button>
                <button type="button" onClick={() => void revoke(l)} className="ml-auto h-7 px-1.5 text-[12px] text-fg-4 hover:text-danger">
                  Revoke
                </button>
              </div>
              <p className="mt-1 truncate font-mono text-[11px] text-fg-4" title={shareUrl(l.token)}>
                {shareUrl(l.token)}
              </p>
              <p className="mt-0.5 text-[11.5px] text-fg-4">
                {describe(l)} · made {utc(l.createdAt)}
              </p>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
