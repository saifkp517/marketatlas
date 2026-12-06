"use client";

import { Bell } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Popover } from "@/components/popover";
import { api, authClient, roleLabel } from "@/lib/auth-client";
import { useLive, type LiveEvent, type Notice } from "@/lib/live";

type Invite = { id: string; organizationId: string; organizationName: string; role: string; expiresAt: Date | string };

const when = (d: string) => {
  const mins = Math.round((Date.now() - new Date(d).getTime()) / 60000);
  if (mins < 2) return "just now";
  if (mins < 60) return `${mins}m ago`;
  if (mins < 1440) return `${Math.round(mins / 60)}h ago`;
  return `${Math.round(mins / 1440)}d ago`;
};

// The bell: invites waiting for you, plus things that happened to you (role changed,
// removed, made owner). New ones arrive live and also show as a toast.
export function InviteBell() {
  const [invites, setInvites] = useState<Invite[]>([]);
  const [notices, setNotices] = useState<Notice[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadInvites = useCallback(async () => {
    const { data } = await authClient.organization.listUserInvitations();
    const now = Date.now();
    return ((data ?? []) as unknown as Invite[]).filter((i) => new Date(i.expiresAt).getTime() > now);
  }, []);

  useEffect(() => {
    let live = true;
    const refresh = () => {
      void loadInvites().then((list) => live && setInvites(list));
      void api<Notice[]>("/api/notifications").then(({ data }) => live && data && setNotices(data));
    };
    refresh();
    window.addEventListener("focus", refresh);
    return () => {
      live = false;
      window.removeEventListener("focus", refresh);
    };
  }, [loadInvites]);

  const onLive = useCallback(
    (event: LiveEvent) => {
      if (event.type !== "notification") return;
      const n = event.notification;
      setNotices((all) => [n, ...all.filter((x) => x.id !== n.id)]);
      toast(n.title, { description: n.body ?? undefined });
      // Role and workspace list changed for this user: refresh what the app shows.
      authClient.$store.notify("$activeOrgSignal");
      authClient.$store.notify("$listOrg");
      if (n.kind === "member.removed") {
        void authClient.organization.setActive({ organizationId: null });
      }
    },
    [],
  );
  useLive(onLive);

  async function respond(invite: Invite, accept: boolean) {
    setBusy(invite.id);
    setError(null);
    const { error } = accept
      ? await authClient.organization.acceptInvitation({ invitationId: invite.id })
      : await authClient.organization.rejectInvitation({ invitationId: invite.id });
    setBusy(null);
    if (error) return setError(error.message ?? "That didn't work. Try again.");
    if (accept) await authClient.organization.setActive({ organizationId: invite.organizationId });
    setInvites(await loadInvites());
  }

  const unread = notices.filter((n) => !n.readAt).length;
  const count = invites.length + unread;

  function markRead() {
    if (!unread) return;
    const now = new Date().toISOString();
    setNotices((all) => all.map((n) => (n.readAt ? n : { ...n, readAt: now })));
    void api("/api/notifications/read", { method: "POST" });
  }

  return (
    <Popover
      align="right"
      label="Notifications"
      className="max-h-[70vh] w-[360px] max-w-[calc(100vw-32px)] overflow-y-auto"
      trigger={({ toggle, open }) => (
        <button
          type="button"
          onClick={toggle}
          aria-expanded={open}
          aria-haspopup="menu"
          aria-label={count ? `Notifications, ${count} unread` : "Notifications"}
          className="relative grid h-8 w-8 place-items-center rounded-lg text-fg-3 transition-colors hover:bg-surface-3 hover:text-fg"
        >
          <Bell size={16} strokeWidth={1.5} />
          {count > 0 && (
            <span className="absolute top-0.5 right-0.5 grid h-4 min-w-4 place-items-center rounded-full bg-amber px-1 font-mono text-[10px] leading-none text-bg tabular-nums">
              {count > 9 ? "9+" : count}
            </span>
          )}
        </button>
      )}
    >
      {() => (
        <div className="px-3 py-2">
          {invites.length > 0 && (
            <>
              <p className="pb-2 font-mono text-[10.5px] tracking-[0.08em] text-fg-4 uppercase">Invitations</p>
              {invites.map((invite) => (
                <div key={invite.id} className="border-t border-line/60 py-3 first-of-type:border-t-0 first-of-type:pt-1">
                  <p className="text-[13px] text-fg">
                    Join <span className="font-medium">{invite.organizationName}</span>
                  </p>
                  <p className="mt-0.5 text-[12px] text-fg-4">As {roleLabel(invite.role ?? "member")}</p>
                  <div className="mt-2.5 flex gap-2">
                    <button
                      type="button"
                      disabled={busy !== null}
                      onClick={() => respond(invite, true)}
                      className="h-8 flex-1 rounded-lg bg-solid text-[13px] font-medium text-solid-fg transition-colors hover:bg-white disabled:opacity-60"
                    >
                      {busy === invite.id ? "…" : "Accept"}
                    </button>
                    <button
                      type="button"
                      disabled={busy !== null}
                      onClick={() => respond(invite, false)}
                      className="h-8 flex-1 rounded-lg border border-line text-[13px] text-fg transition-colors hover:border-line-strong hover:bg-surface-3 disabled:opacity-60"
                    >
                      Decline
                    </button>
                  </div>
                </div>
              ))}
              {error && (
                <p role="alert" className="pb-2 text-[12px] text-danger">
                  {error}
                </p>
              )}
            </>
          )}

          <div className={`flex items-center justify-between pb-2 ${invites.length ? "mt-2 border-t border-line/60 pt-3" : ""}`}>
            <p className="font-mono text-[10.5px] tracking-[0.08em] text-fg-4 uppercase">Notifications</p>
            {unread > 0 && (
              <button type="button" onClick={markRead} className="text-[12px] text-fg-3 transition-colors hover:text-fg">
                Mark all as read
              </button>
            )}
          </div>
          {notices.length === 0 && invites.length === 0 && <p className="pb-1 text-[13px] text-fg-3">You&apos;re all caught up</p>}
          {notices.length === 0 && invites.length > 0 && <p className="pb-1 text-[13px] text-fg-3">No notifications.</p>}
          {notices.map((n) => (
            <div key={n.id} className="border-t border-line/60 py-2.5 first-of-type:border-t-0 first-of-type:pt-0">
              <p className="flex items-center gap-2 text-[13px] text-fg">
                {!n.readAt && <span aria-label="Unread" className="h-1.5 w-1.5 shrink-0 rounded-full bg-amber" />}
                {n.title}
              </p>
              {n.body && <p className="mt-0.5 text-[12px] leading-relaxed text-fg-3">{n.body}</p>}
              <p className="mt-1 font-mono text-[11px] text-fg-4 tabular-nums">{when(n.createdAt)}</p>
            </div>
          ))}
        </div>
      )}
    </Popover>
  );
}
