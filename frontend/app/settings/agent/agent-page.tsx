"use client";

import Link from "next/link";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { AppShell, PageHeader } from "@/components/app-shell";
import { CodeBlock, CopyButton } from "@/components/copy-button";
import { api, apiUrl, authClient } from "@/lib/auth-client";
import { dayLabel } from "@/lib/intel";
import { card, input, mono, outlined, solid } from "@/lib/ui";

type Token = { id: string; name: string; prefix: string; createdAt: string; lastUsedAt: string | null; revokedAt: string | null };

export function AgentPage() {
  return <AppShell>{() => <Agent />}</AppShell>;
}

const when = (iso: string | null) => (iso ? `${dayLabel(iso, false)}, ${iso.slice(11, 16)} UTC` : "Never");

// Your own Claude or Codex sets up projects and watches through our MCP endpoint. This page
// only hands out the address and a token.
function Agent() {
  const { data: org } = authClient.useActiveOrganization();
  const orgId = org?.id;
  const [tokens, setTokens] = useState<Token[] | null>(null);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fresh, setFresh] = useState<string | null>(null);

  const base = orgId ? `/api/workspaces/${orgId}/mcp` : "";
  const load = useCallback(async () => {
    if (!base) return;
    const { data } = await api<Token[]>(`${base}/tokens`);
    if (data) setTokens(data);
  }, [base]);
  useEffect(() => {
    queueMicrotask(load);
  }, [load]);

  async function create(e: FormEvent) {
    e.preventDefault();
    if (!name.trim()) return setError("Give it a name, e.g. “Claude Code on my laptop”.");
    setBusy(true);
    setError(null);
    const { data, error } = await api<Token & { token: string }>(`${base}/tokens`, { method: "POST", body: { name: name.trim() } });
    setBusy(false);
    if (error || !data) return setError(error?.message ?? "That didn't work.");
    setFresh(data.token);
    setName("");
    load();
  }

  async function revoke(t: Token) {
    if (!confirm(`Revoke “${t.name}”? Agents using it lose access right away.`)) return;
    await api(`${base}/tokens/${t.id}`, { method: "DELETE" });
    load();
  }

  const url = `${apiUrl}${base}`;
  const token = fresh ?? "<your-token>";
  const json = JSON.stringify(
    { mcpServers: { marketatlas: { type: "http", url, headers: { Authorization: `Bearer ${token}` } } } },
    null,
    2,
  );
  const codex = `[mcp_servers.marketatlas]\nurl = "${url}"\nhttp_headers = { "Authorization" = "Bearer ${token}" }`;
  const active = tokens?.filter((t) => !t.revokedAt) ?? [];

  return (
    <>
      <PageHeader
        title="Connect your agent"
        description="Your own Claude or Codex sets up projects and watches for this workspace through one MCP endpoint."
      />
      <div className="grid w-full max-w-[720px] gap-4 [&>*]:min-w-0">
        <section className={`${card} p-5`}>
          <p className={`${mono} mb-2.5`}>Endpoint</p>
          <div className="flex items-center gap-2 rounded-lg border border-line bg-sunk px-3 py-2">
            <code className="min-w-0 flex-1 truncate font-mono text-[12.5px] text-fg-2">{url}</code>
            <CopyButton text={url} label="Copy endpoint" />
          </div>
        </section>

        <section className={`${card} p-5`}>
          <p className={`${mono} mb-2.5`}>Tokens</p>
          <form onSubmit={create} className="flex gap-2">
            <input
              className={`${input} min-w-0 flex-1`}
              placeholder="Token name, e.g. Claude Code on my laptop"
              value={name}
              onChange={(e) => setName(e.target.value)}
              aria-label="Token name"
              aria-invalid={!!error}
            />
            <button type="submit" className={`${solid} shrink-0`} disabled={busy || !orgId}>
              {busy ? "Creating…" : "Create token"}
            </button>
          </form>
          {error && <p className="mt-2 text-[13px] text-danger">{error}</p>}
          {fresh && (
            <div className="mt-3 rounded-lg border border-amber/40 bg-amber-dim/30 p-3">
              <p className="text-[13px] text-fg-2">Copy this token now. It won&apos;t be shown again; the snippets below already include it.</p>
              <div className="mt-2 flex items-center gap-2 rounded-md bg-sunk px-3 py-2">
                <code className="min-w-0 flex-1 truncate font-mono text-[12.5px] text-fg">{fresh}</code>
                <CopyButton text={fresh} label="Copy token" />
              </div>
            </div>
          )}
          <div className="tbl-wrap mt-4 bg-sunk/40">
            {tokens === null ? (
              <p className="p-4 text-[13px] text-fg-4">Loading…</p>
            ) : active.length === 0 ? (
              <p className="p-4 text-[13px] text-fg-3">No tokens yet. Create one, then paste a snippet below into your agent.</p>
            ) : (
              <table className="tbl w-full text-[13px]">
                <thead>
                  <tr className="text-left">
                    <th className={`${mono} px-3 py-2 font-normal`}>Name</th>
                    <th className={`${mono} px-3 py-2 font-normal`}>Token</th>
                    <th className={`${mono} hidden px-3 py-2 font-normal sm:table-cell`}>Created</th>
                    <th className={`${mono} hidden px-3 py-2 font-normal sm:table-cell`}>Last used</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {active.map((t) => (
                    <tr key={t.id}>
                      <td className="px-3 py-2 text-fg">{t.name}</td>
                      <td className="px-3 py-2 font-mono text-fg-3">{t.prefix}…</td>
                      <td className="hidden px-3 py-2 text-fg-3 sm:table-cell">{when(t.createdAt)}</td>
                      <td className="hidden px-3 py-2 text-fg-3 sm:table-cell">{when(t.lastUsedAt)}</td>
                      <td className="px-3 py-2 text-right">
                        <button type="button" onClick={() => void revoke(t)} className="text-[13px] text-fg-4 transition-colors hover:text-danger">
                          Revoke
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </section>

        <section className={`${card} grid gap-5 p-5 [&>*]:min-w-0`}>
          <p className={mono}>Add it to your agent</p>
          <div>
            <h2 className="mb-2 text-[15px] text-fg">Claude Code</h2>
            <CodeBlock label="Claude Code command" code={`claude mcp add --transport http marketatlas ${url} --header "Authorization: Bearer ${token}"`} />
          </div>
          <div>
            <h2 className="mb-2 text-[15px] text-fg">Claude Desktop and other MCP clients</h2>
            <CodeBlock label="JSON config" code={json} />
          </div>
          <div>
            <h2 className="mb-2 text-[15px] text-fg">Codex</h2>
            <p className="mb-2 text-[13px] text-fg-3">In ~/.codex/config.toml:</p>
            <CodeBlock label="Codex config" code={codex} />
          </div>
          <p className="text-[13px] text-fg-3">
            Then tell your agent what to follow, e.g. <span className="text-fg-2">“Watch Bluesky for a confirmed closure of the Strait of Hormuz and alert me.”</span>
          </p>
          <Link href="/watches" className={`${outlined} w-fit`}>
            See watches
          </Link>
        </section>
      </div>
    </>
  );
}
