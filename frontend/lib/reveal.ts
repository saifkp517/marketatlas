// Paces a streamed reply: the network delivers text in bursts, the reader sees it flow in word by
// word. Timer-based with elapsed time, not animation frames, so a hidden tab still finishes.

const TICK_MS = 30;
/** Characters per second: the slowest and the fastest the text flows while it is still arriving. */
const MIN_CPS = 90;
const MAX_CPS = 420;
/** Text waiting to be shown is spread over about this long. */
const SPREAD_S = 1.2;
/** Once the whole reply is here, the rest is shown within this long. */
const FINISH_S = 3;

/** How far `text` can be shown without cutting a word (or a [12] citation) in half. */
export function wordEnd(text: string, at: number, complete: boolean): number {
  if (at >= text.length && complete) return text.length;
  for (let i = Math.min(at, text.length - 1); i > 0; i--) if (/\s/.test(text[i])) return i;
  return 0;
}

/** Partly shown markdown made whole: a bullet with no text yet is held back, open bold is closed. */
export function settle(text: string): string {
  const t = text.replace(/(^|\n)\s*([-*+•]|\d+[.)])?\s*$/, "");
  const line = t.slice(t.lastIndexOf("\n") + 1);
  return (line.match(/\*\*/g)?.length ?? 0) % 2 ? `${t}**` : t;
}

/** Calls `show` with the text so far, growing at reading pace. `instant`: no pacing (reduced motion). */
export function createReveal(show: (shown: string) => void, { instant = false }: { instant?: boolean } = {}) {
  let target = "";
  let pos = 0;
  let shown = "";
  let last = 0;
  let finishCps = 0;
  let timer: ReturnType<typeof setInterval> | undefined;
  /** Set once the whole reply is here. */
  let resolve: (() => void) | null = null;

  const stop = () => {
    clearInterval(timer);
    timer = undefined;
  };
  const emit = () => {
    const end = wordEnd(target, Math.floor(pos), !!resolve);
    const next = end >= target.length ? target : settle(target.slice(0, end));
    if (next !== shown) show((shown = next));
    if (resolve && end >= target.length) {
      stop();
      resolve();
    }
  };
  const tick = () => {
    const now = Date.now();
    const dt = (now - last) / 1000;
    last = now;
    const cps = Math.max(finishCps, Math.min(MAX_CPS, Math.max(MIN_CPS, (target.length - pos) / SPREAD_S)));
    pos = instant ? target.length : Math.min(target.length, pos + cps * dt);
    emit();
  };
  const start = () => {
    if (timer) return;
    last = Date.now();
    timer = setInterval(tick, TICK_MS);
  };

  return {
    /** The reply so far. Text that does not continue the last one starts over. */
    set(text: string) {
      if (!text.startsWith(target)) pos = 0;
      target = text;
      if (!text) {
        stop();
        if (shown) show((shown = ""));
      } else start();
    },
    /** The whole reply is here: resolves once all of it is shown. */
    finish(text: string): Promise<void> {
      // the stored text is trimmed: only a real change starts over
      if (!text.startsWith(target.trim())) pos = 0;
      target = text;
      pos = Math.min(pos, text.length);
      finishCps = (text.length - pos) / FINISH_S;
      return new Promise<void>((r) => {
        resolve = r;
        if (text) start();
        else r();
      });
    },
    stop,
  };
}
