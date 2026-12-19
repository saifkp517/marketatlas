"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import type { ClusterList, ClusterSummary, Filters } from "@/lib/clusters";
import { ago, int, when } from "@/lib/format";
import { Badge, Card, LiveDot, PageHeader, Stat, td, th } from "@/components/ui";
import { useStream } from "@/components/use-stream";

// lib/clusters.ts is server-only, so the few constants the client needs are repeated here.
const JOIN_AT = 0.72;
const ACTIVE_DAYS = 3;

type Data = { at: string; summary: ClusterSummary; list: ClusterList };

function query(f: Partial<Filters>) {
  const p = new URLSearchParams();
  if (f.sort && f.sort !== "size") p.set("sort", f.sort);
  if (f.min !== undefined && f.min !== 2) p.set("min", String(f.min));
  if (f.q) p.set("q", f.q);
  if (f.page && f.page > 1) p.set("page", String(f.page));
  return p.toString();
}
const href = (f: Partial<Filters>) => {
  const s = query(f);
  return s ? `/clusters?${s}` : "/clusters";
};

/** Stories by size bucket. Bars are stories; the label also gives how many headlines they hold. */
function Histogram({ s }: { s: ClusterSummary }) {
  const max = Math.max(1, ...s.histogram.map((h) => h.stories));
  const single = s.stories ? Math.round(((s.histogram[0]?.stories ?? 0) / s.stories) * 100) : 0;
  return (
    <Card title="Story sizes" right="headlines per story">
      <div className="grid gap-2.5">
        {s.histogram.map((h) => (
          <div key={h.bucket} className="grid grid-cols-[48px_minmax(0,1fr)_120px] items-center gap-3 text-[12.5px]">
            <span className="font-mono text-fg-3">{h.bucket}</span>
            <span className="block h-5 overflow-hidden rounded bg-surface-3">
              <span className="block h-full rounded bg-fg-3/70" style={{ width: `${h.stories ? Math.max(1, (h.stories / max) * 100) : 0}%` }} />
            </span>
            <span className="text-right font-mono text-fg-2 tabular-nums">
              {int(h.stories)} <span className="text-fg-4">· {int(h.headlines)} hl</span>
            </span>
          </div>
        ))}
      </div>
      <p className="mt-4 text-[12px] leading-relaxed text-fg-4">
        {single}% of stories are a single headline. Mostly singles means the {JOIN_AT} threshold may be too tight; a few huge stories mean it may be too
        loose.
      </p>
    </Card>
  );
}

