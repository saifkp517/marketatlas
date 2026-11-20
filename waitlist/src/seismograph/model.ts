// The coverage model. Everything the figure shows (pen height, ink colour, readout) comes from here.

export const TOPIC = "STRAIT OF HORMUZ · ENERGY";
export const BASELINE = 9; // stories/day, trailing 30-day mean
export const SIGMA = 6.9; // stories/day, trailing 30-day standard deviation
export const PEAK = 38; // stories on the spike day
export const Z_ALERT = 3; // alert threshold
export const MIN_STORIES = 5; // never alert on fewer stories than this
export const WINDOW_DAYS = 30; // days of history on the paper
export const DAY_SECONDS = 0.4; // one day of coverage per 0.4 s of drum travel
export const EVERY_DAYS = 20; // 20 days × 0.4 s = a spike every 8 s

export const zOf = (stories: number) => (stories - BASELINE) / SIGMA;
export const THRESHOLD = BASELINE + Z_ALERT * SIGMA; // 29.7 stories
export const alerting = (stories: number) => zOf(stories) >= Z_ALERT && stories >= MIN_STORIES;

const RISE = 1.4; // days from baseline to peak
const HOLD = 0.35; // days at the peak
const FALL = 2.8; // days back to baseline
export const SPIKE_DAYS = RISE + HOLD + FALL;

const ease = (t: number) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));

/** 0..1 share of the spike, `since` days after it starts. */
export function pulse(since: number) {
  if (since <= 0 || since >= SPIKE_DAYS) return 0;
  if (since < RISE) return ease(since / RISE);
  if (since < RISE + HOLD) return 1;
  return 1 - ease((since - RISE - HOLD) / FALL);
}

// The day offsets within a spike where the pen crosses the threshold going up and comes back down.
const SHARE = (THRESHOLD - BASELINE) / (PEAK - BASELINE);
function solve(from: number, to: number, rising: boolean) {
  let low = from;
  let high = to;
  for (let step = 0; step < 40; step++) {
    const mid = (low + high) / 2;
    if (pulse(mid) >= SHARE === rising) high = mid;
    else low = mid;
  }
  return (low + high) / 2;
}
export const CROSS_UP = solve(0, RISE, true);
export const CROSS_DOWN = solve(RISE + HOLD, SPIKE_DAYS, false);

/** Small, slow day-to-day wobble around the baseline (±1.6 stories). */
export function wobble(day: number) {
  return 0.8 * Math.sin(day * 1.37 + 0.4) + 0.5 * Math.sin(day * 2.91 + 1.9) + 0.3 * Math.sin(day * 5.17 + 0.7);
}

export interface Spike {
  start: number; // day the coverage starts to climb
}

export function storiesAt(day: number, spikes: Spike[]) {
  let share = 0;
  for (const spike of spikes) share = Math.max(share, pulse(day - spike.start));
  return BASELINE + wobble(day) * (1 - share) + (PEAK - BASELINE) * share;
}

/** The pen is amber from the moment it crosses z 3 until the spike has settled back to flat. */
export function inkIsAmber(day: number, spikes: Spike[]) {
  return spikes.some((spike) => {
    const since = day - spike.start;
    return since >= CROSS_UP && since < SPIKE_DAYS;
  });
}

/** Day ranges of amber ink, for drawing the record. */
export const amberSpan = (spike: Spike): [number, number] => [spike.start + CROSS_UP, spike.start + SPIKE_DAYS];
