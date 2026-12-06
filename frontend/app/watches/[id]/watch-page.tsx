"use client";

import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { AppShell, PageHeader } from "@/components/app-shell";
import { api, authClient } from "@/lib/auth-client";
import { card, danger, mono, outlined, pill } from "@/lib/ui";
import { statusDot, watchesPath, when, type WatchAlert, type WatchDetail } from "@/lib/watches";

export function WatchPage() {
  return <AppShell>{() => <Watch />}</AppShell>;
}

function Watch() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { data: org } = authClient.useActiveOrganization();
  const orgId = org?.id;
  const [w, setW] = useState<WatchDetail | null>(null);
  const [alerts, setAlerts] = useState<WatchAlert[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const base = orgId ? `${watchesPath(orgId)}/${id}` : "";
  const load = useCallback(async () => {
    if (!base) return;
    const [d, a] = await Promise.all([api<WatchDetail>(base), api<WatchAlert[]>(`${base}/alerts`)]);
    if (d.error) setError(d.error.message);
    setW(d.data);
    setAlerts(a.data ?? []);
  }, [base]);
  useEffect(() => {
    queueMicrotask(load);
  }, [load]);

  async function act(path: "pause" | "resume") {
    setBusy(true);
    const r = await api(`${base}/${path}`, { method: "POST" });
    setBusy(false);
    if (r.error) return setError(r.error.message);
    load();
  }

  async function remove() {
    if (!w || !confirm(`Delete “${w.name}” and its alerts? This can't be undone.`)) return;
    const r = await api(base, { method: "DELETE" });
    if (r.error) return setError(r.error.message);
    router.push("/watches");
  }

  if (!w)
    return error ? <p className="text-[13px] text-danger">{error}</p> : <p className="text-[13px] text-fg-4">Loading…</p>;

  const active = w.status === "active";
  return (
    <>
      <Link href="/watches" className="mb-4 inline-block text-[13px] text-fg-4 hover:text-fg-2">
        ← Watches
      </Link>
      <PageHeader
        title={w.name}
        description={w.condition}
        action={
          <div className="flex items-center gap-2">
            <span className={`${pill} mr-1 h-6 text-[12px]`}>
              <span className={`h-1.5 w-1.5 rounded-full ${statusDot(w.status)}`} />
              {active ? "Active" : "Paused"}
            </span>
            <button type="button" className={outlined} disabled={busy} onClick={() => void act(active ? "pause" : "resume")}>
              {active ? "Pause" : "Resume"}
            </button>
            <button type="button" className={danger} onClick={() => void remove()}>
              Delete
            </button>
          </div>
        }
      />
      {error && <p className="mb-4 text-[13px] text-danger">{error}</p>}

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_320px]">
        <section>
          <p className={`${mono} mb-3`}>Alerts</p>
          {alerts && alerts.length === 0 && <p className="text-[13px] text-fg-3">No alerts yet. They show up here when the rule below is met.</p>}
          <ol className="grid gap-4">
            {alerts?.map((a) => (
              <li key={a.id} className={`${card} p-4`}>
                <p className="text-[12px] text-fg-4">{when(a.createdAt)}</p>
                <p className="mt-1 text-[15px] text-fg">{a.summary}</p>
                {a.llmReason && <p className="mt-2 text-[13px] text-fg-3">Why it matched: {a.llmReason}</p>}
                <ul className="mt-3 grid gap-2 border-t border-line/60 pt-3">
                  {a.evidence.map((e, i) => (
                    <li key={i} className="text-[13px]">
                      <a href={`https://bsky.app/profile/${e.handle}`} target="_blank" rel="noreferrer" className="text-fg-2 hover:underline">
                        @{e.handle}
                      </a>{" "}
                      <span className="text-fg-3">{e.text}</span>{" "}
                      {e.url && (
                        <a href={e.url} target="_blank" rel="noreferrer" className="text-fg-4 hover:text-fg-2">
                          Post ↗
                        </a>
                      )}
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ol>
        </section>

        <aside className="grid content-start gap-4">
          <div className={`${card} p-4`}>
            <p className={`${mono} mb-2`}>Alert rule</p>
            <p className="text-[13px] text-fg-2">
              {w.minAccounts}+ independent accounts within {w.windowMinutes} min, LLM-checked against the condition.
              {w.discord ? " Sent to Discord." : ""}
            </p>
          </div>
          {w.keywords.length > 0 && (
            <div className={`${card} p-4`}>
              <p className={`${mono} mb-2`}>Keywords</p>
              <div className="flex flex-wrap gap-1.5">
                {w.keywords.map((k) => (
                  <span key={k} className="rounded-md border border-line bg-surface-3 px-2 py-0.5 text-[12px] text-fg-3">
                    {k}
                  </span>
                ))}
              </div>
            </div>
          )}
          <div className={`${card} p-4`}>
            <p className={`${mono} mb-2`}>Accounts · {w.accounts.length}</p>
            <ul className="grid gap-1.5">
              {w.accounts.map((a) => (
                <li key={a.did} className="text-[13px]">
                  <a href={`https://bsky.app/profile/${a.handle}`} target="_blank" rel="noreferrer" className="text-fg-2 hover:underline">
                    @{a.handle}
                  </a>
                  {a.followers != null && <span className="text-fg-4"> · {a.followers.toLocaleString("en")} followers</span>}
                  {a.reason && <p className="text-[12px] text-fg-4">{a.reason}</p>}
                </li>
              ))}
            </ul>
          </div>
        </aside>
      </div>
    </>
  );
}
