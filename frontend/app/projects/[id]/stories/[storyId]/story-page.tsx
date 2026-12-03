"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { Readout, SectionLabel, Loading } from "@/components/intel";
import { StoryBadges } from "@/components/story-parts";
import { dayLabel, spanLabel, useIntel, type StoryHistory } from "@/lib/intel";
import { mono, textLink } from "@/lib/ui";
import { ProjectFrame, type ProjectContext } from "../../project-frame";
import { StoryDays } from "./story-days";

export function StoryPage() {
  return <ProjectFrame>{(ctx) => <Story {...ctx} />}</ProjectFrame>;
}

// One story: where it stands on the last day, how its rank and its headlines per day moved, and
// a day-by-day record of what each day added. Days are rebuilt from today's clusters.
function Story({ orgId, project, base }: ProjectContext) {
  const { storyId } = useParams<{ storyId: string }>();
  const { data: h, error } = useIntel<StoryHistory>(orgId, `/projects/${project.id}/stories/${storyId}/history`);

  const back = (
    <Link href={`${base}/stories`} className={`${textLink} mb-6 inline-flex items-center gap-1.5`}>
      <ArrowLeft size={14} strokeWidth={1.5} aria-hidden />
      All stories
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
  if (!h)
    return (
      <>
        {back}
        <Loading what="Loading story" />
      </>
    );

  const now = h.days[h.days.length - 1];
  const title = h.headline?.title ?? "Headline not found";

  return (
    <>
      {back}
      <h2 className="max-w-[34em] text-[22px] leading-[1.25] tracking-[-0.015em] text-fg">
        {h.headline?.url ? (
          <a href={h.headline.url} target="_blank" rel="noreferrer" className="hover:underline">
            {title}
          </a>
        ) : (
          title
        )}
      </h2>
      <p className="mt-2 text-[13px] text-fg-3">
        {spanLabel(h.firstDay, h.lastDay)} · {h.totalHeadlines} {h.totalHeadlines === 1 ? "headline" : "headlines"} from {h.totalOutlets}{" "}
        {h.totalOutlets === 1 ? "outlet" : "outlets"}
        {h.headline?.source && ` · first reported by ${h.headline.source}`}
      </p>
      <div className="mt-3">
        <StoryBadges labels={now.labels} />
      </div>

      <div className="mt-6 grid grid-cols-2 gap-px border border-line bg-line sm:grid-cols-4">
        <Readout label="Rank" value={`#${now.rank}`} hint={`of ${now.ranked}, ${dayLabel(now.day)}`} />
        <Readout label="Score" value={now.score.toFixed(2)} hint="0 to 1" />
        <Readout label="Headlines" value={h.totalHeadlines} hint={now.newHeadlines.length ? `${now.newHeadlines.length} new on ${dayLabel(now.day, false)}` : `none new on ${dayLabel(now.day, false)}`} />
        <Readout label="Outlets" value={h.totalOutlets} hint={`${now.outlets} reporting on ${dayLabel(now.day, false)}`} />
      </div>

      <div className="mt-10 grid gap-10 sm:grid-cols-2">
        <section className="min-w-0">
          <SectionLabel>Rank over time</SectionLabel>
          <RankChart days={h.days.map((d) => ({ day: d.day, value: d.rank }))} />
        </section>
        <section className="min-w-0">
          <SectionLabel>Headlines per day</SectionLabel>
          <BarChart days={h.days.map((d) => ({ day: d.day, value: d.newHeadlines.length }))} />
        </section>
      </div>

      <div className="mt-10 grid gap-10 lg:grid-cols-[minmax(0,1fr)_280px]">
        <div className="min-w-0">
          <StoryDays history={h} />
        </div>
        <aside className="lg:sticky lg:top-6 lg:self-start">
          <SectionLabel>Day index</SectionLabel>
          <div className="max-h-[75vh] overflow-y-auto">
            <table className="w-full text-[13px]">
              <thead>
                <tr className="sticky top-0 z-10 border-y border-line bg-bg">
                  <th className={`${mono} py-2.5 pl-1 text-left font-normal`}>Day</th>
                  <th className={`${mono} py-2.5 text-right font-normal`}>Headlines</th>
                  <th className={`${mono} py-2.5 text-right font-normal`}>Rank</th>
                  <th className={`${mono} py-2.5 pr-1 text-right font-normal`}>Score</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line border-b border-line font-mono tabular-nums">
                {[...h.days].reverse().map((d) => (
                  <tr
                    key={d.day}
                    onClick={() => {
                      window.history.replaceState(null, "", `#day-${d.day}`);
                      document.getElementById(`day-${d.day}`)?.scrollIntoView({ behavior: "smooth" });
                    }}
                    className="cursor-pointer hover:bg-white/[0.03]"
                  >
                    <td className="py-2.5 pl-1 text-fg-2">{d.day}</td>
                    <td className="py-2.5 text-right text-fg-2">{d.headlines}</td>
                    <td className="py-2.5 text-right text-fg">{d.rank}</td>
                    <td className="py-2.5 pr-1 text-right text-fg-2">{d.score.toFixed(2)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="mt-3 text-[12px] leading-relaxed text-fg-4">
            {h.source === "snapshot"
              ? "Each day is the ranking saved at the end of that day, as the clusters stood then."
              : "These days were not saved: each is rebuilt from today's clusters, cut at the end of that day."}{" "}
            Headlines is the total of the story that day; rank and score are against all stories.
          </p>
        </aside>
      </div>
    </>
  );
}

type Point = { day: string; value: number };

const W = 320;
const H = 110;
const PAD = 6;

function Axis({ from, to, left, right }: { from: string; to: string; left?: string; right?: string }) {
  return (
    <p className="mt-1.5 flex justify-between font-mono text-[11px] text-fg-4 tabular-nums">
      <span>{[dayLabel(from, false), left].filter(Boolean).join(" · ")}</span>
      <span>{[right, dayLabel(to, false)].filter(Boolean).join(" · ")}</span>
    </p>
  );
}

// Rank 1 at the top. One point per day.
function RankChart({ days }: { days: Point[] }) {
  const best = Math.min(...days.map((d) => d.value));
  const worst = Math.max(...days.map((d) => d.value));
  const span = Math.max(worst - best, 1);
  const x = (i: number) => (days.length < 2 ? W / 2 : PAD + (i * (W - 2 * PAD)) / (days.length - 1));
  const y = (v: number) => PAD + ((v - best) / span) * (H - 2 * PAD);
  const pts = days.map((d, i) => `${x(i).toFixed(1)},${y(d.value).toFixed(1)}`).join(" ");
  return (
    <>
      <svg role="img" aria-label={`Rank by day, best #${best}, worst #${worst}`} viewBox={`0 0 ${W} ${H}`} className="w-full border-y border-line text-fg-2">
        {[0, 0.5, 1].map((f) => (
          <line key={f} x1={PAD} x2={W - PAD} y1={PAD + f * (H - 2 * PAD)} y2={PAD + f * (H - 2 * PAD)} stroke="var(--line)" strokeWidth="1" />
        ))}
        {days.length > 1 && <polyline points={pts} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />}
        {days.map((d, i) => (
          <circle key={d.day} cx={x(i)} cy={y(d.value)} r="2.5" fill="currentColor">
            <title>{`${d.day}: #${d.value}`}</title>
          </circle>
        ))}
      </svg>
      <Axis from={days[0].day} to={days[days.length - 1].day} left={`top: #${best}`} right={`bottom: #${worst}`} />
    </>
  );
}

function BarChart({ days }: { days: Point[] }) {
  const max = Math.max(...days.map((d) => d.value), 1);
  const slot = (W - 2 * PAD) / days.length;
  return (
    <>
      <svg role="img" aria-label={`Headlines per day, most ${max}`} viewBox={`0 0 ${W} ${H}`} className="w-full border-y border-line text-fg-2">
        <line x1={PAD} x2={W - PAD} y1={H - PAD} y2={H - PAD} stroke="var(--line)" strokeWidth="1" />
        {days.map((d, i) => {
          const h = (d.value / max) * (H - 2 * PAD - 4);
          return (
            <rect key={d.day} x={PAD + i * slot + slot * 0.15} y={H - PAD - h} width={slot * 0.7} height={h} fill="currentColor">
              <title>{`${d.day}: ${d.value}`}</title>
            </rect>
          );
        })}
      </svg>
      <Axis from={days[0].day} to={days[days.length - 1].day} right={`peak: ${max} a day`} />
    </>
  );
}
