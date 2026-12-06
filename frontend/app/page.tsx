"use client";

import Link from "next/link";
import { MoreHorizontal, Pause, Play, Plus } from "lucide-react";
import { useState } from "react";
import { AppShell, PageHeader } from "@/components/app-shell";
import { NewProjectDialog } from "@/components/new-project-dialog";
import { Loading } from "@/components/intel";
import { MenuItem, Popover } from "@/components/popover";
import { authClient } from "@/lib/auth-client";
import { deleteProject, setCollecting, STATUS_DOT, statusLabel, useProjects, type Project } from "@/lib/projects";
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
        <div className="grid gap-3 sm:grid-cols-3">
          {TEMPLATES.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setDialog({ template: t.id })}
              className="rounded-xl border border-line bg-surface-2 p-5 text-left transition-colors hover:border-line-strong hover:bg-surface-3"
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
        description={`${projects.length} in ${org?.name ?? "this workspace"}`}
        action={
          <button type="button" className={`${solid} gap-2`} onClick={() => setDialog({ template: "" })}>
            <Plus size={16} strokeWidth={1.75} aria-hidden />
            New project
          </button>
        }
      />
      <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
        {projects.map((p) => (
          <Card key={p.id} p={p} orgId={orgId} />
        ))}
      </ul>
      {modal}
    </>
  );
}

function Card({ p, orgId }: { p: Project; orgId: string }) {
  const [busy, setBusy] = useState(false);
  const zones = Object.keys((p.draft?.zones as { zones?: object } | undefined)?.zones ?? {}).length;
  const markets = Object.keys((p.draft?.markets as { markets?: object } | undefined)?.markets ?? {}).length;
  const href = p.launchedAt ? `/projects/${p.id}` : `/projects/${p.id}/setup`;
  const live = !!p.launchedAt;
  const on = live && !p.fetchPaused;
  const toggle = async () => {
    setBusy(true);
    await setCollecting(orgId, p.id, !on);
    setBusy(false);
  };
  const facts: [string, string][] = [
    ["Window", `${p.backfillDays}d`],
    ["Zones", zones ? String(zones) : "—"],
    ["Markets", markets ? String(markets) : "—"],
    [live ? "Launched" : "Created", ago(live ? p.launchedAt! : p.createdAt)],
  ];
  return (
    <li className="group relative flex flex-col rounded-xl border border-line bg-surface-2 p-5 transition-colors hover:border-line-strong">
      <div className="flex items-center gap-2">
        <span className={`h-2 w-2 shrink-0 rounded-full ${STATUS_DOT[p.status]} ${p.status === "backfilling" ? "animate-pulse" : ""}`} aria-hidden />
        <span className="text-[12px] text-fg-3">{statusLabel(p)}</span>
        <span className="ml-auto flex items-center gap-1">
          {live && (
            <button
              type="button"
              disabled={busy}
              onClick={toggle}
              aria-label={on ? `Pause collection for ${p.name}` : `Start collection for ${p.name}`}
              title={on ? "Pause data collection" : "Start data collection"}
              className={`grid h-8 w-8 place-items-center rounded-full transition-colors disabled:opacity-50 ${
                on ? "bg-surface-3 text-fg hover:bg-surface-4" : "bg-success/15 text-success hover:bg-success/25"
              }`}
            >
              {on ? <Pause size={14} strokeWidth={2} fill="currentColor" /> : <Play size={14} strokeWidth={2} fill="currentColor" />}
            </button>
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
                className="grid h-8 w-8 place-items-center rounded-full text-fg-4 hover:bg-surface-3 hover:text-fg"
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
        </span>
      </div>
      <Link href={href} className="mt-3 block">
        <span className="block truncate text-[17px] tracking-[-0.01em] text-fg group-hover:underline">{p.name}</span>
        <span className="mt-1 line-clamp-2 min-h-[2.5em] text-[13px] text-fg-3">
          {p.description || (live ? "No description." : "Draft — finish setup to launch.")}
        </span>
      </Link>
      <dl className="mt-4 grid grid-cols-4 gap-2 border-t border-line/60 pt-4">
        {facts.map(([k, v]) => (
          <div key={k} className="min-w-0">
            <dt className="text-[11px] uppercase tracking-wide text-fg-4">{k}</dt>
            <dd className="truncate text-[13px] text-fg-2">{v}</dd>
          </div>
        ))}
      </dl>
      <div className="mt-4 h-1 overflow-hidden rounded-full bg-surface-3" aria-hidden>
        <span
          className={`block h-full rounded-full ${p.status === "backfilling" ? "bg-amber" : on ? "bg-success" : "bg-fg-4"}`}
          style={{ width: `${(live ? p.progress : 0) * 100}%` }}
        />
      </div>
      <span className="mt-2 text-[12px] text-fg-4">Updated {ago(p.updatedAt)}</span>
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