export function ClustersLive({ initial, filters }: { initial: Data; filters: Filters }) {
  const router = useRouter();
  const qs = query(filters);
  const { data, online } = useStream<Data>(`/api/clusters/stream${qs ? `?${qs}` : ""}`, initial);
  const { summary: s, list } = data;
  const clusteredPct = s.clustered + s.waiting ? Math.round((s.clustered / (s.clustered + s.waiting)) * 100) : 100;

  return (
    <>
      <PageHeader
        title="Clusters"
        sub={`Each headline joins the closest story at similarity ≥ ${JOIN_AT}, or starts a new one. Stories with nothing new for ${ACTIVE_DAYS} days close.`}
        right={<LiveDot online={online} at={data.at} />}
      />

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat name="Stories" value={int(s.stories)} hint={`${int(s.active)} active · ${int(s.multi)} with 2+ headlines`} />
        <Stat name="Largest story" value={int(s.largest)} hint="headlines" />
        <Stat
          name="Headlines clustered"
          value={`${clusteredPct}%`}
          tone={s.waiting ? "text-warn" : "text-fg"}
          hint={`${int(s.clustered)} clustered · ${int(s.waiting)} waiting`}
        />
        <Stat name="New stories" value={int(s.created1h)} hint={`last hour · ${int(s.created24h)} in 24 h`} />
      </div>

      <div className="mt-3 grid gap-3 lg:grid-cols-[minmax(0,1fr)_340px]">
        <Card
          flush
          title="Stories"
          right={`${int(list.total)} match · page ${list.page} of ${list.pages}`}
        >
          <form
            className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-3 text-[12.5px]"
            onSubmit={(e) => {
              e.preventDefault();
              const fd = new FormData(e.currentTarget);
              router.push(href({ sort: filters.sort, min: Number(fd.get("min")) || 1, q: String(fd.get("q") ?? "").trim() }));
            }}
          >
            <input
              name="q"
              defaultValue={filters.q}
              placeholder="Search starting headlines"
              aria-label="Search starting headlines"
              className="h-8 min-w-0 flex-1 rounded-lg border border-line bg-bg px-3 text-fg outline-none placeholder:text-fg-4 focus:border-line-strong sm:max-w-[320px]"
            />
            <label className="flex h-8 items-center gap-2 rounded-lg border border-line bg-bg pl-3 text-fg-4 focus-within:border-line-strong">
              Min size
              <input name="min" type="number" min={1} defaultValue={filters.min} className="h-full w-14 bg-transparent pr-2 text-fg tabular-nums outline-none" />
            </label>
            <button type="submit" className="h-8 rounded-lg border border-line-strong bg-surface-3 px-3 text-fg hover:bg-surface-4">
              Apply
            </button>
            <div className="ml-auto flex overflow-hidden rounded-lg border border-line" role="group" aria-label="Sort">
              {(["size", "recent"] as const).map((k) => (
                <Link
                  key={k}
                  href={href({ ...filters, sort: k, page: 1 })}
                  aria-current={filters.sort === k ? "true" : undefined}
                  className={`px-3 py-1.5 ${filters.sort === k ? "bg-surface-3 text-fg" : "text-fg-3 hover:text-fg"}`}
                >
                  {k === "size" ? "Largest" : "Last seen"}
                </Link>
              ))}
            </div>
          </form>

          {list.rows.length ? (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[720px] table-fixed text-[13px]">
                <thead>
                  <tr className="border-b border-line">
                    <th className={th}>Starting headline</th>
                    <th className={`${th} w-20 text-right`}>Size</th>
                    <th className={`${th} w-20 text-right`}>Articles</th>
                    <th className={`${th} w-20 text-right`}>Sources</th>
                    <th className={`${th} w-36 text-right`}>Seen</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line/60">
                  {list.rows.map((r) => (
                    <tr key={r.id} className="cursor-pointer align-top transition-colors hover:bg-surface-2" onClick={() => router.push(`/clusters/${r.id}`)}>
                      <td className={td}>
                        <Link href={`/clusters/${r.id}`} className="line-clamp-2 text-fg hover:underline" onClick={(e) => e.stopPropagation()}>
                          {r.title}
                        </Link>
                        <span className="mt-1 flex items-center gap-2 text-[11.5px] text-fg-4">
                          <span className="font-mono">#{r.id}</span>
                          {r.active ? <Badge tone="ok">active</Badge> : <Badge>closed</Badge>}
                        </span>
                      </td>
                      <td className={`${td} text-right font-mono text-fg tabular-nums`}>{int(r.size)}</td>
                      <td className={`${td} text-right font-mono text-fg-2 tabular-nums`}>{int(r.articles)}</td>
                      <td className={`${td} text-right font-mono text-fg-2 tabular-nums`}>{int(r.sources)}</td>
                      <td className={`${td} text-right text-[12px] text-fg-3`}>
                        <span className="block" title={`last seen ${when(r.lastSeen)} UTC`}>
                          {ago(r.lastSeen, data.at)}
                        </span>
                        <span className="block text-fg-4" title={`first seen ${when(r.firstSeen)} UTC`}>
                          since {when(r.firstSeen)}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="p-4 text-[13px] text-fg-4">No stories match. Lower the minimum size or clear the search.</p>
          )}

          {list.pages > 1 && (
            <div className="flex items-center justify-between border-t border-line px-4 py-2.5 text-[12.5px]">
              {list.page > 1 ? (
                <Link href={href({ ...filters, page: list.page - 1 })} className="text-fg-2 hover:text-fg">
                  ← Previous
                </Link>
              ) : (
                <span />
              )}
              <span className="text-fg-4">
                {(list.page - 1) * 50 + 1}–{Math.min(list.total, list.page * 50)} of {int(list.total)}
              </span>
              {list.page < list.pages ? (
                <Link href={href({ ...filters, page: list.page + 1 })} className="text-fg-2 hover:text-fg">
                  Next →
                </Link>
              ) : (
                <span />
              )}
            </div>
          )}
        </Card>

        <div className="grid content-start gap-3">
          <Histogram s={s} />
        </div>
      </div>
    </>
  );
}
