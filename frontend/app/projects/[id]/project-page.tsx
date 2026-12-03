"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { CheckNote, Cited, Empty, SectionLabel } from "@/components/intel";
import { StoryBadges } from "@/components/story-parts";
import { api } from "@/lib/auth-client";
import { dayLabel, useIntel, type Brief, type Place } from "@/lib/intel";
import { projectsPath } from "@/lib/projects";
import { mono, textLink } from "@/lib/ui";
import { ProjectFrame, type ProjectContext } from "./project-frame";

type FileRow = {
  stamp: string;
  status: "ok" | "missing" | "error";
  rows: number | null;
  attempts: number;
  error: string | null;
  at: string;
};

type Ingest = {
  serverFetchOn: boolean;
  paused: boolean;
  backfillDays: number;
  filesTotal: number;
  byStatus: Partial<Record<FileRow["status"], number>>;
  articles: number;
  files: FileRow[];
};

type Article = {
  gkgRecordId: string;
  ts: string | null;
  source: string;
  url: string;
  title: string;
  places: string[];
};

const FEED_LIMIT = 100;
const FRESH_MS = 10_000; // how long a newly arrived article stays highlighted

const POLL_MS = 3000;
const IDLE_POLL_MS = 60_000; // after backfill, new files arrive every 15 min

// Errors gave up after 3 tries and are never retried, so they count as done.
// One file short is just the next 15-min file arriving, not a backfill.
function progress(i: Ingest) {
  const done = (i.byStatus.ok ?? 0) + (i.byStatus.missing ?? 0) + (i.byStatus.error ?? 0);
  const percent = i.filesTotal ? Math.min(100, (done / i.filesTotal) * 100) : 100;
  const loading = !i.paused && i.serverFetchOn && done < i.filesTotal - 1;
  return { done, percent, loading };
}

// Leaflet needs the browser.
const PlacesMap = dynamic(() => import("@/components/places-map").then((m) => m.PlacesMap), { ssr: false });

export function ProjectPage() {
  return <ProjectFrame>{(ctx) => <Overview {...ctx} />}</ProjectFrame>;
}

function Overview({ orgId, project, base }: ProjectContext) {
  const id = project.id;
  const [ingest, setIngest] = useState<Ingest | null>(null);
  const [articles, setArticles] = useState<Article[] | null>(null);
  const [fresh, setFresh] = useState<Set<string>>(new Set());
  const seen = useRef<Set<string> | null>(null);
  // The newest daily brief; written once a day, so no polling.
  const brief = useIntel<Brief | null>(orgId, `/projects/${id}/brief`);
  const places = useIntel<Place[]>(orgId, `/projects/${id}/places`);
  const router = useRouter();

  const loadIngest = useCallback(async () => {
    const path = `${projectsPath(orgId)}/${id}`;
    const [ing, arts] = await Promise.all([
      api<Ingest>(`${path}/ingest`),
      api<Article[]>(`${path}/articles?limit=${FEED_LIMIT}`),
    ]);
    if (ing.data) setIngest(ing.data);
    if (!arts.data) return;
    // Highlight what wasn't there on the last poll (nothing on the first load).
    const prev = seen.current;
    const added = prev ? arts.data.filter((a) => !prev.has(a.gkgRecordId)).map((a) => a.gkgRecordId) : [];
    seen.current = new Set(arts.data.map((a) => a.gkgRecordId));
    setArticles(arts.data);
    if (added.length) {
      setFresh((f) => new Set([...f, ...added]));
      setTimeout(() => setFresh((f) => new Set([...f].filter((k) => !added.includes(k)))), FRESH_MS);
    }
  }, [orgId, id]);

  const loading = ingest ? progress(ingest).loading : false;
  useEffect(() => {
    queueMicrotask(loadIngest);
    const t = setInterval(loadIngest, loading ? POLL_MS : IDLE_POLL_MS);
    return () => clearInterval(t);
  }, [loadIngest, loading]);

  return (
    <div className="max-w-[860px]">
      <div className="min-w-0">
        {!!places.data?.length && (
          <section className="mb-10">
            <SectionLabel>Where the top stories are</SectionLabel>
            <PlacesMap places={places.data} onOpen={(sid) => router.push(`${base}/stories/${sid}`)} />
          </section>
        )}
        {brief.data !== undefined && <BriefView brief={brief.data} base={base} />}
        <Feed articles={articles} fresh={fresh} loading={loading} status={ingest && ingestStatus(ingest)} />
      </div>
    </div>
  );
}

