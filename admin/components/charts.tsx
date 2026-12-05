"use client";

import { useState, type ReactNode } from "react";
import { Bar, BarChart, CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { GRID, TICK, TIP, mono } from "@/lib/ui";
import { shortDay } from "@/lib/types";

export type Series = { key: string; label: string; color: string };
type Datum = Record<string, string | number | null>;

/** A section heading: mono label, one quiet line under it. */
export function Section({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
  return (
    <section className="mt-12">
      <div className="mb-4 flex items-baseline gap-3 border-b border-line pb-2">
        <h2 className="text-[17px] tracking-[-0.01em] text-fg">{title}</h2>
        {note && <p className="text-[12.5px] text-fg-4">{note}</p>}
      </div>
      {children}
    </section>
  );
}

/** A figure: title, legend, the plot, and a table twin behind a toggle. */
export function ChartCard({
  title,
  series,
  data,
  format,
  controls,
  children,
  empty,
}: {
  title: string;
  series: Series[];
  data: Datum[];
  format: (v: number) => string;
  controls?: ReactNode;
  children: ReactNode;
  empty?: boolean;
}) {
  const [table, setTable] = useState(false);
  return (
    <figure className="min-w-0 border border-line bg-surface p-4">
      <figcaption className="mb-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <span className="text-[13.5px] text-fg">{title}</span>
        <span className="flex items-center gap-3">
          {controls}
          <button
            type="button"
            onClick={() => setTable((t) => !t)}
            aria-pressed={table}
            className="text-[12px] text-fg-4 transition-colors hover:text-fg-2"
          >
            {table ? "Chart" : "Table"}
          </button>
        </span>
      </figcaption>
      {series.length > 1 && (
        <ul className="mb-2 flex flex-wrap gap-x-4 gap-y-1 text-[12px] text-fg-3">
          {series.map((s) => (
            <li key={s.key} className="flex items-center gap-1.5">
              <span aria-hidden className="h-2.5 w-2.5 rounded-[2px]" style={{ background: s.color }} />
              {s.label}
            </li>
          ))}
        </ul>
      )}
      {empty ? (
        <p className="grid h-[200px] place-items-center text-[13px] text-fg-4">Nothing recorded in this range.</p>
      ) : table ? (
        <div className="max-h-[220px] overflow-auto">
          <table className="w-full text-[12px] tabular-nums">
            <thead className="sticky top-0 bg-surface text-left text-fg-4">
              <tr>
                <th className="py-1 pr-3 font-normal">Day</th>
                {series.map((s) => (
                  <th key={s.key} className="py-1 pr-3 text-right font-normal">
                    {s.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data.map((d) => (
                <tr key={String(d.day)} className="border-t border-line/60 text-fg-2">
                  <td className="py-1 pr-3">{shortDay(String(d.day))}</td>
                  {series.map((s) => (
                    <td key={s.key} className="py-1 pr-3 text-right">
                      {d[s.key] == null ? "–" : format(Number(d[s.key]))}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div role="img" aria-label={title} className="h-[200px] w-full">
          {children}
        </div>
      )}
    </figure>
  );
}

function Tip({
  active,
  payload,
  label,
  series,
  format,
}: {
  active?: boolean;
  payload?: { dataKey?: string | number; value?: number | string | null }[];
  label?: string | number;
  series: Series[];
  format: (v: number) => string;
}) {
  if (!active || !payload?.length) return null;
  return (
    <div className={TIP}>
      <p className="mb-1 text-fg">{shortDay(String(label))}</p>
      {series.map((s) => {
        const p = payload.find((x) => x.dataKey === s.key);
        if (!p || p.value == null) return null;
        return (
          <p key={s.key} className="flex items-center gap-2 tabular-nums">
            <span aria-hidden className="h-2 w-2 rounded-[2px]" style={{ background: s.color }} />
            <span className="text-fg-3">{s.label}</span>
            <span className="ml-auto pl-3 text-fg">{format(Number(p.value))}</span>
          </p>
        );
      })}
    </div>
  );
}

// Axis labels drop trailing zeros ($0.200 -> $0.2). A format that rounds 0.5 up to 1 is a count, so its
// axis keeps whole numbers.
const axisLabel = (format: (v: number) => string) => (v: number) => format(v).replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "");

const axes = (format: (v: number) => string, days: number) => (
  <>
    <CartesianGrid stroke={GRID} vertical={false} />
    <XAxis
      dataKey="day"
      tickFormatter={shortDay}
      tick={TICK}
      axisLine={{ stroke: "var(--line-strong)" }}
      tickLine={false}
      interval={days > 16 ? Math.ceil(days / 8) - 1 : days > 8 ? 1 : 0}
    />
    <YAxis tick={TICK} axisLine={false} tickLine={false} width={48} tickFormatter={axisLabel(format)} allowDecimals={format(0.5) !== format(1)} />
  </>
);

/** Daily bars, stacked (parts of one total) or grouped. 2px gaps between segments. */
export function Bars({ data, series, format, stacked = true }: { data: Datum[]; series: Series[]; format: (v: number) => string; stacked?: boolean }) {
  return (
    <ResponsiveContainer width="100%" height="100%">
      <BarChart data={data} margin={{ top: 4, right: 4, bottom: 0, left: 0 }} barCategoryGap="28%">
        {axes(format, data.length)}
        <Tooltip cursor={{ fill: "var(--surface-4)", opacity: 0.6 }} content={<Tip series={series} format={format} />} isAnimationActive={false} />
        {series.map((s, i) => (
          <Bar
            key={s.key}
            dataKey={s.key}
            fill={s.color}
            stackId={stacked ? "a" : undefined}
            stroke={stacked ? "var(--surface)" : undefined}
            strokeWidth={stacked ? 2 : 0}
            radius={stacked ? (i === series.length - 1 ? [3, 3, 0, 0] : 0) : [3, 3, 0, 0]}
            isAnimationActive={false}
          />
        ))}
      </BarChart>
    </ResponsiveContainer>
  );
}

/** One line per series, 2px, markers on every point (days are few). */
export function Lines({ data, series, format }: { data: Datum[]; series: Series[]; format: (v: number) => string }) {
  return (
    <ResponsiveContainer width="100%" height="100%">
      <LineChart data={data} margin={{ top: 6, right: 8, bottom: 0, left: 0 }}>
        {axes(format, data.length)}
        <Tooltip cursor={{ stroke: "var(--line-strong)" }} content={<Tip series={series} format={format} />} isAnimationActive={false} />
        {series.map((s) => (
          <Line
            key={s.key}
            dataKey={s.key}
            stroke={s.color}
            strokeWidth={2}
            dot={{ r: 3, fill: s.color, stroke: "var(--surface)", strokeWidth: 2 }}
            activeDot={{ r: 4.5, stroke: "var(--surface)", strokeWidth: 2 }}
            connectNulls
            isAnimationActive={false}
          />
        ))}
      </LineChart>
    </ResponsiveContainer>
  );
}

/** A KPI: label, value, one quiet line. No plot, so no hover layer. */
export function Tile({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="min-w-0 bg-surface px-4 py-3.5">
      <p className={mono}>{label}</p>
      <p className="mt-2 text-[26px] leading-none tracking-[-0.02em] text-fg tabular-nums">{value}</p>
      {hint && <p className="mt-2 truncate text-[12px] text-fg-4">{hint}</p>}
    </div>
  );
}

/** A compact table; numeric columns right-aligned. */
export function Table({ head, rows }: { head: { label: string; num?: boolean }[]; rows: ReactNode[][] }) {
  return (
    <div className="overflow-x-auto border border-line bg-surface">
      <table className="w-full min-w-[520px] text-[12.5px] tabular-nums">
        <thead>
          <tr className="text-fg-4">
            {head.map((h) => (
              <th key={h.label} className={`px-3 py-2 font-normal ${h.num ? "text-right" : "text-left"}`}>
                {h.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className="border-t border-line/60 text-fg-2">
              {r.map((c, j) => (
                <td key={j} className={`px-3 py-2 ${head[j]?.num ? "text-right" : "text-left"} ${j === 0 ? "text-fg" : ""}`}>
                  {c}
                </td>
              ))}
            </tr>
          ))}
          {!rows.length && (
            <tr>
              <td colSpan={head.length} className="px-3 py-4 text-fg-4">
                Nothing recorded in this range.
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}
