"use client";

import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { AppShell, PageHeader } from "@/components/app-shell";
import { api, authClient } from "@/lib/auth-client";
import { deleteProject, projectsPath, type Project } from "@/lib/projects";
import { danger, mono, outlined } from "@/lib/ui";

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

type BriefSource = { n: number; url: string; title: string; date: string };
type BriefData = {
  day: string;
  numbersOk: boolean;
  linksOk: boolean;
  sections: { storylineId: string; title: string; trend: string; numbers: string; sentences: string }[];
  sources: BriefSource[];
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

export function ProjectPage() {
  const { id } = useParams<{ id: string }>();
  return <AppShell>{() => <ProjectView id={id} />}</AppShell>;
}

function ProjectView({ id }: { id: string }) {
  const router = useRouter();
  const { data: org } = authClient.useActiveOrganization();
  const orgId = org?.id;
  const [project, setProject] = useState<Project | null>(null);
  const [ingest, setIngest] = useState<Ingest | null>(null);
  const [articles, setArticles] = useState<Article[] | null>(null);
  const [brief, setBrief] = useState<BriefData | null>(null);
  const [fresh, setFresh] = useState<Set<string>>(new Set());
  const seen = useRef<Set<string> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    if (!orgId) return;
    let live = true;
    void api<Project>(`${projectsPath(orgId)}/${id}`).then(({ data, error }) => {
      if (!live) return;
      if (data) setProject(data);
      else setError(error?.message ?? "Project not found.");
    });
    return () => {
      live = false;
    };
  }, [orgId, id]);

  // The newest daily brief; written once a day, so no polling.
  useEffect(() => {
    if (!orgId) return;
    let live = true;
    void api<BriefData | null>(`${projectsPath(orgId)}/${id}/brief`).then(({ data }) => {
      if (live) setBrief(data);
    });
    return () => {
      live = false;
    };
  }, [orgId, id]);

  const loadIngest = useCallback(async () => {
    if (!orgId) return;
    const base = `${projectsPath(orgId)}/${id}`;
    const [ing, arts] = await Promise.all([
      api<Ingest>(`${base}/ingest`),
      api<Article[]>(`${base}/articles?limit=${FEED_LIMIT}`),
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

  async function remove() {
    if (!orgId || !project) return;
    if (!confirm(`Delete "${project.name}" and all its articles?`)) return;
    setDeleting(true);
    const { error } = await deleteProject(orgId, id);
    if (error) {
      setDeleting(false);
      setError(error.message);
    } else router.push("/");
  }

  if (error && !project)
    return (
      <p role="alert" className="pt-10 text-[14px] text-danger">
        {error}
      </p>
    );
  if (!project) return null;

  return (
    <>
      <PageHeader
        title={project.name}
        description={project.description ?? undefined}
        action={
          <div className="flex gap-2">
            <Link href={`/projects/${id}/setup`} className={outlined}>
              Edit setup
            </Link>
            <button type="button" className={danger} onClick={remove} disabled={deleting}>
              {deleting ? "Deleting…" : "Delete"}
            </button>
          </div>
        }
      />
      {error && (
        <p role="alert" className="mb-4 text-[13px] text-danger">
          {error}
        </p>
      )}
      <div className="grid gap-10 lg:grid-cols-[minmax(0,1fr)_320px]">
        <div className="min-w-0">
          {brief && <Brief brief={brief} />}
          <Feed articles={articles} fresh={fresh} loading={ingest ? progress(ingest).loading : false} />
        </div>
        <aside className="lg:sticky lg:top-6 lg:self-start">{ingest && <IngestPanel ingest={ingest} />}</aside>
      </div>
    </>
  );
}

// The daily brief: per storyline its numbers (written by code) and the model's sentences, each
// [n] a link to the headline it rests on. A brief that failed its number or citation check says so.
function Brief({ brief }: { brief: BriefData }) {
  const byN = new Map(brief.sources.map((s) => [s.n, s]));
  const cited = (text: string) =>
    text.split(/(\[\d+\])/).map((part, i) => {
      const src = /^\[(\d+)\]$/.test(part) ? byN.get(Number(part.slice(1, -1))) : undefined;
      return src ? (
        <a key={i} href={src.url} target="_blank" rel="noreferrer" title={src.title} className="text-fg-3 hover:underline">
          {part}
        </a>
      ) : (
        part
      );
    });
  return (
    <section className="mb-10">
      <p className={`${mono} mb-3`}>
        Daily brief · {brief.day}
        {!(brief.numbersOk && brief.linksOk) && <span className="text-amber"> · not fully checked</span>}
      </p>
      <div className="divide-y divide-line border-y border-line">
        {brief.sections.map((s) => (
          <div key={s.storylineId} className="py-3 pr-2 pl-3">
            <p className="text-[14px] leading-snug font-medium text-fg">{s.title}</p>
            <p className="mt-1 text-[12px] text-fg-4">{s.numbers}</p>
            <p className="mt-2 text-[14px] leading-snug text-fg-2">{cited(s.sentences)}</p>
          </div>
        ))}
      </div>
    </section>
  );
}

function IngestPanel({ ingest }: { ingest: Ingest }) {
  const { done, percent, loading } = progress(ingest);
  const errors = ingest.byStatus.error ?? 0;

  const headline = !ingest.serverFetchOn
    ? "Fetching is off on this server"
    : ingest.paused
      ? "Paused"
      : loading
        ? `Backfilling… ${Math.floor(percent)}%`
        : "Up to date";

  return (
    <section>
      <p className={`${mono} mb-3`}>Ingest</p>
      <p className="text-[15px] text-fg">{headline}</p>
      <p className="mt-1 text-[13px] text-fg-3">{ingest.articles.toLocaleString()} articles kept</p>
      <div className="mt-4">
        <p className={mono}>
          {done} / {ingest.filesTotal} files · {ingest.backfillDays}d
          {errors > 0 && <span className="text-danger"> · {errors} failed</span>}
        </p>
      </div>
      <div
        className="mt-3 h-1 w-full bg-surface-2"
        role="progressbar"
        aria-valuenow={Math.floor(percent)}
        aria-valuemin={0}
        aria-valuemax={100}
      >
        <div
          className={`h-full transition-[width] duration-500 ${loading ? "bg-amber" : "bg-success"}`}
          style={{ width: `${percent}%` }}
        />
      </div>

      <p className={`${mono} mt-8 mb-2`}>Latest files</p>
      {ingest.files?.length ? (
        <ul className="max-h-[60vh] divide-y divide-line overflow-y-auto border-y border-line">
          {ingest.files.map((f) => (
            <FileItem key={f.stamp} f={f} />
          ))}
        </ul>
      ) : (
        <p className="text-[13px] text-fg-3">No files yet.</p>
      )}
    </section>
  );
}

const DOT: Record<FileRow["status"], string> = {
  ok: "bg-success",
  missing: "bg-fg-4",
  error: "bg-danger",
};

function FileItem({ f }: { f: FileRow }) {
  const detail =
    f.status === "ok"
      ? `${(f.rows ?? 0).toLocaleString()} kept`
      : f.status === "missing"
        ? "not on GDELT"
        : `failed ×${f.attempts}`;
  return (
    <li className="flex items-center gap-3 py-2 text-[12px]" title={f.error ?? undefined}>
      <span className={`h-2 w-2 shrink-0 rounded-full ${DOT[f.status]}`} aria-hidden />
      <span className="shrink-0 font-mono text-fg">{fileTime(f.stamp)}</span>
      <span className={`min-w-0 flex-1 truncate ${f.status === "error" ? "text-danger" : "text-fg-3"}`}>
        {detail}
      </span>
    </li>
  );
}

// 20261114001500 -> "11-14 00:15"
const fileTime = (s: string) => `${s.slice(4, 6)}-${s.slice(6, 8)} ${s.slice(8, 10)}:${s.slice(10, 12)}`;

function Feed({ articles, fresh, loading }: { articles: Article[] | null; fresh: Set<string>; loading: boolean }) {
  return (
    <section className="min-w-0">
      <div className="mb-3 flex items-center gap-2">
        <p className={mono}>News</p>
        {loading && (
          <span className="flex items-center gap-1.5 font-mono text-[10.5px] tracking-[0.08em] text-amber uppercase">
            <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-amber" aria-hidden />
            Live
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
