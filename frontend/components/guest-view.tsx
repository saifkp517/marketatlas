"use client";

import { History, Lightbulb, MessageCircle, Plug, Zap, type LucideIcon } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { Logo } from "@/components/logo";
import { card, outlined, solid } from "@/lib/ui";

// What a signed-out visitor sees: a landing page with the chat in its hero. Once they ask
// something, the page becomes the conversation, under the same top bar.

const SIGN_IN = "/auth/sign-in";
/** For what needs an account to be useful: lands on "Connect your agent" after signing in. */
const SIGN_IN_TO_CONNECT = `${SIGN_IN}?next=%2Fsettings%2Fagent`;

export function GuestView({
  composer,
  conversation,
  suggestions,
  onPick,
  onReset,
  busy,
  error,
}: {
  composer: ReactNode;
  /** The messages; null until the first question, which keeps the landing page up. */
  conversation: ReactNode | null;
  suggestions: string[];
  onPick: (text: string) => void;
  /** Back to the landing page, dropping the chat. */
  onReset: () => void;
  busy: boolean;
  error: ReactNode;
}) {
  return (
    <div className="flex h-dvh flex-col bg-bg">
      <nav aria-label="Main" className="shrink-0 border-b border-line">
        <div className="mx-auto flex h-14 max-w-[1060px] items-center justify-between gap-3 px-4 sm:px-6">
          <button type="button" onClick={onReset} disabled={busy} className="inline-flex items-center gap-2 rounded-md text-[17px] font-medium tracking-[-0.02em] text-fg">
            <Logo size={20} />
            MarketAtlas
          </button>
          <Link href={SIGN_IN} className={outlined}>
            Sign in
          </Link>
        </div>
      </nav>

      {conversation ? (
        <main className="flex min-h-0 flex-1 flex-col">
          {conversation}
          <div className="shrink-0 px-4 pb-3 sm:px-6">
            <div className="mx-auto max-w-[920px]">
              {composer}
              <p className="mt-2 text-center text-[12px] text-fg-4">
                This chat isn&apos;t saved.{" "}
                <button type="button" onClick={onReset} disabled={busy} className="underline underline-offset-2 hover:text-fg disabled:opacity-50">
                  Start a new one
                </button>
              </p>
            </div>
          </div>
        </main>
      ) : (
        <main className="min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto flex max-w-[1060px] flex-col items-center px-4 pt-10 pb-12 text-center sm:px-6">
            <p className="rise inline-flex items-center gap-2 rounded-full border border-line bg-surface-2 px-4 py-1.5 text-[12.5px] text-fg-2">
              <Zap size={13} strokeWidth={1.75} aria-hidden className="shrink-0" />
              Guest access active: try it now without an account
            </p>
            <h1 className="rise mt-5 text-[28px] leading-[1.15] font-medium tracking-[-0.025em] text-balance text-fg sm:text-[34px]">
              Search 15 days of global headlines.
              <br />
              Wire it to your AI agents.
            </h1>
            <p className="rise mt-4 max-w-[470px] text-[15px] leading-relaxed text-pretty text-fg-3">
              Real-time news intelligence and exportable citations. Try it below, and sign in to save chat history and connect via MCP.
            </p>

            <div className="rise mt-7 w-full max-w-[640px] text-left" style={{ ["--d" as string]: "60ms" }}>
              {composer}
              {error && (
                <p role="alert" className="mt-3 text-[13px] text-danger">
                  {error}
                </p>
              )}
            </div>
            <ul className="rise mt-4 flex flex-wrap justify-center gap-2.5" style={{ ["--d" as string]: "120ms" }}>
              {suggestions.map((s) => (
                <li key={s}>
                  <button type="button" onClick={() => onPick(s)} className="rounded-full border border-line px-3.5 py-1.5 text-[12.5px] text-fg-2 transition-colors hover:border-line-strong hover:bg-surface-2 hover:text-fg">
                    {s}
                  </button>
                </li>
              ))}
            </ul>
            <p className="mt-4 flex items-start gap-2.5 rounded-lg bg-surface-2 px-4 py-2.5 text-left text-[12.5px] leading-relaxed text-fg-2">
              <Lightbulb size={14} strokeWidth={1.75} aria-hidden className="mt-0.5 shrink-0 text-amber" />
              You&apos;re using a guest session. Sign in to connect over MCP and save your chat history.
            </p>

            <div className="mt-8 grid w-full max-w-[925px] gap-3 text-left md:grid-cols-3">
              <Feature icon={MessageCircle} title="Instant live search">
                Query 15 days of worldwide headlines and export the results right away. No registration needed to try it.
              </Feature>
              <Feature icon={Plug} title="MCP agent integration" href={SIGN_IN_TO_CONNECT}>
                Connect MarketAtlas to your AI agents over the Model Context Protocol, so their work starts from current news.
              </Feature>
              <Feature icon={History} title="Saved chat history" href={SIGN_IN}>
                Pick a research thread back up on any device. Chats are kept for 10 days after their last message.
              </Feature>
            </div>

            <div className={`${card} mt-6 flex w-full max-w-[925px] flex-wrap items-center justify-between gap-4 px-4 py-4 text-left`}>
              <p className="text-[13.5px] text-fg">Ready to connect your agent? Sign in to save chats and unlock MCP access.</p>
              <div className="flex gap-2.5">
                <Link href={SIGN_IN_TO_CONNECT} className={outlined}>
                  Sign in
                </Link>
                <Link href={SIGN_IN_TO_CONNECT} className={solid}>
                  Create free account
                </Link>
              </div>
            </div>
          </div>
        </main>
      )}
    </div>
  );
}

/** One of the three cards under the chat. With `href` it needs an account, and says so. */
function Feature({ icon: Icon, title, href, children }: { icon: LucideIcon; title: string; href?: string; children: ReactNode }) {
  return (
    <section className={`${card} flex flex-col items-start p-4`}>
      <h2 className="flex items-center gap-2 text-[14px] font-medium text-fg">
        <Icon size={15} strokeWidth={1.6} aria-hidden className="shrink-0 text-fg-3" />
        {title}
      </h2>
      <p className="mt-2 text-[12.5px] leading-relaxed text-fg-3">{children}</p>
      {href && (
        <Link href={href} className="mt-auto pt-3">
          <span className="rounded-full border border-line px-2.5 py-1 text-[11.5px] text-fg-3 transition-colors hover:border-line-strong hover:text-fg">Sign in required</span>
        </Link>
      )}
    </section>
  );
}
