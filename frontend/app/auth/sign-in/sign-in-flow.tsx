"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { InputOTP, InputOTPGroup, InputOTPSlot } from "@/components/ui/input-otp";
import { appUrl, authClient, safeNext } from "@/lib/auth-client";

const RESEND_SECONDS = 30;

const control = "h-[38px] w-full rounded-lg text-[14px] transition-colors duration-150";
const solid = `${control} bg-solid font-medium text-solid-fg hover:bg-white disabled:opacity-60 disabled:hover:bg-solid`;
const outlined = `${control} rounded-lg border border-line bg-surface-2 text-fg hover:border-line-strong hover:bg-surface-2 hover:text-white disabled:opacity-60`;
const textLink = "text-[13px] text-fg-4 transition-colors hover:text-fg-2 disabled:hover:text-fg-4";

type Step = { kind: "email" } | { kind: "code"; email: string };

export function SignInFlow() {
  const router = useRouter();
  const { data: session, isPending } = authClient.useSession();
  const [step, setStep] = useState<Step>({ kind: "email" });
  // ?next= brings people back where they started, e.g. an invite link.
  const params = useSearchParams();
  const next = safeNext(params.get("next"));
  // Invite links pass the invited address: prefilled and locked, so the right account signs in.
  const lockedEmail = params.get("email")?.trim().toLowerCase() || null;

  // Sessions last 7 days: someone already signed in has no business on this page.
  // Next keeps this page's state alive after you leave it, so reset to the email step
  // here; otherwise signing out lands back on the old code screen.
  useEffect(() => {
    if (!session) return;
    setStep({ kind: "email" });
    router.replace(next);
  }, [session, router, next]);

  if (isPending || session) return null;
  return step.kind === "email" ? (
    <EmailStep next={next} lockedEmail={lockedEmail} onSent={(email) => setStep({ kind: "code", email })} />
  ) : (
    <CodeStep next={next} locked={!!lockedEmail} email={step.email} onBack={() => setStep({ kind: "email" })} />
  );
}

function EmailStep({
  next,
  lockedEmail,
  onSent,
}: {
  next: string;
  lockedEmail: string | null;
  onSent: (email: string) => void;
}) {
  const [email, setEmail] = useState(lockedEmail ?? "");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<"email" | "google" | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const value = email.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) {
      setError("Enter a valid email address.");
      return;
    }
    setBusy("email");
    setError(null);
    const { error } = await authClient.emailOtp.sendVerificationOtp({ email: value, type: "sign-in" });
    setBusy(null);
    if (error) setError(error.message ?? "Couldn't send the code. Try again.");
    else onSent(value);
  }

  async function google() {
    setBusy("google");
    setError(null);
    const { error } = await authClient.signIn.social({ provider: "google", callbackURL: `${appUrl}${next}` });
    if (error) {
      setBusy(null);
      setError(error.message ?? "Google sign-in isn't available right now.");
    }
  }

  return (
    <>
      <h1 className="text-[17px] leading-tight font-normal text-fg">Sign in to MarketAtlas</h1>
      <p className="mt-2 mb-6 text-[13px] leading-relaxed text-fg-3">
        {lockedEmail ? "Sign in with the invited email to accept." : "Search the world\u2019s headlines and export what you find."}
      </p>

      <button type="button" onClick={google} disabled={busy !== null} className={`${outlined} flex items-center justify-center gap-2.5`}>
        <GoogleIcon />
        {busy === "google" ? "Redirecting…" : "Continue with Google"}
      </button>

      <div className="my-5 h-px bg-line" />

      <form onSubmit={submit} noValidate className="flex flex-col gap-3">
        <label htmlFor="email" className="sr-only">
          Email address
        </label>
        <input
          id="email"
          type="email"
          autoComplete="email"
          autoFocus={!lockedEmail}
          readOnly={!!lockedEmail}
          placeholder="Email address"
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? "email-error" : undefined}
          className="h-[38px] w-full rounded-lg border border-line bg-surface-3 px-3 text-[14px] text-fg outline-none placeholder:text-fg-4 read-only:text-fg-3 focus:border-line-strong aria-invalid:border-danger"
        />
        {error && (
          <p id="email-error" role="alert" className="text-left text-[13px] text-danger">
            {error}
          </p>
        )}
        <button type="submit" disabled={busy !== null} className={solid}>
          {busy === "email" ? "Sending code…" : "Continue with email"}
        </button>
      </form>

      <p className="mt-6 text-[13px] leading-relaxed text-fg-4">
        New here? Continuing creates your account.
      </p>
    </>
  );
}

