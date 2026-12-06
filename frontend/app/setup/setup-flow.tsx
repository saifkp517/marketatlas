"use client";

import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Splash } from "@/components/splash";
import { authClient, needsSetup } from "@/lib/auth-client";
import { AuthShell as Shell } from "../auth/auth-shell";

// First-run setup: a) about you, b) workspace, c) invite team.
// Someone who arrived through an invite already has a workspace, so they only do (a).
// Projects and alerts (d, e) join once those APIs exist.

const ROLES = ["Analyst", "Researcher", "Journalist", "Trader", "Engineer", "Other"] as const;

const control = "h-[38px] w-full rounded-lg text-[14px] transition-colors duration-150";
const solid = `${control} bg-solid font-medium text-solid-fg hover:bg-white disabled:opacity-60 disabled:hover:bg-solid`;
const input =
  "h-[38px] w-full rounded-lg border border-line bg-surface-3 px-3 text-left text-[14px] text-fg outline-none placeholder:text-fg-4 focus:border-line-strong aria-invalid:border-danger";
const textLink = "text-[13px] text-fg-4 transition-colors hover:text-fg-2";

// Next keeps this page's state alive after you leave it. Keying by user makes a new
// account (or a signed-out visit) start at step 1 instead of resuming the old one.
export function SetupFlow() {
  const { data: session } = authClient.useSession();
  return <Setup key={session?.user.id ?? "none"} />;
}

function Setup() {
  const router = useRouter();
  const pathname = usePathname();
  const { data: session, isPending } = authClient.useSession();
  const [step, setStep] = useState(0);
  const [orgId, setOrgId] = useState<string | null>(null);
  const [workspace, setWorkspace] = useState("");
  // The workspace this user was invited into, if any. Set once orgs load.
  const [joined, setJoined] = useState<string | null>(null);
  const STEPS = joined ? 1 : 3;

  // Decide once, on arrival, whether setup is needed. Saving the role mid-flow
  // makes needsSetup false, which must not bounce the user out before the last step.
  const arrived = useRef(false);
  useEffect(() => {
    // Next keeps this page alive when you leave; treat each visit as a new arrival.
    if (pathname !== "/setup") {
      arrived.current = false;
      return;
    }
    if (isPending || arrived.current) return;
    if (!session) return void router.replace("/auth/sign-in");
    arrived.current = true;
    if (!needsSetup(session.user)) router.replace("/");
  }, [isPending, session, router, pathname]);

  // The personal org created at sign-up; setup renames it.
  // Keyed on the user id, not the session object: set-active changes the session,
  // which re-ran this effect forever and left the session mid-refetch.
  const userId = session?.user.id;
  useEffect(() => {
    if (!userId) return;
    void authClient.organization.list().then(({ data }) => {
      // Every user's own workspace has slug personal-<their id> (backend/src/auth/auth.ts).
      const own = `personal-${userId}`.toLowerCase();
      const org = data?.find((o) => o.slug === own) ?? data?.[0];
      if (!org) return;
      setOrgId(org.id);
      setWorkspace(org.name);
      // Invited: keep the workspace they just joined active, don't switch to their own.
      const invitedTo = data?.find((o) => o.slug !== own);
      if (invitedTo) return setJoined(invitedTo.name);
      void authClient.organization.setActive({ organizationId: org.id });
    });
  }, [userId]);

  // Hold a loader while the server confirms setup is saved, then show home.
  const [finishing, setFinishing] = useState(false);
  useEffect(() => {
    if (pathname !== "/setup") setFinishing(false);
  }, [pathname]);
  // Wait for the workspace list too, so an invitee never sees "1 / 3" flash first.
  if (isPending || !session || !orgId) return <Shell>{null}</Shell>;

  const progress = (
    <div aria-hidden className="absolute inset-x-0 top-0 h-px bg-line">
      <div
        className="h-full bg-fg transition-[width] duration-500 ease-[var(--ease)]"
        style={{ width: `${((step + 1) / STEPS) * 100}%` }}
      />
    </div>
  );

  if (finishing && pathname === "/setup") return <Splash />;
  const finish = async () => {
    setFinishing(true);
    await authClient.getSession();
    router.replace("/");
  };
  return (
    <Shell top={progress}>
      <p className="mb-3 font-mono text-[10.5px] tracking-[0.08em] text-fg-4 tabular-nums">
        {step + 1} / {STEPS}
      </p>
      {step === 0 && (
        <AboutYou
          email={session.user.email}
          initialName={session.user.name}
          initialRole={session.user.role}
          joining={joined}
          onDone={async (name) => {
            const fallback = `${name}'s workspace`;
            // Only replace the placeholder name, never one the user chose.
            if (orgId && /'s workspace$/.test(workspace)) {
              await authClient.organization.update({ organizationId: orgId, data: { name: fallback } });
              setWorkspace(fallback);
            }
            if (joined) return finish();
            setStep(1);
          }}
        />
      )}
      {step === 1 && (
        <Workspace
          orgId={orgId}
          initial={workspace}
          onBack={() => setStep(0)}
          onDone={(name) => {
            setWorkspace(name);
            setStep(2);
          }}
        />
      )}
      {step === 2 && <InviteTeam orgId={orgId} workspace={workspace} onBack={() => setStep(1)} onDone={finish} />}
    </Shell>
  );
}

