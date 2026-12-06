"use client";

import { useEffect, useMemo, useState } from "react";
import { Chip } from "@/components/chip-input";

// [code, label, family, count] from public/gkg-themes.json (top GKG themes, most common first).
type Theme = [string, string, string, number];

let cache: Promise<Theme[]> | null = null;
const loadThemes = () => (cache ??= fetch("/gkg-themes.json").then((r) => r.json() as Promise<Theme[]>));

export function useThemeIndex() {
  const [themes, setThemes] = useState<Theme[] | null>(null);
  useEffect(() => {
    let live = true;
    void loadThemes().then((t) => live && setThemes(t));
    return () => {
      live = false;
    };
  }, []);
  return themes;
}

// Searchable GKG themes: human label first, code in mono; matches words in either; grouped by family.
export function ThemePicker({ value, onChange }: { value: string[]; onChange: (v: string[]) => void }) {
  const themes = useThemeIndex();
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const byCode = useMemo(() => new Map(themes?.map((t) => [t[0], t])), [themes]);

  const groups = useMemo(() => {
    if (!themes || !q.trim()) return [];
    const words = q.toLowerCase().split(/[\s_]+/).filter(Boolean);
    const hits = themes.filter(
      (t) => !value.includes(t[0]) && words.every((w) => t[1].toLowerCase().includes(w) || t[0].toLowerCase().includes(w)),
    );
    const out = new Map<string, Theme[]>();
    for (const t of hits.slice(0, 40)) out.set(t[2], [...(out.get(t[2]) ?? []), t]);
    return [...out];
  }, [themes, q, value]);

  // "TAX_FNCACT_" or "MARITIME_" -> offer the whole family as a wildcard.
  const prefix = /^[A-Z0-9]+(_[A-Z0-9]+)*_$/.test(q.trim().toUpperCase()) ? `${q.trim().toUpperCase()}*` : null;

  const add = (code: string) => {
    if (!value.includes(code)) onChange([...value, code]);
    setQ("");
  };

  return (
    <div className="relative">
      <div className="flex min-h-[34px] flex-wrap items-center gap-1.5 rounded-lg border border-line bg-surface-3 px-2 py-1.5 focus-within:border-line-strong">
        {value.map((c) => (
          <Chip key={c} label={byCode.get(c)?.[1] ?? c} title={c} onRemove={() => onChange(value.filter((x) => x !== c))} />
        ))}
        <input
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
          onBlur={() => setTimeout(() => setOpen(false), 150)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              const first = groups[0]?.[1][0];
              if (first) add(first[0]);
              else if (prefix) add(prefix);
            } else if (e.key === "Backspace" && !q && value.length) onChange(value.slice(0, -1));
          }}
          placeholder={value.length ? "" : themes ? "Search themes: maritime, protest, oil…" : "Loading themes…"}
          className="min-w-[100px] flex-1 bg-transparent text-[13px] text-fg outline-none placeholder:text-fg-4"
        />
      </div>
      {open && q.trim() && (
        <div className="absolute inset-x-0 top-full z-20 max-h-[320px] overflow-y-auto rounded-lg border border-line bg-surface-4 shadow-xl shadow-black/40">
          {prefix && (
            <Option onPick={() => add(prefix)} label={`All themes starting with ${prefix.slice(0, -1)}`} code={prefix} />
          )}
          {groups.map(([family, ts]) => (
            <div key={family}>
              <p className="px-3 pt-2 pb-1 font-mono text-[10.5px] tracking-[0.08em] text-fg-4 uppercase">{family}</p>
              {ts.map((t) => (
                <Option key={t[0]} onPick={() => add(t[0])} label={t[1]} code={t[0]} />
              ))}
            </div>
          ))}
          {!groups.length && !prefix && <p className="px-3 py-2 text-[13px] text-fg-4">No themes match.</p>}
        </div>
      )}
    </div>
  );
}

function Option({ label, code, onPick }: { label: string; code: string; onPick: () => void }) {
  return (
    <button
      type="button"
      onMouseDown={(e) => e.preventDefault()}
      onClick={onPick}
      className="flex w-full items-baseline justify-between gap-3 px-3 py-1.5 text-left hover:bg-surface-3"
    >
      <span className="truncate text-[13px] text-fg">{label}</span>
      <span className="shrink-0 truncate font-mono text-[11px] text-fg-4">{code}</span>
    </button>
  );
}
