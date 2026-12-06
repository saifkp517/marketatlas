"use client";

import { createContext, useContext, useEffect, useState, type ReactNode, type RefObject } from "react";
import { X } from "lucide-react";
import { fetchDrill, type Drill, type DrillFilter, type RangeId, type Resp, type Unavailable } from "@/lib/analytics";
import { timeLabel } from "@/lib/intel";
import { mono } from "@/lib/ui";

// Shared pieces of the Overview dashboard: the context every chart reads, the panel that gives
// every chart the same loading / empty / insufficient / unavailable states, the basis tag that
// says whether a value is measured, estimated or inferred, and the headline drill-down.

export type Ax = { orgId: string; projectId: string; range: RangeId; live: boolean; base: string };
const AxContext = createContext<Ax | null>(null);
export const AxProvider = AxContext.Provider;
export function useAx() {
  const v = useContext(AxContext);
  if (!v) throw new Error("useAx outside AxProvider");
  return v;
}
/** Refresh interval for charts while the project collects live. */
export const refreshMs = (ax: Ax) => (ax.live ? 60_000 : null);

// ---------- colour (docs: dataviz skill; the dark categorical steps, validated adjacent-pair) ----------

export const CAT = ["#338ced", "#e76624", "#00a888", "#d28e05", "#e24d8b", "#0aac23", "#9887ef", "#eb6263"] as const;
/** "All other" / unclassified: a neutral, never a series colour. */
export const NEUTRAL = "#5a5d64";
export const NEUTRAL_SOFT = "#2f333a";
export const TICK = { fill: "var(--fg-3)", fontSize: 10.5, fontFamily: "var(--font-mono)" };
export const GRID = "var(--line)";
export const TIP = "rounded-lg border border-line bg-surface-4 px-3 py-2 text-[12px] text-fg-2 shadow-none";
/** Ink for the observed series and the surfaces drawn over charts. */
export const INK = "var(--fg)";
export const SIGNAL = "#eb6263";

// ---------- basis tags ----------

export type Basis = "measured" | "estimate" | "inferred";
const BASIS: Record<Basis, { label: string; hint: string; dot: ReactNode }> = {
  measured: {
    label: "Measured",
    hint: "Counted directly from stored headlines or GDELT fields.",
    dot: <circle cx="4" cy="4" r="3" fill="currentColor" />,
  },
  estimate: {
    label: "Estimate",
    hint: "A statistical model or classifier output: expected values, scores, labels.",
    dot: (
      <>
        <circle cx="4" cy="4" r="3" fill="none" stroke="currentColor" strokeWidth="1" />
        <path d="M4 1a3 3 0 0 1 0 6z" fill="currentColor" />
      </>
    ),
  },
  inferred: {
    label: "Inferred",
    hint: "A reading drawn from measured or estimated values by a rule; treat as a lead, not a fact.",
    dot: <circle cx="4" cy="4" r="2.5" fill="none" stroke="currentColor" strokeWidth="1" strokeDasharray="1.6 1.2" />,
  },
};

export function BasisTag({ kind, children }: { kind: Basis; children?: ReactNode }) {
  const b = BASIS[kind];
  return (
    <span title={`${b.label}: ${b.hint}`} className={`${mono} inline-flex items-center gap-1.5 whitespace-nowrap`}>
      <svg width="8" height="8" viewBox="0 0 8 8" aria-hidden className="text-fg-3">
        {b.dot}
      </svg>
      {children ?? b.label}
    </span>
  );
}

// ---------- controls ----------

