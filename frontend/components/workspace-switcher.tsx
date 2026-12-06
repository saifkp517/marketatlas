"use client";

import { Check, ChevronDown, Plus, Settings } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { Dialog } from "@/components/dialog";
import { Popover } from "@/components/popover";
import { authClient } from "@/lib/auth-client";
import { input, outlined, solid } from "@/lib/ui";

// Active workspace + every workspace you belong to. Your own one is listed first.
export function WorkspaceSwitcher() {
  const { data: session } = authClient.useSession();
  const { data: orgs } = authClient.useListOrganizations();
  // Your own workspace has slug personal-<your id> (backend/src/auth/auth.ts).
  const isPersonal = (slug: string) => slug === `personal-${session?.user.id}`.toLowerCase();
  const { data: active, isPending } = authClient.useActiveOrganization();
  const [creating, setCreating] = useState(false);
  const router = useRouter();

  // No active workspace (new session, or removed from the last one): pick one.
  const first = orgs?.find((o) => isPersonal(o.slug)) ?? orgs?.[0];
  useEffect(() => {
    if (!isPending && !active && first) void authClient.organization.setActive({ organizationId: first.id });
  }, [isPending, active, first]);

  const sorted = [...(orgs ?? [])].sort((a, b) => Number(isPersonal(b.slug)) - Number(isPersonal(a.slug)));

  return (
    <>
      <Popover
        label="Workspaces"
        className="w-[260px] max-w-[calc(100vw-32px)]"
        trigger={({ toggle, open }) => (
          <button
            type="button"
            onClick={toggle}
            aria-expanded={open}
            aria-haspopup="menu"
            aria-label="Switch workspace"
            title={active?.name}
            className="flex h-8 w-full min-w-0 items-center justify-between gap-1.5 rounded-md px-2 text-[13.5px] text-fg-2 transition-colors hover:bg-surface-3 hover:text-fg"
          >
            <span className="max-w-[110px] truncate sm:max-w-[200px]">{active?.name ?? "\u00a0"}</span>
            <ChevronDown size={14} strokeWidth={1.5} className="shrink-0 text-fg-4" />
          </button>
        )}
      >
        {(close) => (
          <>
            <p className="px-2.5 pt-1.5 pb-1 font-mono text-[10.5px] tracking-[0.08em] text-fg-4 uppercase">Workspaces</p>
            {sorted.map((org) => (
              <button
                key={org.id}
                type="button"
                role="menuitemradio"
                aria-checked={org.id === active?.id}
                title={org.name}
                onClick={() => {
                  close();
                  if (org.id !== active?.id) void authClient.organization.setActive({ organizationId: org.id }).then(() => router.push("/"));
                }}
                className="flex h-8 w-full items-center justify-between gap-2 rounded-md px-2.5 text-left text-[13px] text-fg-2 transition-colors outline-none hover:bg-surface-3 hover:text-fg focus-visible:bg-surface-3"
              >
                <span className="truncate">{org.name}</span>
                {org.id === active?.id && <Check size={14} strokeWidth={1.5} className="shrink-0 text-fg" />}
              </button>
            ))}
            <div role="separator" className="-mx-1 my-1 h-px bg-line" />
            <Link
              href="/settings/members"
              role="menuitem"
              onClick={close}
              className="flex h-8 w-full items-center gap-2 rounded-md px-2.5 text-left text-[13px] text-fg-2 transition-colors outline-none hover:bg-surface-3 hover:text-fg focus-visible:bg-surface-3"
            >
              <Settings size={14} strokeWidth={1.5} />
              Workspace settings
            </Link>
            <button
              role="menuitem"
              type="button"
              onClick={() => {
                close();
                setCreating(true);
              }}
              className="flex h-8 w-full items-center gap-2 rounded-md px-2.5 text-left text-[13px] text-fg-2 transition-colors outline-none hover:bg-surface-3 hover:text-fg focus-visible:bg-surface-3"
            >
              <Plus size={14} strokeWidth={1.5} />
              Create workspace
            </button>
          </>
        )}
      </Popover>
      <Dialog open={creating} onClose={() => setCreating(false)} title="New workspace">
        <CreateWorkspace onDone={() => setCreating(false)} />
      </Dialog>
    </>
  );
}

function CreateWorkspace({ onDone }: { onDone: () => void }) {
  const router = useRouter();
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const clean = name.trim();
    if (!clean) return setError("Name the workspace.");
    setBusy(true);
    setError(null);
    const base = clean.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "workspace";
    const slug = `${base}-${Math.random().toString(36).slice(2, 8)}`;
    const { data, error } = await authClient.organization.create({ name: clean, slug });
    if (error || !data) {
      setBusy(false);
      return setError(error?.message ?? "Couldn't create the workspace. Try again.");
    }
    await authClient.organization.setActive({ organizationId: data.id });
    onDone();
    router.push("/");
  }

  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-3">
      <p className="text-[13px] text-fg-3">Projects, alerts and teammates live in a workspace.</p>
      <label htmlFor="new-workspace" className="text-[13px] text-fg-2">
        Name
      </label>
      <input
        id="new-workspace"
        autoFocus
        placeholder="Shipping desk"
        value={name}
        onChange={(event) => setName(event.target.value)}
        aria-invalid={error ? true : undefined}
        className={input}
      />
      {error && (
        <p role="alert" className="text-[13px] text-danger">
          {error}
        </p>
      )}
      <div className="mt-2 flex justify-end gap-2">
        <button type="button" onClick={onDone} className={outlined}>
          Cancel
        </button>
        <button type="submit" disabled={busy} className={solid}>
          {busy ? "Creating…" : "Create workspace"}
        </button>
      </div>
    </form>
  );
}
