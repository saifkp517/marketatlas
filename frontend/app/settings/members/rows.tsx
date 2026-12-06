"use client";

import { Check, Lock, MoreHorizontal } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { Avatar } from "@/components/avatar";
import { MenuDivider, MenuItem, MenuLabel, Popover } from "@/components/popover";
import { RoleSelect } from "@/components/role-select";
import { INVITE_ROLES, roleLabel, type InviteRole } from "@/lib/auth-client";
import { ago, expiry, type Invite, type Member } from "./data";

// Desktop: one grid row. Narrow screens: a stacked card, and the ⋯ menu holds every action.
const grid = "sm:grid sm:grid-cols-[minmax(0,1fr)_150px_120px_40px] sm:items-center sm:gap-4";
const pendingGrid = "sm:grid sm:grid-cols-[minmax(0,1fr)_130px_150px_150px] sm:items-center sm:gap-4";

export function RowShell({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <li className={`relative flex flex-col gap-3 border-b border-line/60 px-4 py-3 last:border-b-0 ${className}`}>{children}</li>;
}

export function SkeletonRows({ count = 3 }: { count?: number }) {
  return (
    <ul aria-hidden className="overflow-hidden rounded-xl border border-line bg-surface-2">
      {Array.from({ length: count }, (_, i) => (
        <li key={i} className={`flex h-[57px] items-center gap-3 border-b border-line/60 px-4 last:border-b-0 ${grid}`}>
          <span className="flex items-center gap-3">
            <span className="h-8 w-8 animate-pulse rounded-full bg-surface-3 [animation-duration:1.6s]" />
            <span className="flex flex-col gap-1.5">
              <span className="h-3 w-32 animate-pulse rounded bg-surface-3 [animation-duration:1.6s]" />
              <span className="h-2.5 w-44 animate-pulse rounded bg-surface-3 [animation-duration:1.6s]" />
            </span>
          </span>
          <span className="hidden h-3 w-16 animate-pulse rounded bg-surface-3 [animation-duration:1.6s] sm:block" />
        </li>
      ))}
    </ul>
  );
}

function RowMenu({ label, children }: { label: string; children: (close: () => void) => ReactNode }) {
  return (
    <Popover
      align="right"
      label={label}
      className="w-[230px]"
      trigger={({ toggle, open }) => (
        <button
          type="button"
          onClick={toggle}
          aria-label={label}
          aria-haspopup="menu"
          aria-expanded={open}
          className="inline-grid h-8 w-8 place-items-center rounded-lg text-fg-4 transition-colors hover:bg-surface-3 hover:text-fg"
        >
          <MoreHorizontal size={16} strokeWidth={1.5} />
        </button>
      )}
    >
      {children}
    </Popover>
  );
}

export function MemberRow({
  member: m,
  self,
  canEdit,
  canTransfer,
  canRemove,
  lastOwner,
  error,
  onRole,
  onRemove,
  onLeave,
  onTransfer,
}: {
  member: Member;
  self: boolean;
  canEdit: boolean;
  canTransfer: boolean;
  canRemove: boolean;
  lastOwner: boolean;
  error?: string;
  onRole: (role: InviteRole) => void;
  onRemove: () => void;
  onLeave: () => void;
  onTransfer: () => void;
}) {
  const label = m.name || m.email;
  const owner = m.role === "owner";
  const lastOwnerWhy = "Transfer ownership before leaving";
  const roleText = (
    <span className="inline-flex items-center gap-1.5 text-[14px] text-fg-2">
      {owner && <Lock size={12} strokeWidth={1.5} aria-hidden className="text-fg-4" />}
      {roleLabel(m.role)}
    </span>
  );

  return (
    <RowShell>
      <div className={`flex items-start justify-between gap-3 ${grid}`}>
        <div className="flex min-w-0 items-center gap-3">
          <Avatar name={label} />
          <div className="min-w-0">
            <p className="flex items-center gap-2 truncate text-[14px] text-fg">
              <span className="truncate">{label}</span>
              {self && <span className="shrink-0 rounded-md border border-line px-1.5 font-mono text-[10px] tracking-[0.08em] text-fg-3 uppercase">You</span>}
            </p>
            <p className="truncate text-[12px] text-fg-4">{m.email}</p>
            {/* Narrow screens: role and activity under the name. */}
            <p className="mt-1 text-[12px] text-fg-3 sm:hidden">
              {roleLabel(m.role)} · {ago(m.lastActiveAt)}
            </p>
          </div>
        </div>
        <div className="hidden sm:block">
          {canEdit ? <RoleSelect size="sm" value={m.role} onChange={onRole} label={`Role for ${label}`} /> : roleText}
        </div>
        <span className="hidden font-mono text-[12px] text-fg-3 tabular-nums sm:block">{ago(m.lastActiveAt)}</span>
        <div className="text-right">
          <RowMenu label={`Actions for ${label}`}>
            {(close) => (
              <>
                {canEdit && (
                  <>
                    <MenuLabel>Change role</MenuLabel>
                    {INVITE_ROLES.map((r) => (
                      <MenuItem
                        key={r.value}
                        checked={r.value === m.role}
                        onClick={() => {
                          close();
                          if (r.value !== m.role) onRole(r.value);
                        }}
                      >
                        <span className="w-3.5">{r.value === m.role && <Check size={14} strokeWidth={1.5} />}</span>
                        {r.label}
                      </MenuItem>
                    ))}
                    <MenuDivider />
                  </>
                )}
                <MenuItem
                  onClick={() => {
                    close();
                    void navigator.clipboard?.writeText(m.email);
                  }}
                >
                  Copy email
                </MenuItem>
                {canTransfer && (
                  <MenuItem
                    onClick={() => {
                      close();
                      onTransfer();
                    }}
                  >
                    Transfer ownership
                  </MenuItem>
                )}
                {(self || canRemove) && <MenuDivider />}
                {self ? (
                  <MenuItem
                    tone="danger"
                    disabled={lastOwner}
                    title={lastOwner ? lastOwnerWhy : undefined}
                    onClick={() => {
                      close();
                      onLeave();
                    }}
                  >
                    {lastOwner ? lastOwnerWhy : "Leave workspace"}
                  </MenuItem>
                ) : (
                  canRemove && (
                    <MenuItem
                      tone="danger"
                      onClick={() => {
                        close();
                        onRemove();
                      }}
                    >
                      Remove from workspace
                    </MenuItem>
                  )
                )}
              </>
            )}
          </RowMenu>
        </div>
      </div>
      {error && (
        <p role="alert" className="text-[12px] text-danger sm:pl-11">
          {error}
        </p>
      )}
    </RowShell>
  );
}

type ResendState = { kind: "idle" } | { kind: "sending" } | { kind: "sent" } | { kind: "cooldown"; until: number };

export function PendingRow({
  invite,
  manage,
  error,
  onRole,
  onResend,
  onRevoke,
}: {
  invite: Invite;
  manage: boolean;
  error?: string;
  onRole: (role: InviteRole) => void;
  // Resolves to a retry-after in seconds when rate limited, or null on success.
  onResend: () => Promise<{ ok: boolean; retryAfter?: number }>;
  onRevoke: () => void;
}) {
  const exp = expiry(invite.expiresAt);
  const expired = exp.tone === "danger";
  const role = invite.role ?? "member";
  const [resend, setResend] = useState<ResendState>({ kind: "idle" });
  const [now, setNow] = useState(() => Date.now());

  // Tick once a second while cooling down so the label counts down.
  useEffect(() => {
    if (resend.kind !== "cooldown" && resend.kind !== "sent") return;
    const timer = setInterval(() => {
      const t = Date.now();
      if (resend.kind === "cooldown" && t >= resend.until) setResend({ kind: "idle" });
      else setNow(t);
    }, 1000);
    return () => clearInterval(timer);
  }, [resend]);

  async function doResend() {
    setResend({ kind: "sending" });
    const { ok, retryAfter } = await onResend();
    if (!ok) return setResend(retryAfter ? { kind: "cooldown", until: Date.now() + retryAfter * 1000 } : { kind: "idle" });
    setResend({ kind: "sent" });
    // "Sent ✓" briefly, then a cooldown so the same person isn't emailed twice in a row.
    setTimeout(() => setResend({ kind: "cooldown", until: Date.now() + 60_000 }), 1800);
  }

  const secs = resend.kind === "cooldown" ? Math.max(1, Math.ceil((resend.until - now) / 1000)) : 0;
  const resendLabel =
    resend.kind === "sending" ? "Sending…" : resend.kind === "sent" ? "Sent" : resend.kind === "cooldown" ? `Resend in ${secs}s` : "Resend";

  return (
    <RowShell>
      <div className={`flex items-start justify-between gap-3 ${pendingGrid}`}>
        <div className="flex min-w-0 items-center gap-3">
          <Avatar pending />
          <div className="min-w-0">
            <p className="truncate text-[14px] text-fg">{invite.email}</p>
            <p className="truncate text-[12px] text-fg-4">
              Invited by {invite.invitedBy} · {ago(invite.createdAt).toLowerCase()}
            </p>
            <p className="mt-1 flex flex-wrap items-center gap-2 text-[12px] text-fg-3 sm:hidden">
              {roleLabel(role)} <ExpiryPill {...exp} />
            </p>
          </div>
        </div>
        <div className="hidden sm:block">
          {manage && !expired ? (
            <RoleSelect size="sm" value={role} onChange={onRole} label={`Role for ${invite.email}`} />
          ) : (
            <span className="text-[14px] text-fg-2">{roleLabel(role)}</span>
          )}
        </div>
        <span className="hidden sm:block">
          <ExpiryPill {...exp} />
        </span>
        {manage && (
          <>
            {/* Desktop: actions inline. */}
            <div className="hidden items-center justify-end gap-1 sm:flex">
              <button
                type="button"
                onClick={() => void doResend()}
                disabled={resend.kind !== "idle"}
                className={`inline-flex h-8 items-center gap-1 rounded-lg px-2.5 text-[13px] transition-colors hover:bg-surface-3 disabled:hover:bg-transparent ${
                  resend.kind === "sent" ? "text-success" : resend.kind === "cooldown" ? "text-fg-4 tabular-nums" : "text-fg-2 hover:text-fg"
                }`}
              >
                {resendLabel}
                {resend.kind === "sent" && <Check size={13} strokeWidth={1.75} aria-hidden />}
              </button>
              <RevokeConfirm expired={expired} email={invite.email} onConfirm={onRevoke} />
            </div>
            {/* Narrow: everything in the menu. */}
            <div className="sm:hidden">
              <RowMenu label={`Actions for invite to ${invite.email}`}>
                {(close) => (
                  <>
                    {!expired && (
                      <>
                        <MenuLabel>Change role</MenuLabel>
                        {INVITE_ROLES.map((r) => (
                          <MenuItem
                            key={r.value}
                            checked={r.value === role}
                            onClick={() => {
                              close();
                              if (r.value !== role) onRole(r.value);
                            }}
                          >
                            <span className="w-3.5">{r.value === role && <Check size={14} strokeWidth={1.5} />}</span>
                            {r.label}
                          </MenuItem>
                        ))}
                        <MenuDivider />
                      </>
                    )}
                    <MenuItem
                      disabled={resend.kind !== "idle"}
                      onClick={() => {
                        close();
                        void doResend();
                      }}
                    >
                      {resendLabel}
                    </MenuItem>
                    <MenuItem
                      tone="danger"
                      onClick={() => {
                        close();
                        onRevoke();
                      }}
                    >
                      {expired ? "Remove" : "Revoke"}
                    </MenuItem>
                  </>
                )}
              </RowMenu>
            </div>
          </>
        )}
      </div>
      {error && (
        <p role="alert" className="text-[12px] text-danger sm:pl-11">
          {error}
        </p>
      )}
    </RowShell>
  );
}

function ExpiryPill({ tone, text }: { tone: "danger" | "amber" | "muted"; text: string }) {
  const color = tone === "danger" ? "border-danger/50 text-danger" : tone === "amber" ? "border-amber/50 text-amber" : "border-line text-fg-3";
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-md border bg-surface-3 px-1.5 py-0.5 font-mono text-[11px] whitespace-nowrap tabular-nums ${color}`}>
      <span aria-hidden className={`h-1.5 w-1.5 rounded-full ${tone === "danger" ? "bg-danger" : tone === "amber" ? "bg-amber" : "bg-fg-4"}`} />
      {text}
    </span>
  );
}

// Revoke asks inline in a small popover, not a full modal.
function RevokeConfirm({ expired, email, onConfirm }: { expired: boolean; email: string; onConfirm: () => void }) {
  const verb = expired ? "Remove" : "Revoke";
  return (
    <Popover
      align="right"
      label={`${verb} invite to ${email}`}
      className="w-[240px] p-3"
      trigger={({ toggle, open }) => (
        <button
          type="button"
          onClick={toggle}
          aria-haspopup="menu"
          aria-expanded={open}
          className="inline-flex h-8 items-center rounded-lg px-2.5 text-[13px] text-danger transition-colors hover:bg-surface-3"
        >
          {verb}
        </button>
      )}
    >
      {(close) => (
        <div className="px-0">
          <p className="text-[13px] text-fg-2">
            {expired ? "Remove this expired invite?" : "Their link stops working right away."}
          </p>
          <div className="mt-3 flex justify-end gap-2">
            <button type="button" onClick={close} className="h-8 rounded-lg border border-line px-3 text-[13px] text-fg hover:border-line-strong">
              Cancel
            </button>
            <button
              type="button"
              onClick={() => {
                close();
                onConfirm();
              }}
              className="h-8 rounded-lg border border-danger/50 px-3 text-[13px] text-danger hover:bg-danger-dim"
            >
              {verb}
            </button>
          </div>
        </div>
      )}
    </Popover>
  );
}
