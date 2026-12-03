"use client";

import Link from "next/link";
import { useState } from "react";
import { Empty, SectionLabel, Loading } from "@/components/intel";
import { RankMove, Sparkline, StoryBadges, TERMS } from "@/components/story-parts";
import { dayLabel, useIntel, type RankedStories, type RankedStory } from "@/lib/intel";
import { mono } from "@/lib/ui";
import { ProjectFrame, type ProjectContext } from "../project-frame";

export function StoriesPage() {
  return <ProjectFrame>{(ctx) => <Stories {...ctx} />}</ProjectFrame>;
}

const COLS = "md:grid-cols-[56px_minmax(0,1fr)_168px_120px]";

// Every story ranked on one day with the sampler's score. Past days are rebuilt from today's
// clusters, not from what was shown that day.
function Stories({ orgId, project, base }: ProjectContext) {
  const [day, setDay] = useState<string | null>(null);
  const [incidents, setIncidents] = useState(false);
  const query = `${day ? `asOf=${day}&` : ""}incidents=${incidents ? 1 : 0}`;
  const { data, error } = useIntel<RankedStories>(orgId, `/projects/${project.id}/stories/ranked?${query}`);

  // Keep the last result on screen while the next day or filter loads.
  const [shown, setShown] = useState<RankedStories | null>(null);
  if (data && data !== shown) setShown(data);
  const view = data ?? shown;
  const loading = !data && !!view;

  return (
    <section>
      <SectionLabel
        action={
          <div className="flex items-center gap-5">
            <div role="group" aria-label="Show" className="flex gap-4">
              {[false, true].map((only) => (
                <button
                  key={String(only)}
                  type="button"
                  aria-pressed={incidents === only}
                  onClick={() => setIncidents(only)}
                  className={`text-[13px] transition-colors ${incidents === only ? "text-fg" : "text-fg-4 hover:text-fg-2"}`}
                >
                  {only ? "Incidents only" : "All"}
                </button>
              ))}
            </div>
            {view && view.days.length > 0 && (
              <select
                aria-label="Day"
                value={view.asOf}
                onChange={(e) => setDay(e.target.value)}
                className="h-[28px] rounded-none border border-line bg-surface-3 px-2 font-mono text-[12px] text-fg outline-none focus:border-line-strong"
              >
                {[...view.days].reverse().map((d) => (
                  <option key={d} value={d}>
                    {dayLabel(d)}
                  </option>
                ))}
              </select>
            )}
          </div>
        }
      >
        {view ? `Stories ranked · ${view.total} ${incidents ? "incident " : ""}${view.total === 1 ? "story" : "stories"}` : "Stories ranked"}
        {view?.asOf && ` · ${dayLabel(view.asOf)}`}
      </SectionLabel>

      <div className="mb-4 flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px] text-fg-4">
        <span>Ranked by how widely a story is reported, how big and how fast it is growing.</span>
        <details className="group">
          <summary className="cursor-pointer text-fg-3 hover:text-fg-2">How ranking works</summary>
          <span className="mt-1 block">
            Score = 0.45 outlets + 0.25 headlines + 0.20 growth + 0.10 how tightly the headlines agree, each scaled 0–1
            across the stories shown.
          </span>
        </details>
        <span aria-hidden className="hidden items-center gap-3 sm:inline-flex">
          {TERMS.map((t) => (
            <span key={t.id} className="inline-flex items-center gap-1.5">
              <span className={`h-1.5 w-3 ${t.tone}`} />
              {t.label}
            </span>
          ))}
        </span>
      </div>

      {error ? (
        <p role="alert" className="text-[13px] text-danger">
          {error}
        </p>
      ) : !view ? (
        <Loading what="Ranking stories" />
      ) : !view.stories.length ? (
        <Empty>{incidents ? "No incident stories on this day." : "No stories on this day."}</Empty>
      ) : (
        <div className={`border-y border-line transition-opacity ${loading ? "opacity-50" : ""}`}>
          <div className={`hidden gap-4 border-b border-line py-2.5 pr-2 pl-3 md:grid ${COLS}`}>
            <span className={mono}>Rank</span>
            <span className={mono}>Story</span>
            <span className={mono}>Score</span>
            <span className={mono}>Headlines per day</span>
          </div>
          <ul className="divide-y divide-line">
            {view.stories.map((s) => (
              <Row key={s.id} story={s} href={`${base}/stories/${s.id}`} />
            ))}
          </ul>
        </div>
      )}
      {view && view.total > view.stories.length && (
        <p className="mt-3 text-[12px] text-fg-4">
          Top {view.stories.length} of {view.total}.
        </p>
      )}
    </section>
  );
}

function Row({ story: s, href }: { story: RankedStory; href: string }) {
  const outlets = `${s.headlines} ${s.headlines === 1 ? "headline" : "headlines"} from ${s.outlets} ${s.outlets === 1 ? "outlet" : "outlets"}`;
  return (
    <li>
      <Link href={href} className={`grid items-start gap-x-4 gap-y-2 py-4 pr-2 pl-3 transition-colors hover:bg-surface-2 ${COLS}`}>
        <span className="flex items-baseline gap-2 md:block">
          <span className="font-mono text-[15px] text-fg tabular-nums">{s.rank}</span>
          <span className="md:mt-1 md:block">
            <RankMove change={s.previousRank == null ? null : s.previousRank - s.rank} isNew={s.previousRank == null} />
          </span>
        </span>
        <span className="min-w-0">
          <span className="block text-[15px] leading-snug text-fg">{s.headline?.title ?? "Headline not found"}</span>
          <span className="mt-1 block text-[12px] text-fg-4">{outlets}</span>
          <span className="mt-2 block">
            <StoryBadges labels={s.labels} />
          </span>
        </span>
        <span className="block">
          <span className="block font-mono text-[15px] text-fg tabular-nums">{s.score.toFixed(2)}</span>
          <ScoreBar story={s} />
        </span>
        <span className="hidden md:block">
          <Sparkline values={s.daily.map((d) => d.headlines)} label={`Headlines per day, ${s.daily.length} days`} />
        </span>
      </Link>
    </li>
  );
}

// One bar as long as the score; each term fills the part of it that term contributed.
function ScoreBar({ story: s }: { story: RankedStory }) {
  return (
    <span
      className="mt-2 flex h-1.5 w-full bg-surface-3"
      title={TERMS.map((t) => `${t.label} ${s.terms[t.id].weighted.toFixed(2)} (${t.weight} x ${s.terms[t.id].norm.toFixed(2)})`).join(" · ")}
    >
      {TERMS.map((t) => (
        <span key={t.id} className={t.tone} style={{ width: `${s.terms[t.id].weighted * 100}%` }} />
      ))}
    </span>
  );
}
