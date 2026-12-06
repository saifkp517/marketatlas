"use client";

import { X } from "lucide-react";
import { useState, type ClipboardEvent, type KeyboardEvent, type RefObject } from "react";
import { toast } from "sonner";
import { RoleSelect } from "@/components/role-select";
import { authClient, type InviteRole } from "@/lib/auth-client";
import { isEmail, outlined } from "@/lib/ui";

type Status = "ready" | "invalid" | "member" | "pending" | "failed";
type Chip = { email: string; status: Status; reason?: string };

const REASON: Partial<Record<Status, string>> = {
  invalid: "Not a valid email address",
  member: "Already a member",
  pending: "Invite pending",
};

// Inline invite form: emails become chips on comma, space or Enter. Problems are shown on
// the chip itself; nothing blocks. Whatever was typed stays put when something fails.
export function InviteCard({
  organizationId,
  inputRef,
  memberEmails,
  pendingEmails,
  seatsLeft,
  onChanged,
  emphasis = false,
}: {
  organizationId: string;
  inputRef: RefObject<HTMLInputElement | null>;
  memberEmails: Set<string>;
  pendingEmails: Set<string>;
  seatsLeft: number;
  onChanged: () => void;
  emphasis?: boolean;
}) {
  const [chips, setChips] = useState<Chip[]>([]);
  const [draft, setDraft] = useState("");
  const [role, setRole] = useState<InviteRole>("member");
  const [busy, setBusy] = useState(false);

  const classify = (email: string): Chip => {
    if (!isEmail(email)) return { email, status: "invalid" };
    if (memberEmails.has(email)) return { email, status: "member" };
    if (pendingEmails.has(email)) return { email, status: "pending" };
    return { email, status: "ready" };
  };

  function commit(text: string) {
    const emails = text.split(/[\s,;]+/).map((e) => e.trim().toLowerCase()).filter(Boolean);
    if (!emails.length) return;
    setChips((all) => {
      const seen = new Set(all.map((c) => c.email));
      return [...all, ...emails.filter((e) => !seen.has(e) && seen.add(e)).map(classify)];
    });
    setDraft("");
  }

  const sendable = chips.filter((c) => c.status === "ready" || c.status === "failed");
  const overSeats = sendable.length > seatsLeft;

  async function send() {
    const pendingDraft = draft.trim();
    if (pendingDraft) commit(pendingDraft);
    const targets = (pendingDraft ? [...chips, ...pendingDraft.split(/[\s,;]+/).map((e) => classify(e.toLowerCase()))] : chips).filter(
      (c) => c.status === "ready" || c.status === "failed",
    );
    if (!targets.length || targets.length > seatsLeft) return;
    setBusy(true);
    const outcome = new Map<string, Chip | null>();
    for (const { email } of targets) {
      const { error } = await authClient.organization.inviteMember({ email, role, organizationId });
      if (!error) outcome.set(email, null);
      else if (error.code === "USER_IS_ALREADY_INVITED_TO_THIS_ORGANIZATION") outcome.set(email, { email, status: "pending" });
      else if (error.code === "USER_IS_ALREADY_A_MEMBER_OF_THIS_ORGANIZATION") outcome.set(email, { email, status: "member" });
      else
        outcome.set(email, {
          email,
          status: "failed",
          reason: error.status === 429 ? "Too many invites right now. Try again shortly." : (error.message ?? "Couldn't send"),
        });
    }
    setBusy(false);
    // Sent chips clear; the rest stay with their reason.
    setChips((all) => all.flatMap((c) => (outcome.has(c.email) ? (outcome.get(c.email) ? [outcome.get(c.email)!] : []) : [c])));
    const sent = [...outcome.values()].filter((v) => v === null).length;
    const skipped = outcome.size - sent;
    if (sent && !skipped) toast(sent === 1 ? "Invite sent" : `${sent} invites sent`);
    else if (sent) toast(`${sent} sent, ${skipped} skipped`, { description: "The skipped ones are still in the box with the reason." });
    else toast.error(skipped === 1 ? "Invite not sent" : "Invites not sent", { description: "See the reason on each email." });
    if (sent) onChanged();
  }

  async function resend(email: string) {
    const { error } = await authClient.organization.inviteMember({ email, role, organizationId, resend: true });
    if (error) {
      setChips((all) => all.map((c) => (c.email === email ? { ...c, status: "failed", reason: error.message ?? "Couldn't resend" } : c)));
      return toast.error(`Couldn't resend to ${email}`);
    }
    setChips((all) => all.filter((c) => c.email !== email));
    toast(`Invite resent to ${email}`);
    onChanged();
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "," || event.key === " " || (event.key === "Enter" && draft.trim())) {
      event.preventDefault();
      commit(draft);
    } else if (event.key === "Enter") {
      event.preventDefault();
      void send();
    } else if (event.key === "Backspace" && !draft && chips.length) {
      setChips((all) => all.slice(0, -1));
    }
  }

  function onPaste(event: ClipboardEvent<HTMLInputElement>) {
    const text = event.clipboardData.getData("text");
    if (/[\s,;]/.test(text)) {
      event.preventDefault();
      commit(draft + text);
    }
  }

  const count = sendable.length + (draft.trim() && isEmail(draft.trim().toLowerCase()) ? 1 : 0);

  return (
    <section
      id="invite"
      aria-labelledby="invite-title"
      className={`rounded-xl border bg-surface-2 p-4 sm:p-5 ${emphasis ? "border-line-strong" : "border-line"}`}
    >
      <h2 id="invite-title" className="mb-3 text-[15px] text-fg">
        Invite people
      </h2>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start">
        <div className="min-w-0 flex-1">
          <label htmlFor="invite-input" className="sr-only">
            Email addresses
          </label>
          <div
            onClick={() => inputRef.current?.focus()}
            className="flex min-h-[34px] w-full cursor-text flex-wrap items-center gap-1.5 rounded-lg border border-line bg-surface-3 px-2 py-1.5 focus-within:border-line-strong"
          >
            {chips.map((chip) => (
              <EmailChip
                key={chip.email}
                chip={chip}
                onRemove={() => setChips((all) => all.filter((c) => c.email !== chip.email))}
                onResend={() => void resend(chip.email)}
              />
            ))}
            <input
              id="invite-input"
              ref={inputRef}
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={onKeyDown}
              onPaste={onPaste}
              onBlur={() => draft.trim() && commit(draft)}
              placeholder={chips.length ? "" : "ana@newsroom.com, li@fund.com"}
              aria-describedby="invite-hint"
              className="h-6 min-w-[160px] flex-1 bg-transparent px-1 text-[14px] text-fg outline-none placeholder:text-fg-4"
            />
          </div>
          <p id="invite-hint" className="mt-1.5 text-[12px] text-fg-4">
            Separate emails with a comma, space or Enter.
          </p>
        </div>
        <RoleSelect value={role} onChange={setRole} label="Invite as" />
        <button type="button" onClick={() => void send()} disabled={busy || count === 0 || overSeats} className={outlined}>
          {busy ? "Sending…" : count > 1 ? `Send ${count} invites` : "Send invite"}
        </button>
      </div>
      {overSeats && (
        <p role="alert" className="mt-2 text-[13px] text-amber">
          Only {seatsLeft} {seatsLeft === 1 ? "seat" : "seats"} left. Remove some emails to send.
        </p>
      )}
    </section>
  );
}

