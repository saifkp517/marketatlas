import { authViewPaths } from "@daveyplate/better-auth-ui/server";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AuthCard } from "./auth-card";
import { AuthFigure } from "./auth-figure";

// Every auth path is prerendered; the page just reads its own param.
export const instant = false;

export function generateStaticParams() {
  return Object.values(authViewPaths).map((path) => ({ path }));
}

// Hero copy per screen (docs/UI_UX.md §6, auth layout table).
const copy: Record<string, { eyebrow: string; line1: string; line2: string; lede?: string }> = {
  "sign-in": {
    eyebrow: "MarketAtlas",
    line1: "Welcome back,",
    line2: "pick up where you left off.",
  },
  "sign-up": {
    eyebrow: "Built on GDELT · 100+ languages",
    line1: "Watch the world's news,",
    line2: "by place and theme.",
    lede: "Track any region and theme. Get alerted the moment coverage spikes.",
  },
  "forgot-password": {
    eyebrow: "Account",
    line1: "Reset your password,",
    line2: "we'll email you a link.",
  },
  "reset-password": {
    eyebrow: "Account",
    line1: "Choose a new password,",
    line2: "at least 8 characters.",
  },
  "email-verification": {
    eyebrow: "One more step",
    line1: "Check your inbox,",
    line2: "we sent you a link.",
  },
  "accept-invitation": {
    eyebrow: "Invitation",
    line1: "You've been invited,",
    line2: "join your team.",
  },
};
const fallback = { eyebrow: "MarketAtlas", line1: "MarketAtlas,", line2: "one moment." };

export default async function AuthPage({ params }: PageProps<"/auth/[path]">) {
  const { path } = await params;
  if (!Object.values(authViewPaths).includes(path)) notFound();
  const c = copy[path] ?? fallback;
  const onSignUp = path === "sign-up";

  return (
    <div className="mx-auto max-w-[1320px] px-4 pt-4 pb-12 sm:px-8 sm:pt-[22px] sm:pb-16">
      <header className="flex items-center justify-between gap-4">
        <Link href="/" className="text-[22px] font-normal tracking-[-0.02em] sm:text-[26px]">
          MarketAtlas
        </Link>
        <Link
          href={onSignUp ? "/auth/sign-in" : "/auth/sign-up"}
          className="rounded-[10px] border border-line bg-surface-2 px-[14px] py-2 text-sm transition-colors duration-150 hover:border-line-strong hover:text-white sm:px-[18px] sm:py-[10px] sm:text-[15px]"
        >
          {onSignUp ? "Log in" : "Sign up"}
        </Link>
      </header>

      <main className="grid grid-cols-1 items-center gap-10 pt-14 min-[960px]:grid-cols-[minmax(0,1fr)_minmax(0,1.05fr)] min-[960px]:gap-12 min-[960px]:pt-[88px]">
        <section>
          <p className="mb-[22px] text-[15px] text-fg-2 sm:text-[17px]">{c.eyebrow}</p>
          <h1 className="text-[clamp(40px,4.6vw,64px)] leading-[1.08] font-normal tracking-[-0.035em]">
            {c.line1}
            <br />
            <span className="text-fg-3">{c.line2}</span>
          </h1>
          {c.lede && (
            <p className="mt-[22px] max-w-[34em] text-[17px] leading-[1.45] text-fg-2 sm:mt-[30px] sm:text-[19px]">
              {c.lede}
            </p>
          )}
          <div className="mt-7 max-w-[400px] sm:mt-10">
            <AuthCard path={path} />
          </div>
        </section>
        <section className="hidden min-[960px]:block">
          <AuthFigure />
        </section>
      </main>
    </div>
  );
}
