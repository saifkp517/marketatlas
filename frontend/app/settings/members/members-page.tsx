"use client";

import { ChevronDown, Search } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { AppShell } from "@/components/app-shell";
import { Dialog } from "@/components/dialog";
import { INVITE_ROLES, api, authClient, roleLabel, type InviteRole } from "@/lib/auth-client";
import { useLive, type ActivityEvent, type LiveEvent } from "@/lib/live";
import { danger, input, outlined, solid } from "@/lib/ui";
import { isManager, loadOverview, type Invite, type Member, type Overview } from "./data";
import { InviteCard } from "./invite-card";
import { MemberRow, PendingRow, SkeletonRows } from "./rows";

type Confirm =
  | { kind: "remove"; member: Member }
  | { kind: "leave" }
  | { kind: "transfer"; member: Member };

const UNDO_MS = 5000;

export function MembersPage() {
  return <AppShell>{(user) => <Members userId={user.id} />}</AppShell>;
}

function Members({ userId }: { userId: string }) {
  const { data: active } = authClient.useActiveOrganization();
  const orgId = active?.id;
  const [data, setData] = useState<(Overview & { orgId: string }) | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [roleFilter, setRoleFilter] = useState("all");
  const [pendingOpen, setPendingOpen] = useState(true);
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const [rowErrors, setRowErrors] = useState<Record<string, string>>({});
  // Invites revoked in the last few seconds: hidden now, cancelled for real after UNDO_MS.
  const [revoking, setRevoking] = useState<Set<string>>(new Set());
  const inviteInput = useRef<HTMLInputElement>(null);

  const reload = useCallback(async () => {
    if (!orgId) return;
    const { data, error } = await loadOverview(orgId);
    if (data) {
      setData({ ...data, orgId });
      setLoadError(null);
    } else setLoadError(error?.message ?? "Couldn't load members.");
  }, [orgId]);

  useEffect(() => {
    if (!orgId) return;
    let live = true;
    void loadOverview(orgId).then(({ data, error }) => {
      if (!live) return;
      if (data) setData({ ...data, orgId });
      else setLoadError(error?.message ?? "Couldn't load members.");
    });
    return () => {
      live = false;
    };
  }, [orgId]);

  // Someone else changed something in this workspace: refresh the lists in place.
  const onLive = useCallback(
    (event: LiveEvent) => {
      if (event.type === "activity" && event.organizationId === orgId) void reload();
    },
    [orgId, reload],
  );
  useLive(onLive, !!orgId);

  const rowError = (id: string, message?: string) =>
    setRowErrors((all) => {
      const next = { ...all };
      if (message) next[id] = message;
      else delete next[id];
      return next;
    });

  const ready = data && active && data.orgId === orgId;
  const members = useMemo(() => (ready ? data.members : []), [ready, data]);
  const invites = useMemo(() => (ready ? data.invitations.filter((i) => !revoking.has(i.id)) : []), [ready, data, revoking]);

  const match = useCallback(
    (text: string, role: string) =>
      (roleFilter === "all" || role === roleFilter) && (!query || text.toLowerCase().includes(query.trim().toLowerCase())),
    [query, roleFilter],
  );
  const shownMembers = members.filter((m) => match(`${m.name} ${m.email}`, m.role));
  const shownInvites = invites.filter((i) => match(i.email, i.role ?? "member"));

  if (!orgId || (!ready && !loadError)) return <Loading />;
  if (!ready)
    return (
      <Header>
        <p role="alert" className="text-[14px] text-danger">
          {loadError}{" "}
          <button type="button" onClick={() => void reload()} className="text-fg underline-offset-2 hover:underline">
            Try again
          </button>
        </p>
      </Header>
    );

  const { me, seats } = data;
  const manager = isManager(me.role);
  const owners = members.filter((m) => m.role === "owner").length;
  const seatsLeft = Math.max(0, seats.limit - seats.used);
  const seatTone = seats.used >= seats.limit ? "text-danger" : seats.used / seats.limit >= 0.8 ? "text-amber" : "text-fg-4";
  const solo = members.length === 1 && invites.length === 0;
  const filtering = query.trim() !== "" || roleFilter !== "all";

  // ----- actions -----
  async function changeMemberRole(m: Member, role: InviteRole) {
    const before = m.role;
    const apply = (r: string) =>
      setData((d) => d && { ...d, members: d.members.map((x) => (x.id === m.id ? { ...x, role: r } : x)) });
    apply(role); // optimistic
    rowError(m.id);
    const { error } = await authClient.organization.updateMemberRole({ memberId: m.id, role, organizationId: orgId });
    if (error) {
      apply(before);
      rowError(m.id, error.message ?? "Couldn't change the role.");
      return toast.error(`Couldn't change ${m.name || m.email}'s role`);
    }
    toast(`${m.name || m.email} is now ${roleLabel(role)}`, {
      action: {
        label: "Undo",
        onClick: async () => {
          apply(before);
          const { error } = await authClient.organization.updateMemberRole({ memberId: m.id, role: before, organizationId: orgId });
          if (error) {
            apply(role);
            toast.error("Couldn't undo the role change");
          }
        },
      },
    });
  }

  async function changeInviteRole(inv: Invite, role: InviteRole) {
    const before = inv.role ?? "member";
    const apply = (r: string) =>
      setData((d) => d && { ...d, invitations: d.invitations.map((x) => (x.id === inv.id ? { ...x, role: r } : x)) });
    apply(role);
    rowError(inv.id);
    const patch = (r: string) => api(`/api/workspaces/${orgId}/invitations/${inv.id}`, { method: "PATCH", body: { role: r } });
    const { error } = await patch(role);
    if (error) {
      apply(before);
      rowError(inv.id, error.message);
      return toast.error(`Couldn't change the invite for ${inv.email}`);
    }
    toast(`${inv.email} will join as ${roleLabel(role)}`, {
      action: {
        label: "Undo",
        onClick: async () => {
          apply(before);
          if ((await patch(before)).error) {
            apply(role);
            toast.error("Couldn't undo");
          }
        },
      },
    });
  }

  async function resendInvite(inv: Invite) {
    rowError(inv.id);
    const { error } = await authClient.organization.inviteMember({
      email: inv.email,
      role: (inv.role ?? "member") as "member",
      organizationId: orgId,
      resend: true,
    });
    if (error) {
      const limited = error.status === 429;
      rowError(inv.id, limited ? "Too many invites right now." : (error.message ?? "Couldn't resend."));
      toast.error(limited ? "Slow down a little" : `Couldn't resend to ${inv.email}`);
      return { ok: false, retryAfter: limited ? 60 : undefined };
    }
    toast(`New link sent to ${inv.email}`, { description: "It expires in 7 days." });
    void reload();
    return { ok: true };
  }

  // Hidden right away; really cancelled after 5s unless undone.
  function revokeInvite(inv: Invite) {
    setRevoking((s) => new Set(s).add(inv.id));
    const restore = () =>
      setRevoking((s) => {
        const next = new Set(s);
        next.delete(inv.id);
        return next;
      });
    const timer = setTimeout(async () => {
      const { error } = await authClient.organization.cancelInvitation({ invitationId: inv.id });
      if (error) {
        restore();
        rowError(inv.id, error.message ?? "Couldn't revoke.");
        toast.error(`Couldn't revoke the invite to ${inv.email}`);
      } else {
        await reload();
        restore();
      }
    }, UNDO_MS);
    toast(`Invite to ${inv.email} revoked`, {
      duration: UNDO_MS,
      action: {
        label: "Undo",
        onClick: () => {
          clearTimeout(timer);
          restore();
        },
      },
    });
  }

  function focusInvite() {
    document.getElementById("invite")?.scrollIntoView({ behavior: "smooth", block: "center" });
    inviteInput.current?.focus({ preventScroll: true });
  }

  const inviteCard = manager && (
    <InviteCard
      organizationId={orgId}
      inputRef={inviteInput}
      memberEmails={new Set(members.map((m) => m.email.toLowerCase()))}
      pendingEmails={new Set(invites.filter((i) => new Date(i.expiresAt) > new Date()).map((i) => i.email.toLowerCase()))}
      seatsLeft={seatsLeft}
      onChanged={() => void reload()}
      emphasis={solo}
    />
  );

  return (
    <>
      <Header
        action={
          <div className="flex items-center gap-4">
            <span className={`text-[13px] tabular-nums ${seatTone}`}>
              {seats.used} of {seats.limit} seats used
              {seats.used >= seats.limit && " · limit reached"}
            </span>
            {manager && (
              <button type="button" onClick={focusInvite} disabled={seatsLeft === 0} className={solid}>
                Invite
              </button>
            )}
          </div>
        }
      />

      {solo && manager ? (
        <div className="mb-8">
          <h2 className="text-[22px] leading-tight tracking-[-0.02em] text-fg">
            It&apos;s just you here,
            <br />
            <span className="text-fg-3">invite your team to share projects and alerts.</span>
          </h2>
          <div className="mt-6">{inviteCard}</div>
        </div>
      ) : (
        <div className="mb-8">
          {inviteCard || <p className="text-[13px] text-fg-4">Only admins can invite members.</p>}
        </div>
      )}

      {/* Toolbar: filters apply to members and pending invites alike. */}
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <label htmlFor="member-search" className="sr-only">
          Search by name or email
        </label>
        <div className="relative w-full sm:w-[260px]">
          <Search size={14} strokeWidth={1.5} aria-hidden className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-fg-4" />
          <input
            id="member-search"
            type="search"
            placeholder="Search name or email"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className={`${input} pl-8`}
          />
        </div>
        <label htmlFor="role-filter" className="sr-only">
          Filter by role
        </label>
        <div className="relative">
          <select
            id="role-filter"
            value={roleFilter}
            onChange={(e) => setRoleFilter(e.target.value)}
            className="h-[34px] appearance-none rounded-lg border border-line bg-surface-3 pr-8 pl-3 text-[13.5px] text-fg outline-none focus:border-line-strong"
          >
            <option value="all">All roles</option>
            <option value="owner">Owner</option>
            {INVITE_ROLES.map((r) => (
              <option key={r.value} value={r.value}>
                {r.label}
              </option>
            ))}
          </select>
          <ChevronDown size={14} strokeWidth={1.5} aria-hidden className="pointer-events-none absolute top-1/2 right-2.5 -translate-y-1/2 text-fg-4" />
        </div>
        <span aria-live="polite" className="ml-auto text-[13px] text-fg-4 tabular-nums">
          {filtering ? `${shownMembers.length} of ${members.length}` : members.length} {members.length === 1 ? "member" : "members"}
        </span>
      </div>

      <ul className="overflow-hidden rounded-xl border border-line bg-surface-2">
        {shownMembers.map((m) => {
          const self = m.userId === userId;
          const owner = m.role === "owner";
          return (
            <MemberRow
              key={m.id}
              member={m}
              self={self}
              canEdit={manager && !self && !owner}
              canTransfer={me.role === "owner" && !self}
              canRemove={manager && !self && !owner}
              lastOwner={self && owner && owners <= 1}
              error={rowErrors[m.id]}
              onRole={(role) => void changeMemberRole(m, role)}
              onRemove={() => setConfirm({ kind: "remove", member: m })}
              onLeave={() => setConfirm({ kind: "leave" })}
              onTransfer={() => setConfirm({ kind: "transfer", member: m })}
            />
          );
        })}
        {shownMembers.length === 0 && <li className="px-4 py-6 text-[14px] text-fg-3">No members match.</li>}
      </ul>

      {manager && invites.length > 0 && (
        <section className="mt-8">
          <button
            type="button"
            onClick={() => setPendingOpen((o) => !o)}
            aria-expanded={pendingOpen}
            aria-controls="pending-list"
            className="mb-3 inline-flex items-center gap-2 text-[15px] text-fg"
          >
            <ChevronDown size={14} strokeWidth={1.5} aria-hidden className={`text-fg-4 transition-transform ${pendingOpen ? "" : "-rotate-90"}`} />
            Pending invitations <span className="text-fg-4">· {invites.length}</span>
          </button>
          {pendingOpen && (
            <ul id="pending-list" className="overflow-hidden rounded-xl border border-line bg-surface-2">
              {shownInvites.map((inv) => (
                <PendingRow
                  key={inv.id}
                  invite={inv}
                  manage={manager}
                  error={rowErrors[inv.id]}
                  onRole={(role) => void changeInviteRole(inv, role)}
                  onResend={() => resendInvite(inv)}
                  onRevoke={() => revokeInvite(inv)}
                />
              ))}
              {shownInvites.length === 0 && <li className="px-4 py-6 text-[14px] text-fg-3">No invites match.</li>}
            </ul>
          )}
        </section>
      )}

      <Activity orgId={orgId} />

      <ConfirmDialog
        confirm={confirm}
        workspace={active.name}
        orgId={orgId}
        onClose={() => setConfirm(null)}
        onDone={() => void reload()}
      />
    </>
  );
}

