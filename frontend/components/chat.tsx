"use client";

import { Fragment, useEffect, useRef, type FormEvent, type ReactNode } from "react";
import { input, mono, solid } from "@/lib/ui";

// Shared pieces for the two agent chats (research and project setup).

export type ChatMessage = { role: "user" | "agent"; text: string; extra?: ReactNode };

/** Inline markdown: **bold**, *italic*, `code`, and [n] citations (linked when a URL is known). */
function inline(text: string, cite?: (n: number) => string | undefined): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /\*\*([^*]+)\*\*|\*([^*]+)\*|`([^`]+)`|\[(\d+)\]/g;
  let last = 0;
  let k = 0;
  for (const m of text.matchAll(re)) {
    if (m.index! > last) out.push(text.slice(last, m.index));
    if (m[1]) out.push(<strong key={k++} className="font-medium text-fg">{m[1]}</strong>);
    else if (m[2]) out.push(<em key={k++}>{m[2]}</em>);
    else if (m[3]) out.push(<code key={k++} className="bg-surface-2 px-1 font-mono text-[12.5px]">{m[3]}</code>);
    else {
      const url = cite?.(Number(m[4]));
      out.push(
        url ? (
          <a key={k++} href={url} target="_blank" rel="noreferrer" className="align-super text-[10.5px] text-fg-3 hover:text-fg">
            [{m[4]}]
          </a>
        ) : (
          <span key={k++} className="align-super text-[10.5px] text-fg-4">[{m[4]}]</span>
        ),
      );
    }
    last = m.index! + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

/** Small markdown: headings, bullet and numbered lists, tables, paragraphs. */
export function Markdown({ text, cite }: { text: string; cite?: (n: number) => string | undefined }) {
  const blocks: ReactNode[] = [];
  const lines = text.replace(/\r/g, "").split("\n");
  let i = 0;
  let k = 0;
  while (i < lines.length) {
    const l = lines[i];
    if (!l.trim()) {
      i++;
      continue;
    }
    const h = /^(#{1,4})\s+(.*)$/.exec(l);
    if (h) {
      blocks.push(
        <p key={k++} className="mt-4 text-[14px] font-medium text-fg first:mt-0">
          {inline(h[2], cite)}
        </p>,
      );
      i++;
      continue;
    }
    if (/^\s*([-*•]|\d+[.)])\s+/.test(l)) {
      const items: string[] = [];
      const ordered = /^\s*\d/.test(l);
      while (i < lines.length && /^\s*([-*•]|\d+[.)])\s+/.test(lines[i])) items.push(lines[i++].replace(/^\s*([-*•]|\d+[.)])\s+/, ""));
      const List = ordered ? "ol" : "ul";
      blocks.push(
        <List key={k++} className={`ml-5 space-y-1 ${ordered ? "list-decimal" : "list-disc"} marker:text-fg-4`}>
          {items.map((it, j) => (
            <li key={j}>{inline(it, cite)}</li>
          ))}
        </List>,
      );
      continue;
    }
    if (l.trim().startsWith("|")) {
      const rows: string[][] = [];
      while (i < lines.length && lines[i].trim().startsWith("|")) {
        const cells = lines[i++].trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
        if (!cells.every((c) => /^:?-{2,}:?$/.test(c))) rows.push(cells);
      }
      blocks.push(
        <div key={k++} className="overflow-x-auto">
          <table className="w-full border-collapse text-[13px]">
            <tbody>
              {rows.map((r, j) => (
                <tr key={j} className="border-b border-line">
                  {r.map((c, n) =>
                    j === 0 ? (
                      <th key={n} className="py-1.5 pr-4 text-left font-medium text-fg">{inline(c, cite)}</th>
                    ) : (
                      <td key={n} className="py-1.5 pr-4 align-top">{inline(c, cite)}</td>
                    ),
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }
    const para: string[] = [];
    while (i < lines.length && lines[i].trim() && !/^(#{1,4}\s|\s*([-*•]|\d+[.)])\s+|\s*\|)/.test(lines[i])) para.push(lines[i++]);
    blocks.push(<p key={k++}>{inline(para.join(" "), cite)}</p>);
  }
  return <div className="space-y-3 text-[14px] leading-[1.6] text-fg-2">{blocks}</div>;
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
            <div className="ml-auto max-w-[80%] border border-line bg-surface-2 px-4 py-2.5 text-[14px] text-fg">{m.text}</div>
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
    <form onSubmit={submit} className="sticky bottom-0 mt-8 flex gap-2 border-t border-line bg-bg py-4">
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
          className="border border-line px-2.5 py-1 text-left text-[13px] text-fg-3 transition-colors hover:border-line-strong hover:text-fg"
        >
          {s}
        </button>
      ))}
    </div>
  );
}
