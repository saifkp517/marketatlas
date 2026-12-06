"use client";

import Link from "next/link";
import { Bell, FolderPlus, KeyRound, MessageSquareText, Plug, Search, type LucideIcon } from "lucide-react";
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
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

const CLIENTS = ["Claude Code", "Claude Desktop", "Codex"] as const;
type Client = (typeof CLIENTS)[number];

// What the agent can do once connected: the MCP tools, grouped the way a user thinks of them.
const CAN: { icon: LucideIcon; title: string; body: string }[] = [
  { icon: FolderPlus, title: "Create projects", body: "Turns what you want to follow into topics with real example headlines, then backfills." },
  { icon: Search, title: "Find the right voices", body: "Searches Bluesky for credible accounts and previews what they've posted lately." },
  { icon: Bell, title: "Set up watches", body: "An alert fires when several independent accounts confirm the event, checked by an LLM." },
];

const PROMPTS = [
  "Tell me the moment credible people confirm the RSA-break rumor was market manipulation.",
  "Start a project on shipping disruption around the Strait of Hormuz.",
  "What did my watches catch this week?",
];

// Your own Claude or Codex sets up projects and watches through our MCP endpoint. This page
// hands out the address and a token, in three steps, and shows what the agent can then do.
function Agent() {
  const { data: org } = authClient.useActiveOrganization();
  const orgId = org?.id;
  const [tokens, setTokens] = useState<Token[] | null>(null);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fresh, setFresh] = useState<string | null>(null);
  const [client, setClient] = useState<Client>("Claude Code");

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
  const snippet: Record<Client, { label: string; hint?: string; code: string }> = {
    "Claude Code": {
      label: "Claude Code command",
      hint: "Run in a terminal:",
      code: `claude mcp add --transport http marketatlas ${url} --header "Authorization: Bearer ${token}"`,
    },
    "Claude Desktop": {
      label: "JSON config",
      hint: "Add to your MCP servers config:",
      code: JSON.stringify({ mcpServers: { marketatlas: { type: "http", url, headers: { Authorization: `Bearer ${token}` } } } }, null, 2),
    },
    Codex: {
      label: "Codex config",
      hint: "In ~/.codex/config.toml:",
      code: `[mcp_servers.marketatlas]\nurl = "${url}"\nhttp_headers = { "Authorization" = "Bearer ${token}" }`,
    },
  };
  const active = tokens?.filter((t) => !t.revokedAt) ?? [];
  const lastUsed = active.map((t) => t.lastUsedAt).filter(Boolean).sort().at(-1) ?? null;
  const s = snippet[client];

  return (
    <>
      <PageHeader
        title="Connect your agent"
        description="Your own Claude or Codex sets up projects and watches for this workspace. You talk, it configures."
        action={<Status connected={!!lastUsed} lastUsed={lastUsed} tokens={active.length} />}
      />

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_320px] [&>*]:min-w-0">
        <div className="grid gap-4 [&>*]:min-w-0">
          <Step n={1} icon={KeyRound} title="Create a token" done={active.length > 0}>
            <form onSubmit={create} className="flex gap-2">
              <input
                className={`${input} min-w-0 flex-1`}
                placeholder="Name it, e.g. Claude Code on my laptop"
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
                <p className="text-[13px] text-fg-2">Copy it now; it won&apos;t be shown again. Step 2 already includes it.</p>
                <div className="mt-2 flex items-center gap-2 rounded-md bg-sunk px-3 py-2">
                  <code className="min-w-0 flex-1 truncate font-mono text-[12.5px] text-fg">{fresh}</code>
                  <CopyButton text={fresh} label="Copy token" />
                </div>
              </div>
            )}
            {active.length > 0 && (
              <ul className="mt-4 divide-y divide-line/60 rounded-lg border border-line bg-sunk/40">
                {active.map((t) => (
                  <li key={t.id} className="flex items-center gap-3 px-3 py-2.5 text-[13px]">
                    <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${t.lastUsedAt ? "bg-success" : "bg-fg-4"}`} aria-hidden />
                    <span className="min-w-0 flex-1 truncate text-fg">{t.name}</span>
                    <span className="hidden font-mono text-fg-4 sm:inline">{t.prefix}…</span>
                    <span className="hidden text-fg-4 md:inline">used {when(t.lastUsedAt)}</span>
                    <button type="button" onClick={() => void revoke(t)} className="text-fg-4 transition-colors hover:text-danger">
                      Revoke
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </Step>

          <Step n={2} icon={Plug} title="Add it to your agent">
            <div role="tablist" aria-label="Agent" className="mb-3 inline-flex gap-1 rounded-lg border border-line bg-sunk p-1">
              {CLIENTS.map((c) => (
                <button
                  key={c}
                  type="button"
                  role="tab"
                  aria-selected={client === c}
                  onClick={() => setClient(c)}
                  className={`rounded-md px-3 py-1.5 text-[13px] transition-colors ${client === c ? "bg-surface-3 text-fg" : "text-fg-3 hover:text-fg"}`}
                >
                  {c}
                </button>
              ))}
            </div>
            {s.hint && <p className="mb-2 text-[13px] text-fg-3">{s.hint}</p>}
            <CodeBlock label={s.label} code={s.code} />
            <div className="mt-3 flex items-center gap-2 text-[12.5px] text-fg-4">
              <span className="shrink-0">Endpoint</span>
              <code className="min-w-0 flex-1 truncate font-mono text-fg-3">{url}</code>
              <CopyButton text={url} label="Copy endpoint" />
            </div>
          </Step>

          <Step n={3} icon={MessageSquareText} title="Just ask">
            <p className="mb-3 text-[13px] text-fg-3">Say what you want in plain words. Your agent picks the topics, accounts and thresholds; you never fill in a form.</p>
            <ul className="grid gap-2">
              {PROMPTS.map((p) => (
                <li key={p} className="flex items-start gap-2 rounded-lg border border-line bg-sunk/40 px-3 py-2.5">
                  <span className="min-w-0 flex-1 text-[13px] text-fg-2">“{p}”</span>
                  <CopyButton text={p} label="Copy prompt" />
                </li>
              ))}
            </ul>
          </Step>
        </div>

        <aside className={`${card} h-fit p-5`}>
          <p className={`${mono} mb-4`}>What your agent can do</p>
          <ul className="grid gap-4">
            {CAN.map(({ icon: Icon, title, body }) => (
              <li key={title} className="flex gap-3">
                <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg border border-line bg-surface-3 text-fg-2">
                  <Icon size={15} strokeWidth={1.6} aria-hidden />
                </span>
                <span className="min-w-0">
                  <span className="block text-[13.5px] text-fg">{title}</span>
                  <span className="mt-0.5 block text-[12.5px] leading-[1.5] text-fg-3">{body}</span>
                </span>
              </li>
            ))}
          </ul>
          <div className="mt-5 flex gap-2 border-t border-line/60 pt-4">
            <Link href="/watches" className={outlined}>
              Watches
            </Link>
            <Link href="/" className={outlined}>
              Projects
            </Link>
          </div>
        </aside>
      </div>
    </>
  );
}

function Status({ connected, lastUsed, tokens }: { connected: boolean; lastUsed: string | null; tokens: number }) {
  const label = connected ? `Connected · last call ${when(lastUsed)}` : tokens ? "Token ready · not used yet" : "Not connected";
  return (
    <span className="inline-flex items-center gap-2 rounded-full border border-line bg-surface-2 px-3 py-1.5 text-[12.5px] text-fg-2">
      <span className={`h-1.5 w-1.5 rounded-full ${connected ? "bg-success" : tokens ? "bg-amber" : "bg-fg-4"}`} aria-hidden />
      {label}
    </span>
  );
}

function Step({ n, icon: Icon, title, done, children }: { n: number; icon: LucideIcon; title: string; done?: boolean; children: ReactNode }) {
  return (
    <section className={`${card} p-5`}>
      <div className="mb-4 flex items-center gap-3">
        <span
          className={`grid h-7 w-7 shrink-0 place-items-center rounded-full border font-mono text-[12px] ${
            done ? "border-success/50 bg-success/10 text-success" : "border-line bg-surface-3 text-fg-2"
          }`}
        >
          {n}
        </span>
        <h2 className="flex items-center gap-2 text-[15px] text-fg">
          <Icon size={15} strokeWidth={1.6} aria-hidden className="text-fg-3" />
          {title}
        </h2>
      </div>
      {children}
    </section>
  );
}
