"use client";

import Link from "next/link";
import { useParams, usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { MoreHorizontal } from "lucide-react";
import { AppShell } from "@/components/app-shell";
import { Loading } from "@/components/intel";
import { MenuItem, Popover } from "@/components/popover";
import { api, authClient } from "@/lib/auth-client";
import { spanLabel, useIntel, type ProjectSummary } from "@/lib/intel";
import { useProjectShare } from "@/lib/project-share";
import { deleteProject, projectsPath, type Project } from "@/lib/projects";
import { ProjectShareButton } from "./share-dialog";

const TABS = [
  { href: "", label: "Overview" },
  { href: "/stories", label: "Stories" },
  { href: "/alerts", label: "Alerts" },
] as const;

export type ProjectContext = { orgId: string; project: Project; base: string; readOnly: boolean; refreshSummary: () => void };

/** Stands in for the workspace id on a shared page: the link, not the workspace, says what may be read. */
const SHARED_ORG = "shared";

// Every page inside a project: the same header (name, one-line summary, Share) and tabs, so moving
// between Overview, Stories and Alerts only changes what is under the tabs. On a shared link
// (/share/:token) the same pages render read-only, without the app shell.
export function ProjectFrame({ children }: { children: (ctx: ProjectContext) => ReactNode }) {
  const { id } = useParams<{ id?: string }>();
  const token = useProjectShare();
  if (token) return <Inner id={SHARED_ORG} token={token}>{children}</Inner>;
  return <AppShell>{() => <Inner id={id!} token={null}>{children}</Inner>}</AppShell>;
}

function Inner({ id, token, children }: { id: string; token: string | null; children: (ctx: ProjectContext) => ReactNode }) {
  const pathname = usePathname();
  const launchedNote = useSearchParams().get("setup") === "launched";
  const { data: org } = authClient.useActiveOrganization();
  const orgId = token ? SHARED_ORG : org?.id;
  const [project, setProject] = useState<{ orgId: string; p: Project } | null>(null);
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const { data: summary, reload: refreshSummary } = useIntel<ProjectSummary>(
    project ? orgId : undefined,
    project ? `/projects/${id}/overview/summary` : null,
  );

  useEffect(() => {
    if (!orgId) return;
    let live = true;
    void api<Project>(token ? `/api/shares/${encodeURIComponent(token)}/project` : `${projectsPath(orgId)}/${id}`).then(({ data, error }) => {
      if (!live) return;
      if (data) {
        setProject({ orgId, p: data });
        setError(null);
      } else setError(error?.message ?? "Project not found.");
    });
    return () => {
      live = false;
    };
  }, [orgId, id, token]);

  async function remove() {
    if (!orgId || !project) return;
    if (!confirm(`Delete "${project.p.name}" and all its articles?`)) return;
    setDeleting(true);
    const { error } = await deleteProject(orgId, id);
    if (error) {
      setDeleting(false);
      setError(error.message);
    } else router.push("/");
  }

  if (error && (!project || project.orgId !== orgId))
    return (
      <p role="alert" className="pt-10 text-[14px] text-danger">
        {error}
      </p>
    );
  if (!project || project.orgId !== orgId) return <Loading what="Loading project" />;

  const base = token ? `/share/${encodeURIComponent(token)}` : `/projects/${id}`;
  // "13 – 29 Nov 2026 · 533 stories · 753 outlets"; the description until the project has news.
  const subtitle = summary?.firstDay
    ? [
        spanLabel(summary.firstDay, summary.lastDay),
        `${summary.stories} ${summary.stories === 1 ? "story" : "stories"}`,
        `${summary.outlets} ${summary.outlets === 1 ? "outlet" : "outlets"}`,
      ].join(" · ")
    : project.p.description;
  const active = (href: string) => (href ? pathname.startsWith(base + href) : pathname === base);

  return (
    <>
      <header className="mb-7">
        <div className="flex flex-wrap items-end justify-between gap-4 pb-4">
          <div className="min-w-0">
            <h1 className="text-[24px] leading-[1.15] tracking-[-0.02em] text-fg">{project.p.name}</h1>
            {subtitle && <p className="mt-1.5 text-[13.5px] text-fg-3">{subtitle}</p>}
          </div>
          {!token && (
            <div className="flex items-center gap-2">
              <ProjectShareButton orgId={project.orgId} project={project.p} />
            <Popover
              align="right"
              label="Project actions"
              trigger={({ toggle, open }) => (
                <button
                  type="button"
                  onClick={toggle}
                  aria-expanded={open}
                  aria-haspopup="menu"
                  aria-label="Project actions"
                  className="grid h-8 w-8 place-items-center rounded-lg border border-line bg-surface-2 text-fg-3 transition-colors hover:border-line-strong hover:bg-surface-3 hover:text-fg"
                >
                  <MoreHorizontal size={16} strokeWidth={1.5} />
                </button>
              )}
            >
              {(close) => (
                <>
                  <MenuItem
                    onClick={() => {
                      close();
                      router.push(`${base}/setup`);
                    }}
                  >
                    Edit setup
                  </MenuItem>
                  <MenuItem
                    tone="danger"
                    disabled={deleting}
                    onClick={() => {
                      close();
                      void remove();
                    }}
                  >
                    {deleting ? "Deleting…" : "Delete"}
                  </MenuItem>
                </>
              )}
            </Popover>
            </div>
          )}
        </div>
        <nav aria-label="Project" className="flex gap-1">
          {TABS.map((t) => (
            <Link
              key={t.label}
              href={base + t.href}
              aria-current={active(t.href) ? "page" : undefined}
              className={`rounded-md px-3 py-1.5 text-[13.5px] transition-colors ${
                active(t.href) ? "bg-surface-3 text-fg" : "text-fg-3 hover:bg-surface-2 hover:text-fg"
              }`}
            >
              {t.label}
            </Link>
          ))}
        </nav>
      </header>
      {launchedNote && !token && (
        <p role="status" className="mb-6 rounded-xl border border-line bg-surface-2 px-4 py-3 text-[13px] text-fg-2">
          This project is already running, so its setup is locked. Areas and signals are fixed once news is being fetched.
        </p>
      )}
      {error && (
        <p role="alert" className="mb-4 text-[13px] text-danger">
          {error}
        </p>
      )}
      {children({ orgId: project.orgId, project: project.p, base, readOnly: !!token, refreshSummary })}
    </>
  );
}
