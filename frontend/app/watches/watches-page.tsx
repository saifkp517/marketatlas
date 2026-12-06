"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { AppShell, PageHeader } from "@/components/app-shell";
import { api, authClient } from "@/lib/auth-client";
import { mono, outlined } from "@/lib/ui";
import { statusDot, watchesPath, when, type WatchRow } from "@/lib/watches";

export function WatchesPage() {
  return <AppShell>{() => <Watches />}</AppShell>;
}


// Watches follow hand-picked Bluesky accounts and alert when several independent ones report the
// same event. Your agent sets them up over MCP; this page only shows them.
function Watches() {
  const { data: org } = authClient.useActiveOrganization();
  const orgId = org?.id;
  const [list, setList] = useState<WatchRow[] | null>(null);
  useEffect(() => {
    if (!orgId) return;
    queueMicrotask(async () => {
      const { data } = await api<WatchRow[]>(watchesPath(orgId));
      setList(data ?? []);
    });
  }, [orgId]);

  return (
    <>
      <PageHeader title="Watches" description="Early alerts from Bluesky: an alert fires when several independent accounts report the same event." />
      {list === null ? (
        <p className="text-[13px] text-fg-4">Loading…</p>
      ) : list.length === 0 ? (
        <div className="max-w-[560px] border border-line p-5">
          <h2 className="text-[15px] text-fg">No watches yet</h2>
          <p className="mt-1 text-[13px] text-fg-3">
            Your agent sets them up. Connect it, then say something like{" "}
            <span className="text-fg-2">“Watch Bluesky for a confirmed closure of the Strait of Hormuz and alert me.”</span>
          </p>
          <Link href="/settings/agent" className={`${outlined} mt-4`}>
            Connect your agent
          </Link>
        </div>
      ) : (
        <div className="border border-line">
          <table className="w-full text-[13px]">
            <thead>
              <tr className="border-b border-line text-left">
                <th className={`${mono} px-3 py-2 font-normal`}>Watch</th>
                <th className={`${mono} px-3 py-2 font-normal`}>Status</th>
                <th className={`${mono} hidden px-3 py-2 font-normal sm:table-cell`}>Accounts</th>
                <th className={`${mono} px-3 py-2 font-normal`}>Last alert</th>
              </tr>
            </thead>
            <tbody>
              {list.map((w) => (
                <tr key={w.id} className="border-b border-line/60 transition-colors last:border-0 hover:bg-surface-2">
                  <td className="px-3 py-2.5">
                    <Link href={`/watches/${w.id}`} className="text-fg hover:underline">
                      {w.name}
                    </Link>
                    <p className="mt-0.5 line-clamp-1 text-fg-4">{w.condition}</p>
                  </td>
                  <td className="px-3 py-2.5 text-fg-3">
                    <span className="inline-flex items-center gap-2">
                      <span className={`h-1.5 w-1.5 rounded-full ${statusDot(w.status)}`} />
                      {w.status === "active" ? "Active" : "Paused"}
                    </span>
                  </td>
                  <td className="hidden px-3 py-2.5 text-fg-3 tabular-nums sm:table-cell">{w.accounts}</td>
                  <td className="px-3 py-2.5 text-fg-3">{when(w.lastAlertAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
