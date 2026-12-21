"use client";

import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { apiUrl, authClient, needsSetup, roleLabel } from "@/lib/auth-client";

const control = "flex h-[38px] w-full items-center justify-center rounded-lg text-[14px] transition-colors duration-150";
const solid = `${control} bg-solid font-medium text-solid-fg hover:bg-white disabled:opacity-60 disabled:hover:bg-solid`;
const outlined = `${control} rounded-lg border border-line bg-surface-2 text-fg hover:border-line-strong hover:bg-surface-2 hover:text-white disabled:opacity-60`;

type Invite = {
  state: "pending" | "expired" | "accepted" | "declined" | "revoked" | "member";
  email: string;
  role: string;
  organizationId: string;
  organizationName: string;
  inviterName: string;
  hasAccount: boolean;
};
type Load = { kind: "loading" } | { kind: "invalid" } | { kind: "ok"; invite: Invite };

const GONE: Record<string, string> = {
  expired: "This invite has expired",
  accepted: "This invite was already used",
  declined: "This invite was declined",
  revoked: "This invite was revoked",
};

const post = (path: string) =>
  fetch(`${apiUrl}/api/invites/${path}`, { method: "POST", credentials: "include" })
    .then(async (res) => ({ ok: res.ok, body: (await res.json().catch(() => null)) as { message?: string } | null }))
    .catch(() => ({ ok: false, body: null }));

// Landing page for the emailed link. The URL holds a one-time token (backend/src/invites).
export function InviteFlow() {
  const { token } = useParams<{ token: string }>();
  const { data: session, isPending } = authClient.useSession();
  const [load, setLoad] = useState<Load>({ kind: "loading" });
  const userId = session?.user.id;

  // Reloads when the account changes: "already a member" depends on who's signed in.
  useEffect(() => {
    let live = true;
    void fetch(`${apiUrl}/api/invites/${encodeURIComponent(token)}`, { credentials: "include" })
      .then(async (res) => (res.ok ? ((await res.json()) as Invite) : null))
      .catch(() => null)
      .then((invite) => live && setLoad(invite ? { kind: "ok", invite } : { kind: "invalid" }));
    return () => {
      live = false;
    };
  }, [token, userId]);

  if (load.kind === "loading" || isPending) return null;
  if (load.kind === "invalid") return <Gone title="This invite link doesn't work" />;

  const { invite } = load;
  if (invite.state === "member") return <AlreadyMember invite={invite} />;
  if (invite.state !== "pending") return <Gone title={GONE[invite.state]} inviter={invite.inviterName} />;

  const heading = (
    <>
      <p className="mb-3 font-mono text-[10.5px] tracking-[0.08em] text-fg-4 uppercase">Invitation</p>
      <h1 className="text-[17px] leading-tight font-normal text-fg">
        {invite.inviterName} invited you
        <br />
        <span className="text-fg-3">to {invite.organizationName}</span>
      </h1>
    </>
  );

  if (!session)
    return invite.hasAccount ? (
      <>
        {heading}
        <p className="mt-2 mb-6 text-[13px] leading-relaxed text-fg-3">
          Join as {roleLabel(invite.role)}. Sign in as <span className="text-fg">{invite.email}</span> to accept.
        </p>
        <Link
          href={`/auth/sign-in?next=${encodeURIComponent(`/invite/${token}`)}&email=${encodeURIComponent(invite.email)}`}
          className={`ph-no-capture ${solid}`}
        >
          Sign in to accept
        </Link>
      </>
    ) : (
      <NewAccount heading={heading} token={token} invite={invite} />
    );

  if (session.user.email.toLowerCase() !== invite.email.toLowerCase())
    return <WrongAccount heading={heading} token={token} invited={invite.email} current={session.user.email} />;

  return <Respond key={session.user.id} heading={heading} token={token} invite={invite} />;
}

// First time here: the email is fixed to the invited one, and no code is needed because
// the link itself came to that inbox. The server checks this (POST /invites/:token/sign-up).
function NewAccount({ heading, token, invite }: { heading: ReactNode; token: string; invite: Invite }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function create() {
    setBusy(true);
    setError(null);
    const { ok, body } = await post(`${encodeURIComponent(token)}/sign-up`);
    if (!ok) {
      setBusy(false);
      return setError(body?.message ?? "Couldn't create your account. Try again.");
    }
    // The session cookie is set; tell useSession to refetch, which moves this page on to Accept.
    authClient.$store.notify("$sessionSignal");
  }

  return (
    <>
      {heading}
      <p className="mt-2 mb-6 text-[13px] leading-relaxed text-fg-3">
        Join as {roleLabel(invite.role)}. Create your account to continue.
      </p>
      <div className="flex flex-col gap-3">
        <label htmlFor="invite-email" className="sr-only">
          Email address
        </label>
        <input
          id="invite-email"
          readOnly
          value={invite.email}
          aria-describedby="invite-email-note"
          className="h-[38px] w-full rounded-lg border border-line bg-surface-3 px-3 text-[14px] text-fg-3 outline-none"
        />
        <p id="invite-email-note" className="-mt-1 text-left text-[12px] text-fg-4">
          This invite is for this email.
        </p>
        {error && (
          <p role="alert" className="text-left text-[13px] text-danger">
            {error}
          </p>
        )}
        <button type="button" onClick={create} disabled={busy} className={solid}>
          {busy ? "Creating account…" : "Create account"}
        </button>
      </div>
    </>
  );
}

