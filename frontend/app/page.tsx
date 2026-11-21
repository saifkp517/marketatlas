"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Logo } from "@/components/logo";
import { Splash } from "@/components/splash";
import { authClient, needsSetup } from "@/lib/auth-client";

// Placeholder home until the app shell (docs/UI_UX.md §6) is built.
// Routes signed-out users to sign-in and first-time users to setup.
export default function Home() {
  const router = useRouter();
  const { data: session, isPending } = authClient.useSession();
  const { data: org } = authClient.useActiveOrganization();
  // Next keeps this page alive, so the cached session can predate setup finishing.
  // When it says "no role", ask the server before trusting it.
  const [fresh, setFresh] = useState<{ id: string; name: string } | null>(null);
  const cachedDone = !!session && !needsSetup(session.user);

  useEffect(() => {
    if (isPending) return;
    if (!session) return void router.replace("/auth/sign-in");
    if (cachedDone) return;
    let live = true;
    void authClient.getSession().then(({ data }) => {
      if (!live) return;
      if (data && !needsSetup(data.user)) setFresh({ id: data.user.id, name: data.user.name });
      else if (data) router.replace("/setup");
    });
    return () => {
      live = false;
    };
  }, [isPending, session, cachedDone, router]);

  const user = cachedDone ? session.user : fresh && fresh.id === session?.user.id ? fresh : null;
  if (isPending || !session || !user) return <Splash />;

  async function signOut() {
    await authClient.signOut();
    router.replace("/auth/sign-in");
  }

  // Dev only: wipes this account and its workspace so sign-up can be retested.
  async function deleteAccount() {
    if (!confirm(`Delete ${session?.user.email} and its workspace? This can't be undone.`)) return;
    const { error } = await authClient.deleteUser();
    if (error) return alert(error.message ?? "Couldn't delete. Sign out, sign in again and retry.");
    router.replace("/auth/sign-in");
  }

  return (
    <div className="mx-auto max-w-[1320px] px-6 pt-6 sm:px-8">
      <header className="flex items-center justify-between">
        <span className="inline-flex items-center gap-2 text-[18px] tracking-[-0.02em]">
          <Logo size={22} />
          MarketAtlas
        </span>
        <div className="flex items-center gap-5 text-[13px] text-fg-4">
          {process.env.NODE_ENV !== "production" && (
            <button onClick={deleteAccount} className="transition-colors hover:text-danger">
              Delete account
            </button>
          )}
          <button onClick={signOut} className="transition-colors hover:text-fg-2">
            Sign out
          </button>
        </div>
      </header>
      <main className="pt-[88px]">
        <h1 className="text-[32px] leading-[1.15] tracking-[-0.025em]">
          Welcome, {user.name}.
          <br />
          <span className="text-fg-3">{org?.name ?? "Your workspace"} is ready.</span>
        </h1>
        <p className="mt-6 text-[15px] text-fg-2">Projects and alerts are next.</p>
      </main>
    </div>
  );
}
