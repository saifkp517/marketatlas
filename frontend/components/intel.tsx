"use client";

import type { ReactNode } from "react";
import { TREND_LABEL, type Label, type Source, type Trend } from "@/lib/intel";
import { mono } from "@/lib/ui";

// Shared pieces of the brief, storyline and answer views.

/** Model text with each [n] turned into a link to the headline it rests on. */
export function Cited({ text, sources }: { text: string; sources: Source[] }) {
  const byN = new Map(sources.map((s) => [s.n, s]));
  return (
    <>
      {text.split(/(\[\d+\])/).map((part, i) => {
        const src = /^\[(\d+)\]$/.test(part) ? byN.get(Number(part.slice(1, -1))) : undefined;
        return src ? (
          <a
            key={i}
            href={src.url}
            target="_blank"
            rel="noreferrer"
            title={src.title}
            className="font-mono text-[12px] text-fg-3 tabular-nums transition-colors hover:text-fg hover:underline"
          >
            {part}
          </a>
        ) : (
          part
        );
      })}
    </>
  );
}

const TREND_TONE: Record<Trend, { dot: string; text: string; box: string }> = {
  escalating: { dot: "bg-amber animate-pulse", text: "text-amber", box: "border-amber/40 bg-amber-dim" },
  new: { dot: "bg-fg", text: "text-fg", box: "border-line" },
  steady: { dot: "bg-fg-4", text: "text-fg-3", box: "border-line" },
};

/** Escalation state from the saved daily row. Only "escalating" gets the signal color. */
// The brief saves "normal" where the daily rows say "steady".
export function TrendBadge({ trend: raw }: { trend: Trend | "normal" | null }) {
  const trend = raw === "normal" ? "steady" : raw;
  if (!trend || !(trend in TREND_TONE)) return null;
  const t = TREND_TONE[trend];
  return (
    <span
      className={`inline-flex h-[22px] shrink-0 items-center gap-1.5 border px-2 font-mono text-[10.5px] tracking-[0.08em] uppercase ${t.text} ${t.box}`}
    >
      <span aria-hidden className={`h-1.5 w-1.5 rounded-full ${t.dot}`} />
      {TREND_LABEL[trend]}
    </span>
  );
}

/** Incident or commentary, as the classifier labeled a headline. */
export function LabelTag({ label, confidence }: { label: Label | null; confidence?: number | null }) {
  if (!label) return <span className={`${mono} shrink-0`}>Unlabeled</span>;
  return (
    <span className={`${mono} shrink-0 tabular-nums ${label === "incident" ? "text-fg-2" : ""}`}>
      {label === "incident" ? "Incident" : "Commentary"}
      {confidence != null && ` ${confidence.toFixed(2)}`}
    </span>
  );
}

/** Says so when model text failed its number or citation check (it is stored anyway). */
export function CheckNote({ ok }: { ok: boolean }) {
  if (ok) return null;
  return <span className="text-amber"> · not fully checked</span>;
}

/** Mono label over a hairline, the heading every section uses. */
export function SectionLabel({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="mb-3 flex items-baseline justify-between gap-4">
      <p className={mono}>{children}</p>
      {action}
    </div>
  );
}

/** A labeled machine value: mono label, tabular number. */
export function Readout({ label, value, hint }: { label: string; value: ReactNode; hint?: string }) {
  return (
    <div className="min-w-0 bg-bg px-4 py-3">
      <p className={mono}>{label}</p>
      <p className="mt-2 font-mono text-[20px] leading-none text-fg tabular-nums">{value}</p>
      {hint && <p className="mt-1.5 truncate text-[12px] text-fg-4">{hint}</p>}
    </div>
  );
}

/** Quiet empty state inside a hairline box. */
export function Empty({ children }: { children: ReactNode }) {
  return <p className="border-y border-line py-10 text-center text-[13px] text-fg-3">{children}</p>;
}