// The daily brief: per top story its numbers (written by code) and the model's sentences, each
// [n] a link to the headline it rests on. A brief that failed its number or citation check says so.
function BriefView({ brief, base }: { brief: Brief | null; base: string }) {
  // Briefs saved before storylines were removed name storylines and have no story links: skip them.
  if (!brief || brief.sections.some((s) => !s.storyId))
    return (
      <section className="mb-10">
        <SectionLabel>Daily brief</SectionLabel>
        <Empty>No brief for this day yet. It is written each night from the top 3 incident stories.</Empty>
      </section>
    );
  return (
    <section className="mb-10">
      <SectionLabel
        action={
          <Link href={`${base}/stories`} className={textLink}>
            All stories
          </Link>
        }
      >
        Daily brief · {dayLabel(brief.day)}
        <CheckNote ok={brief.numbersOk && brief.linksOk} />
      </SectionLabel>
      <ul className="divide-y divide-line border-y border-line">
        {brief.sections.map((s) => (
          <li key={s.storyId ?? s.title} className="py-4 pr-2 pl-3">
            <div className="flex items-start justify-between gap-4">
              {s.storyId ? (
                <Link href={`${base}/stories/${s.storyId}`} className="text-[15px] leading-snug text-fg hover:underline">
                  {s.title}
                </Link>
              ) : (
                <span className="text-[15px] leading-snug text-fg">{s.title}</span>
              )}
              {s.labels && <StoryBadges labels={s.labels} />}
            </div>
            <p className="mt-1 text-[12px] text-fg-4 tabular-nums">{s.numbers}</p>
            <p className="mt-2 text-[14px] leading-relaxed text-fg-2">
              <Cited text={s.sentences} sources={brief.sources} />
            </p>
          </li>
        ))}
      </ul>
    </section>
  );
}

// The same headline syndicated by several outlets shows once, with how many copies were folded in.
const titleKey = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().slice(0, 60);
function collapse(articles: Article[]) {
  const out: { a: Article; copies: number }[] = [];
  const at = new Map<string, number>();
  for (const a of articles) {
    const k = titleKey(a.title);
    const i = at.get(k);
    if (i === undefined) {
      at.set(k, out.length);
      out.push({ a, copies: 0 });
    } else out[i].copies++;
  }
  return out;
}

// GDELT gives full names ("Tehran, Tehran, Iran"), once per mention and in several forms ("Iran",
// "Iranian", "Iran (General)"): show each place once, by its own name.
function placesOf(a: Article) {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const p of a.places) {
    const name = p.split(",")[0].replace(/\s*\(general\)$/i, "").trim();
    const k = name.toLowerCase().replace(/(ian|ians|i)$/, "");
    if (!name || seen.has(k)) continue;
    seen.add(k);
    out.push(name);
  }
  return out;
}

// One quiet line instead of a panel: people care about the news, not the files behind it.
function ingestStatus(i: Ingest) {
  const { percent, loading } = progress(i);
  if (loading) return `Backfilling ${Math.floor(percent)}%`;
  return `${i.articles.toLocaleString()} articles${i.paused ? " · paused" : ""}`;
}

function Feed({
  articles,
  fresh,
  loading,
  status,
}: {
  articles: Article[] | null;
  fresh: Set<string>;
  loading: boolean;
  status?: string | null;
}) {
  return (
    <section className="min-w-0">
      <div className="mb-3 flex items-center gap-2">
        <p className={mono}>News</p>
        {status && !loading && <span className="ml-auto text-[12px] text-fg-4 tabular-nums">{status}</span>}
        {loading && (
          <span className="flex items-center gap-1.5 font-mono text-[10.5px] tracking-[0.08em] text-amber uppercase">
            <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-amber" aria-hidden />
            {status ?? "Live"}
          </span>
        )}
      </div>
      {!articles ? null : !articles.length ? (
        <p className="border-y border-line py-10 text-center text-[13px] text-fg-3">
          {loading ? "Waiting for the first matching articles…" : "No articles yet."}
        </p>
      ) : (
        <ul className="divide-y divide-line border-y border-line" aria-live="polite">
          {collapse(articles).map(({ a, copies }) => (
            <li
              key={a.gkgRecordId}
              className={`py-3 pr-2 pl-3 transition-colors duration-1000 ${
                fresh.has(a.gkgRecordId) ? "border-l-2 border-amber bg-surface-2" : "border-l-2 border-transparent"
              }`}
            >
              <a href={a.url} target="_blank" rel="noreferrer" className="block text-[14px] leading-snug text-fg hover:underline">
                {a.title}
              </a>
              <p className="mt-1 truncate text-[12px] text-fg-4">
                {a.source}
                {a.ts && ` · ${ago(a.ts)}`}
                {copies > 0 && ` · +${copies} similar`}
                {placesOf(a).length > 0 && ` · ${placesOf(a).slice(0, 3).join(", ")}`}
              </p>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function ago(iso: string) {
  const m = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (m < 1) return "just now";
  if (m < 60) return `${m}m ago`;
  if (m < 1440) return `${Math.round(m / 60)}h ago`;
  return `${Math.round(m / 1440)}d ago`;
}
