"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Empty, Loading, SectionLabel } from "@/components/intel";
import { api } from "@/lib/auth-client";
import { agoLabel, dayLabel } from "@/lib/intel";
import { mono } from "@/lib/ui";

// Story progression for a supply chain (backend supply-chain/alerts): every news cluster that
// named a place on the graph becomes one entry, placed at the cluster's median article time.
// Read top to bottom it is the story moving forward: 12:00 X happened, 12:10 Y happened.
// Facts only: what the headlines report, and what is connected to it on the graph.

type Entry = {
  id: string;
  storyId: string;
  eventAt: string | null;
  articleCount: number;
  seeds: { id: string; name: string; kind: string | null }[];
  where: string[];
  title: string;
  summary: string;
  upstream: string[];
  downstream: string[];
  sources: { title: string; source: string; url: string }[];
};

const SHOWN = 6;

/** "Dahej (terminal), Hazira (terminal), +3 more" → names only, capped. */
function Connected({ label, nodes }: { label: string; nodes: string[] }) {
  const [open, setOpen] = useState(false);
  const names = nodes.filter((n) => !/^\+\d+ more$/.test(n)).map((n) => n.replace(/ \([^)]*\)$/, ""));
  const extra = nodes.find((n) => /^\+\d+ more$/.test(n));
  if (!names.length) return null;
  const shown = open ? names : names.slice(0, SHOWN);
  const hidden = names.length - shown.length;
  return (
    <p className="text-[12.5px] leading-relaxed text-fg-3">
      <span className="text-fg-4">{label} </span>
      {shown.join(", ")}
      {hidden > 0 && (
        <button type="button" onClick={() => setOpen(true)} className="ml-1 text-fg-4 transition-colors hover:text-fg-2">
          +{hidden}
        </button>
      )}
      {open && extra && <span className="text-fg-4"> {extra}</span>}
    </p>
  );
}

export function StoryProgression({ chainId }: { chainId: string }) {
  const [entries, setEntries] = useState<Entry[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    void api<Entry[]>(`/api/chains/${chainId}/alerts`).then(({ data, error }) => {
      if (!live) return;
      if (data) setEntries(data);
      else setError(error?.message ?? "Couldn't load the story progression.");
    });
    return () => {
      live = false;
    };
  }, [chainId]);

  if (error)
    return (
      <p role="alert" className="text-[13px] text-danger">
        {error}
      </p>
    );
  if (!entries) return <Loading what="Loading story progression" />;
  if (!entries.length)
    return <Empty>Nothing yet. A news cluster joins the progression once it has 10 articles and names a place on the graph.</Empty>;

  // Oldest first, grouped by UTC day: the story reads forward.
  const sorted = [...entries].sort((a, b) => (a.eventAt ?? "").localeCompare(b.eventAt ?? ""));
  const days = new Map<string, Entry[]>();
  for (const e of sorted) {
    const k = e.eventAt ? e.eventAt.slice(0, 10) : "undated";
    days.set(k, [...(days.get(k) ?? []), e]);
  }
  const last = sorted[sorted.length - 1]?.eventAt;

  return (
    <section aria-label="Story progression">
      <SectionLabel action={last ? <span className={mono}>latest {agoLabel(last)}</span> : undefined}>
        Story progression · {entries.length} {entries.length === 1 ? "event" : "events"}
      </SectionLabel>
      {[...days.entries()].map(([day, list]) => (
        <div key={day} className="mb-6">
          <h2 className={`${mono} mb-2 border-b border-line pb-2`}>{day === "undated" ? "Undated" : dayLabel(day)}</h2>
          <ol>
            {list.map((e) => (
              <li key={e.id} className="grid grid-cols-[64px_1fr] gap-4 py-3">
                <time
                  dateTime={e.eventAt ?? undefined}
                  title={`Median time of the cluster's ${e.articleCount} articles (UTC)`}
                  className="pt-0.5 font-mono text-[12px] text-fg-3 tabular-nums"
                >
                  {e.eventAt ? e.eventAt.slice(11, 16) : "—"}
                </time>
                <div className="min-w-0 border-l border-line pl-4">
                  <p className={`${mono} text-amber`}>{e.seeds.map((s) => s.name).join(" · ")}</p>
                  <h3 className="mt-1 text-[15px] leading-snug tracking-[-0.01em] text-fg">{e.title}</h3>
                  <p className="mt-1 max-w-[80ch] text-[13.5px] leading-relaxed text-fg-2">{e.summary}</p>
                  <div className="mt-2 space-y-0.5">
                    <Connected label="Upstream:" nodes={e.upstream} />
                    <Connected label="Downstream:" nodes={e.downstream} />
                  </div>
                  <p className="mt-1.5 text-[12px] text-fg-4">
                    <Link href={`/chains/${chainId}?event=${e.id}`} className="text-fg-3 hover:text-fg hover:underline">
                      Show on graph
                    </Link>
                    {" · "}
                    {e.articleCount} articles ·{" "}
                    {e.sources.map((s, i) => (
                      <span key={s.url}>
                        {i > 0 && " · "}
                        <a href={s.url} target="_blank" rel="noreferrer" title={s.title} className="transition-colors hover:text-fg-2 hover:underline">
                          {s.source}
                        </a>
                      </span>
                    ))}
                  </p>
                </div>
              </li>
            ))}
          </ol>
        </div>
      ))}
    </section>
  );
}
