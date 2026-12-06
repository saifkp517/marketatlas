"use client";

import { Fragment, useEffect, useRef, type FormEvent, type ReactNode } from "react";
import { input, mono, solid } from "@/lib/ui";

// Shared pieces for the two agent chats (research and project setup).

export type ChatMessage = { role: "user" | "agent"; text: string; extra?: ReactNode };

type Cite = (n: number) => string | undefined;

const INLINE =
  /`([^`]+)`|\*\*([^*]+?)\*\*|__([^_]+?)__|~~([^~]+?)~~|\*([^*\s][^*]*?)\*|(?<![\w])_([^_\s][^_]*?)_(?![\w])|\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)|\[(\d+)\]|(https?:\/\/[^\s)<>\]]+)/g;

const link = "text-fg underline decoration-line-strong underline-offset-2 hover:decoration-fg";

/** Inline markdown: code, **bold**, *italic*, ~~strike~~, [links](url), bare URLs and [n] citations. */
function inline(text: string, cite?: Cite): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  let k = 0;
  for (const m of text.matchAll(INLINE)) {
    if (m.index! > last) out.push(text.slice(last, m.index));
    if (m[1] !== undefined) out.push(<code key={k++} className="rounded-md border border-line bg-surface-2 px-1 font-mono text-[12.5px] text-fg">{m[1]}</code>);
    else if (m[2] !== undefined || m[3] !== undefined) out.push(<strong key={k++} className="font-medium text-fg">{inline(m[2] ?? m[3], cite)}</strong>);
    else if (m[4] !== undefined) out.push(<del key={k++}>{inline(m[4], cite)}</del>);
    else if (m[5] !== undefined || m[6] !== undefined) out.push(<em key={k++}>{inline(m[5] ?? m[6], cite)}</em>);
    else if (m[7] !== undefined) {
      // [[3]](url) from a rendered reply is a citation, the rest a link
      const isCite = /^\[\d+\]$/.test(m[7]);
      out.push(
        <a key={k++} href={m[8]} target="_blank" rel="noreferrer" className={isCite ? "align-super text-[10.5px] text-fg-3 hover:text-fg" : link}>
          {isCite ? m[7] : inline(m[7], cite)}
        </a>,
      );
    } else if (m[9] !== undefined) {
      const url = cite?.(Number(m[9]));
      out.push(
        url ? (
          <a key={k++} href={url} target="_blank" rel="noreferrer" className="align-super text-[10.5px] text-fg-3 hover:text-fg">
            [{m[9]}]
          </a>
        ) : (
          <span key={k++} className="align-super text-[10.5px] text-fg-4">[{m[9]}]</span>
        ),
      );
    } else if (m[10] !== undefined)
      out.push(
        <a key={k++} href={m[10]} target="_blank" rel="noreferrer" className={`${link} break-all`}>
          {m[10]}
        </a>,
      );
    last = m.index! + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

/** A paragraph's lines: a hard break where a line ends in two spaces or a backslash. */
function lines(ls: string[], cite?: Cite): ReactNode[] {
  const out: ReactNode[] = [];
  ls.forEach((l, i) => {
    const hard = /( {2,}|\\)$/.test(l);
    out.push(...inline(l.replace(/( {2,}|\\)$/, "").trim(), cite));
    if (i < ls.length - 1) out.push(hard ? <br key={`br${i}`} /> : " ");
  });
  return out;
}

const BULLET = /^(\s*)([-*+•]|\d+[.)])\s+(.*)$/;
const FENCE = /^\s*(```|~~~)\s*([\w+-]*)\s*$/;
const HR = /^\s*([-*_])(\s*\1){2,}\s*$/;
const HEADING = /^(#{1,6})\s+(.*?)\s*#*\s*$/;
const isTableRow = (l: string) => /^\s*\|.*\|\s*$/.test(l);
const isDivider = (l: string) => /^\s*\|?(\s*:?-{2,}:?\s*\|)+\s*:?-{0,}:?\s*\|?\s*$/.test(l);
const startsBlock = (l: string) => HEADING.test(l) || BULLET.test(l) || FENCE.test(l) || HR.test(l) || /^\s*>/.test(l) || isTableRow(l);
const cellsOf = (l: string) =>
  l
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split(/(?<!\\)\|/)
    .map((c) => c.trim().replace(/\\\|/g, "|"));

const H_CLASS = ["text-[19px]", "text-[17px]", "text-[15px]", "text-[14px]", "text-[14px]", "text-[13px]"];

type Item = { text: string[]; children: string[] };

/** A list, nested by indentation (children are re-parsed as markdown). */
function List({ src, cite, depth }: { src: string[]; cite?: Cite; depth: number }) {
  const first = BULLET.exec(src[0])!;
  const ordered = /\d/.test(first[2]);
  const base = first[1].length;
  const start = ordered ? parseInt(first[2], 10) : undefined;
  const items: Item[] = [];
  for (const l of src) {
    const b = BULLET.exec(l);
    if (b && b[1].length <= base + 1) items.push({ text: [b[3]], children: [] });
    else if (items.length) {
      const it = items[items.length - 1];
      if (it.children.length || BULLET.test(l)) it.children.push(l);
      else it.text.push(l.trim());
    }
  }
  const Tag = ordered ? "ol" : "ul";
  return (
    <Tag start={start !== 1 ? start : undefined} className={`ml-5 space-y-1 ${ordered ? "list-decimal" : depth ? "list-[circle]" : "list-disc"} marker:text-fg-4`}>
      {items.map((it, j) => (
        <li key={j} className="pl-0.5">
          {lines(it.text, cite)}
          {it.children.length > 0 && <div className="mt-1">{blocksOf(dedent(it.children), cite, depth + 1)}</div>}
        </li>
      ))}
    </Tag>
  );
}

function dedent(ls: string[]): string[] {
  const n = Math.min(...ls.filter((l) => l.trim()).map((l) => /^\s*/.exec(l)![0].length));
  return ls.map((l) => l.slice(Number.isFinite(n) ? n : 0));
}

function blocksOf(src: string[], cite: Cite | undefined, depth = 0): ReactNode[] {
  const blocks: ReactNode[] = [];
  let i = 0;
  let k = 0;
  while (i < src.length) {
    const l = src[i];
    if (!l.trim()) {
      i++;
      continue;
    }
    const fence = FENCE.exec(l);
    if (fence) {
      const body: string[] = [];
      i++;
      while (i < src.length && !new RegExp(`^\\s*${fence[1]}\\s*$`).test(src[i])) body.push(src[i++]);
      i++;
      blocks.push(
        <div key={k++} className="overflow-hidden rounded-lg border border-line bg-sunk">
          {fence[2] && <p className={`${mono} border-b border-line/60 px-3 py-1.5`}>{fence[2]}</p>}
          <pre className="overflow-x-auto px-3 py-2.5 font-mono text-[12.5px] leading-[1.55] text-fg-2">
            <code>{body.join("\n")}</code>
          </pre>
        </div>,
      );
      continue;
    }
    const h = HEADING.exec(l);
    if (h) {
      const level = h[1].length;
      const Tag = `h${Math.min(6, level + 1)}` as "h2";
      blocks.push(
        <Tag key={k++} className={`${H_CLASS[level - 1]} pt-2 leading-snug font-medium tracking-[-0.01em] text-fg first:pt-0`}>
          {inline(h[2], cite)}
        </Tag>,
      );
      i++;
      continue;
    }
    if (HR.test(l)) {
      blocks.push(<hr key={k++} className="border-line" />);
      i++;
      continue;
    }
    if (/^\s*>/.test(l)) {
      const quote: string[] = [];
      while (i < src.length && /^\s*>/.test(src[i])) quote.push(src[i++].replace(/^\s*>\s?/, ""));
      blocks.push(
        <blockquote key={k++} className="space-y-2 border-l-2 border-line-strong pl-3.5 text-fg-3">
          {blocksOf(quote, cite, depth)}
        </blockquote>,
      );
      continue;
    }
    if (BULLET.test(l)) {
      const list: string[] = [];
      const indent = BULLET.exec(l)![1].length;
      const ordered = /\d/.test(BULLET.exec(l)![2]);
      // a sibling bullet of the other kind (- vs 1.) starts a new list
      const other = (x: string) => {
        const b = BULLET.exec(x);
        return !!b && b[1].length <= indent + 1 && /\d/.test(b[2]) !== ordered;
      };
      while (i < src.length && !other(src[i]) && (BULLET.test(src[i]) || /^\s{2,}\S/.test(src[i]) || (!src[i].trim() && i + 1 < src.length && /^(\s{2,}\S|\s*([-*+•]|\d+[.)])\s)/.test(src[i + 1]))))
        list.push(src[i++]);
      blocks.push(<List key={k++} src={list} cite={cite} depth={depth} />);
      continue;
    }
    if (isTableRow(l)) {
      const rows: string[] = [];
      while (i < src.length && isTableRow(src[i])) rows.push(src[i++]);
      const head = cellsOf(rows[0]);
      const hasDivider = rows.length > 1 && isDivider(rows[1]);
      const align = hasDivider
        ? cellsOf(rows[1]).map((c) => (/^:-+:$/.test(c) ? "center" : /-:$/.test(c) ? "right" : "left") as "left" | "right" | "center")
        : [];
      const body = rows.slice(hasDivider ? 2 : 1).map(cellsOf);
      blocks.push(
        <div key={k++} className="overflow-x-auto">
          <table className="w-full border-collapse text-[13px]">
            {hasDivider && (
              <thead>
                <tr className="border-b border-line">
                  {head.map((c, n) => (
                    <th key={n} style={{ textAlign: align[n] }} className="py-1.5 pr-4 font-medium text-fg">
                      {inline(c, cite)}
                    </th>
                  ))}
                </tr>
              </thead>
            )}
            <tbody>
              {(hasDivider ? body : [head, ...body]).map((r, j) => (
                <tr key={j} className="border-b border-line/60">
                  {r.map((c, n) => (
                    <td key={n} style={{ textAlign: align[n] }} className="py-1.5 pr-4 align-top tabular-nums">
                      {inline(c, cite)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }
    const para: string[] = [];
    while (i < src.length && src[i].trim() && !(para.length && startsBlock(src[i]))) para.push(src[i++]);
    blocks.push(<p key={k++}>{lines(para, cite)}</p>);
  }
  return blocks;
}

/**
 * Markdown as the agents write it: headings, paragraphs, bullet / numbered / nested lists, tables
 * (with alignment), fenced code, block quotes, rules, links, bold / italic / strike / code, and
 * [n] citations (linked when a URL is known). No HTML is interpreted.
 */
export function Markdown({ text, cite }: { text: string; cite?: Cite }) {
  return <div className="space-y-3 text-[14px] leading-[1.6] text-fg-2">{blocksOf(text.replace(/\r/g, "").replace(/\t/g, "    ").split("\n"), cite)}</div>;
}

export function ChatLog({
  messages,
  busy,
  busyText,
  render,
}: {
  messages: ChatMessage[];
  busy: boolean;
  busyText: string;
  render?: (m: ChatMessage, i: number) => ReactNode;
}) {
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (messages.length || busy) end.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages.length, busy]);
  return (
    <div className="flex flex-col gap-6">
      {messages.map((m, i) => (
        <Fragment key={i}>
          {m.role === "user" ? (
            <div className="ml-auto max-w-[80%] rounded-xl border border-line bg-surface-2 px-4 py-2.5 text-[14px] text-fg">{m.text}</div>
          ) : (
            <div className="max-w-[92%]">
              {render ? render(m, i) : <Markdown text={m.text} />}
              {m.extra}
            </div>
          )}
        </Fragment>
      ))}
      {busy && (
        <p className={`${mono} animate-pulse`} aria-live="polite">
          {busyText}
        </p>
      )}
      <div ref={end} />
    </div>
  );
}

export function ChatInput({
  value,
  onChange,
  onSend,
  busy,
  placeholder,
}: {
  value: string;
  onChange: (v: string) => void;
  onSend: () => void;
  busy: boolean;
  placeholder: string;
}) {
  function submit(e: FormEvent) {
    e.preventDefault();
    if (!busy && value.trim()) onSend();
  }
  return (
    <form onSubmit={submit} className="sticky bottom-0 mt-8 flex gap-2 border-t border-line/60 bg-surface py-4">
      <input
        className={input}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        aria-label={placeholder}
        disabled={busy}
      />
      <button type="submit" className={solid} disabled={busy || !value.trim()}>
        {busy ? "Working…" : "Send"}
      </button>
    </form>
  );
}

export function Suggestions({ items, onPick }: { items: string[]; onPick: (s: string) => void }) {
  return (
    <div className="flex flex-wrap gap-1.5">
      {items.map((s) => (
        <button
          key={s}
          type="button"
          onClick={() => onPick(s)}
          className="rounded-lg border border-line bg-surface-2 px-2.5 py-1 text-left text-[13px] text-fg-3 transition-colors hover:border-line-strong hover:bg-surface-3 hover:text-fg"
        >
          {s}
        </button>
      ))}
    </div>
  );
}
