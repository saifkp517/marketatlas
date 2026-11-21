import { Mail } from "lucide-react";

// Square initials tile, matching the square controls. `pending` is the invite placeholder.
export function Avatar({ name, pending = false, size = 32 }: { name?: string; pending?: boolean; size?: 28 | 32 }) {
  const box = size === 28 ? "h-7 w-7" : "h-8 w-8";
  if (pending)
    return (
      <span aria-hidden className={`grid ${box} shrink-0 place-items-center border border-dashed border-line text-fg-4`}>
        <Mail size={14} strokeWidth={1.5} />
      </span>
    );
  const initials = (name ?? "?")
    .split(/[\s@._-]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase())
    .join("");
  return (
    <span aria-hidden className={`grid ${box} shrink-0 place-items-center border border-line bg-surface-3 font-mono text-[11px] text-fg-2`}>
      {initials || "?"}
    </span>
  );
}
