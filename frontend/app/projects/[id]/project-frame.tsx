"use client";

import Link from "next/link";
import { useParams, usePathname, useRouter } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { MoreHorizontal } from "lucide-react";
import { AppShell } from "@/components/app-shell";
import { Loading } from "@/components/intel";
import { MenuItem, Popover } from "@/components/popover";
import { api, authClient } from "@/lib/auth-client";
import { spanLabel, useIntel, type ProjectSummary } from "@/lib/intel";
import { useProjectShare } from "@/lib/project-share";
import { chainHref } from "@/lib/chains";
import { deleteProject, isSupplyChain, projectsPath, type Project } from "@/lib/projects";
import { ProjectShareButton } from "./share-dialog";
import { SetupStatus } from "./setup-status";

/** Tabs of a shared project link. */
const TABS = [
  { href: "", label: "Overview" },
  { href: "/stories", label: "Stories" },
  { href: "/alerts", label: "Alerts" },
] as const;

/** Tabs in the app: a project is its chat (alerts arrive there), plus the Stories page. */
const APP_TABS = [
  { href: "", label: "Chat" },
  { href: "/stories", label: "Stories" },
] as const;

export type ProjectContext = { orgId: string; project: Project; base: string; readOnly: boolean; refreshSummary: () => void };

/** Stands in for the workspace id on a shared page: the link, not the workspace, says what may be read. */
const SHARED_ORG = "shared";

// Every page inside a project: the same header (name, one-line summary, Share) and tabs, so moving
// between Overview, Stories and Alerts only changes what is under the tabs. On a shared link
// (/share/:token) the same pages render read-only, without the app shell.
export function ProjectFrame({ children, fill }: { children: (ctx: ProjectContext) => ReactNode; fill?: boolean }) {
  const { id } = useParams<{ id?: string }>();
  const token = useProjectShare();
  if (token) return <Inner id={SHARED_ORG} token={token}>{children}</Inner>;
  if (fill)
    return (
      <AppShell bleed>
        {() => (
          <Inner id={id!} token={null} fill>
            {children}
          </Inner>
        )}
      </AppShell>
    );
  return <AppShell>{() => <Inner id={id!} token={null}>{children}</Inner>}</AppShell>;
}

/**
 * fill: the project's chat page. A slim bar (name, Share, Delete, setup status) over a child that
 * fills the rest of the screen. Otherwise the full header; tabs only on a shared link.
 */
function Inner({ id, token, fill, children }: { id: string; token: string | null; fill?: boolean; children: (ctx: ProjectContext) => ReactNode }) {
  const pathname = usePathname();
  const { data: org } = authClient.useActiveOrganization();
  const orgId = token ? SHARED_ORG : org?.id;
  const [project, setProject] = useState<{ orgId: string; p: Project } | null>(null);
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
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
  }, [orgId, id, token, reloadKey]);

  // Supply chains have their own page; old /projects/ links land there.
  useEffect(() => {
    if (project && !token && isSupplyChain(project.p)) router.replace(chainHref(id));
  }, [project, token, id, router]);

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
  // "13 – 29 Nov 2026 · 533 stories · 753 outlets" once the project has news, with the description under it.
  const subtitle = summary?.firstDay
    ? [
        spanLabel(summary.firstDay, summary.lastDay),
        `${summary.stories} ${summary.stories === 1 ? "story" : "stories"}`,
        `${summary.outlets} ${summary.outlets === 1 ? "outlet" : "outlets"}`,
      ].join(" · ")
    : null;
  const active = (href: string) => (href ? pathname.startsWith(base + href) : pathname === base);
  const ctx: ProjectContext = { orgId: project.orgId, project: project.p, base, readOnly: !!token, refreshSummary };
  const tabs = project.p.launchedAt && (
    <nav aria-label="Project" className="flex gap-1">
      {(token ? TABS : APP_TABS).map((t) => (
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
  );

  if (fill)
    return (
      <div className="flex h-full min-h-0 flex-col">
        <header className="flex shrink-0 items-center gap-3 border-b border-line/60 px-4 py-2 sm:px-6">
          <div className="min-w-0 flex-1">
            <h1 className="truncate text-[14.5px] font-medium text-fg">{project.p.name}</h1>
            {subtitle && <p className="truncate text-[12px] text-fg-4">{subtitle}</p>}
          </div>
          {tabs}
          <ProjectShareButton orgId={project.orgId} project={project.p} />
          <ProjectMenu deleting={deleting} onDelete={() => void remove()} />
        </header>
        <div className="shrink-0 px-4 sm:px-6 [&:empty]:hidden">
          <SetupStatus orgId={project.orgId} project={project.p} onChanged={() => setReloadKey((k) => k + 1)} />
        </div>
        {error && (
          <p role="alert" className="shrink-0 px-6 py-2 text-[13px] text-danger">
            {error}
          </p>
        )}
        <div className="min-h-0 flex-1">{children(ctx)}</div>
      </div>
    );

  return (
    <>
      <header className="mb-7">
        <div className="flex flex-wrap items-end justify-between gap-4 pb-4">
          <div className="min-w-0">
            <h1 className="text-[24px] leading-[1.15] tracking-[-0.02em] text-fg">{project.p.name}</h1>
            {subtitle && <p className="mt-1.5 text-[13.5px] text-fg-3">{subtitle}</p>}
            {project.p.description && <p className="mt-1.5 max-w-[80ch] text-[13.5px] leading-relaxed text-fg-3">{project.p.description}</p>}
          </div>
          {!token && (
            <div className="flex items-center gap-2">
              {!isSupplyChain(project.p) && <ProjectShareButton orgId={project.orgId} project={project.p} />}
            {!isSupplyChain(project.p) && <ProjectMenu deleting={deleting} onDelete={() => void remove()} />}
            </div>
          )}
        </div>
        {tabs}
      </header>
      {!token && !isSupplyChain(project.p) && (
        <SetupStatus orgId={project.orgId} project={project.p} onChanged={() => setReloadKey((k) => k + 1)} />
      )}
      {error && (
        <p role="alert" className="mb-4 text-[13px] text-danger">
          {error}
        </p>
      )}
      {/* a draft has no data yet: no tabs or charts */}
      {project.p.launchedAt && children(ctx)}
    </>
  );
}

function ProjectMenu({ deleting, onDelete }: { deleting: boolean; onDelete: () => void }) {
  return (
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
        <MenuItem
          tone="danger"
          disabled={deleting}
          onClick={() => {
            close();
            onDelete();
          }}
        >
          {deleting ? "Deleting…" : "Delete"}
        </MenuItem>
      )}
    </Popover>
  );
}
