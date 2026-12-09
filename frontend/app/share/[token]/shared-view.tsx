"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { Globe, Lock } from "lucide-react";
import { SharedChat, SharedReport } from "@/components/agent-chat";
import { Logo } from "@/components/logo";
import { StoriesObservatory } from "@/components/observatory/observatory";
import { StoryWorkspace } from "@/components/observatory/story";
import { apiUrl } from "@/lib/auth-client";
import { ObsSource } from "@/lib/observatory";
import { ProjectShareRoot } from "@/lib/project-share";
import { ProjectPage } from "@/app/projects/[id]/project-page";
import { mono } from "@/lib/ui";

// A read-only link (backend src/projects/shares.controller.ts). No app chrome and nothing that
// writes. A view link serves the one view it was made for, as it stood when made; a project link
// serves the project's Overview, Stories and Reports live, with the same pages as the app (`page`
// is the one for this route). Private links need a signed-in member of the project's workspace.

type Meta = {
  id: string;
  targetType: "observatory" | "story" | "chat" | "report" | "project";
  targetId: string | null;
  params: Record<string, unknown>;
  visibility: "private" | "public";
  createdAt: string;
  project: { name: string };
};

const WHAT: Record<Meta["targetType"], string> = {
  observatory: "Story Observatory",
  story: "Story",
  chat: "Agent conversation",
  report: "Research report",
  project: "Project",
};

export function SharedView({ page }: { page?: ReactNode }) {
  const { token } = useParams<{ token: string }>();
  const [state, setState] = useState<{ meta?: Meta; status?: number; message?: string } | null>(null);
  useEffect(() => {
    let live = true;
    void fetch(`${apiUrl}/api/shares/${encodeURIComponent(token)}`, { credentials: "include" })
      .then(async (res) => {
        const body = (await res.json().catch(() => null)) as (Meta & { message?: string }) | null;
        if (live) setState(res.ok ? { meta: body! } : { status: res.status, message: body?.message });
      })
      .catch(() => live && setState({ status: 0, message: "Can't reach the server." }));
    return () => {
      live = false;
    };
  }, [token]);

  const meta = state?.meta;
  return (
    <div className="min-h-dvh bg-surface">
      <header className="sticky top-0 z-30 flex h-12 items-center gap-3 border-b border-line/60 bg-surface px-4 sm:px-6">
        <Logo size={20} />
        <span className="text-[14px] text-fg">MarketAtlas</span>
        <span className="text-fg-4">/</span>
        <span className="min-w-0 truncate text-[13.5px] text-fg-2">{meta ? `${meta.project.name} · ${WHAT[meta.targetType]}` : "Shared view"}</span>
        {meta && (
          <span className={`${mono} ml-auto flex shrink-0 items-center gap-1.5`}>
            {meta.visibility === "public" ? <Globe size={12} /> : <Lock size={12} />} {meta.visibility} link · read-only
          </span>
        )}
      </header>
      <main className="px-4 py-8 sm:px-8 md:px-12 md:py-10">
        <div className="mx-auto max-w-[1120px]">
          {!state ? (
            <p className={mono}>Opening link…</p>
          ) : !meta ? (
            <Blocked status={state.status ?? 0} message={state.message} token={token} />
          ) : (
            <Body meta={meta} token={token} page={page} />
          )}
        </div>
      </main>
    </div>
  );
}

function Body({ meta, token, page }: { meta: Meta; token: string; page?: ReactNode }) {
  if (meta.targetType === "project") return <ProjectShareRoot token={token}>{page ?? <ProjectPage />}</ProjectShareRoot>;
  const root = `/api/shares/${encodeURIComponent(token)}/observatory`;
  if (meta.targetType === "observatory" || meta.targetType === "story")
    return (
      <ObsSource.Provider value={{ root, shared: true }}>
        {meta.targetType === "observatory" ? (
          <StoriesObservatory orgId="" projectId="" base="" />
        ) : (
          <StoryWorkspace orgId="" projectId="" storyId={meta.targetId!} asOf={null} base="" />
        )}
      </ObsSource.Provider>
    );
  if (meta.targetType === "chat") return <SharedChat token={token} />;
  return <SharedReport token={token} />;
}

function Blocked({ status, message, token }: { status: number; message?: string; token: string }) {
  const title =
    status === 401 ? "This link is private" : status === 403 ? "Not available to this account" : status === 410 ? "This link was revoked" : status === 404 ? "Link not found" : "Couldn't open this link";
  return (
    <div role="alert" className="max-w-[560px] rounded-xl border border-line bg-surface-2 px-6 py-6">
      <p className="text-[17px] text-fg">{title}</p>
      <p className="mt-2 text-[13.5px] leading-relaxed text-fg-3">{message ?? "Try again later."}</p>
      {status === 401 && (
        <Link href={`/auth/sign-in?next=${encodeURIComponent(`/share/${token}`)}`} className="mt-4 inline-flex h-9 items-center rounded-lg bg-solid px-4 text-[13.5px] text-solid-fg hover:bg-white">
          Sign in
        </Link>
      )}
    </div>
  );
}
