"use client";

import type { LiveStats } from "@/lib/queries";
import { ago, bytes, int, ms, stamp, usd, when } from "@/lib/format";
import { Badge, Bar, Card, LiveDot, PageHeader, Stat, td, th } from "@/components/ui";
import { useStream } from "@/components/use-stream";

/** GDELT writes a file every 15 minutes; past this the ingest looks stuck. */
const STALE_MIN = 35;

/** Articles per hour as bars; the hover title gives the exact numbers. */
function Hourly({ data }: { data: LiveStats["hourly"] }) {
  const max = Math.max(1, ...data.map((d) => d.articles));
  const total = data.reduce((a, d) => a + d.articles, 0);
  return (
    <Card title="Articles added per hour" right={`${int(total)} in 48 h · IST`}>
      <div className="flex h-40 items-end gap-[3px]" role="img" aria-label={`Articles added per hour over 48 hours, ${int(total)} in all`}>
        {data.map((d) => (
          <div key={d.hour} className="group relative flex h-full flex-1 items-end" title={`${when(d.hour)} · ${int(d.articles)} articles · ${int(d.titles)} new headlines`}>
            <div
              className={`w-full rounded-t-[2px] transition-colors ${d.articles ? "bg-fg-3/70 group-hover:bg-fg" : "bg-surface-4"}`}
              style={{ height: d.articles ? `${Math.max(3, (d.articles / max) * 100)}%` : 2 }}
            />
          </div>
        ))}
      </div>
      <div className="mt-2 flex justify-between font-mono text-[10.5px] text-fg-4">
        <span>{when(data[0].hour)}</span>
        <span>{when(data[Math.floor(data.length / 2)].hour)}</span>
        <span>now</span>
      </div>
    </Card>
  );
}

