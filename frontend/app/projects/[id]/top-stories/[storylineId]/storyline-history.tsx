"use client";

import { useState } from "react";
import { AlertEntry, CheckNote, Cited, Empty, SectionLabel, TrendBadge } from "@/components/intel";
import { dayLabel, TREND_LABEL, timeLabel, type HistoryDay, type StorylineHistory } from "@/lib/intel";
import { mono, textLink } from "@/lib/ui";

const SHOWN = 3;

// Storylines folded into this one, then one block per saved day, newest first: what was added,
// whether the trend flipped, the summary saved that day and what alerting did.
export function StoryHistory({ history: h }: { history: StorylineHistory }) {
  const days = [...h.days].reverse();
  return (
    <>
      {h.merged.length > 0 && (
        <section className="mt-10 first:mt-0">
          <SectionLabel>Merged into this story · {h.merged.length}</SectionLabel>
          <ul className="divide-y divide-line border-y border-line text-[13px]">
            {h.merged.map((m) => (
              <li key={m.id} className="flex items-baseline justify-between gap-4 py-2.5 pl-1 pr-1">
                <span className="min-w-0 text-fg-2">{m.title}</span>
                <span className="shrink-0 font-mono text-[12px] text-fg-4 tabular-nums">
                  {m.mergedAt ? dayLabel(m.mergedAt, false) : "–"}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="mt-10 first:mt-0">
        <SectionLabel>Day by day · newest first</SectionLabel>
        {days.length ? (
          <div className="border-t border-line">
            {days.map((d) => (
              <Day key={d.day} day={d} merged={h.merged.filter((m) => m.mergedAt?.slice(0, 10) === d.day).map((m) => m.title)} />
            ))}
          </div>
        ) : (
          <Empty>No daily rows yet.</Empty>
        )}
      </section>
    </>
  );
}

function Day({ day: d, merged }: { day: HistoryDay; merged: string[] }) {
  const [more, setMore] = useState(false);
  const [moreAlerts, setMoreAlerts] = useState(false);
  const news = more ? d.newIncidents : d.newIncidents.slice(0, SHOWN);
  const alerts = moreAlerts ? d.alerts : d.alerts.slice(0, SHOWN);
  const fired = d.alerts.filter((a) => a.outcome === "fired").length;
  const flip = d.trendChange;

  return (
    <div id={`day-${d.day}`} className="grid scroll-mt-6 gap-x-6 border-b border-line py-4 transition-colors target:bg-amber/5 md:grid-cols-[96px_minmax(0,1fr)]">
      <p className={`${mono} pt-0.5 md:pl-1`}>{dayLabel(d.day, false)}</p>
      <div className="min-w-0">
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <p className="text-[14px] text-fg">
            {d.added ? `+${d.added} new ${d.added === 1 ? "incident" : "incidents"}` : <span className="text-fg-3">No new incidents</span>}
            <span className="ml-2 font-mono text-[12px] text-fg-4 tabular-nums">
              {d.incidents} in total · {d.n7} in 7 days
            </span>
          </p>
          <TrendBadge trend={d.trend} />
        </div>
        {flip && (
          <p className={`mt-1 font-mono text-[12px] ${flip.to === "escalating" ? "text-amber" : "text-fg-3"}`}>
            {TREND_LABEL[flip.from]} → {TREND_LABEL[flip.to]}
          </p>
        )}
        {merged.length > 0 && <p className="mt-1 text-[12px] text-fg-4">Merged in: {merged.join(", ")}</p>}

        {news.length > 0 && (
          <ul className="mt-3 space-y-2.5">
            {news.map((s) => (
              <li key={s.id}>
                {s.url ? (
                  <a href={s.url} target="_blank" rel="noreferrer" className="block text-[13px] leading-snug text-fg-2 hover:underline">
                    {s.title}
                  </a>
                ) : (
                  <p className="text-[13px] leading-snug text-fg-3">{s.title ?? "Headline not found"}</p>
                )}
                <p className="mt-0.5 text-[12px] text-fg-4">
                  {s.source && `${s.source} · `}
                  {timeLabel(s.firstSeen)}
                </p>
              </li>
            ))}
          </ul>
        )}
        {d.newIncidents.length > SHOWN && (
          <button type="button" onClick={() => setMore(!more)} className={`${textLink} mt-2`} aria-expanded={more}>
            {more ? "Show fewer" : `${d.newIncidents.length - SHOWN} more`}
          </button>
        )}

        {d.summary && (
          <div className="mt-4">
            <p className={mono}>
              Summary
              <CheckNote ok={d.summary.numbersOk && (d.summary.linksOk ?? true)} />
            </p>
            <p className="mt-1.5 max-w-[44em] text-[14px] leading-relaxed text-fg-2">
              <Cited text={d.summary.text} sources={d.summary.sources} />
            </p>
          </div>
        )}

        {d.alerts.length > 0 && (
          <div className="mt-4">
            <p className={mono}>
              Alerts · {fired} fired, {d.alerts.length - fired} suppressed
            </p>
            <ul className="mt-1 divide-y divide-line">
              {alerts.map((a, i) => (
                <AlertEntry key={`${a.sliceTs}-${a.storyId}-${i}`} alert={a} />
              ))}
            </ul>
            {d.alerts.length > SHOWN && (
              <button type="button" onClick={() => setMoreAlerts(!moreAlerts)} className={`${textLink} mt-1`} aria-expanded={moreAlerts}>
                {moreAlerts ? "Show fewer" : `${d.alerts.length - SHOWN} more`}
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
