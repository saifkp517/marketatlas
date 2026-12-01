"use client";

import type { StoryLabels } from "@/lib/intel";

// Small pieces shared by the Stories list and the story page.

/** Rank against the day before: ▲n up, ▼n down, NEW for a story with no headline yet, – if level. */
export function RankMove({ change, isNew }: { change: number | null; isNew?: boolean }) {
  if (isNew) return <span className="font-mono text-[12px] text-amber tabular-nums">NEW</span>;
  if (change == null) return <span className="font-mono text-[12px] text-fg-4 tabular-nums">–</span>;
  if (change > 0) return <span className="font-mono text-[12px] text-fg tabular-nums">▲{change}</span>;
  if (change < 0) return <span className="font-mono text-[12px] text-fg-3 tabular-nums">▼{-change}</span>;
  return <span className="font-mono text-[12px] text-fg-4 tabular-nums">–</span>;
}

const BADGE = "inline-flex h-[22px] shrink-0 items-center border px-2 font-mono text-[10.5px] tracking-[0.08em] uppercase";

/** Coverage, momentum and focus of a story. Only a surge gets the signal color. */
export function StoryBadges({ labels: l }: { labels: StoryLabels }) {
  const surging = l.momentum === "SURGING";
  return (
    <span className="flex flex-wrap items-center gap-1.5">
      <span className={`${BADGE} border-line text-fg-3`}>{l.coverage}</span>
      <span className={`${BADGE} ${surging ? "border-amber/40 bg-amber-dim text-amber" : "border-line text-fg-3"}`}>
        {l.momentum}
        {surging && l.momentumMultiple != null && (
          <span className="ml-1.5 normal-case tracking-normal">~{l.momentumMultiple < 10 ? l.momentumMultiple.toFixed(1) : Math.round(l.momentumMultiple)}x its earlier share</span>
        )}
      </span>
      <span className={`${BADGE} border-line text-fg-3`}>{l.focus}</span>
    </span>
  );
}

/** The four terms of the score, in the order the bar draws them. */
export const TERMS = [
  { id: "sources", label: "Sources", weight: "0.45", tone: "bg-fg" },
  { id: "size", label: "Size", weight: "0.25", tone: "bg-fg-2" },
  { id: "velocity", label: "Velocity", weight: "0.20", tone: "bg-fg-3" },
  { id: "coherence", label: "Coherence", weight: "0.10", tone: "bg-fg-4" },
] as const;

/** Inline-SVG line of values, one per day. Drawn with the current text color. */
export function Sparkline({ values, width = 112, height = 28, label }: { values: number[]; width?: number; height?: number; label: string }) {
  const max = Math.max(...values, 1);
  const pad = 2;
  const x = (i: number) => (values.length < 2 ? width / 2 : pad + (i * (width - 2 * pad)) / (values.length - 1));
  const y = (v: number) => height - pad - (v / max) * (height - 2 * pad);
  const pts = values.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(" ");
  return (
    <svg role="img" aria-label={label} viewBox={`0 0 ${width} ${height}`} width={width} height={height} className="text-fg-3">
      <line x1={pad} x2={width - pad} y1={height - pad} y2={height - pad} stroke="var(--line)" strokeWidth="1" />
      {values.length > 1 && <polyline points={pts} fill="none" stroke="currentColor" strokeWidth="1.25" strokeLinejoin="round" />}
      {values.length > 0 && <circle cx={x(values.length - 1)} cy={y(values[values.length - 1])} r="2" fill="currentColor" />}
    </svg>
  );
}
