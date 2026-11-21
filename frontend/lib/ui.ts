// Shared control styles, matching the sign-in and setup screens: square, 38px, hairline borders.
export const control = "h-[38px] rounded-none text-[14px] transition-colors duration-150 whitespace-nowrap";
export const solid = `${control} inline-flex items-center justify-center px-4 bg-solid font-medium text-solid-fg hover:bg-white disabled:opacity-60 disabled:hover:bg-solid`;
export const outlined = `${control} inline-flex items-center justify-center px-4 border border-line bg-transparent text-fg hover:border-line-strong hover:bg-surface-2 hover:text-white disabled:opacity-60`;
export const danger = `${control} inline-flex items-center justify-center px-4 bg-danger font-medium text-white hover:opacity-90 disabled:opacity-60`;
export const input =
  "h-[38px] w-full rounded-none border border-line bg-surface-3 px-3 text-left text-[14px] text-fg outline-none placeholder:text-fg-4 focus:border-line-strong aria-invalid:border-danger";
export const textLink = "text-[13px] text-fg-4 transition-colors hover:text-fg-2";
export const mono = "font-mono text-[10.5px] tracking-[0.08em] uppercase text-fg-4";
export const isEmail = (value: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
