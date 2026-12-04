"use client";

import Link from "next/link";
import { useState } from "react";
import { Search } from "lucide-react";
import { Seg } from "@/components/analytics/kit";
import { hoursLabel, isActive, utcLabel, type Frame, type Model, type Phase } from "@/lib/observatory";
import { mono } from "@/lib/ui";
import { EmptyNote, Frame as Panel, PhaseChip, Swatch, storyColor } from "./parts";

const PAGE = 30;
type Filter = "all" | "active" | "emerging" | "growing" | "peaking" | "declining" | "ended";
type Sort = "recent" | "total" | "newest" | "publishers" | "drift";

const FILTERS: { id: Filter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "active", label: "Active" },
  { id: "emerging", label: "Emerging" },
  { id: "growing", label: "Growing" },
  { id: "peaking", label: "Peaking" },
  { id: "declining", label: "Declining" },
  { id: "ended", label: "Ended" },
];
const SORTS: { id: Sort; label: string }[] = [
  { id: "recent", label: "Last 24h" },
  { id: "total", label: "Headlines" },
  { id: "newest", label: "Newest" },
  { id: "publishers", label: "Publishers" },
  { id: "drift", label: "Drift" },
];
const ended = (p: Phase) => p === "inactive" || p === "unobserved" || p === "merged";

/** Every story as of this moment: search, filter by phase and size, sort, open. */
export function BrowsePanel({ m, f, href }: { m: Model; f: Frame; href: (i: number) => string | null }) {
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [sort, setSort] = useState<Sort>("recent");
  const [minN, setMinN] = useState<"1" | "2" | "5" | "10">("2");
  const [shown, setShown] = useState(PAGE);
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const list = f.states
    .filter((s) => s.lastAt >= m.windowStart || isActive(s.phase))
    .filter((s) => s.n >= Number(minN))
    .filter((s) => (filter === "all" ? true : filter === "active" ? isActive(s.phase) : filter === "ended" ? ended(s.phase) : s.phase === filter))
    .filter((s) => {
      if (!words.length) return true;
      const title = m.d.stories[s.i].title.toLowerCase();
      return words.every((w) => title.includes(w));
    })
    .sort((a, b) => {
      const d =
        sort === "recent" ? b.v24 - a.v24 || b.n - a.n : sort === "total" ? b.n - a.n : sort === "newest" ? b.firstAt - a.firstAt : sort === "publishers" ? b.publishers - a.publishers : (b.drift ?? -1) - (a.drift ?? -1);
      return d || a.i - b.i;
    });
  return (
    <Panel
      id="browse"
      title={`Browse stories · ${list.length.toLocaleString("en-GB")} as of ${utcLabel(f.t)} UTC`}
      basis={["measured", "inferred"]}
      controls={
        <label className="relative flex items-center">
          <Search size={13} strokeWidth={1.75} className="pointer-events-none absolute left-2 text-fg-4" aria-hidden />
          <input
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              setShown(PAGE);
            }}
            placeholder="Search headlines"
            aria-label="Search story headlines"
            className="h-7 w-[220px] rounded-none border border-line bg-surface-3 pr-2 pl-7 text-[12.5px] text-fg outline-none placeholder:text-fg-4 focus:border-line-strong"
          />
        </label>
      }
      note={
        <>
          Every story with a headline in the range (or still active), as it stood at this moment; numbers count only headlines before it. Phase is a
          rule over the headline times (hover a chip). Drift: 1 − cosine between the story’s centroid now and its founding headline (0 = still worded
          like its first headline); a high value flags a story that absorbed different developments.
        </>
      }
    >
      <div className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-2">
        <Seg label="Phase" value={filter} onChange={(v) => (setFilter(v), setShown(PAGE))} options={FILTERS} />
        <Seg
          label="Minimum headlines"
          value={minN}
          onChange={(v) => (setMinN(v), setShown(PAGE))}
          options={[
            { id: "1", label: "1+" },
            { id: "2", label: "2+" },
            { id: "5", label: "5+" },
            { id: "10", label: "10+" },
          ]}
        />
        <span className="flex items-center gap-2 text-[12px] text-fg-4">
          Sort
          <Seg label="Sort by" value={sort} onChange={setSort} options={SORTS} />
        </span>
      </div>
      {!list.length ? (
        <EmptyNote title="No stories match">Try another phase, a lower minimum or fewer search words.</EmptyNote>
      ) : (
        <>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[860px] table-fixed text-left text-[12.5px]">
              <colgroup>
                <col className="w-5" />
                <col />
                <col className="w-[116px]" />
                <col className="w-[118px]" />
                <col className="w-[76px]" />
                <col className="w-[70px]" />
                <col className="w-[72px]" />
                <col className="w-[70px]" />
                <col className="w-[56px]" />
              </colgroup>
              <thead>
                <tr className={`${mono} border-b border-line`}>
                  <th className="py-2 font-normal" />
                  <th className="py-2 pr-3 font-normal">Story</th>
                  <th className="py-2 font-normal">Phase</th>
                  <th className="py-2 font-normal">First seen</th>
                  <th className="py-2 text-right font-normal">Active for</th>
                  <th className="py-2 text-right font-normal">Headlines</th>
                  <th className="py-2 text-right font-normal">Publishers</th>
                  <th className="py-2 text-right font-normal" title="Headlines in the last 24h">
                    24h
                  </th>
                  <th className="py-2 text-right font-normal">Drift</th>
                </tr>
              </thead>
              <tbody>
                {list.slice(0, shown).map((s) => {
                  const st = m.d.stories[s.i];
                  return (
                    <tr key={st.id} className="border-b border-line transition-colors hover:bg-surface-2">
                      <td className="py-2">
                        <Swatch color={storyColor(st.color)} faded={!isActive(s.phase)} />
                      </td>
                      <td className="py-2 pr-3">
                        {href(s.i) ? (
                          <Link href={href(s.i)!} className="block truncate text-fg-2 hover:text-fg hover:underline" title={st.title}>
                            {st.title}
                          </Link>
                        ) : (
                          <span className="block truncate text-fg-2" title={st.title}>
                            {st.title}
                          </span>
                        )}
                      </td>
                      <td className="py-2">
                        <PhaseChip phase={s.phase} />
                      </td>
                      <td className="py-2 font-mono text-fg-3 tabular-nums">{utcLabel(s.firstAt)}</td>
                      <td className="py-2 text-right font-mono text-fg-3 tabular-nums">{hoursLabel((s.lastAt - s.firstAt) / 3_600_000)}</td>
                      <td className="py-2 text-right font-mono text-fg tabular-nums">{s.n}</td>
                      <td className="py-2 text-right font-mono text-fg-2 tabular-nums">{s.publishers}</td>
                      <td className="py-2 text-right font-mono text-fg-2 tabular-nums">{s.v24 || "–"}</td>
                      <td className="py-2 text-right font-mono text-fg-3 tabular-nums">{s.drift === null ? "–" : s.drift.toFixed(2)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {list.length > shown && (
            <button type="button" onClick={() => setShown(shown + PAGE * 2)} className="mt-3 text-[13px] text-fg-3 transition-colors hover:text-fg">
              Show more ({list.length - shown} left)
            </button>
          )}
        </>
      )}
    </Panel>
  );
}
