"use client";

import { useState } from "react";
import { CAT, Seg } from "@/components/analytics/kit";

import { utcLabel, type Frame, type Model } from "@/lib/observatory";
import { mono } from "@/lib/ui";
import { EmptyNote, EvidencePanel, Frame as Panel, short, storyColor, type EvidenceAsk } from "./parts";

/** CAT[0] as an rgb triple: one hue, light to dark, for magnitude. */
const BLUE = [1, 3, 5].map((k) => parseInt(CAT[0].slice(k, k + 2), 16)).join(", ");
const STORIES = 12;
const PUBLISHERS = 16;

/**
 * Which publishers covered which stories, up to this moment: the busiest stories in the range
 * against the publishers with most headlines across them. A cell is a headline count (measured).
 */
export function HeatmapPanel({ m, f, focus, orgId, projectId }: { m: Model; f: Frame; focus: number | null; orgId: string; projectId: string }) {
  const [ask, setAsk] = useState<EvidenceAsk | null>(null);
  const [scale, setScale] = useState<"count" | "row">("count");
  const t = f.t;
  const from = m.windowStart;
  // per story (identity at t): publisher -> headlines in [from, t)
  const rows = f.states
    .filter((s) => s.phase !== "merged")
    .map((s) => {
      const per = new Map<number, number>();
      let n = 0;
      for (const i of s.members) {
        const st = m.d.stories[i];
        m.times[i].forEach((x, k) => {
          if (x >= from && x < t) {
            per.set(st.src[k], (per.get(st.src[k]) ?? 0) + 1);
            n++;
          }
        });
      }
      return { s, per, n };
    })
    .filter((r) => r.n > 0)
    .sort((a, b) => b.n - a.n || a.s.i - b.s.i)
    .slice(0, STORIES);
  const pubTotals = new Map<number, number>();
  for (const r of rows) for (const [p, n] of r.per) pubTotals.set(p, (pubTotals.get(p) ?? 0) + n);
  const pubs = [...pubTotals].sort((a, b) => b[1] - a[1] || a[0] - b[0]).slice(0, PUBLISHERS).map(([p]) => p);
  const max = Math.max(1, ...rows.flatMap((r) => pubs.map((p) => r.per.get(p) ?? 0)));
  const breadth = rows.map((r) => r.per.size);
  return (
    <Panel
      id="sources"
      title="Source coverage · publishers × stories"
      basis={["measured"]}
      controls={
        <Seg
          label="Shade by"
          value={scale}
          onChange={setScale}
          options={[
            { id: "count", label: "Headlines" },
            { id: "row", label: "Share of story" },
          ]}
        />
      }
      note={
        <>
          The {STORIES} stories with most headlines in the range up to this moment, against the {PUBLISHERS} publishers with most headlines across
          them. A cell counts that publisher’s headlines in that story (near-copies included: syndication shows as a dark row). “Publishers” is how
          many distinct domains carried the story so far. Click a cell for the headlines.
        </>
      }
    >
      {!rows.length || !pubs.length ? (
        <EmptyNote>No story headlines in the range before this moment.</EmptyNote>
      ) : (
        <>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px] table-fixed border-collapse text-[12px]">
              <caption className="sr-only">Headlines per publisher and story</caption>
              <colgroup>
                <col className="w-[260px]" />
                <col className="w-[70px]" />
                {pubs.map((p) => (
                  <col key={p} />
                ))}
              </colgroup>
              <thead>
                <tr>
                  <th className={`${mono} pb-2 text-left font-normal`}>Story</th>
                  <th className={`${mono} pb-2 pr-2 text-right font-normal`}>Publishers</th>
                  {pubs.map((p) => (
                    <th key={p} className="h-[96px] pb-1 align-bottom font-normal">
                      <span className="mx-auto block w-[14px] origin-bottom-left translate-x-[10px] -rotate-[60deg] text-left text-[10.5px] whitespace-nowrap text-fg-3" title={m.d.sources[p]}>
                        {short(m.d.sources[p].replace(/^www\./, ""), 22)}
                      </span>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((r, ri) => {
                  const st = m.d.stories[r.s.i];
                  const dim = focus !== null && focus !== r.s.i;
                  const rowMax = Math.max(1, ...pubs.map((p) => r.per.get(p) ?? 0));
                  return (
                    <tr key={st.id} className={dim ? "opacity-30" : ""}>
                      <td className="truncate py-[3px] pr-2 text-fg-2" title={st.title}>
                        <i aria-hidden className="mr-2 inline-block h-2 w-2 rounded-[2px] align-middle" style={{ background: storyColor(st.color) }} />
                        {st.title}
                      </td>
                      <td className="pr-2 text-right font-mono text-fg-3 tabular-nums">{breadth[ri]}</td>
                      {pubs.map((p) => {
                        const n = r.per.get(p) ?? 0;
                        const v = scale === "count" ? n / max : n / rowMax;
                        return (
                          <td key={p} className="p-[1.5px]">
                            <button
                              type="button"
                              disabled={!n}
                              onClick={() =>
                                setAsk({
                                  story: st.id,
                                  source: m.d.sources[p],
                                  from: new Date(from).toISOString(),
                                  to: new Date(t).toISOString(),
                                  title: `${m.d.sources[p]} on “${short(st.title, 48)}”`,
                                })
                              }
                              title={`${m.d.sources[p]} · ${short(st.title, 60)}: ${n} ${n === 1 ? "headline" : "headlines"}`}
                              className="flex h-[22px] w-full items-center justify-center font-mono text-[10.5px] tabular-nums transition-[outline] enabled:hover:outline enabled:hover:outline-1 enabled:hover:outline-fg disabled:cursor-default"
                              style={{ background: n ? `rgba(${BLUE}, ${(0.16 + 0.84 * Math.sqrt(v)).toFixed(3)})` : "var(--sunk)", color: Math.sqrt(v) > 0.6 ? "var(--surface-2)" : "var(--fg-2)" }}
                            >
                              {n || ""}
                            </button>
                          </td>
                        );
                      })}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="mt-2 text-[12px] text-fg-4">
            Shade: {scale === "count" ? `square root of headlines (darkest = ${max})` : "share of the story’s busiest publisher"} · range {utcLabel(from)} to{" "}
            {utcLabel(t)} UTC
          </p>
          <EvidencePanel orgId={orgId} projectId={projectId} ask={ask} onClose={() => setAsk(null)} />
        </>
      )}
    </Panel>
  );
}
