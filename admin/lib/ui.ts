// Chart colours: the dark categorical steps of the dataviz palette, in fixed order (validated
// for adjacent pairs). Colour follows the entity, never its rank.
export const CAT = ["#338ced", "#e76624", "#00a888", "#d28e05", "#e24d8b", "#0aac23", "#9887ef", "#eb6263"] as const;
/** "Other" / not-a-finding: a neutral, never a series colour. */
export const NEUTRAL = "#5a5d64";
/** Status critical (failures). */
export const SIGNAL = "#eb6263";
export const TICK = { fill: "var(--fg-3)", fontSize: 10.5, fontFamily: "var(--font-mono)" };
export const GRID = "var(--line)";
export const TIP = "border border-line-strong bg-surface-4 px-3 py-2 text-[12px] text-fg-2 shadow-none";
export const mono = "font-mono text-[10.5px] tracking-[0.08em] uppercase text-fg-4";