function Respond({ heading, token, invite }: { heading: ReactNode; token: string; invite: Invite }) {
  const router = useRouter();
  const [busy, setBusy] = useState<"accept" | "decline" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [declined, setDeclined] = useState(false);

  async function respond(action: "accept" | "decline") {
    setBusy(action);
    setError(null);
    const { ok, body } = await post(`${encodeURIComponent(token)}/${action}`);
    if (!ok) {
      setBusy(null);
      return setError(body?.message ?? `Couldn't ${action} the invite. Try again.`);
    }
    if (action === "decline") return setDeclined(true);
    // Accepting made the new workspace active; refresh the session so the app sees it.
    const { data } = await authClient.getSession({ query: { disableCookieCache: true } });
    router.replace(data && needsSetup(data.user) ? "/setup" : "/");
  }

  if (declined)
    return (
      <>
        <h1 className="text-[17px] leading-tight font-normal text-fg">Invite declined</h1>
        <p role="status" className="mt-2 mb-6 text-[13px] leading-relaxed text-fg-3">
          You won&apos;t join {invite.organizationName}.
        </p>
        <Link href="/" className={outlined}>
          Go to MarketAtlas
        </Link>
      </>
    );

  return (
    <>
      {heading}
      <p className="mt-2 mb-6 text-[13px] leading-relaxed text-fg-3">
        You&apos;ll join as {roleLabel(invite.role)}.
      </p>
      <div className="flex flex-col gap-3">
        {error && (
          <p role="alert" className="text-left text-[13px] text-danger">
            {error}
          </p>
        )}
        <button type="button" onClick={() => respond("accept")} disabled={busy !== null} className={solid}>
          {busy === "accept" ? "Joining…" : "Accept"}
        </button>
        <button type="button" onClick={() => respond("decline")} disabled={busy !== null} className={outlined}>
          {busy === "decline" ? "Declining…" : "Decline"}
        </button>
      </div>
    </>
  );
}

// Already in the workspace: say so, switch to it, and move on.
function AlreadyMember({ invite }: { invite: Invite }) {
  const router = useRouter();
  useEffect(() => {
    let live = true;
    const timer = setTimeout(async () => {
      await authClient.organization.setActive({ organizationId: invite.organizationId });
      if (live) router.replace("/");
    }, 2500);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [invite.organizationId, router]);

  return (
    <>
      <h1 className="text-[17px] leading-tight font-normal text-fg">
        You&apos;re already in
        <br />
        <span className="text-fg-3">{invite.organizationName}</span>
      </h1>
      <p role="status" className="mt-2 mb-6 text-[13px] leading-relaxed text-amber">
        Taking you there…
      </p>
    </>
  );
}

function WrongAccount({
  heading,
  token,
  invited,
  current,
}: {
  heading: ReactNode;
  token: string;
  invited: string;
  current: string;
}) {
  const router = useRouter();
  async function switchAccount() {
    await authClient.signOut();
    router.replace(`/invite/${token}`);
  }
  return (
    <>
      {heading}
      <p role="alert" className="mt-2 mb-6 text-[13px] leading-relaxed text-fg-3">
        This invite is for <span className="text-fg">{invited}</span>, but you&apos;re signed in as{" "}
        <span className="text-fg">{current}</span>.
      </p>
      <button type="button" onClick={switchAccount} className={solid}>
        Switch account
      </button>
    </>
  );
}

function Gone({ title, inviter }: { title: string; inviter?: string }) {
  return (
    <>
      <h1 className="text-[17px] leading-tight font-normal text-fg">{title}</h1>
      <p className="mt-2 mb-6 text-[13px] leading-relaxed text-fg-3">
        Ask {inviter ?? "whoever invited you"} for a new invite. Invite links work once and expire after 7 days.
      </p>
      <Link href="/" className={outlined}>
        Go to MarketAtlas
      </Link>
    </>
  );
}
