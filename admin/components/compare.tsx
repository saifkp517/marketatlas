"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { useMemo, useState, useTransition } from "react";
import { Seg } from "@/components/seg";
import { Table } from "@/components/charts";
import { modelName, pct, tokens, total, usd, duration, int, type Compare as CompareData } from "@/lib/types";

const dateInput =
  "h-8 border border-line bg-surface-3 px-2 text-[12.5px] text-fg outline-none [color-scheme:dark] focus:border-line-strong";

type Span = [string, string];
const valid = (s: Span) => s[0] && s[1] && s[0] <= s[1] && Date.parse(s[1]) - Date.parse(s[0]) <= 91 * 86_400_000;

/** Two date ranges side by side: per-turn averages of the steward's chat turns, with % change.
 *  The ranges live in the URL; the server reads them and sends the numbers. */
export function Compare({ data, end }: { data: CompareData; end: string }) {
  const router = useRouter();
  const params = useSearchParams();
  const [pending, start] = useTransition();
  const [model, setModel] = useState("all");
  const [a, setA] = useState<Span>([data.a.from, data.a.to]);
  const [b, setB] = useState<Span>([data.b.from, data.b.to]);
  const ok = valid(a) && valid(b);
  const push = (na: Span, nb: Span) => {
    setA(na);
    setB(nb);
    if (!valid(na) || !valid(nb)) return;
    const p = new URLSearchParams(params.toString());
    p.set("aFrom", na[0]);
    p.set("aTo", na[1]);
    p.set("bFrom", nb[0]);
    p.set("bTo", nb[1]);
    start(() => router.replace(`?${p.toString()}`, { scroll: false }));
  };
  const setAv = (v: Span) => push(v, b);
  const setBv = (v: Span) => push(a, v);

  const models = useMemo(() => [...new Set([...(data?.a.models ?? []), ...(data?.b.models ?? [])].map((m) => m.model ?? "unknown"))], [data]);
  const pick = (rows: CompareData["a"]["models"]) => total(rows.filter((r) => model === "all" || (r.model ?? "unknown") === model));
  const A = data ? pick(data.a.models) : null;
  const B = data ? pick(data.b.models) : null;

  const per = (t: NonNullable<typeof A>, k: "input" | "output" | "cacheRead" | "cacheWrite" | "cost" | "toolCalls" | "toolMs") => (t.turns ? t[k] / t.turns : null);
  const delta = (x: number | null, y: number | null) => {
    if (x == null || y == null) return "–";
    if (x === 0) return y === 0 ? "0%" : "new";
    const c = ((y - x) / x) * 100;
    return `${c > 0 ? "+" : ""}${Math.abs(c) < 10 ? c.toFixed(1) : Math.round(c)}%`;
  };
  const metric = (label: string, k: Parameters<typeof per>[1], f: (v: number) => string) => {
    const x = A ? per(A, k) : null;
    const y = B ? per(B, k) : null;
    return [label, x == null ? "–" : f(x), y == null ? "–" : f(y), delta(x, y)];
  };
  const avg = (label: string, x: number | null, y: number | null, f: (v: number) => string) => [label, x == null ? "–" : f(x), y == null ? "–" : f(y), delta(x, y)];
  const rate = (t: NonNullable<typeof A>) => (t.checked ? (t.passed / t.checked) * 100 : null);
  const rows = A && B
    ? [
        ["Turns", int(A.turns), int(B.turns), delta(A.turns, B.turns)],
        metric("Input tokens / turn", "input", tokens),
        metric("Output tokens / turn", "output", tokens),
        metric("Cache-read tokens / turn", "cacheRead", tokens),
        metric("Cache-write tokens / turn", "cacheWrite", tokens),
        metric("Cost / turn", "cost", usd),
        metric("Tool calls / turn", "toolCalls", (v) => v.toFixed(1)),
        metric("Tool time / turn", "toolMs", (v) => duration(v / 1000)),
        ["Citation check pass rate", pct(A.passed, A.checked), pct(B.passed, B.checked), rate(A) == null || rate(B) == null ? "–" : `${rate(B)! - rate(A)! >= 0 ? "+" : ""}${(rate(B)! - rate(A)!).toFixed(0)} pts`],
        avg("Turn latency", A.timed ? A.latencyMs / A.timed : null, B.timed ? B.latencyMs / B.timed : null, (v) => duration(v / 1000)),
        ["Retried turns", pct(A.retried, A.counted), pct(B.retried, B.counted), A.counted && B.counted ? `${(B.retried / B.counted - A.retried / A.counted) * 100 >= 0 ? "+" : ""}${((B.retried / B.counted - A.retried / A.counted) * 100).toFixed(0)} pts` : "–"],
      ]
    : [];

  const range = (label: string, v: Span, set: (s: Span) => void) => (
    <div className="flex flex-wrap items-center gap-2 text-[12.5px] text-fg-3">
      <span className="w-3 text-fg">{label}</span>
      <input type="date" aria-label={`${label} from`} value={v[0]} max={v[1] || end} onChange={(e) => set([e.target.value, v[1]])} className={dateInput} />
      <span aria-hidden>to</span>
      <input type="date" aria-label={`${label} to`} value={v[1]} min={v[0]} max={end} onChange={(e) => set([v[0], e.target.value])} className={dateInput} />
    </div>
  );

  return (
    <div className={`mt-4 border border-line bg-surface p-4 ${pending ? "opacity-60" : ""}`}>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
        <span className="text-[13.5px] text-fg">Compare two periods</span>
        <Seg
          label="Model"
          value={model}
          onChange={setModel}
          options={[{ id: "all", label: "All models" }, ...models.map((m) => ({ id: m, label: modelName(m === "unknown" ? null : m) }))]}
        />
      </div>
      <div className="mb-4 flex flex-wrap gap-x-8 gap-y-2">
        {range("A", a, setAv)}
        {range("B", b, setBv)}
      </div>
      {!ok ? (
        <p className="text-[13px] text-fg-4">Pick valid dates (the start before the end, at most 90 days each).</p>
        ) : (
        <Table
          head={[{ label: "Per turn" }, { label: data ? `A · ${data.a.from} → ${data.a.to}` : "A", num: true }, { label: data ? `B · ${data.b.from} → ${data.b.to}` : "B", num: true }, { label: "Change", num: true }]}
          rows={rows}
        />
      )}
      <p className="mt-2 text-[12px] text-fg-4">Change = B against A. Turn latency is message in to reply saved, recorded from 2026-12-05; tool time is the part spent inside tools.</p>
    </div>
  );
}
