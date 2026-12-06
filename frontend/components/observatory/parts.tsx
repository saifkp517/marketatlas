"use client";

import Link from "next/link";
import { useEffect, useState, type ReactNode } from "react";
import { X } from "lucide-react";
import { BasisTag, CAT, Insufficient, type Basis } from "@/components/analytics/kit";
import { fetchEvidence, PHASE_HINT, PHASE_LABEL, useObsRoot, useShared, utcLabel, type Evidence, type Phase } from "@/lib/observatory";
import { timeLabel } from "@/lib/intel";
import { mono } from "@/lib/ui";

// Pieces the Story Observatory pages share: the panel frame (same anatomy as the Overview's),
// phase chips, story colours and the evidence drawer that lists the headlines behind a point.

export const storyColor = (slot: number) => CAT[slot % CAT.length];
export const short = (s: string, n = 64) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** Ingest gaps are drawn with this hatch everywhere (an SVG pattern id). */
export function GapDefs({ id = "gap-hatch" }: { id?: string }) {
  return (
    <defs>
      <pattern id={id} width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
        <rect width="6" height="6" fill="var(--danger)" fillOpacity="0.06" />
        <line x1="0" y1="0" x2="0" y2="6" stroke="var(--danger)" strokeOpacity="0.45" strokeWidth="1.2" />
      </pattern>
    </defs>
  );
}

export function Frame({
  id,
  title,
  basis,
  controls,
  note,
  children,
  className = "",
}: {
  id?: string;
  title: string;
  basis: Basis[];
  controls?: ReactNode;
  note?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section id={id} aria-label={title} className={`min-w-0 rounded-xl border border-line bg-surface-2 p-5 ${className}`}>
      <header className="mb-3 flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0">
          <h2 className="text-[14px] leading-tight font-medium text-fg-2">{title}</h2>
          <p className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1">
            {basis.map((b) => (
              <BasisTag key={b} kind={b} />
            ))}
          </p>
        </div>
        {controls && <div className="flex flex-wrap items-center gap-2">{controls}</div>}
      </header>
      {children}
      {note && <p className="mt-2.5 max-w-[110ch] text-[12px] leading-relaxed text-fg-4">{note}</p>}
    </section>
  );
}

export function EmptyNote({ title = "Nothing at this moment", children }: { title?: string; children: ReactNode }) {
  return (
    <div role="status" className="flex min-h-[120px] flex-col items-start justify-center gap-1.5 rounded-xl border border-dashed border-line px-5 py-6">
      <p className={mono}>{title}</p>
      <p className="max-w-[62ch] text-[13px] leading-relaxed text-fg-2">{children}</p>
    </div>
  );
}
export { Insufficient };

const PHASE_TONE: Record<Phase, string> = {
  emerging: "border-line bg-surface-3 text-fg",
  growing: "border-line bg-surface-3 text-fg",
  peaking: "border-line bg-surface-3 text-fg",
  declining: "border-line text-fg-3",
  inactive: "border-line text-fg-4",
  unobserved: "border-danger/40 text-fg-3",
  merged: "border-line text-fg-4",
};
const PHASE_GLYPH: Record<Phase, string> = { emerging: "◆", growing: "▲", peaking: "●", declining: "▼", inactive: "■", unobserved: "?", merged: "↳" };

export function PhaseChip({ phase }: { phase: Phase }) {
  return (
    <span title={PHASE_HINT[phase]} className={`inline-flex h-[22px] items-center gap-1.5 rounded-md border px-2 text-[12px] whitespace-nowrap ${PHASE_TONE[phase]}`}>
      <span aria-hidden className="text-[9px]">
        {PHASE_GLYPH[phase]}
      </span>
      {PHASE_LABEL[phase]}
    </span>
  );
}

export function Swatch({ color, faded }: { color: string; faded?: boolean }) {
  return <i aria-hidden className="inline-block h-2.5 w-2.5 shrink-0 rounded-[2px]" style={{ background: color, opacity: faded ? 0.45 : 1 }} />;
}

export type EvidenceAsk = { story?: string; from: string; to: string; source?: string; title: string };

