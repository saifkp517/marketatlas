"use client";

import Link from "next/link";
import { ArrowRight, Check, Code2, Monitor, Sparkles, Terminal, type LucideIcon } from "lucide-react";
import { useCallback, useEffect, useState, type CSSProperties, type FormEvent, type ReactNode } from "react";
import { AppShell } from "@/components/app-shell";
import { CodeBlock, CopyButton } from "@/components/copy-button";
import { api, apiUrl, authClient } from "@/lib/auth-client";
import { dayLabel } from "@/lib/intel";
import { input, solid } from "@/lib/ui";

type Token = { id: string; name: string; prefix: string; createdAt: string; lastUsedAt: string | null; revokedAt: string | null };

export function AgentPage() {
  return <AppShell>{() => <Agent />}</AppShell>;
}

const when = (iso: string | null) => (iso ? `${dayLabel(iso, false)}, ${iso.slice(11, 16)} UTC` : "never");

const CLIENTS: { id: string; label: string; icon: LucideIcon }[] = [
  { id: "code", label: "Claude Code", icon: Terminal },
  { id: "desktop", label: "Claude Desktop", icon: Monitor },
  { id: "codex", label: "Codex", icon: Code2 },
];

const PROMPTS = [
  "Tell me the moment credible people confirm the RSA-break rumor was market manipulation.",
  "Start a project on shipping disruption around the Strait of Hormuz.",
  "What did my watches catch this week?",
];

