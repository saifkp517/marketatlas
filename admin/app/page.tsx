import { Dashboard } from "@/components/dashboard";
import { getBenchmarks, getCompare } from "@/lib/queries";
import { isoDay, shiftDay } from "@/lib/types";

export const dynamic = "force-dynamic";

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const RANGES = [7, 14, 30];

type Params = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export default async function Page({ searchParams }: { searchParams: Promise<Params> }) {
  const sp = await searchParams;
  const end = isoDay(new Date());
  const days = RANGES.includes(Number(one(sp.days))) ? Number(one(sp.days)) : 14;
  const from = shiftDay(end, 1 - days);
  const date = (key: string, fallback: string) => {
    const v = one(sp[key]);
    return v && DATE.test(v) && !Number.isNaN(Date.parse(v)) ? v : fallback;
  };
  // Compare: the last 7 days against the 7 before, unless the URL says otherwise.
  let aFrom = date("aFrom", shiftDay(end, -13));
  let aTo = date("aTo", shiftDay(end, -7));
  let bFrom = date("bFrom", shiftDay(end, -6));
  let bTo = date("bTo", end);
  const span = (f: string, t: string) => f <= t && Date.parse(t) - Date.parse(f) <= 91 * 86_400_000;
  if (!span(aFrom, aTo) || !span(bFrom, bTo)) [aFrom, aTo, bFrom, bTo] = [shiftDay(end, -13), shiftDay(end, -7), shiftDay(end, -6), end];

  const [b, compare] = await Promise.all([getBenchmarks(from, end), getCompare(aFrom, aTo, bFrom, bTo)]);

  return (
    <main className="mx-auto max-w-[1120px] px-4 py-8 sm:px-8 md:py-10">
      <header className="mb-8 flex flex-wrap items-end justify-between gap-4 border-b border-line pb-6">
        <div>
          <h1 className="text-[28px] leading-[1.15] tracking-[-0.025em] text-fg">Benchmarks</h1>
          <p className="mt-2 text-[14px] text-fg-3">How the system performs and what it costs. Read-only; days are UTC.</p>
        </div>
        <nav aria-label="Range" className="inline-flex border border-line">
          {RANGES.map((d) => (
            <a
              key={d}
              href={`?days=${d}`}
              aria-current={d === days ? "true" : undefined}
              className={`inline-flex h-7 items-center px-2.5 text-[12px] transition-colors ${d === days ? "bg-surface-4 text-fg" : "text-fg-3 hover:bg-surface-2 hover:text-fg"}`}
            >
              {d}d
            </a>
          ))}
        </nav>
      </header>
      <Dashboard b={b} compare={compare} end={end} />
    </main>
  );
}
