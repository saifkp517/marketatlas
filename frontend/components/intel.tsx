"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { KIND_LABEL, SUPPRESS_LABEL, type DayAlert, type Label, type Source } from "@/lib/intel";
import { mono } from "@/lib/ui";

// Shared pieces of the brief, story and alert views.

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

/** Incident or commentary, as the classifier labeled a headline. */
export function LabelTag({ label }: { label: Label | null }) {
  if (!label) return <span className={`${mono} shrink-0`}>Unlabeled</span>;
  return (
    <span className={`${mono} shrink-0 ${label === "incident" ? "text-fg-2" : ""}`}>
      {label === "incident" ? "Incident" : "Commentary"}
    </span>
  );
}

/** Says so when model text failed its number or citation check (it is stored anyway). */
export function CheckNote({ ok }: { ok: boolean }) {
  if (ok) return null;
  return <span className="normal-case tracking-normal text-fg-3"> · some numbers unchecked</span>;
}

/** Quiet mono label, the heading every section uses. */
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
    <div className="min-w-0 rounded-xl border border-line bg-surface-2 px-4 py-3.5">
      <p className={mono}>{label}</p>
      <p className="mt-2 font-mono text-[20px] leading-none text-fg tabular-nums">{value}</p>
      {hint && <p className="mt-1.5 truncate text-[12px] text-fg-4">{hint}</p>}
    </div>
  );
}

/** Quiet empty state in a dashed card. */
export function Empty({ children }: { children: ReactNode }) {
  return <p className="rounded-xl border border-dashed border-line py-10 text-center text-[13px] text-fg-3">{children}</p>;
}

/** One alert: fired (signal color) or suppressed with its reason, and the story it was about. */
export function AlertEntry({ alert: a, storyHref }: { alert: DayAlert; storyHref?: string }) {
  const fired = a.outcome === "fired";
  const kinds = a.kinds.map((k) => KIND_LABEL[k] ?? k).join(" + ");
  return (
    <li className="py-3">
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className={`${mono} ${fired ? "text-amber" : ""}`}>{fired ? "Fired" : "Suppressed"}</span>
        <span className={mono}>· {kinds}</span>
        <span className={mono}>· {a.sliceTs.slice(11, 16)} UTC</span>
      </p>
      {a.headline?.title && a.headline.url ? (
        <a
          href={a.headline.url}
          target="_blank"
          rel="noreferrer"
          className="mt-1 block text-[13px] leading-snug text-fg-2 hover:underline"
        >
          {a.headline.title}
        </a>
      ) : (
        <p className="mt-1 text-[13px] leading-snug text-fg-3">{a.storyId ? "Story headline not found" : "Across all of this project’s news, not one story"}</p>
      )}
      <p className="mt-1 text-[12px] text-fg-4">
        {[
          fired ? a.headline?.source : (SUPPRESS_LABEL[a.reason ?? "undecided"] ?? a.reason),
          storyHref && (
            <Link key="story" href={storyHref} className="transition-colors hover:text-fg-2">
              Open story
            </Link>
          ),
        ]
          .filter(Boolean)
          .flatMap((part, i) => (i ? [" · ", part] : [part]))}
      </p>
    </li>
  );
}

/** What a page shows while its data is on the way: a quiet line, never a blank screen. */
export function Loading({ what = "Loading" }: { what?: string }) {
  return (
    <p role="status" className="flex items-center gap-2 py-10 font-mono text-[11px] tracking-[0.08em] text-fg-3 uppercase">
      <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-fg-3 motion-reduce:animate-none" aria-hidden />
      {what}…
    </p>
  );
}
