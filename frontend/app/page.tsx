"use client";

import { RedirectToSignIn, SignedIn, UserButton } from "@daveyplate/better-auth-ui";
import { authClient } from "@/lib/auth-client";

// Placeholder home until the app shell (docs/UI_UX.md §6) is built.
export default function Home() {
  const { data } = authClient.useSession();

  return (
    <>
      <RedirectToSignIn />
      <SignedIn>
        <div className="mx-auto max-w-[1320px] px-4 pt-[22px] sm:px-8">
          <header className="flex items-center justify-between">
            <span className="text-[26px] tracking-[-0.02em]">MarketAtlas</span>
            <UserButton size="icon" />
          </header>
          <main className="pt-[88px]">
            <h1 className="text-[clamp(40px,4.6vw,64px)] leading-[1.08] tracking-[-0.035em]">
              You're in,
              <br />
              <span className="text-fg-3">{data?.user.email}.</span>
            </h1>
            <p className="mt-6 text-amber" role="status">
              Signed in. The workspace is next.
            </p>
          </main>
        </div>
      </SignedIn>
    </>
  );
}
