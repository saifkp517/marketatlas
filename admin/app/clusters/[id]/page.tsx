import Link from "next/link";
import { notFound } from "next/navigation";
import { Badge, Card, Stat, label } from "@/components/ui";
import { ACTIVE_DAYS, JOIN_AT, getCluster } from "@/lib/clusters";
import { int, when } from "@/lib/format";

export const dynamic = "force-dynamic";

/** Similarity to the centroid: under the join threshold means the story has drifted from this headline. */
function Sim({ v }: { v: number | null }) {
  if (v === null) return <span className="font-mono text-fg-4">–</span>;
  const tone = v < JOIN_AT ? "text-danger" : v < JOIN_AT + 0.05 ? "text-warn" : "text-fg-2";
  return (
    <span className="flex items-center justify-end gap-2" title={`similarity to the story's centroid; joins at ${JOIN_AT}`}>
      <span className="hidden h-1.5 w-14 overflow-hidden rounded-full bg-surface-4 sm:block">
        <span className={`block h-full rounded-full ${v < JOIN_AT ? "bg-danger" : v < JOIN_AT + 0.05 ? "bg-warn" : "bg-fg-3"}`} style={{ width: `${Math.max(0, Math.min(1, v)) * 100}%` }} />
      </span>
      <span className={`font-mono tabular-nums ${tone}`}>{v.toFixed(3)}</span>
    </span>
  );
}

export default async function ClusterPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ [k: string]: string | string[] | undefined }> }) {
  const [{ id }, sp] = await Promise.all([params, searchParams]);
  const page = Math.max(1, Math.floor(Number(sp.page ?? 1)) || 1);
  const c = await getCluster(id, page);
  if (!c) notFound();

  return (
    <>
      <Link href="/clusters" className="text-[12.5px] text-fg-3 hover:text-fg">
        ← Clusters
      </Link>
      <header className="mt-3 mb-6">
        <div className="flex flex-wrap items-center gap-2 text-[12px] text-fg-4">
          <span className="font-mono">Story #{c.id}</span>
          {c.active ? <Badge tone="ok">active</Badge> : <Badge>closed: nothing new for {ACTIVE_DAYS}+ days</Badge>}
        </div>
        <h1 className="mt-2 max-w-[880px] text-[22px] leading-snug font-medium tracking-[-0.02em] text-fg">{c.title}</h1>
        <p className="mt-2 text-[13px] text-fg-3">
          Started {when(c.firstSeen)} IST · last headline {when(c.lastSeen)} IST · headlines listed in the order they were first seen
        </p>
      </header>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat name="Headlines" value={int(c.headlines)} hint={c.headlines !== c.size ? `stored size ${int(c.size)}` : undefined} />
        <Stat name="Articles" value={int(c.articles)} hint={`from ${int(c.sources)} sources`} />
        <Stat name="Avg similarity" value={c.avgSim === null ? "–" : c.avgSim.toFixed(3)} hint="to the centroid" />
        <Stat
          name="Lowest similarity"
          value={c.minSim === null ? "–" : c.minSim.toFixed(3)}
          tone={c.belowJoin ? "text-danger" : "text-fg"}
          hint={c.belowJoin ? `${c.belowJoin} headlines now below ${JOIN_AT}: drifting` : `all at or above ${JOIN_AT}`}
        />
      </div>

      <Card
        className="mt-3"
        flush
        title="Headlines"
        right={c.pages > 1 ? `page ${c.page} of ${c.pages} · 200 per page` : `${int(c.headlines)} in all`}
      >
        <ol className="divide-y divide-line/60">
          {c.rows.map((h, i) => (
            <li key={h.hash} className="grid gap-x-4 gap-y-2 px-4 py-3 sm:grid-cols-[36px_minmax(0,1fr)_120px]">
              <span className="font-mono text-[11.5px] text-fg-4 tabular-nums">{(c.page - 1) * 200 + i + 1}</span>
              <div className="min-w-0">
                <p className="text-[13.5px] text-fg">{h.title}</p>
                <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11.5px] text-fg-4">
                  <span>{when(h.firstSeen)} IST</span>
                  {h.countries.slice(0, 8).map((cc) => (
                    <span key={cc} className="rounded border border-line px-1 font-mono text-[10.5px] text-fg-3">
                      {cc}
                    </span>
                  ))}
                  {h.countries.length > 8 && <span>+{h.countries.length - 8}</span>}
                </p>
                {h.articles.length > 0 && (
                  <details className="group mt-2">
                    <summary className="cursor-pointer list-none text-[12px] text-fg-3 select-none hover:text-fg">
                      <span className="group-open:hidden">▸</span>
                      <span className="hidden group-open:inline">▾</span> {h.articles.length + h.moreArticles}{" "}
                      {h.articles.length + h.moreArticles === 1 ? "article" : "articles"}
                    </summary>
                    <ul className="mt-2 grid gap-1 border-l border-line pl-3 text-[12px]">
                      {h.articles.map((a) => (
                        <li key={a.url} className="flex min-w-0 gap-2">
                          <span className="w-24 shrink-0 font-mono text-fg-4">{when(a.publishedAt)}</span>
                          <a href={a.url} target="_blank" rel="noreferrer" className="truncate text-fg-2 hover:text-fg hover:underline" title={a.url}>
                            {a.source}
                          </a>
                        </li>
                      ))}
                      {h.moreArticles > 0 && <li className="text-fg-4">and {int(h.moreArticles)} more</li>}
                    </ul>
                  </details>
                )}
              </div>
              <div className="sm:text-right">
                <div className={`${label} sm:hidden`}>Similarity</div>
                <Sim v={h.similarity} />
              </div>
            </li>
          ))}
        </ol>
        {c.pages > 1 && (
          <div className="flex items-center justify-between border-t border-line px-4 py-2.5 text-[12.5px]">
            {c.page > 1 ? (
              <Link href={`/clusters/${c.id}?page=${c.page - 1}`} className="text-fg-2 hover:text-fg">
                ← Previous
              </Link>
            ) : (
              <span />
            )}
            {c.page < c.pages ? (
              <Link href={`/clusters/${c.id}?page=${c.page + 1}`} className="text-fg-2 hover:text-fg">
                Next →
              </Link>
            ) : (
              <span />
            )}
          </div>
        )}
      </Card>
    </>
  );
}
