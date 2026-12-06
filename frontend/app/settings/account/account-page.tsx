"use client";

import { useRouter } from "next/navigation";
import { AppShell, PageHeader } from "@/components/app-shell";
import { authClient } from "@/lib/auth-client";
import { danger } from "@/lib/ui";

export function AccountPage() {
  return <AppShell>{(user) => <Account user={user} />}</AppShell>;
}

function Account({ user }: { user: { name: string; email: string } }) {
  const router = useRouter();

  // Dev only: wipes this account and the workspaces it owns so sign-up can be retested.
  async function deleteAccount() {
    if (!confirm(`Delete ${user.email} and the workspaces it owns? This can't be undone.`)) return;
    const { error } = await authClient.deleteUser();
    if (error) return alert(error.message ?? "Couldn't delete. Sign out, sign in again and retry.");
    router.replace("/auth/sign-in");
  }

  return (
    <>
      <PageHeader title="Account" description="Your name and sign-in email." />
      <dl className="grid max-w-[480px] gap-4 rounded-xl border border-line bg-surface-2 p-4 text-[14px] sm:p-5">
        <div className="flex justify-between gap-4">
          <dt className="text-fg-3">Name</dt>
          <dd className="truncate text-fg">{user.name || "—"}</dd>
        </div>
        <div className="flex justify-between gap-4">
          <dt className="text-fg-3">Email</dt>
          <dd className="truncate text-fg">{user.email}</dd>
        </div>
      </dl>
      {process.env.NODE_ENV !== "production" && (
        <section className="mt-6 max-w-[480px] rounded-xl border border-line bg-surface-2 p-4 sm:p-5">
          <h2 className="text-[15px] text-fg">Delete account (dev)</h2>
          <p className="mt-1 text-[13px] text-fg-3">Removes this account and the workspaces it owns. Only shown outside production.</p>
          <button type="button" onClick={() => void deleteAccount()} className={`${danger} mt-4`}>
            Delete account
          </button>
        </section>
      )}
    </>
  );
}
