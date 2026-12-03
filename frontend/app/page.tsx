"use client";

import Link from "next/link";
import { MoreHorizontal, Plus } from "lucide-react";
import { useState } from "react";
import { AppShell, PageHeader } from "@/components/app-shell";
import { NewProjectDialog } from "@/components/new-project-dialog";
import { Loading } from "@/components/intel";
import { MenuItem, Popover } from "@/components/popover";
import { authClient } from "@/lib/auth-client";
import { deleteProject, STATUS_DOT, statusLabel, useProjects, type Project } from "@/lib/projects";
import { TEMPLATES } from "@/lib/templates";
import { mono, solid } from "@/lib/ui";

// Projects home: a call to action with templates when empty, a list otherwise.
export default function Home() {
  return <AppShell>{(user) => <Overview name={user.name} />}</AppShell>;
}

function Overview({ name }: { name: string }) {
  const { data: org } = authClient.useActiveOrganization();
  const { orgId, projects } = useProjects();
  const [dialog, setDialog] = useState<{ template: string } | null>(null);

  if (!orgId || !projects) return <Loading what="Loading projects" />;

  const modal = (
    <NewProjectDialog orgId={orgId} open={!!dialog} template={dialog?.template ?? ""} onClose={() => setDialog(null)} />
  );

  if (!projects.length)
    return (
      <section className="pt-10">
        <h1 className="text-[32px] leading-[1.15] tracking-[-0.025em]">
          Welcome, {name}.
          <br />
          <span className="text-fg-3">{org?.name ?? "Your workspace"} is ready.</span>
        </h1>
        <button type="button" className={`${solid} mt-8 gap-2`} onClick={() => setDialog({ template: "" })}>
          <Plus size={16} strokeWidth={1.75} aria-hidden />
          Create your first project
        </button>
        <p className={`${mono} mt-12 mb-3`}>Or start from a template</p>
        <div className="grid gap-px border border-line bg-line sm:grid-cols-3">
          {TEMPLATES.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setDialog({ template: t.id })}
              className="bg-surface p-5 text-left transition-colors hover:bg-surface-2"
            >
              <span className="block text-[15px] text-fg">{t.name}</span>
              <span className="mt-1 block text-[13px] text-fg-3">{t.blurb}</span>
            </button>
          ))}
        </div>
        {modal}
      </section>
    );

  return (
    <>
      <PageHeader
        title="Projects"
        divider={false}
        description={`${projects.length} in ${org?.name ?? "this workspace"}`}
        action={
          <button type="button" className={`${solid} gap-2`} onClick={() => setDialog({ template: "" })}>
            <Plus size={16} strokeWidth={1.75} aria-hidden />
            New project
          </button>
        }
      />
      <ul className="grid gap-2">
        {projects.map((p) => (
          <Row key={p.id} p={p} orgId={orgId} />
        ))}
      </ul>
      {modal}
    </>
  );
}

function Row({ p, orgId }: { p: Project; orgId: string }) {
  const zones = Object.keys((p.draft?.zones as { zones?: object } | undefined)?.zones ?? {}).length;
  const href = p.launchedAt ? `/projects/${p.id}` : `/projects/${p.id}/setup`;
  return (
    <li className="flex items-center gap-4 border border-line bg-surface px-5 py-4 transition-colors hover:border-line-strong">
      <span className={`h-2 w-2 shrink-0 rounded-full ${STATUS_DOT[p.status]}`} aria-hidden />
      <Link href={href} className="min-w-0 flex-1">
        <span className="block truncate text-[15px] text-fg hover:underline">{p.name}</span>
        <span className="block text-[13px] text-fg-3">
          {statusLabel(p)}
          {!p.launchedAt && zones > 0 && ` · ${zones} zone${zones > 1 ? "s" : ""}`}
          {` · updated ${ago(p.updatedAt)}`}
        </span>
      </Link>
      {p.status === "backfilling" && (
        <span className="hidden h-1 w-32 bg-surface-2 sm:block" aria-hidden>
          <span className="block h-full bg-amber" style={{ width: `${p.progress * 100}%` }} />
        </span>
      )}
      <Popover
        label={`${p.name} actions`}
        trigger={({ toggle, open }) => (
          <button
            type="button"
            onClick={toggle}
            aria-expanded={open}
            aria-haspopup="menu"
            aria-label={`${p.name} actions`}
            className="grid h-8 w-8 place-items-center text-fg-4 hover:bg-surface-2 hover:text-fg"
          >
            <MoreHorizontal size={16} strokeWidth={1.5} />
          </button>
        )}
      >
        {(close) => (
          <MenuItem
            onClick={() => {
              close();
              if (confirm(`Delete "${p.name}" and all its articles?`)) void deleteProject(orgId, p.id);
            }}
          >
            Delete
          </MenuItem>
        )}
      </Popover>
    </li>
  );
}

function ago(iso: string) {
  const m = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (m < 1) return "just now";
  if (m < 60) return `${m}m ago`;
  if (m < 1440) return `${Math.round(m / 60)}h ago`;
  return `${Math.round(m / 1440)}d ago`;
}
