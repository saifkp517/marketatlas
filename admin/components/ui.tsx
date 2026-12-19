import type { ReactNode } from "react";
import { clock } from "@/lib/format";

export const label = "font-mono text-[10.5px] tracking-[0.08em] uppercase text-fg-4";

export function PageHeader({ title, sub, right }: { title: string; sub: ReactNode; right?: ReactNode }) {
  return (
    <header className="mb-6 flex flex-wrap items-end gap-x-6 gap-y-3">
      <div className="min-w-0 flex-1">
        <h1 className="text-[22px] leading-tight font-medium tracking-[-0.02em] text-fg">{title}</h1>
        <p className="mt-1 text-[13px] text-fg-3">{sub}</p>
      </div>
      {right}
    </header>
  );
}

export function Card({ title, right, children, className = "", flush }: { title?: ReactNode; right?: ReactNode; children: ReactNode; className?: string; flush?: boolean }) {
  return (
    <section className={`min-w-0 overflow-hidden rounded-xl border border-line bg-surface ${className}`}>
      {title && (
        <div className="flex items-center gap-3 border-b border-line px-4 py-3">
          <h2 className="text-[13px] font-medium text-fg">{title}</h2>
          {right && <div className="ml-auto text-[12px] text-fg-4">{right}</div>}
        </div>
      )}
      <div className={flush ? "" : "p-4"}>{children}</div>
    </section>
  );
}

export function Stat({ name, value, hint, tone = "text-fg" }: { name: string; value: ReactNode; hint?: ReactNode; tone?: string }) {
  return (
    <div className="min-w-0 rounded-xl border border-line bg-surface px-4 py-3.5">
      <div className={label}>{name}</div>
      <div className={`mt-2 text-[26px] leading-none tracking-[-0.02em] tabular-nums ${tone}`}>{value}</div>
      {hint && <div className="mt-2 truncate text-[12px] text-fg-3">{hint}</div>}
    </div>
  );
}

export function LiveDot({ online, at }: { online: boolean; at: string }) {
  return (
    <span className="inline-flex h-7 items-center gap-2 rounded-full border border-line px-3 text-[12px] text-fg-3">
      <span className={`size-1.5 rounded-full ${online ? "animate-pulse bg-ok" : "bg-danger"}`} />
      {online ? "Live" : "Reconnecting"} · {clock(at)} IST
    </span>
  );
}

export function Badge({ children, tone = "muted" }: { children: ReactNode; tone?: "ok" | "warn" | "bad" | "muted" }) {
  const c = { ok: "border-ok/30 text-ok", warn: "border-warn/40 text-warn", bad: "border-danger/40 text-danger", muted: "border-line text-fg-3" }[tone];
  return <span className={`inline-flex h-5 items-center rounded-full border px-2 text-[11px] whitespace-nowrap ${c}`}>{children}</span>;
}

/** A thin horizontal bar: `value` out of `max`. */
export function Bar({ value, max, tone = "bg-fg-3" }: { value: number; max: number; tone?: string }) {
  return (
    <span className="block h-1.5 w-full overflow-hidden rounded-full bg-surface-4">
      <span className={`block h-full rounded-full ${tone}`} style={{ width: `${max > 0 ? Math.max(2, (value / max) * 100) : 0}%` }} />
    </span>
  );
}

export const th = "px-4 py-2 text-left text-[11.5px] font-normal text-fg-4";
export const td = "px-4 py-2.5";