export function Live({ initial }: { initial: LiveStats }) {
  const { data: s, online } = useStream("/api/stream", initial);
  const lagMin = s.ingest.lastFinishedAt ? (Date.parse(s.at) - Date.parse(s.ingest.lastFinishedAt)) / 60000 : Infinity;
  const healthy = lagMin < STALE_MIN;
  const english = s.ingest.rows24h ? Math.round((s.ingest.english24h / s.ingest.rows24h) * 100) : 0;
  const backlog = s.corpus.pendingEmbed + s.corpus.unclustered;
  const outletMax = Math.max(1, ...s.outlets.map((o) => o.n));
  const days = s.corpus.oldest ? Math.ceil((Date.parse(s.at) - Date.parse(s.corpus.oldest)) / 86400000) : 0;

  return (
    <>
      <PageHeader title="Overview" sub="Is the corpus filling, can people search it, and what does it cost." right={<LiveDot online={online} at={s.at} />} />

      {/* the one question first: is ingestion running */}
      <div
        className={`mb-4 flex flex-wrap items-center gap-x-4 gap-y-1 rounded-xl border px-4 py-3 text-[13px] ${healthy ? "border-ok/25 bg-ok/5" : "border-warn/40 bg-warn/5"}`}
      >
        <span className={`font-medium ${healthy ? "text-ok" : "text-warn"}`}>{healthy ? "Ingestion running" : "Ingestion looks stalled"}</span>
        <span className="text-fg-2">
          Last file {s.ingest.lastStamp ? stamp(s.ingest.lastStamp) : "none"} IST, finished {ago(s.ingest.lastFinishedAt, s.at)}
        </span>
        <span className="text-fg-3">
          {s.ingest.lastHour} {s.ingest.lastHour === 1 ? "file" : "files"} in the last hour (expect 4) · {int(s.ingest.articlesLastHour)} new articles
        </span>
      </div>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat name="Articles" value={int(s.corpus.articles)} hint={`${days} days kept · database ${bytes(s.corpus.dbBytes)}`} />
        <Stat name="Headlines" value={int(s.corpus.titles)} hint={`in ${int(s.corpus.stories)} stories`} />
        <Stat
          name="Searches · 24 h"
          value={int(s.search.day)}
          tone={s.search.errors ? "text-warn" : "text-fg"}
          hint={`avg ${ms(s.search.avgMs)}${s.search.errors ? ` · ${s.search.errors} failed` : " · none failed"}`}
        />
        <Stat name="LLM spend · 24 h" value={usd(s.spend.usd)} hint={`${int(s.spend.turns)} chat replies · ${int(s.spend.guestTurns)} guest`} />
      </div>

      <div className="mt-3 grid gap-3 lg:grid-cols-3">
        <div className="lg:col-span-2">
          <Hourly data={s.hourly} />
        </div>
        <Card title="Pipeline" right={backlog ? <Badge tone="warn">{int(backlog)} waiting</Badge> : <Badge tone="ok">caught up</Badge>}>
          <dl className="grid gap-3 text-[13px]">
            {[
              ["Waiting for embedding", int(s.corpus.pendingEmbed), s.corpus.pendingEmbed > 0],
              ["Embedded, not clustered", int(s.corpus.unclustered), s.corpus.unclustered > 0],
              ["Files ingested", int(s.ingest.files), false],
              ["English rows · 24 h", `${english}%`, false],
              ["Rows read · 24 h", int(s.ingest.rows24h), false],
            ].map(([k, v, warn]) => (
              <div key={k as string} className="flex items-baseline justify-between gap-3 border-b border-line/60 pb-2 last:border-0 last:pb-0">
                <dt className="text-fg-3">{k}</dt>
                <dd className={`font-mono tabular-nums ${warn ? "text-warn" : "text-fg"}`}>{v}</dd>
              </div>
            ))}
          </dl>
          {s.search.sources.length > 0 && (
            <div className="mt-4 flex flex-wrap gap-1.5">
              {s.search.sources.map((x) => (
                <Badge key={x.source}>
                  {x.source} · {x.n}
                </Badge>
              ))}
            </div>
          )}
        </Card>
      </div>

      <div className="mt-3 grid gap-3 lg:grid-cols-2">
        <Card title="Recent searches" right="newest first" flush>
          {s.searches.length ? (
            <table className="w-full table-fixed text-[13px]">
              <thead>
                <tr className="border-b border-line">
                  <th className={th}>Question</th>
                  <th className={`${th} w-20 text-right`}>Results</th>
                  <th className={`${th} w-20 text-right`}>Time</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line/60">
                {s.searches.map((q, i) => (
                  <tr key={i} className="align-top">
                    <td className={td}>
                      <span className="block truncate text-fg" title={q.question}>
                        {q.question}
                      </span>
                      <span className="mt-0.5 flex gap-2 text-[11.5px] text-fg-4">
                        {ago(q.at, s.at)}
                        {q.source && <span>· {q.source}</span>}
                        {q.error && <span className="truncate text-danger">· {q.error}</span>}
                      </span>
                    </td>
                    <td className={`${td} text-right font-mono text-fg-2 tabular-nums`}>{q.results ?? "–"}</td>
                    <td className={`${td} text-right font-mono text-fg-3 tabular-nums`}>{ms(q.ms)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className="p-4 text-[13px] text-fg-4">No searches yet.</p>
          )}
        </Card>

        <Card title="Recent GDELT files" right="15-min files" flush>
          <table className="w-full text-[13px]">
            <thead>
              <tr className="border-b border-line">
                <th className={th}>File (IST)</th>
                <th className={`${th} text-right`}>Rows</th>
                <th className={`${th} text-right`}>English</th>
                <th className={`${th} text-right`}>New articles</th>
                <th className={`${th} text-right`}>New headlines</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line/60 font-mono tabular-nums">
              {s.files.map((f) => (
                <tr key={f.stamp}>
                  <td className={`${td} text-fg-2`} title={`finished ${when(f.finishedAt)} IST`}>
                    {stamp(f.stamp)}
                  </td>
                  <td className={`${td} text-right text-fg-3`}>{int(f.rows)}</td>
                  <td className={`${td} text-right text-fg-3`}>{int(f.english)}</td>
                  <td className={`${td} text-right text-fg`}>{int(f.articles)}</td>
                  <td className={`${td} text-right text-fg-2`}>{int(f.titles)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      </div>

      <Card title="Top outlets · 24 h" right="articles published" className="mt-3">
        {s.outlets.length ? (
          <ul className="grid gap-x-8 gap-y-2.5 sm:grid-cols-2">
            {s.outlets.map((o) => (
              <li key={o.name} className="grid grid-cols-[minmax(0,1fr)_56px] items-center gap-x-3 gap-y-1 text-[13px]">
                <span className="truncate text-fg-2">{o.name}</span>
                <span className="text-right font-mono text-fg-3 tabular-nums">{int(o.n)}</span>
                <span className="col-span-2">
                  <Bar value={o.n} max={outletMax} />
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-[13px] text-fg-4">No articles in the last 24 hours.</p>
        )}
      </Card>
    </>
  );
}