// Your own Claude or Codex sets up projects and watches through our MCP endpoint. The page
// opens on a replay of what that looks like, then walks through connecting in three moves.
function Agent() {
  const { data: org } = authClient.useActiveOrganization();
  const orgId = org?.id;
  const [tokens, setTokens] = useState<Token[] | null>(null);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fresh, setFresh] = useState<string | null>(null);
  const [client, setClient] = useState("code");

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
  const snippet: Record<string, { hint: string; label: string; code: string }> = {
    code: {
      hint: "Run once in a terminal",
      label: "Claude Code command",
      code: `claude mcp add --transport http marketatlas ${url} --header "Authorization: Bearer ${token}"`,
    },
    desktop: {
      hint: "Add to your MCP servers config",
      label: "JSON config",
      code: JSON.stringify({ mcpServers: { marketatlas: { type: "http", url, headers: { Authorization: `Bearer ${token}` } } } }, null, 2),
    },
    codex: {
      hint: "Add to ~/.codex/config.toml",
      label: "Codex config",
      code: `[mcp_servers.marketatlas]\nurl = "${url}"\nhttp_headers = { "Authorization" = "Bearer ${token}" }`,
    },
  };
  const active = tokens?.filter((t) => !t.revokedAt) ?? [];
  const lastUsed = active.map((t) => t.lastUsedAt).filter(Boolean).sort().at(-1) ?? null;
  const hasToken = active.length > 0;
  const step = lastUsed ? 4 : hasToken ? 2 : 1;
  const s = snippet[client];

  return (
    <div className="grid gap-10">
      <Hero connected={!!lastUsed} lastUsed={lastUsed} hasToken={hasToken} />

      <div className="grid gap-10 lg:grid-cols-[minmax(0,1fr)_300px]">
        <ol className="relative grid gap-0 [&>*]:min-w-0">
          <Step n={1} state={hasToken ? "done" : "now"} title="Make a key for your agent" sub="One per device, so you can revoke a single one.">
            <form onSubmit={create} className="flex gap-2">
              <input
                className={`${input} min-w-0 flex-1`}
                placeholder="e.g. Claude Code on my laptop"
                value={name}
                onChange={(e) => setName(e.target.value)}
                aria-label="Token name"
                aria-invalid={!!error}
              />
              <button type="submit" className={`${solid} shrink-0`} disabled={busy || !orgId}>
                {busy ? "Creating…" : "Create key"}
              </button>
            </form>
            {error && <p className="mt-2 text-[13px] text-danger">{error}</p>}
            {fresh && (
              <div className="rise mt-3 rounded-xl border border-amber/45 bg-amber-dim/40 p-3.5">
                <p className="text-[13px] text-amber">Copy it now. It won&apos;t be shown again, and step 2 already has it filled in.</p>
                <div className="mt-2 flex items-center gap-2 rounded-lg bg-bg/60 px-3 py-2">
                  <code className="min-w-0 flex-1 truncate font-mono text-[12.5px] text-fg">{fresh}</code>
                  <CopyButton text={fresh} label="Copy token" />
                </div>
              </div>
            )}
            {hasToken && (
              <ul className="mt-3 flex flex-wrap gap-2">
                {active.map((t) => (
                  <li key={t.id} className="group inline-flex items-center gap-2 rounded-full border border-line bg-surface-2 py-1 pr-1.5 pl-3 text-[12.5px]">
                    <span className={`h-1.5 w-1.5 rounded-full ${t.lastUsedAt ? "bg-success" : "bg-amber"}`} aria-hidden />
                    <span className="text-fg-2">{t.name}</span>
                    <span className="text-fg-4">· {t.lastUsedAt ? `used ${when(t.lastUsedAt)}` : "not used yet"}</span>
                    <button
                      type="button"
                      onClick={() => void revoke(t)}
                      className="rounded-full px-2 py-0.5 text-fg-4 transition-colors hover:bg-danger/15 hover:text-danger"
                    >
                      Revoke
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </Step>

          <Step n={2} state={step > 2 ? "done" : step === 2 ? "now" : "next"} title="Plug it into your agent" sub={s.hint}>
            <div role="tablist" aria-label="Agent" className="mb-3 flex flex-wrap gap-2">
              {CLIENTS.map(({ id, label, icon: Icon }) => {
                const on = client === id;
                return (
                  <button
                    key={id}
                    type="button"
                    role="tab"
                    aria-selected={on}
                    onClick={() => setClient(id)}
                    className={`inline-flex items-center gap-2 rounded-full border px-3.5 py-1.5 text-[13px] transition-colors ${
                      on ? "border-amber/50 bg-amber-dim/50 text-fg" : "border-line bg-surface-2 text-fg-3 hover:border-line-strong hover:text-fg"
                    }`}
                  >
                    <Icon size={14} strokeWidth={1.75} className={on ? "text-amber" : ""} aria-hidden />
                    {label}
                  </button>
                );
              })}
            </div>
            <CodeBlock label={s.label} code={s.code} />
            <p className="mt-2.5 flex items-center gap-2 text-[12px] text-fg-4">
              <span className="shrink-0">Endpoint</span>
              <code className="min-w-0 truncate font-mono text-fg-3">{url}</code>
              <CopyButton text={url} label="Copy endpoint" />
            </p>
          </Step>

          <Step n={3} state={step > 3 ? "done" : "next"} title="Ask for what you want" sub="Plain words. Your agent picks topics, accounts and thresholds." last>
            <ul className="grid gap-2">
              {PROMPTS.map((p) => (
                <li key={p}>
                  <PromptChip text={p} />
                </li>
              ))}
            </ul>
          </Step>
        </ol>

        <aside className="grid h-fit gap-3 text-[13px] lg:sticky lg:top-2">
          <p className="text-[15px] text-fg">Once it&apos;s connected</p>
          <Can title="Projects build themselves" body="It writes the topics and finds real example headlines. Backfill starts right away." />
          <Can title="It finds the right voices" body="Searches Bluesky for credible accounts and checks what they posted lately." />
          <Can title="Watches that don't cry wolf" body="An alert needs several independent accounts, then an LLM check. Then Discord." />
          <div className="mt-2 flex gap-4">
            <Link href="/watches" className="inline-flex items-center gap-1.5 text-fg-2 transition-colors hover:text-amber">
              Watches <ArrowRight size={13} aria-hidden />
            </Link>
            <Link href="/" className="inline-flex items-center gap-1.5 text-fg-2 transition-colors hover:text-amber">
              Projects <ArrowRight size={13} aria-hidden />
            </Link>
          </div>
        </aside>
      </div>
    </div>
  );
}

// The opening: what talking to your agent looks like, replayed from a real setup.
function Hero({ connected, lastUsed, hasToken }: { connected: boolean; lastUsed: string | null; hasToken: boolean }) {
  const lines: { kind: "you" | "tool" | "done"; text: string; meta?: string }[] = [
    { kind: "you", text: "I hold some BTC. Tell me the moment credible people confirm the RSA-break rumor was market manipulation." },
    { kind: "tool", text: "search_accounts", meta: "cryptographers · 15 found" },
    { kind: "tool", text: "preview_watch", meta: "72h dry run · 41 posts checked" },
    { kind: "tool", text: "create_watch", meta: "8 accounts · 2 must agree" },
    { kind: "done", text: "Watching Matthew Green, Molly White, Nigel Smart and 5 more. You'll get a Discord ping when they confirm it." },
  ];
  return (
    <section className="relative overflow-hidden rounded-2xl border border-line bg-surface-2">
      <div
        aria-hidden
        className="pointer-events-none absolute -top-32 -left-24 h-80 w-[36rem] rounded-full opacity-60 blur-3xl"
        style={{ background: "radial-gradient(closest-side, rgb(224 160 48 / 0.22), transparent)" }}
      />
      <div className="relative grid gap-8 p-6 sm:p-8 lg:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)] lg:items-center">
        <div>
          <StatusPill connected={connected} lastUsed={lastUsed} hasToken={hasToken} />
          <h1 className="mt-5 text-[32px] leading-[1.1] tracking-[-0.03em] text-balance text-fg sm:text-[38px]">
            Talk to your agent.
            <br />
            <span className="text-amber">It sets up MarketAtlas.</span>
          </h1>
          <p className="mt-4 max-w-[46ch] text-[14.5px] leading-[1.6] text-fg-2">
            Connect Claude or Codex once. From then on you describe what you care about, and it builds the project or watch for you. No
            forms, no thresholds.
          </p>
        </div>

        <div className="rounded-xl border border-line bg-bg/70 p-4 shadow-[0_18px_40px_-20px_rgb(0_0_0/0.8)] sm:p-5">
          <ul className="grid gap-2.5 text-[13px]">
            {lines.map((l, i) => (
              <li key={i} className="rise" style={{ "--d": `${200 + i * 380}ms` } as CSSProperties}>
                {l.kind === "you" && (
                  <p className="ml-auto max-w-[85%] rounded-2xl rounded-br-md bg-surface-3 px-3.5 py-2.5 leading-[1.5] text-fg">{l.text}</p>
                )}
                {l.kind === "tool" && (
                  <p className="flex items-center gap-2.5 px-1 text-fg-3">
                    <span className="grid h-4 w-4 shrink-0 place-items-center rounded-full bg-success/15 text-success">
                      <Check size={10} strokeWidth={3} aria-hidden />
                    </span>
                    <span className="font-mono text-[12px] text-fg-2">{l.text}</span>
                    <span className="truncate text-fg-4">{l.meta}</span>
                  </p>
                )}
                {l.kind === "done" && (
                  <p className="flex gap-2.5 rounded-2xl rounded-bl-md border border-amber/30 bg-amber-dim/35 px-3.5 py-2.5 leading-[1.5] text-fg">
                    <Sparkles size={15} strokeWidth={1.75} className="mt-0.5 shrink-0 text-amber" aria-hidden />
                    {l.text}
                  </p>
                )}
              </li>
            ))}
          </ul>
        </div>
      </div>
    </section>
  );
}

function StatusPill({ connected, lastUsed, hasToken }: { connected: boolean; lastUsed: string | null; hasToken: boolean }) {
  const [dot, label] = connected
    ? ["bg-success", `Connected · last call ${when(lastUsed)}`]
    : hasToken
      ? ["bg-amber", "Key ready · waiting for your agent"]
      : ["bg-fg-4", "Not connected yet"];
  return (
    <span className="inline-flex items-center gap-2 rounded-full border border-line bg-surface-3 px-3 py-1 text-[12.5px] text-fg-2">
      <span className="relative flex h-2 w-2">
        {connected && <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-success opacity-50" />}
        <span className={`relative inline-flex h-2 w-2 rounded-full ${dot}`} />
      </span>
      {label}
    </span>
  );
}

// One move in the setup, on a rail: amber while it's the current move, green once done.
function Step({
  n,
  state,
  title,
  sub,
  last,
  children,
}: {
  n: number;
  state: "done" | "now" | "next";
  title: string;
  sub: string;
  last?: boolean;
  children: ReactNode;
}) {
  const dot =
    state === "done"
      ? "border-success/60 bg-success/15 text-success"
      : state === "now"
        ? "border-amber bg-amber text-solid-fg shadow-[0_0_0_4px_rgb(224_160_48/0.15)]"
        : "border-line bg-surface-2 text-fg-3";
  return (
    <li className="relative grid grid-cols-[32px_minmax(0,1fr)] gap-x-4">
      <div className="flex flex-col items-center">
        <span className={`grid h-8 w-8 shrink-0 place-items-center rounded-full border text-[13px] font-medium ${dot}`}>
          {state === "done" ? <Check size={14} strokeWidth={2.5} aria-label="Done" /> : n}
        </span>
        {!last && <span aria-hidden className={`my-2 w-px flex-1 ${state === "done" ? "bg-success/40" : "bg-line"}`} />}
      </div>
      <div className={`min-w-0 ${last ? "" : "pb-9"}`}>
        <h2 className="pt-1 text-[16px] tracking-[-0.01em] text-fg">{title}</h2>
        <p className="mt-0.5 mb-4 text-[13px] text-fg-3">{sub}</p>
        {children}
      </div>
    </li>
  );
}

function PromptChip({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        } catch {
          /* clipboard blocked */
        }
      }}
      className="group flex w-full items-start gap-3 rounded-xl border border-line bg-surface-2 px-4 py-3 text-left transition-colors hover:border-amber/50 hover:bg-amber-dim/25"
    >
      <span className="min-w-0 flex-1 text-[13.5px] leading-[1.5] text-fg-2 group-hover:text-fg">“{text}”</span>
      <span className={`shrink-0 pt-0.5 text-[12px] transition-colors ${copied ? "text-success" : "text-fg-4 group-hover:text-amber"}`}>
        {copied ? "Copied" : "Copy"}
      </span>
    </button>
  );
}

function Can({ title, body }: { title: string; body: string }) {
  return (
    <div className="border-l border-line pl-3.5">
      <p className="text-fg">{title}</p>
      <p className="mt-0.5 leading-[1.5] text-fg-3">{body}</p>
    </div>
  );
}
