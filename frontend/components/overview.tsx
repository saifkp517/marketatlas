"use client";

import { RefreshCw } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { api } from "@/lib/auth-client";
import { agoLabel, dayLabel, type BackfillProgress } from "@/lib/intel";

// The collection status of the project Overview (app/projects/[id]/project-page.tsx): the
// backfill progress strip and the live indicator. The analytics panels live in components/analytics.

// ---------- Backfill ----------

/** Backfill progress per day. Polls while a backfill runs; `onSettled` fires when it stops. */
export function useBackfill(orgId: string, projectId: string, onSettled: () => void) {
  const [data, setData] = useState<{ key: string; progress: BackfillProgress } | null>(null);
  const [tick, setTick] = useState(0);
  const key = `${orgId}/${projectId}`;
  const running = data?.key === key && data.progress.state === "running";
  const was = useRef(false);
  const settled = useRef(onSettled);
  useEffect(() => {
    settled.current = onSettled;
  });

  useEffect(() => {
    let live = true;
    const load = async () => {
      const { data: p } = await api<BackfillProgress>(`/api/workspaces/${orgId}/projects/${projectId}/overview/backfill`);
      if (live && p) setData({ key, progress: p });
    };
    void load();
    const t = setInterval(load, running ? 4000 : 30_000);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, [orgId, projectId, key, running, tick]);

  // A backfill just ended: the stories attach and rank a moment later, so look twice.
  useEffect(() => {
    if (was.current && !running) {
      settled.current();
      const t = setTimeout(() => settled.current(), 20_000);
      was.current = running;
      return () => clearTimeout(t);
    }
    was.current = running;
  }, [running]);

  const reload = useCallback(() => setTick((n) => n + 1), []);
  return [data?.key === key ? data.progress : null, reload] as const;
}

function timeLeft(seconds: number | null) {
  if (seconds === null) return "estimating time left…";
  if (seconds < 60) return "under a minute left";
  const m = Math.round(seconds / 60);
  if (m < 60) return `~${m} min left`;
  return `~${Math.floor(m / 60)} h ${m % 60} min left`;
}

/** "Backfilling day snapshots · 12 of 17" with one cell per day while it runs, else "Last synced …". */
export function BackfillStrip({ progress: p, action }: { progress: BackfillProgress | null; action?: ReactNode }) {
  if (!p || p.state === "draft") return null;
  if (p.state !== "running") {
    const paused = p.state === "paused";
    return (
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px] text-fg-3">
        <span className="relative flex size-2" aria-hidden>
          {!paused && <span className="absolute inline-flex size-full animate-ping rounded-full bg-success opacity-75 motion-reduce:animate-none" />}
          <span className={`relative inline-flex size-2 rounded-full ${paused ? "bg-fg-4" : "bg-success"}`} />
        </span>
        <span className={paused ? "" : "text-success"}>{paused ? "Collection paused" : "Collecting live"}</span>
        {p.lastSyncedAt && <span className="text-fg-4">· last synced {agoLabel(p.lastSyncedAt)}</span>}
        {action}
      </p>
    );
  }
  const last = p.days[p.days.length - 1];
  return (
    <section aria-label="Backfill progress" className="rounded-xl border border-line bg-surface px-6 py-5">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <p className="flex items-center gap-2.5 text-[15px] font-medium text-fg">
          <RefreshCw aria-hidden className="size-4 animate-spin [animation-duration:2.5s] motion-reduce:animate-none" />
          Backfilling day snapshots · {p.daysDone} of {p.days.length}
        </p>
        <p className="flex items-center gap-3 text-[13px] text-fg-3">
          {timeLeft(p.etaSeconds)}
          {action}
        </p>
      </div>
      <ol className="mt-4 flex gap-1.5">
        {p.days.map((d) => (
          <li
            key={d.day}
            title={`${dayLabel(d.day)} · ${d.done} of ${d.files} files${d.partial ? " · partial day" : ""}`}
            className={`h-5 min-w-0 flex-1 rounded-[4px] ${
              d.state === "done"
                ? d.partial
                  ? "bg-amber-500/60"
                  : "bg-amber-500"
                : d.state === "active"
                  ? "animate-pulse bg-amber-500/40 motion-reduce:animate-none"
                  : "bg-white/10"
            }`}
          >
            <span className="sr-only">
              {dayLabel(d.day)}: {d.state === "done" ? "done" : d.state === "active" ? "in progress" : "pending"}
            </span>
          </li>
        ))}
      </ol>
      <div className="mt-3 flex justify-between text-[13px] text-fg-3">
        <span>{dayLabel(p.days[0].day, false)}</span>
        <span>
          {dayLabel(last.day, false)}
          {last.partial && " · partial"}
        </span>
      </div>
    </section>
  );
}