function Title({ title, sub }: { title: string; sub: string }) {
  return (
    <>
      <h1 className="text-[17px] leading-tight font-normal text-fg">{title}</h1>
      <p className="mt-2 mb-6 text-[13px] leading-relaxed text-fg-3">{sub}</p>
    </>
  );
}

function ErrorLine({ message }: { message: string | null }) {
  return message ? (
    <p role="alert" className="text-left text-[13px] text-danger">
      {message}
    </p>
  ) : null;
}

function AboutYou({
  email,
  initialName,
  initialRole,
  joining,
  onDone,
}: {
  email: string;
  initialName: string;
  initialRole?: string | null;
  joining: string | null;
  onDone: (name: string) => Promise<void>;
}) {
  const [name, setName] = useState(initialName || "");
  const [role, setRole] = useState<string | null>(
    ROLES.find((r) => r.toLowerCase() === initialRole) ?? null,
  );
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const clean = name.trim();
    if (!clean) return setError("Enter your name.");
    if (!role) return setError("Pick what describes you best.");
    setBusy(true);
    setError(null);
    const { error } = await authClient.updateUser({ name: clean, role: role.toLowerCase() });
    if (error) {
      setBusy(false);
      return setError(error.message ?? "Couldn't save. Try again.");
    }
    await onDone(clean);
  }

  return (
    <>
      <Title title="About you" sub={joining ? `Last step before you join ${joining}.` : `Signed in as ${email}`} />
      <form onSubmit={submit} noValidate className="flex flex-col gap-3">
        <label htmlFor="name" className="sr-only">
          Your name
        </label>
        <input
          id="name"
          autoFocus
          autoComplete="name"
          placeholder="Your name"
          value={name}
          onChange={(event) => setName(event.target.value)}
          className={input}
        />
        <fieldset className="mt-2">
          <legend className="mb-2 text-left text-[13px] text-fg-3">What do you do?</legend>
          <div className="grid grid-cols-3 gap-2">
            {ROLES.map((r) => (
              <button
                key={r}
                type="button"
                aria-pressed={role === r}
                onClick={() => setRole(r)}
                className={`h-9 rounded-lg border text-[13px] transition-colors duration-150 ${
                  role === r ? "border-solid bg-solid text-solid-fg" : "border-line bg-surface-2 text-fg-2 hover:bg-surface-3 hover:text-fg"
                }`}
              >
                {r}
              </button>
            ))}
          </div>
        </fieldset>
        <ErrorLine message={error} />
        <button type="submit" disabled={busy} className={`${solid} mt-2`}>
          {busy ? "Saving…" : "Continue"}
        </button>
      </form>
    </>
  );
}

