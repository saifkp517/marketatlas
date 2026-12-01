"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import dynamic from "next/dynamic";
import { useState } from "react";
import {
  CheckNote,
  Cited,
  LabelTag,
  Readout,
  SectionLabel,
  TrendBadge,
} from "@/components/intel";
import {
  dayLabel,
  REASON_LABEL,
  spanLabel,
  TREND_LABEL,
  timeLabel,
  useIntel,
  type Headline,
  type Story,
  type StorylineDetail,
  type StorylineHistory,
} from "@/lib/intel";
import { mono, textLink } from "@/lib/ui";
import { ProjectFrame, type ProjectContext } from "../../project-frame";
import { StoryHistory } from "./storyline-history";

// Leaflet needs the browser.
const PlacesMap = dynamic(
  () => import("@/components/places-map").then((m) => m.PlacesMap),
  { ssr: false },
);

export function StorylinePage() {
  return <ProjectFrame>{(ctx) => <Storyline {...ctx} />}</ProjectFrame>;
}

// One storyline: its saved numbers, its summary, its incidents in time order (each with its
// headlines and their labels), the commentary around them, and the daily rows behind the numbers.
function Storyline({ orgId, project, base }: ProjectContext) {
  const { storylineId } = useParams<{ storylineId: string }>();
  const { data: l, error } = useIntel<StorylineDetail>(
    orgId,
    `/projects/${project.id}/storylines/${storylineId}`,
  );
  const history = useIntel<StorylineHistory>(
    orgId,
    `/projects/${project.id}/storylines/${storylineId}/history`,
  );

  const back = (
    <Link
      href={`${base}/top-stories`}
      className={`${textLink} mb-6 inline-flex items-center gap-1.5`}
    >
      <ArrowLeft size={14} strokeWidth={1.5} aria-hidden />
      All top stories
    </Link>
  );

  if (error)
    return (
      <>
        {back}
        <p role="alert" className="text-[14px] text-danger">
          {error}
        </p>
      </>
    );
  if (!l) return back;

  const commentary = l.stories.filter((s) => s.label !== "incident");
  const today = l.days[0];
  const asOf = today
    ? `incidents, as of ${dayLabel(today.day, false)}`
    : "no daily row yet";

  return (
    <>
      {back}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <h2 className="max-w-[34em] text-[22px] leading-[1.25] tracking-[-0.015em] text-fg">
          {l.title}
        </h2>
        <TrendBadge trend={l.trend} />
      </div>
      <p className="mt-2 text-[13px] text-fg-3">
        {spanLabel(l.firstSeen, l.lastSeen)} · {l.incidents}{" "}
        {l.incidents === 1 ? "incident" : "incidents"}
        {l.commentary > 0 && ` · ${l.commentary} commentary`}
      </p>

      <div className="mt-6 grid grid-cols-2 gap-px border border-line bg-line sm:grid-cols-4">
        <Readout label="Last 7 days" value={l.n7 ?? "–"} hint={asOf} />
        <Readout label="Last 30 days" value={l.n30 ?? "–"} hint={asOf} />
        <Readout
          label="Normal"
          value={l.baselineWeekly == null ? "–" : l.baselineWeekly.toFixed(1)}
          hint="per week, before this week"
        />
        <Readout
          label="Added"
          value={today ? today.added : "–"}
          hint={today ? `on ${dayLabel(today.day)}` : "no daily row yet"}
        />
      </div>

      {l.summary && (
        <section className="mt-10">
          <SectionLabel>
            Summary · {dayLabel(l.summaryDay!)}
            <CheckNote ok={!!l.summaryOk} />
          </SectionLabel>
          <p className="max-w-[44em] text-[15px] leading-relaxed text-fg-2">
            <Cited text={l.summary} sources={l.sources} />
          </p>
        </section>
      )}

      {l.places.length > 0 && (
        <section className="mt-10">
          <SectionLabel>
            Where · {l.places.length}{" "}
            {l.places.length === 1 ? "place" : "places"} named
          </SectionLabel>
          <PlacesMap places={l.places} height={320} />
        </section>
      )}

      {history.error && (
        <p role="alert" className="mt-10 text-[13px] text-danger">
          {history.error}
        </p>
      )}

      <div className="mt-10 grid gap-10 lg:grid-cols-[minmax(0,1fr)_280px]">
        <div className="min-w-0">
          {history.data && <StoryHistory history={history.data} />}
          {commentary.length > 0 && (
            <section className="mt-10">
              <SectionLabel>Commentary</SectionLabel>
              <Timeline stories={commentary} />
            </section>
          )}
        </div>
        <aside className="lg:sticky lg:top-6 lg:self-start">
          <SectionLabel>Daily record</SectionLabel>
          {l.days.length ? (
            <div className="max-h-[75vh] overflow-y-auto">
              <table className="w-full text-[13px]">
                <thead>
                  <tr className="sticky top-0 z-10 border-y border-line bg-bg">
                    <th className={`${mono} py-2.5 pl-1 text-left font-normal`}>
                      Day
                    </th>
                    <th className={`${mono} py-2.5 text-right font-normal`}>
                      7d
                    </th>
                    <th className={`${mono} py-2.5 text-right font-normal`}>
                      Change
                    </th>
                    <th className={`${mono} py-2.5 text-right font-normal`}>
                      Added
                    </th>
                    <th
                      className={`${mono} py-2.5 pr-1 text-right font-normal`}
                    >
                      Trend
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line border-b border-line font-mono tabular-nums">
                  {l.days.map((d, i) => {
                    const prev = l.days[i + 1];
                    const diff = prev ? d.n7 - prev.n7 : null;
                    return (
                      <tr
                        key={d.day}
                        onClick={() => {
                          window.history.replaceState(
                            null,
                            "",
                            `#day-${d.day}`,
                          );
                          document
                            .getElementById(`day-${d.day}`)
                            ?.scrollIntoView({ behavior: "smooth" });
                        }}
                        className="cursor-pointer hover:bg-white/[0.03]"
                      >
                        <td className="py-2.5 pl-1 text-fg-2">{d.day}</td>
                        <td className="py-2.5 text-right text-fg">{d.n7}</td>
                        <td
                          className={`py-2.5 text-right ${diff && diff > 0 ? "text-fg" : "text-fg-3"}`}
                        >
                          {diff == null
                            ? "–"
                            : diff > 0
                              ? `▲ ${diff}`
                              : diff < 0
                                ? `▼ ${-diff}`
                                : "0"}
                        </td>
                        <td className="py-2.5 text-right text-fg-2">
                          {d.added ? `+${d.added}` : "0"}
                        </td>
                        <td
                          className={`py-2.5 pr-1 text-right ${d.trend === "escalating" ? "text-amber" : "text-fg-3"}`}
                        >
                          {TREND_LABEL[d.trend]}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="text-[13px] text-fg-3">No daily rows yet.</p>
          )}
          <p className="mt-3 text-[12px] leading-relaxed text-fg-4">
            One row is saved per day and never changed. Change is the 7-day
            count against the day before. Above normal means at least 3
            incidents in 7 days and twice the usual weekly rate, so a story can
            be above normal while shrinking.
          </p>

          {l.outlets.length > 0 && (
            <div className="mt-10">
              <SectionLabel>Sources · {l.outlets.length}</SectionLabel>
              <ul className="divide-y divide-line border-y border-line text-[13px]">
                {l.outlets.slice(0, 12).map((o) => (
                  <li
                    key={o.source}
                    className="flex items-baseline justify-between gap-3 py-2 pl-1 pr-1"
                  >
                    <span className="truncate text-fg-2">{o.source}</span>
                    <span className="font-mono text-[12px] text-fg-4 tabular-nums">
                      {o.headlines}
                    </span>
                  </li>
                ))}
              </ul>
              {l.outlets.length > 12 && (
                <p className="mt-2 text-[12px] text-fg-4">
                  and {l.outlets.length - 12} more
                </p>
              )}
            </div>
          )}
        </aside>
      </div>
    </>
  );
}

// Stories grouped under the day they were first reported.
function Timeline({ stories }: { stories: Story[] }) {
  const days = new Map<string, Story[]>();
  for (const s of stories) {
    const d = s.firstSeen.slice(0, 10);
    days.set(d, [...(days.get(d) ?? []), s]);
  }
  return (
    <div className="border-t border-line">
      {[...days].map(([day, list]) => (
        <div
          key={day}
          className="grid gap-x-6 border-b border-line md:grid-cols-[96px_minmax(0,1fr)]"
        >
          <p className={`${mono} pt-4 md:pb-4 md:pl-1`}>
            {dayLabel(day, false)}
          </p>
          <ul className="divide-y divide-line">
            {list.map((s) => (
              <StoryItem key={s.id} story={s} />
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}

const SHOWN = 1;

// A story is one event; its first headline stands for it, the rest fold away.
function StoryItem({ story }: { story: Story }) {
  const [open, setOpen] = useState(false);
  const rest = story.headlines.length - SHOWN;
  const shown = open ? story.headlines : story.headlines.slice(0, SHOWN);
  return (
    <li className="py-4">
      <ul className="space-y-3">
        {shown.map((h, i) => (
          <HeadlineItem key={h.gkgRecordId} h={h} lead={i === 0} />
        ))}
      </ul>
      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1">
        {story.reason && (
          <span className={mono}>
            {REASON_LABEL[story.reason] ?? story.reason}
          </span>
        )}
        {rest > 0 && (
          <button
            type="button"
            onClick={() => setOpen(!open)}
            className={textLink}
            aria-expanded={open}
          >
            {open
              ? "Show less"
              : `${rest} more ${rest === 1 ? "headline" : "headlines"}`}
          </button>
        )}
      </div>
    </li>
  );
}

function HeadlineItem({ h, lead }: { h: Headline; lead: boolean }) {
  return (
    <li>
      <a
        href={h.url}
        target="_blank"
        rel="noreferrer"
        className={`block leading-snug hover:underline ${lead ? "text-[14px] text-fg" : "text-[13px] text-fg-2"}`}
      >
        {h.title}
      </a>
      <p className="mt-1 flex flex-wrap items-center gap-x-2 text-[12px] text-fg-4">
        <span>{h.source}</span>
        {h.ts && <span>· {timeLabel(h.ts)}</span>}
        {h.copies > 0 && (
          <span>
            · {h.copies} {h.copies === 1 ? "copy" : "copies"}
          </span>
        )}
        <span aria-hidden>·</span>
        <LabelTag label={h.label} />
      </p>
    </li>
  );
}
