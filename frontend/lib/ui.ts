// Shared control styles: small, rounded (8px), soft borders. One filled button (`solid`) per view at most.
export const control = "h-[34px] rounded-lg text-[13px] transition-colors duration-150 whitespace-nowrap";
export const solid = `${control} inline-flex items-center justify-center px-3.5 bg-solid font-medium text-solid-fg hover:bg-white disabled:opacity-60 disabled:hover:bg-solid`;
export const outlined = `${control} inline-flex items-center justify-center px-3.5 border border-line bg-surface-2 text-fg hover:border-line-strong hover:bg-surface-3 hover:text-white disabled:opacity-60`;
export const danger = `${control} inline-flex items-center justify-center px-3.5 bg-danger font-medium text-white hover:opacity-90 disabled:opacity-60`;
export const input =
  "h-[34px] w-full rounded-lg border border-line bg-surface-3 px-3 text-left text-[13.5px] text-fg outline-none placeholder:text-fg-4 focus:border-line-strong aria-invalid:border-danger";
export const textLink = "text-[13px] text-fg-4 transition-colors hover:text-fg-2";
export const mono = "font-mono text-[10.5px] tracking-[0.08em] uppercase text-fg-4";

// Surfaces. A card is raised off the panel; its inner rows use soft dividers, not full rules.
export const card = "rounded-xl border border-line bg-surface-2";
export const cardPad = `${card} p-5`;
/** Dashed placeholder for empty / unavailable states. */
export const hollow = "rounded-xl border border-dashed border-line";
/** Table inside a card: wrap in `tableCard`, header row `tableHead`, rows `tableRow`. */
export const tableCard = `${card} overflow-hidden`;
export const tableHead = "border-b border-line bg-sunk font-mono text-[10.5px] tracking-[0.08em] uppercase text-fg-4";
export const tableRow = "border-b border-line/60 last:border-b-0";
/** Small status pill: rounded, a coloured dot (via currentColor) plus text. */
export const pill = "inline-flex h-5 items-center gap-1.5 rounded-md border border-line bg-surface-3 px-1.5 text-[11.5px] leading-none whitespace-nowrap text-fg-2";
export const isEmail = (value: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