function Workspace({
  orgId,
  initial,
  onBack,
  onDone,
}: {
  orgId: string | null;
  initial: string;
  onBack: () => void;
  onDone: (name: string) => void;
}) {
  const [name, setName] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const clean = name.trim();
    if (!clean || clean === initial || !orgId) return onDone(initial);
    setBusy(true);
    setError(null);
    const { error } = await authClient.organization.update({ organizationId: orgId, data: { name: clean } });
    setBusy(false);
    if (error) return setError(error.message ?? "Couldn't rename. Try again.");
    onDone(clean);
  }

  return (
    <>
      <Title title="Name your workspace" sub="Projects, alerts and teammates live here. You can change it later." />
      <form onSubmit={submit} noValidate className="flex flex-col gap-3">
        <label htmlFor="workspace" className="sr-only">
          Workspace name
        </label>
        <input
          id="workspace"
          autoFocus
          value={name}
          onChange={(event) => setName(event.target.value)}
          className={input}
        />
        <ErrorLine message={error} />
        <button type="submit" disabled={busy} className={solid}>
          {busy ? "Saving…" : "Continue"}
        </button>
      </form>
      <div className="mt-5 flex justify-between">
        <button type="button" onClick={onBack} className={textLink}>
          Back
        </button>
        <button type="button" onClick={() => onDone(initial)} className={textLink}>
          Skip
        </button>
      </div>
    </>
  );
}

function InviteTeam({
  orgId,
  workspace,
  onBack,
  onDone,
}: {
  orgId: string | null;
  workspace: string;
  onBack: () => void;
  onDone: () => void;
}) {
  // Rows carry a stable id so removing one doesn't shuffle the text in the others.
  const [rows, setRows] = useState([{ id: 0, value: "" }]);
  const nextId = useRef(1);
  const emails = rows.map((r) => r.value);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const list = emails.map((e) => e.trim().toLowerCase()).filter(Boolean);
    if (!list.length || !orgId) return onDone();
    const bad = list.find((e) => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e));
    if (bad) return setError(`${bad} isn't a valid email.`);
    setBusy(true);
    setError(null);
    for (const email of list) {
      const { error } = await authClient.organization.inviteMember({ email, role: "member", organizationId: orgId });
      if (error) {
        setBusy(false);
        return setError(`Couldn't invite ${email}: ${error.message ?? "try again"}.`);
      }
    }
    onDone();
  }

  return (
    <>
      <Title title="Invite your team" sub={`Teammates get full access to ${workspace || "your workspace"}.`} />
      <form onSubmit={submit} noValidate className="flex flex-col gap-3">
        {rows.map((row, index) => (
          <div key={row.id} className="flex gap-2">
            <label htmlFor={`invite-${row.id}`} className="sr-only">
              Teammate email {index + 1}
            </label>
            <input
              id={`invite-${row.id}`}
              type="email"
              autoFocus={index === 0}
              placeholder="teammate@company.com"
              value={row.value}
              onChange={(event) =>
                setRows((all) => all.map((r) => (r.id === row.id ? { ...r, value: event.target.value } : r)))
              }
              className={input}
            />
            {rows.length > 1 && (
              <button
                type="button"
                aria-label={`Remove teammate email ${index + 1}`}
                onClick={() => setRows((all) => all.filter((r) => r.id !== row.id))}
                className="grid h-[38px] w-[38px] shrink-0 place-items-center rounded-lg border border-line text-fg-4 transition-colors hover:border-line-strong hover:text-fg"
              >
                <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.2">
                  <path d="M1 1l8 8M9 1L1 9" />
                </svg>
              </button>
            )}
          </div>
        ))}
        {rows.length < 5 && (
          <button
            type="button"
            onClick={() => setRows((all) => [...all, { id: nextId.current++, value: "" }])}
            className={`${textLink} self-start`}
          >
            + Add another
          </button>
        )}
        <ErrorLine message={error} />
        <button type="submit" disabled={busy} className={solid}>
          {busy ? "Sending invites…" : emails.some((e) => e.trim()) ? "Send invites" : "Continue"}
        </button>
      </form>
      <div className="mt-5 flex justify-between">
        <button type="button" onClick={onBack} className={textLink}>
          Back
        </button>
        <button type="button" onClick={onDone} className={textLink}>
          Skip for now
        </button>
      </div>
    </>
  );
}