function EmailChip({ chip, onRemove, onResend }: { chip: Chip; onRemove: () => void; onResend: () => void }) {
  const reason = chip.reason ?? REASON[chip.status];
  const bad = chip.status === "invalid" || chip.status === "failed";
  return (
    <span
      title={reason}
      className={`inline-flex max-w-full items-center gap-1.5 rounded-md border px-2 py-0.5 text-[13px] ${
        bad ? "border-danger/50 text-danger" : chip.status === "ready" ? "border-line text-fg" : "border-line text-fg-3"
      }`}
    >
      <span className="truncate">{chip.email}</span>
      {reason && (
        <span className="shrink-0 text-[12px] text-fg-4">
          · {chip.status === "pending" ? "Invite pending," : reason}
          {chip.status === "pending" && (
            <button
              type="button"
              onClick={(event) => {
                event.stopPropagation();
                onResend();
              }}
              className="ml-1 text-fg underline-offset-2 hover:underline"
            >
              resend?
            </button>
          )}
        </span>
      )}
      <button
        type="button"
        onClick={(event) => {
          event.stopPropagation();
          onRemove();
        }}
        aria-label={`Remove ${chip.email}`}
        className="shrink-0 text-fg-4 hover:text-fg"
      >
        <X size={12} strokeWidth={1.5} />
      </button>
    </span>
  );
}