function CodeStep({
  next,
  locked,
  email,
  onBack,
}: {
  next: string;
  locked: boolean;
  email: string;
  onBack: () => void;
}) {
  const router = useRouter();
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [cooldown, setCooldown] = useState(RESEND_SECONDS);
  const [resent, setResent] = useState(false);
  const submitted = useRef("");

  useEffect(() => {
    if (cooldown <= 0) return;
    const timer = setTimeout(() => setCooldown((s) => s - 1), 1000);
    return () => clearTimeout(timer);
  }, [cooldown]);

  async function verify(otp: string) {
    if (otp.length !== 6 || submitted.current === otp) return;
    submitted.current = otp;
    setBusy(true);
    setError(null);
    const { error } = await authClient.signIn.emailOtp({ email, otp });
    if (error) {
      setBusy(false);
      setCode("");
      submitted.current = "";
      setError(
        error.code === "TOO_MANY_ATTEMPTS"
          ? "Too many tries. Send a new code."
          : error.code === "OTP_EXPIRED"
            ? "That code expired. Send a new one."
            : "That code didn't match. Check the email and try again.",
      );
      return;
    }
    // Home sends first-time users on to /setup.
    router.replace(next);
  }

  async function resend() {
    setError(null);
    setResent(false);
    setCooldown(RESEND_SECONDS);
    const { error } = await authClient.emailOtp.sendVerificationOtp({ email, type: "sign-in" });
    if (error) setError(error.message ?? "Couldn't send a new code. Try again.");
    else setResent(true);
  }

  return (
    <>
      <h1 className="text-[17px] leading-tight font-normal text-fg">Check your inbox</h1>
      <p className="mt-2 mb-6 text-[13px] leading-relaxed text-fg-3">
        Enter the 6-digit code we sent to
        <br />
        <span className="text-fg">{email}</span>
      </p>

      <form
        onSubmit={(event) => {
          event.preventDefault();
          void verify(code);
        }}
        className="flex flex-col gap-3"
      >
        {/* kept out of session recordings */}
        <div className="ph-no-capture">
          <InputOTP
            maxLength={6}
            value={code}
            onChange={(value) => {
              setCode(value);
              if (value.length === 6) void verify(value);
            }}
            autoFocus
            disabled={busy}
            inputMode="numeric"
            pattern="^[0-9]*$"
            aria-label="6-digit code"
            aria-invalid={error ? true : undefined}
            containerClassName="justify-center"
          >
            <InputOTPGroup className="w-full rounded-none">
              {Array.from({ length: 6 }, (_, index) => (
                <InputOTPSlot
                  key={index}
                  index={index}
                  aria-invalid={error ? true : undefined}
                  className="h-11 flex-1 rounded-lg border-line bg-surface-3 font-mono text-[18px] text-fg first:rounded-lg last:rounded-lg data-[active=true]:border-line-strong data-[active=true]:ring-0 dark:bg-surface-3"
                />
              ))}
            </InputOTPGroup>
          </InputOTP>
        </div>

        {error && (
          <p role="alert" className="text-left text-[13px] text-danger">
            {error}
          </p>
        )}
        {resent && !error && (
          <p role="status" className="text-left text-[13px] text-amber">
            New code sent.
          </p>
        )}

        <button type="submit" disabled={busy || code.length !== 6} className={solid}>
          {busy ? "Signing in…" : "Continue"}
        </button>
      </form>

      <div className="mt-6 flex items-center justify-between">
        {locked ? (
          <span />
        ) : (
          <button type="button" onClick={onBack} className={textLink}>
            Use a different email
          </button>
        )}
        <button type="button" onClick={resend} disabled={cooldown > 0} className={`${textLink} tabular-nums`}>
          {cooldown > 0 ? `Resend in ${cooldown}s` : "Resend code"}
        </button>
      </div>
    </>
  );
}

function GoogleIcon() {
  return (
    <svg aria-hidden width="16" height="16" viewBox="0 0 48 48">
      <path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z" />
      <path fill="#FF3D00" d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z" />
      <path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-7.9l-6.5 5C9.5 39.6 16.2 44 24 44z" />
      <path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z" />
    </svg>
  );
}