export function Seg<T extends string>({
  value,
  onChange,
  options,
  label,
}: {
  value: T;
  onChange: (v: T) => void;
  options: readonly { id: T; label: string; disabled?: boolean; title?: string }[];
  label: string;
}) {
  return (
    <div role="group" aria-label={label} className="inline-flex gap-0.5 rounded-lg border border-line bg-sunk p-0.5">
      {options.map((o) => (
        <button
          key={o.id}
          type="button"
          disabled={o.disabled}
          title={o.title}
          aria-pressed={value === o.id}
          onClick={() => onChange(o.id)}
          className={`h-6 rounded-md px-2.5 text-[12px] whitespace-nowrap transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
            value === o.id ? "bg-surface-4 text-fg" : "text-fg-3 hover:bg-surface-3 hover:text-fg"
          }`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Legend({ items }: { items: { label: string; color: string; hint?: string; dashed?: boolean }[] }) {
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1.5 text-[12px] text-fg-2">
      {items.map((i) => (
        <li key={i.label} title={i.hint} className="flex items-center gap-2">
          <span
            aria-hidden
            className="h-2.5 w-2.5 shrink-0 rounded-[2px]"
            style={i.dashed ? { border: `1.5px dashed ${i.color}` } : { background: i.color }}
          />
          {i.label}
        </li>
      ))}
    </ul>
  );
}

// ---------- states ----------

const bone = "animate-pulse rounded-lg bg-surface-3 motion-reduce:animate-none";

export function Skeleton({ h = 240 }: { h?: number }) {
  return <div aria-busy="true" aria-label="Loading" className={bone} style={{ height: h }} />;
}

function Notice({ title, children, tone = "plain" }: { title: string; children: ReactNode; tone?: "plain" | "danger" }) {
  return (
    <div
      role={tone === "danger" ? "alert" : "status"}
      className={`flex min-h-[120px] flex-col items-start justify-center gap-1.5 rounded-xl border border-dashed px-5 py-6 ${
        tone === "danger" ? "border-danger/50" : "border-line"
      }`}
    >
      <p className={`${mono} ${tone === "danger" ? "text-danger" : ""}`}>{title}</p>
      <p className="max-w-[62ch] text-[13px] leading-relaxed text-fg-2">{children}</p>
    </div>
  );
}
export const Insufficient = ({ need }: { need: string }) => <Notice title="Not enough data yet">Needs {need}.</Notice>;
export const Unavail = ({ u }: { u: Pick<Unavailable, "missing" | "detail"> }) => (
  <Notice title={`Unavailable · needs ${u.missing}`}>{u.detail}</Notice>
);

type Chart<T> = { ref: RefObject<HTMLDivElement | null>; data: (Resp<T> | Unavailable) | undefined; error?: string; loading: boolean };

/**
 * The frame every chart shares: title, basis tags, controls, a one-line method note, and the
 * right state for what the endpoint answered. `children` only renders for a ready result.
 */
export function Panel<T>({
  id,
  title,
  basis,
  chart,
  controls,
  note,
  height = 260,
  className = "",
  children,
  below,
}: {
  id?: string;
  title: string;
  basis: Basis[];
  chart: Chart<T>;
  controls?: ReactNode;
  note?: ReactNode;
  height?: number;
  className?: string;
  children: (d: T & { status: "ready" }) => ReactNode;
  /** Rendered under the chart even while it loads (the drill-down). */
  below?: ReactNode;
}) {
  const { data, error, loading, ref } = chart;
  return (
    <section ref={ref} id={id} aria-label={title} className={`min-w-0 rounded-xl border border-line bg-surface-2 p-5 ${className}`}>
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
      <div className={loading && data ? "opacity-60 transition-opacity" : "transition-opacity"} aria-busy={loading}>
        {error && !data ? (
          <Notice title="Could not load" tone="danger">
            {error}
          </Notice>
        ) : !data ? (
          <Skeleton h={height} />
        ) : data.status === "empty" ? (
          <Notice title="No data">This project has no dated headlines yet.</Notice>
        ) : data.status === "insufficient" ? (
          <Insufficient need={data.need} />
        ) : data.status === "unavailable" ? (
          <Unavail u={data} />
        ) : (
          children(data as T & { status: "ready" })
        )}
      </div>
      {note && data?.status === "ready" && <p className="mt-2.5 text-[12px] leading-relaxed text-fg-4">{note}</p>}
      {below}
    </section>
  );
}

// ---------- drill-down ----------

const REASON = (r: string) => r.replace(/_/g, " ");

/**
 * The headlines behind a clicked point. The caller owns `filter` (null = closed); this loads at
 * most a dozen rows and says how many more match.
 */
export function DrillPanel({ filter, title, onClose }: { filter: DrillFilter | null; title: string; onClose: () => void }) {
  const ax = useAx();
  const [state, setState] = useState<{ key: string; data?: Drill; error?: string }>({ key: "" });
  const key = filter ? JSON.stringify(filter) : "";
  useEffect(() => {
    if (!filter) return;
    let live = true;
    void fetchDrill(ax.orgId, ax.projectId, filter).then(({ data, error }) => {
      if (live) setState({ key, data: data ?? undefined, error: error?.message });
    });
    return () => {
      live = false;
    };
  }, [ax.orgId, ax.projectId, filter, key]);
  if (!filter) return null;
  const ready = state.key === key;
  const d = ready ? state.data : undefined;
  return (
    <div className="mt-3 overflow-hidden rounded-lg border border-line bg-sunk" role="region" aria-label={`Headlines behind ${title}`}>
      <div className="flex items-start justify-between gap-3 border-b border-line/60 px-4 py-2.5">
        <p className="min-w-0 text-[13px] text-fg">
          <span className={mono}>Behind the data</span>
          <span className="ml-2 text-fg-2">{title}</span>
          {d && (
            <span className="ml-2 text-fg-4">
              · {d.total.toLocaleString("en-GB")} {d.total === 1 ? "headline" : "headlines"}
              {d.total > d.shown && `, newest ${d.shown} shown`}
            </span>
          )}
        </p>
        <button type="button" onClick={onClose} aria-label="Close" className="text-fg-4 transition-colors hover:text-fg">
          <X size={15} strokeWidth={1.5} />
        </button>
      </div>
      {!ready ? (
        <p className="px-4 py-4 text-[12px] text-fg-4">Loading…</p>
      ) : state.error ? (
        <p role="alert" className="px-4 py-4 text-[12px] text-danger">
          {state.error}
        </p>
      ) : !d?.rows.length ? (
        <p className="px-4 py-4 text-[12px] text-fg-4">No headlines match.</p>
      ) : (
        <ul className="divide-y divide-line/60">
          {d.rows.map((r, i) => (
            <li key={i} className="px-4 py-2.5">
              <a href={r.url} target="_blank" rel="noreferrer" className="block text-[13px] leading-snug text-fg-2 hover:text-fg hover:underline">
                {r.title}
              </a>
              <p className="mt-1 flex flex-wrap gap-x-2 text-[11.5px] text-fg-4">
                <span>{r.source}</span>
                <span>· {timeLabel(r.ts)}</span>
                {r.label && (
                  <span>
                    · {r.label}
                    {r.reason ? `, ${REASON(r.reason)}` : ""}
                  </span>
                )}
                {r.copy && <span>· near-copy of an earlier headline</span>}
              </p>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Drill state for a panel: set a filter + title on click, clear on close. */
export function useDrill() {
  const [d, setD] = useState<{ filter: DrillFilter; title: string } | null>(null);
  return {
    open: (filter: DrillFilter, title: string) => setD({ filter, title }),
    close: () => setD(null),
    panel: <DrillPanel filter={d?.filter ?? null} title={d?.title ?? ""} onClose={() => setD(null)} />,
    active: d,
  };
}
