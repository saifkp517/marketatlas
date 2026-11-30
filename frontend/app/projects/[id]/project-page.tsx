"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { CheckNote, Cited, Empty, SectionLabel, TrendBadge } from "@/components/intel";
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
            <PlacesMap places={places.data} onOpen={(sid) => router.push(`${base}/top-stories/${sid}`)} />
          </section>
        )}
        {brief.data !== undefined && <BriefView brief={brief.data} base={base} />}
        <Feed articles={articles} fresh={fresh} loading={loading} status={ingest && ingestStatus(ingest)} />
      </div>
    </div>
  );
}

// The daily brief: per storyline its numbers (written by code) and the model's sentences, each
// [n] a link to the headline it rests on. A brief that failed its number or citation check says so.
function BriefView({ brief, base }: { brief: Brief | null; base: string }) {
  if (!brief)
    return (
      <section className="mb-10">
        <SectionLabel>Daily brief</SectionLabel>
        <Empty>No brief yet. It is written once a day from the top stories.</Empty>
      </section>
    );
  return (
    <section className="mb-10">
      <SectionLabel
        action={
          <Link href={`${base}/top-stories`} className={textLink}>
            All top stories
          </Link>
        }
      >
        Daily brief · {dayLabel(brief.day)}
        <CheckNote ok={brief.numbersOk && brief.linksOk} />
      </SectionLabel>
      <ul className="divide-y divide-line border-y border-line">
        {brief.sections.map((s) => (
          <li key={s.storylineId} className="py-4 pr-2 pl-3">
            <div className="flex items-start justify-between gap-4">
              <Link
                href={`${base}/top-stories/${s.storylineId}`}
                className="text-[15px] leading-snug text-fg hover:underline"
              >
                {s.title}
              </Link>
              <TrendBadge trend={s.trend} />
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
          {articles.map((a) => (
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
                {a.places.length > 0 && ` · ${a.places.slice(0, 3).join(", ")}`}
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