function Header({ action, children }: { action?: React.ReactNode; children?: React.ReactNode }) {
  return (
    <>
      <header className="mb-7 flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          <p className="mb-2 font-mono text-[10.5px] tracking-[0.08em] text-fg-4 uppercase">Settings</p>
          <h1 className="text-[24px] leading-[1.15] tracking-[-0.02em] text-fg">Members</h1>
          <p className="mt-1.5 text-[13.5px] text-fg-3">Invite and manage people who can access this workspace.</p>
        </div>
        {action}
      </header>
      {children}
    </>
  );
}

function Loading() {
  return (
    <>
      <Header />
      <div aria-busy="true" aria-label="Loading members">
        <div className="mb-4 h-[118px] animate-pulse rounded-xl border border-line bg-surface-2 [animation-duration:1.6s]" />
        <SkeletonRows count={4} />
      </div>
    </>
  );
}

function ConfirmDialog({
  confirm,
  workspace,
  orgId,
  onClose,
  onDone,
}: {
  confirm: Confirm | null;
  workspace: string;
  orgId: string;
  onClose: () => void;
  onDone: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [typed, setTyped] = useState("");
  const [error, setError] = useState<string | null>(null);
  const close = () => {
    setTyped("");
    setError(null);
    onClose();
  };

  if (!confirm)
    return (
      <Dialog open={false} onClose={close} title="">
        {null}
      </Dialog>
    );

  const name = confirm.kind === "leave" ? "" : confirm.member.name || confirm.member.email;
  const copy =
    confirm.kind === "remove"
      ? { title: `Remove ${name}?`, body: `${name} will lose access to ${workspace} immediately. You can invite them again later.`, action: "Remove" }
      : confirm.kind === "leave"
        ? { title: `Leave ${workspace}?`, body: "You'll lose access immediately, until someone invites you again.", action: "Leave workspace" }
        : {
            title: `Transfer ownership to ${name}?`,
            body: `${name} becomes the owner of ${workspace}, with full control including deleting it. You become an admin.`,
            action: "Transfer ownership",
          };
  const needsName = confirm.kind === "transfer";
  const blocked = needsName && typed.trim() !== workspace;

  async function run() {
    if (!confirm || blocked) return;
    setBusy(true);
    setError(null);
    let result: { error: { message?: string } | null };
    if (confirm.kind === "remove")
      result = await authClient.organization.removeMember({ memberIdOrEmail: confirm.member.id, organizationId: orgId });
    else if (confirm.kind === "leave") {
      result = await authClient.organization.leave({ organizationId: orgId });
      if (!result.error) await authClient.organization.setActive({ organizationId: null });
    } else result = await api(`/api/workspaces/${orgId}/transfer-ownership`, { method: "POST", body: { memberId: confirm.member.id } });
    setBusy(false);
    if (result.error) {
      setError(result.error.message ?? "That didn't work. Try again.");
      return toast.error("That didn't work");
    }
    toast(
      confirm.kind === "remove" ? `${name} was removed` : confirm.kind === "leave" ? `You left ${workspace}` : `${name} now owns ${workspace}`,
    );
    close();
    onDone();
  }

  return (
    <Dialog open onClose={close} title={copy.title}>
      <p className="text-[14px] leading-relaxed text-fg-2">{copy.body}</p>
      {needsName && (
        <div className="mt-4">
          <label htmlFor="confirm-name" className="mb-2 block text-[13px] text-fg-2">
            Type <span className="text-fg">{workspace}</span> to confirm
          </label>
          <input id="confirm-name" autoFocus value={typed} onChange={(e) => setTyped(e.target.value)} className={input} />
        </div>
      )}
      {error && (
        <p role="alert" className="mt-3 text-[13px] text-danger">
          {error}
        </p>
      )}
      <div className="mt-6 flex justify-end gap-2">
        <button type="button" onClick={close} className={outlined}>
          Cancel
        </button>
        <button type="button" disabled={busy || blocked} onClick={() => void run()} className={needsName ? solid : danger}>
          {busy ? "Working…" : copy.action}
        </button>
      </div>
    </Dialog>
  );
}

type Event = ActivityEvent;
const ACTIONS: Record<string, (e: Event) => string> = {
  "invite.sent": (e) => `invited ${e.targetEmail} as ${roleLabel(e.data?.role ?? "member")}`,
  "invite.resent": (e) => `resent the invite to ${e.targetEmail}`,
  "invite.revoked": (e) => `revoked the invite to ${e.targetEmail}`,
  "invite.role_changed": (e) => `changed ${e.targetEmail}'s invite to ${roleLabel(e.data?.role ?? "member")}`,
  "invite.accepted": () => "accepted an invite and joined",
  "invite.declined": () => "declined an invite",
  "member.removed": (e) => `removed ${e.targetEmail}`,
  "member.left": () => "left the workspace",
  "member.role_changed": (e) => `made ${e.targetEmail} ${roleLabel(e.data?.role ?? "member")}`,
  "owner.transferred": (e) => `transferred ownership to ${e.targetEmail}`,
};

// Audit log for everyone in the workspace. Loads when opened; new events arrive live.
function Activity({ orgId }: { orgId: string }) {
  const [events, setEvents] = useState<Event[] | null>(null);
  const [fresh, setFresh] = useState<Set<string>>(new Set());
  const onLive = useCallback(
    (live: LiveEvent) => {
      if (live.type !== "activity" || live.organizationId !== orgId) return;
      setEvents((all) => (all ? [live.event, ...all.filter((e) => e.id !== live.event.id)].slice(0, 50) : all));
      setFresh((s) => new Set(s).add(live.event.id));
    },
    [orgId],
  );
  useLive(onLive);
  return (
    <details
      className="group mt-10"
      onToggle={(e) => {
        if ((e.target as HTMLDetailsElement).open && !events)
          void api<Event[]>(`/api/workspaces/${orgId}/audit`).then(({ data }) => setEvents(data ?? []));
      }}
    >
      <summary className="inline-flex cursor-pointer list-none items-center gap-2 text-[15px] text-fg">
        <ChevronDown size={14} strokeWidth={1.5} aria-hidden className="-rotate-90 text-fg-4 transition-transform group-open:rotate-0" />
        Activity
        <span aria-live="polite" className="sr-only">
          {fresh.size ? `${fresh.size} new` : ""}
        </span>
      </summary>
      <ul className="mt-3 overflow-hidden rounded-xl border border-line bg-surface-2">
        {events === null && <li className="py-4 text-[13px] text-fg-4">Loading…</li>}
        {events?.length === 0 && <li className="py-4 text-[13px] text-fg-4">Nothing yet.</li>}
        {events?.map((e) => (
          <li key={e.id} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-b border-line/60 px-4 py-3 last:border-b-0">
            <span className="text-[14px] text-fg-2">
              {fresh.has(e.id) && (
                <span className="mr-2 rounded-md border border-amber/50 px-1 font-mono text-[10px] tracking-[0.08em] text-amber uppercase">New</span>
              )}
              <span className="text-fg">{e.actor}</span> {(ACTIONS[e.action] ?? (() => e.action))(e)}
            </span>
            <span className="font-mono text-[12px] text-fg-4 tabular-nums">
              {new Date(e.createdAt).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}
            </span>
          </li>
        ))}
      </ul>
    </details>
  );
}
