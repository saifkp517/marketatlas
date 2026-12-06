"use client";

import { Check, Copy } from "lucide-react";
import { useState } from "react";

// Small square copy button for code and tokens.
export function CopyButton({ text, label = "Copy" }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setDone(true);
          setTimeout(() => setDone(false), 1500);
        } catch {
          /* clipboard blocked */
        }
      }}
      className="grid h-7 w-7 shrink-0 place-items-center rounded-md border border-line text-fg-3 transition-colors hover:border-line-strong hover:text-fg"
    >
      {done ? <Check size={13} strokeWidth={2} /> : <Copy size={13} strokeWidth={1.75} />}
    </button>
  );
}

export function CodeBlock({ code, label }: { code: string; label: string }) {
  return (
    <div className="relative rounded-lg border border-line bg-sunk">
      <div className="absolute top-2 right-2">
        <CopyButton text={code} label={`Copy ${label}`} />
      </div>
      <pre className="overflow-x-auto p-3 pr-12 font-mono text-[12px] leading-[1.6] text-fg-2">{code}</pre>
    </div>
  );
}
