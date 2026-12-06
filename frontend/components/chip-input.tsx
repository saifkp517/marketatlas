"use client";

import { X } from "lucide-react";
import { useState } from "react";

// Type and press Enter (or comma) to add a chip; Backspace on empty removes the last one.
export function ChipInput({
  value,
  onChange,
  placeholder,
  mono,
}: {
  value: string[];
  onChange: (v: string[]) => void;
  placeholder?: string;
  mono?: boolean;
}) {
  const [text, setText] = useState("");
  const add = (raw: string) => {
    const parts = raw.split(",").map((s) => s.trim()).filter(Boolean);
    const next = [...value];
    for (const p of parts) if (!next.some((v) => v.toLowerCase() === p.toLowerCase())) next.push(p);
    if (next.length !== value.length) onChange(next);
    setText("");
  };
  return (
    <div className="flex min-h-[34px] flex-wrap items-center gap-1.5 rounded-lg border border-line bg-surface-3 px-2 py-1.5 focus-within:border-line-strong">
      {value.map((v) => (
        <Chip key={v} label={v} mono={mono} onRemove={() => onChange(value.filter((x) => x !== v))} />
      ))}
      <input
        value={text}
        onChange={(e) => (e.target.value.endsWith(",") ? add(e.target.value) : setText(e.target.value))}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            add(text);
          } else if (e.key === "Backspace" && !text && value.length) onChange(value.slice(0, -1));
        }}
        onBlur={() => text.trim() && add(text)}
        placeholder={value.length ? "" : placeholder}
        className="min-w-[100px] flex-1 bg-transparent text-[13px] text-fg outline-none placeholder:text-fg-4"
      />
    </div>
  );
}

export function Chip({ label, onRemove, mono, title }: { label: string; onRemove: () => void; mono?: boolean; title?: string }) {
  return (
    <span title={title} className="inline-flex max-w-full items-center gap-1 rounded-md border border-line bg-surface-2 py-0.5 pr-1 pl-2 text-[13px] text-fg">
      <span className={`truncate ${mono ? "font-mono text-[12px]" : ""}`}>{label}</span>
      <button type="button" onClick={onRemove} aria-label={`Remove ${label}`} className="text-fg-4 hover:text-fg">
        <X size={12} strokeWidth={1.75} />
      </button>
    </span>
  );
}
