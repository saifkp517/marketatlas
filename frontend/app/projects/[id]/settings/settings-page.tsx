"use client";

import { Check, Copy } from "lucide-react";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { toast } from "sonner";
import { Empty, SectionLabel } from "@/components/intel";
import {
  ago,
  CLIENTS,
  createToken,
  listTokens,
  mcpUrl,
  revokeToken,
  snippet,
  type ClientId,
  type McpToken,
} from "@/lib/mcp";
import { input, mono, outlined, solid } from "@/lib/ui";
import { ProjectFrame, type ProjectContext } from "../project-frame";

export function SettingsPage() {
  return <ProjectFrame>{(ctx) => <Settings {...ctx} />}</ProjectFrame>;
}

const PLACEHOLDER = "YOUR_TOKEN";

// Connect an outside MCP client (Claude Desktop, Claude Code, Cursor...) to this project's data.
// The tools are read-only. A token belongs to the person who made it and works for this project only.
function Settings({ orgId, project }: ProjectContext) {
  const url = mcpUrl(orgId, project.id);
  const [tokens, setTokens] = useState<McpToken[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  // The plaintext of the token just created. Gone on reload: the server keeps only a hash.
  const [fresh, setFresh] = useState<{ id: string; name: string; token: string } | null>(null);
  const [client, setClient] = useState<ClientId>("claude-code");

  const load = useCallback(async () => {
    const { data, error } = await listTokens(orgId, project.id);
    if (data) setTokens(data);
    else setError(error?.message ?? "Couldn't load tokens.");
  }, [orgId, project.id]);

  useEffect(() => {
    queueMicrotask(load); // async load; keeps setState out of the effect body
  }, [load]);

  async function create(e: FormEvent) {
    e.preventDefault();
    const label = name.trim();
    if (!label || busy) return;
    setBusy(true);
    const { data, error } = await createToken(orgId, project.id, label);
    setBusy(false);
    if (!data) return toast.error(error?.message ?? "Couldn't create the token.");
    setFresh({ id: data.id, name: data.name, token: data.token });
    setName("");
    void load();
  }

  async function revoke(t: McpToken) {
    if (!confirm(`Revoke "${t.name}"? Clients using it stop working right away.`)) return;
    const { error } = await revokeToken(orgId, project.id, t.id);
    if (error) return toast.error(error.message);
    if (fresh?.id === t.id) setFresh(null);
    void load();
  }

  const live = tokens?.filter((t) => !t.revokedAt) ?? [];
  const revoked = tokens?.filter((t) => t.revokedAt) ?? [];
  const c = CLIENTS.find((x) => x.id === client)!;

  return (
    <div className="grid max-w-[760px] grid-cols-[minmax(0,1fr)] gap-10">
      <section>
        <SectionLabel>MCP endpoint</SectionLabel>
        <div className="flex items-center gap-3 border border-line bg-surface-3 py-2 pr-2 pl-3">
          <code className="min-w-0 flex-1 break-all font-mono text-[13px] text-fg">{url}</code>
          <CopyButton text={url} label="Copy URL" />
        </div>
        <p className="mt-3 text-[13px] text-fg-3">
          Lets an AI client search this project&apos;s headlines and read its stories, storylines, days and alerts. Read-only: it can&apos;t
          change anything or start research.
        </p>
      </section>

      <section>
        <SectionLabel>Access tokens</SectionLabel>
        <form onSubmit={create} className="flex flex-wrap gap-2">
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={60}
            placeholder="Token name, e.g. Claude Code on my laptop"
            aria-label="Token name"
            className={`${input} min-w-[220px] flex-1`}
          />
          <button type="submit" className={solid} disabled={!name.trim() || busy}>
            {busy ? "Creating…" : "Create token"}
          </button>
        </form>

        {fresh && (
          <div role="status" className="mt-4 border border-amber/60 bg-amber-dim/40 p-4">
            <p className={`${mono} text-amber`}>New token · {fresh.name}</p>
            <div className="mt-3 flex items-center gap-3">
              <code className="min-w-0 flex-1 break-all font-mono text-[13px] text-fg">{fresh.token}</code>
              <CopyButton text={fresh.token} label="Copy token" />
            </div>
            <p className="mt-3 text-[13px] text-fg-2">
              Copy it now. It&apos;s shown once and can&apos;t be read again; if you lose it, revoke it and make another. The snippets below
              use it.
            </p>
          </div>
        )}

        <div className="mt-6">
          {error ? (
            <p role="alert" className="text-[13px] text-danger">
              {error}
            </p>
          ) : !tokens ? null : !tokens.length ? (
            <Empty>No tokens yet. Create one to connect a client.</Empty>
          ) : (
            <ul className="border-t border-line">
              {live.map((t) => (
                <TokenRow key={t.id} t={t} onRevoke={() => void revoke(t)} />
              ))}
              {revoked.map((t) => (
                <TokenRow key={t.id} t={t} />
              ))}
            </ul>
          )}
        </div>
      </section>

      <section>
        <SectionLabel>Connect a client</SectionLabel>
        <div role="tablist" aria-label="Client" className="mb-3 flex flex-wrap gap-x-5 gap-y-1 border-b border-line">
          {CLIENTS.map((x) => (
            <button
              key={x.id}
              type="button"
              role="tab"
              aria-selected={client === x.id}
              onClick={() => setClient(x.id)}
              className={`-mb-px border-b py-2 text-[13px] transition-colors ${
                client === x.id ? "border-fg text-fg" : "border-transparent text-fg-3 hover:text-fg"
              }`}
            >
              {x.label}
            </button>
          ))}
        </div>
        <p className="mb-3 text-[13px] text-fg-3">{c.where}</p>
        <Code text={snippet(client, url, fresh?.token ?? PLACEHOLDER)} />
        {!fresh && (
          <p className="mt-3 text-[13px] text-fg-4">
            Replace {PLACEHOLDER} with a token from above. Creating one fills it in for you.
          </p>
        )}
        {client === "claude-desktop" && (
          <p className="mt-3 text-[13px] text-fg-4">Needs Node.js: the config runs mcp-remote with npx. Restart Claude Desktop after saving.</p>
        )}
      </section>
    </div>
  );
}

function TokenRow({ t, onRevoke }: { t: McpToken; onRevoke?: () => void }) {
  return (
    <li className={`flex flex-wrap items-center justify-between gap-x-6 gap-y-2 border-b border-line py-3 ${t.revokedAt ? "opacity-50" : ""}`}>
      <div className="min-w-0">
        <p className="truncate text-[14px] text-fg">{t.name}</p>
        <p className={`${mono} mt-1`}>
          {t.prefix}… · created {ago(t.createdAt)} ·{" "}
          {t.revokedAt ? `revoked ${ago(t.revokedAt)}` : t.lastUsedAt ? `last used ${ago(t.lastUsedAt)}` : "never used"}
        </p>
      </div>
      {onRevoke && (
        <button type="button" onClick={onRevoke} className={`${outlined} h-[32px] hover:border-danger hover:text-danger`}>
          Revoke
        </button>
      )}
    </li>
  );
}

function Code({ text }: { text: string }) {
  return (
    <div className="relative border border-line bg-surface-3">
      <div className="absolute top-2 right-2">
        <CopyButton text={text} label="Copy" />
      </div>
      <pre className="whitespace-pre-wrap break-all p-4 pr-24 font-mono text-[12.5px] leading-[1.6] text-fg-2">{text}</pre>
    </div>
  );
}

function CopyButton({ text, label }: { text: string; label: string }) {
  const [done, setDone] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setDone(true);
      setTimeout(() => setDone(false), 1500);
    } catch {
      toast.error("Couldn't copy. Select the text and copy it by hand.");
    }
  }
  return (
    <button
      type="button"
      onClick={() => void copy()}
      aria-label={label}
      className="inline-flex h-[28px] shrink-0 items-center gap-1.5 border border-line bg-bg px-2.5 text-[12px] text-fg-2 transition-colors hover:border-line-strong hover:text-fg"
    >
      {done ? <Check size={13} /> : <Copy size={13} />}
      {done ? "Copied" : label}
    </button>
  );
}