/** The headlines behind a clicked point, newest first; the caller owns `ask` (null = closed). */
export function EvidencePanel({ orgId, projectId, ask, onClose }: { orgId: string; projectId: string; ask: EvidenceAsk | null; onClose: () => void }) {
  const [state, setState] = useState<{ key: string; data?: Evidence; error?: string }>({ key: "" });
  const key = ask ? JSON.stringify(ask) : "";
  const root = useObsRoot(orgId, projectId);
  useEffect(() => {
    if (!ask || !root) return;
    let live = true;
    void fetchEvidence(root, { story: ask.story, from: ask.from, to: ask.to, source: ask.source }).then(({ data, error }) => {
      if (live) setState({ key, data: data ?? undefined, error: error?.message });
    });
    return () => {
      live = false;
    };
  }, [root, ask, key]);
  if (!ask) return null;
  const ready = state.key === key;
  return <HeadlineList title={ask.title} span={`${utcLabel(ask.from)} – ${utcLabel(ask.to)} UTC`} loading={!ready} error={ready ? state.error : undefined} data={ready ? state.data : undefined} onClose={onClose} />;
}

export function HeadlineList({
  title,
  span,
  loading,
  error,
  data,
  onClose,
}: {
  title: string;
  span?: string;
  loading?: boolean;
  error?: string;
  data?: Evidence;
  onClose: () => void;
}) {
  return (
    <div className="mt-3 overflow-hidden rounded-lg border border-line bg-sunk" role="region" aria-label={`Headlines behind ${title}`}>
      <div className="flex items-start justify-between gap-3 border-b border-line/60 px-4 py-2.5">
        <p className="min-w-0 text-[13px] text-fg">
          <span className={mono}>Evidence</span>
          <span className="ml-2 text-fg-2">{title}</span>
          {span && <span className="ml-2 text-fg-4">· {span}</span>}
          {data && (
            <span className="ml-2 text-fg-4">
              · {data.total.toLocaleString("en-GB")} {data.total === 1 ? "headline" : "headlines"}
              {data.total > data.shown && `, newest ${data.shown} shown`}
            </span>
          )}
        </p>
        <button type="button" onClick={onClose} aria-label="Close" className="text-fg-4 transition-colors hover:text-fg">
          <X size={15} strokeWidth={1.5} />
        </button>
      </div>
      {loading ? (
        <p className="px-4 py-4 text-[12px] text-fg-4">Loading…</p>
      ) : error ? (
        <p role="alert" className="px-4 py-4 text-[12px] text-danger">
          {error}
        </p>
      ) : !data?.rows.length ? (
        <p className="px-4 py-4 text-[12px] text-fg-4">No headlines in this span.</p>
      ) : (
        <ul className="max-h-[420px] divide-y divide-line/60 overflow-y-auto">
          {data.rows.map((r, i) => (
            <li key={i} className="px-4 py-2.5">
              <a href={r.url} target="_blank" rel="noreferrer" className={`block text-[13px] leading-snug hover:text-fg hover:underline ${r.copy ? "text-fg-3" : "text-fg-2"}`}>
                {r.title}
              </a>
              <p className="mt-1 flex flex-wrap gap-x-2 text-[11.5px] text-fg-4">
                <span>{r.source}</span>
                <span>· {timeLabel(r.ts)}</span>
                {r.copy && <span>· near-copy of an earlier headline</span>}
              </p>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** A compact basis-tagged number. */
export function Stat({ label, value, hint, basis }: { label: string; value: ReactNode; hint?: ReactNode; basis: Basis }) {
  return (
    <div className="min-w-0 rounded-xl border border-line bg-surface-2 px-4 py-3.5">
      <p className="flex items-center justify-between gap-2 text-[12.5px] text-fg-3">
        <span className="truncate">{label}</span>
        <BasisTag kind={basis}>{""}</BasisTag>
      </p>
      <p className="mt-3 font-mono text-[24px] leading-none text-fg tabular-nums">{value}</p>
      {hint && <p className="mt-2 text-[12px] leading-snug text-fg-3">{hint}</p>}
    </div>
  );
}

/** A link to another view, or plain text on a shared page (which serves only itself). */
export function MaybeLink({ href, className, title, children }: { href: string; className?: string; title?: string; children: ReactNode }) {
  const shared = useShared();
  if (shared)
    return (
      <span className={className?.replace(/hover:\S+/g, "")} title={title}>
        {children}
      </span>
    );
  return (
    <Link href={href} className={className} title={title}>
      {children}
    </Link>
  );
}
