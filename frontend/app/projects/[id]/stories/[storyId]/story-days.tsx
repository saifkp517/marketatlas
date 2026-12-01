"use client";

import { useState } from "react";
import { Empty, LabelTag, SectionLabel } from "@/components/intel";
import { StoryBadges } from "@/components/story-parts";
import { dayLabel, timeLabel, type StoryDay, type StoryHistory, type TermName } from "@/lib/intel";
import { mono, textLink } from "@/lib/ui";

const SHOWN = 5;
const TERM_LABEL: Record<TermName, string> = { sources: "Sources", size: "Size", velocity: "Velocity", coherence: "Coherence" };
const TERM_ORDER: TermName[] = ["sources", "size", "velocity", "coherence"];

// One block per day, newest first, showing what that day's saved ranking has for the story:
// rank, score, each term raw and scaled, the labels, the totals, and the headlines that arrived.
export function StoryDays({ history: h }: { history: StoryHistory }) {
  const days = [...h.days].reverse();
  return (
    <section>
      <SectionLabel>Day by day · newest first</SectionLabel>
      {days.length ? (
        <div className="border-t border-line">
          {days.map((d) => (
            <Day key={d.day} day={d} />
          ))}
        </div>
      ) : (
        <Empty>No headlines yet.</Empty>
      )}
    </section>
  );
}

const fmt = (t: TermName, v: number) => (t === "sources" || t === "size" ? String(v) : t === "velocity" ? v.toFixed(2) : v.toFixed(2));

function Day({ day: d }: { day: StoryDay }) {
  const [all, setAll] = useState(false);
  const shown = all ? d.newHeadlines : d.newHeadlines.slice(0, SHOWN);

  return (
    <div id={`day-${d.day}`} className="grid scroll-mt-6 gap-x-6 border-b border-line py-4 transition-colors target:bg-amber/5 md:grid-cols-[96px_minmax(0,1fr)]">
      <p className={`${mono} pt-0.5 md:pl-1`}>{dayLabel(d.day, false)}</p>
      <div className="min-w-0">
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
          <p className="font-mono text-[13px] text-fg tabular-nums">
            #{d.rank} <span className="text-fg-4">of {d.ranked}</span> · score {d.score.toFixed(2)}
          </p>
          <p className="text-[12px] text-fg-4">
            {d.headlines} {d.headlines === 1 ? "headline" : "headlines"} from {d.outlets} {d.outlets === 1 ? "outlet" : "outlets"}
          </p>
        </div>
        <div className="mt-2">
          <StoryBadges labels={d.labels} />
        </div>
        <p className="mt-2 font-mono text-[12px] text-fg-4 tabular-nums">
          {TERM_ORDER.map((t, i) => (
            <span key={t}>
              {i > 0 && " · "}
              {TERM_LABEL[t]} {fmt(t, d.terms[t].raw)} <span className="text-fg-3">({d.terms[t].norm.toFixed(2)})</span>
            </span>
          ))}
        </p>

        {shown.length > 0 && (
          <ul className="mt-3 space-y-2.5">
            {shown.map((h) => (
              <li key={`${h.url}-${h.ts}`}>
                <a href={h.url} target="_blank" rel="noreferrer" className={`block text-[13px] leading-snug hover:underline ${h.copy ? "text-fg-3" : "text-fg-2"}`}>
                  {h.title}
                </a>
                <p className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[12px] text-fg-4">
                  <span>{h.outlet}</span>
                  <span>· {timeLabel(h.ts)}</span>
                  {h.copy && <span>· copy</span>}
                  <span aria-hidden>·</span>
                  <LabelTag label={h.label} />
                </p>
              </li>
            ))}
          </ul>
        )}
        {d.newHeadlines.length > SHOWN && (
          <button type="button" onClick={() => setAll(!all)} className={`${textLink} mt-2`} aria-expanded={all}>
            {all ? "Show fewer" : `${d.newHeadlines.length - SHOWN} more`}
          </button>
        )}
      </div>
    </div>
  );
}
