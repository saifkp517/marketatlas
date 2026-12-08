"use client";

import { ChevronDown } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { api } from "@/lib/auth-client";
import { projectsPath, type Project } from "@/lib/projects";
import { outlined, solid, textLink } from "@/lib/ui";

type Ingest = { filesTotal: number; byStatus: Record<string, number>; articles: number; paused: boolean };
type Step = { label: string; state: "done" | "running" | "waiting" | "failed" | "warn"; detail?: string };

const DOT: Record<Step["state"], string> = {
  done: "bg-success",
  running: "bg-amber animate-pulse",
  waiting: "bg-fg-4",
  failed: "bg-danger",
  warn: "bg-amber",
};

// Where a project's creation stands: saved, classifier domain, backfill, then stories and bursts
// (both wait for the backfill). Shown until every step is done; a failed step says why and can
// be retried. A draft (the chat agent's) shows a "review and launch" bar instead.
export function SetupStatus({
  orgId,
  project,
  onReview,
  onChanged,
  reviewing,
  review,
}: {
  orgId: string;
  project: Project;
  onReview: () => void;
  onChanged: () => void;
  /** A draft's review is open below the panel. */
  reviewing?: boolean;
  /** The draft's review form, shown inside the panel while reviewing. */
  review?: ReactNode;
}) {
  const [ingest, setIngest] = useState<Ingest | null>(null);
  const live = !!project.launchedAt;
  const domain = project.setup?.domain;

  useEffect(() => {
    if (!live) return;
    let on = true;
    const load = () =>
      api<Ingest>(`${projectsPath(orgId)}/${project.id}/ingest`).then(({ data }) => on && data && setIngest(data));
    void load();
    const t = setInterval(() => {
      void load();
      if (domain?.state === "running" || !domain) onChanged();
    }, 15_000);
    return () => {
      on = false;
      clearInterval(t);
    };
  }, [live, orgId, project.id, domain?.state, domain, onChanged]);

  if (!live)
    return (
      <div className="mb-6 flex flex-col items-start gap-4 rounded-xl border border-line bg-surface-2 px-6 py-8">
        <span className="rounded-full border border-amber/30 bg-amber-dim/40 px-2.5 py-0.5 text-[11.5px] text-amber">Draft</span>
        <div>
          <h2 className="text-[18px] tracking-[-0.01em] text-fg">Not collecting news yet</h2>
          <p className="mt-1.5 max-w-[58ch] text-[14px] text-fg-3">
            Check what this project will watch and how much news it would catch today. Once you launch it, it starts collecting and the charts fill in here.
          </p>
        </div>
        <button type="button" className={`${reviewing ? outlined : solid} gap-1.5`} onClick={onReview} aria-expanded={!!reviewing}>
          {reviewing ? "Hide review" : "Review and launch"}
          <ChevronDown size={15} className={`transition-transform ${reviewing ? "rotate-180" : ""}`} aria-hidden />
        </button>
        {reviewing && <div className="w-full border-t border-line pt-6">{review}</div>}
      </div>
    );

  const done = ingest ? (ingest.byStatus.ok ?? 0) + (ingest.byStatus.missing ?? 0) + (ingest.byStatus.error ?? 0) : 0;
  const pct = ingest ? Math.min(100, Math.round((done / Math.max(1, ingest.filesTotal)) * 100)) : 0;
  const backfilled = !!ingest && done >= ingest.filesTotal - 2;
  const steps: Step[] = [
    { label: "Saved", state: "done" },
    !domain
      ? { label: "Classifier domain", state: "running", detail: "starting" }
      : domain.state === "ok"
        ? { label: "Classifier domain", state: "done" }
        : domain.state === "fallback"
          ? { label: "Classifier domain", state: "warn", detail: "basic fallback in use (drafting failed); labels still run" }
          : domain.state === "failed"
            ? { label: "Classifier domain", state: "failed", detail: domain.error ?? "failed" }
            : { label: "Classifier domain", state: "running", detail: domain.attempts ? `try ${domain.attempts + 1} of 3` : "drafting" },
    {
      label: "Backfill",
      state: !ingest ? "waiting" : backfilled ? "done" : "running",
      detail: ingest ? `${pct}% · ${ingest.articles.toLocaleString()} headlines${ingest.paused ? " · paused" : ""}` : undefined,
    },
    { label: "Stories and bursts", state: backfilled ? "running" : "waiting", detail: backfilled ? "building" : "after the backfill" },
  ];
  const errors = ingest?.byStatus.error ?? 0;
  if (steps.every((s) => s.state === "done" || (s.label === "Stories and bursts" && backfilled)) && !errors) return null;

  async function retry() {
    await api(`${projectsPath(orgId)}/${project.id}/setup/domain`, { method: "POST" });
    onChanged();
  }

  return (
    <div className="mb-6 rounded-xl border border-line bg-surface-2 px-4 py-3" role="status" aria-live="polite">
      <ol className="flex flex-wrap items-center gap-x-5 gap-y-2 text-[13px]">
        {steps.map((s) => (
          <li key={s.label} className="flex items-center gap-2">
            <span className={`h-1.5 w-1.5 rounded-full ${DOT[s.state]}`} aria-hidden />
            <span className={s.state === "waiting" ? "text-fg-4" : "text-fg-2"}>{s.label}</span>
            {s.detail && <span className={s.state === "failed" ? "text-danger" : "text-fg-4"}>{s.detail}</span>}
            {s.label === "Classifier domain" && (s.state === "failed" || s.state === "warn") && (
              <button type="button" className={textLink} onClick={() => void retry()}>
                Retry
              </button>
            )}
          </li>
        ))}
      </ol>
      {errors > 0 && <p className="mt-2 text-[12.5px] text-amber">{errors} GDELT files failed and will be retried.</p>}
    </div>
  );
}
