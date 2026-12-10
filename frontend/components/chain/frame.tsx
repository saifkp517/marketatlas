"use client";

import Link from "next/link";
import { useParams, usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { AppShell } from "@/components/app-shell";
import { CopyButton } from "@/components/copy-button";
import { agoLabel, dayLabel } from "@/lib/intel";
import { chainHref, useChain, useChainEvents, type ChainDetail, type ChainEvent } from "@/lib/chains";


// Shell of a supply-chain page (/chains/[id]): header, shared-with-everyone facts, the tabs.
// Chains have no pause, edit, share settings or analytics: MarketAtlas maintains them.

export type ChainContext = { chain: ChainDetail; events: ChainEvent[] | null };

const TABS = [
  { href: "", label: "Graph" },
  { href: "/progression", label: "Story progression" },
] as const;

export function ChainFrame({ children, aside }: { children: (ctx: ChainContext) => ReactNode; aside?: (ctx: ChainContext) => ReactNode }) {
  const { id } = useParams<{ id: string }>();
  return <AppShell wide>{() => <Inner id={id} aside={aside}>{children}</Inner>}</AppShell>;
}

function Inner({ id, children, aside }: { id: string; children: (ctx: ChainContext) => ReactNode; aside?: (ctx: ChainContext) => ReactNode }) {
  const pathname = usePathname();
  const { data: chain, error } = useChain(id);
  const { data: events } = useChainEvents(id);
  const base = chainHref(id);

  if (error)
    return (
      <p role="alert" className="pt-10 text-[13px] text-danger">
        {error}
      </p>
    );
  if (!chain) return null;
  const g = chain.graph;
  const counts = g.layers
    .map((l) => [Object.values(g.nodes).filter((n) => n.kind === l.kind).length, l.label.toLowerCase()] as const)
    .map(([n, label]) => `${n} ${label}`);
  const ctx = { chain, events };

  return (
    <>
      <header className="mb-6">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <h1 className="text-[24px] leading-[1.15] tracking-[-0.02em] text-fg">{chain.name}</h1>
          <span className="rounded border border-line px-1.5 py-0.5 font-mono text-[10px] tracking-[0.08em] text-fg-3 uppercase">
            <span className="text-amber">◆</span> Maintained by MarketAtlas
          </span>
          <span className="ml-auto">
            <CopyButton text={typeof window === "undefined" ? base : window.location.origin + base} label="Copy link" />
          </span>
        </div>
        <p className="mt-1.5 text-[13.5px] text-fg-3">{[...counts, `${g.corridors.length} corridors`].join(" · ")}</p>
        <p className="mt-1 flex flex-wrap items-center gap-x-2 text-[12.5px] text-fg-4">
          <span className="inline-flex items-center gap-1.5">
            <span aria-hidden className={`h-1.5 w-1.5 rounded-full ${chain.collecting ? "bg-success" : "bg-fg-4"}`} />
            {chain.collecting ? "Collecting" : "Not collecting"}
            {chain.lastArticleAt && ` · last article ${agoLabel(chain.lastArticleAt)}`}
          </span>
          <span aria-hidden>·</span>
          <span>Shared with all MarketAtlas users</span>
          <span aria-hidden>·</span>
          <span>Graph updated {dayLabel(g.updated)}</span>
        </p>
        <details className="group mt-2 text-[12.5px]">
          <summary className="cursor-pointer list-none text-fg-4 transition-colors hover:text-fg-2">
            <span className="inline-block transition-transform group-open:rotate-90">›</span> How articles are selected
          </summary>
          <div className="mt-2 max-w-[78ch] space-y-1.5 leading-relaxed text-fg-3">
            <p>
              A fixed rule on GDELT&apos;s own tags, no AI. English articles only. An article is kept when it carries an LNG word (
              {chain.filter.keywords.slice(0, 4).join(", ")}
              {chain.filter.keywords.length > 4 ? ", …" : ""}) together with an energy or disruption theme, or when it names a place on this
              graph and its theme fits that place (a plant or terminal needs an energy theme; a chokepoint also takes a disruption theme).
            </p>
            <p>
              Kept articles are grouped into news clusters. A cluster becomes an event in Story progression once it has 10 articles and its
              headlines name a node. A short summary is written from the headlines only, placed at the cluster&apos;s median article time.
            </p>
          </div>
        </details>
        <nav aria-label="Supply chain" className="mt-4 flex gap-1">
          {TABS.map((t) => {
            const href = base + t.href;
            const active = t.href ? pathname.startsWith(href) : pathname === base;
            return (
              <Link
                key={t.href}
                href={href}
                aria-current={active ? "page" : undefined}
                className={`rounded-md px-3 py-1.5 text-[13.5px] transition-colors ${active ? "bg-surface-3 text-fg" : "text-fg-3 hover:bg-surface-2 hover:text-fg"}`}
              >
                {t.label}
              </Link>
            );
          })}
          {aside && <div className="ml-auto flex items-center">{aside(ctx)}</div>}
        </nav>
      </header>
      {children(ctx)}
    </>
  );
}

