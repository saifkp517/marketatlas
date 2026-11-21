"use client";

import { AppShell } from "@/components/app-shell";
import { authClient } from "@/lib/auth-client";

// Placeholder overview until projects and alerts exist.
export default function Home() {
  return <AppShell>{(user) => <Overview name={user.name} />}</AppShell>;
}

function Overview({ name }: { name: string }) {
  const { data: org } = authClient.useActiveOrganization();
  return (
    <section className="pt-10">
      <h1 className="text-[32px] leading-[1.15] tracking-[-0.025em]">
        Welcome, {name}.
        <br />
        <span className="text-fg-3">{org?.name ?? "Your workspace"} is ready.</span>
      </h1>
      <p className="mt-6 text-[15px] text-fg-2">Projects and alerts are next.</p>
    </section>
  );
}
