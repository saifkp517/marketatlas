// The coverage model. Everything the figure shows (pen height, ink colour, readout) comes from here.

import { scenarioAt } from "./scenarios";

// The paper is drawn in "chart units": every scenario's usual level sits at BASELINE, and its
// spike rises to BASELINE × (current / usual), so the jump height is proportional to the surge.
export const TOPIC = "COVERAGE · ARTICLES / DAY"; // engraved on the base plate
export const BASELINE = 9; // chart units at a scenario's usual coverage
export const SIGMA = 6.9; // chart units: the day-to-day spread the alert line is set against
export const PEAK = 38; // tallest the ruler is drawn for (see geometry)
export const Z_ALERT = 3; // alert line, in spreads above usual
export const MIN_STORIES = 5; // never alert on fewer stories than this
export const WINDOW_DAYS = 30; // days of history on the paper
export const DAY_SECONDS = 0.4; // one day of coverage per 0.4 s of drum travel
export const EVERY_DAYS = 50; // 50 days × 0.4 s = an idle spike every 20 s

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

// The day offset within a spike where the pen crosses the alert line going up.
// Every scenario's peak clears the line (smallest surge is 3.4× usual = 30.6 > 29.7).
function solve(from: number, to: number, rising: boolean, share: number) {
  let low = from;
  let high = to;
  for (let step = 0; step < 40; step++) {
    const mid = (low + high) / 2;
    if (pulse(mid) >= share === rising) high = mid;
    else low = mid;
  }
  return (low + high) / 2;
}
const crossCache = new Map<number, number>();
export const crossUp = (spike: Spike) => {
  const peak = peakOf(spike);
  let day = crossCache.get(peak);
  if (day === undefined) {
    day = solve(0, RISE, true, Math.min(0.999, (THRESHOLD - BASELINE) / (peak - BASELINE)));
    crossCache.set(peak, day);
  }
  return day;
};

/** Small, slow day-to-day wobble around the baseline (±1.6 stories). */
export function wobble(day: number) {
  return 0.8 * Math.sin(day * 1.37 + 0.4) + 0.5 * Math.sin(day * 2.91 + 1.9) + 0.3 * Math.sin(day * 5.17 + 0.7);
}

export interface Spike {
  start: number; // day the coverage starts to climb
  scenario: number; // index into SCENARIOS
}

/** Chart height of a spike: proportional to how far above usual its coverage is. */
export const peakOf = (spike: Spike) => {
  const s = scenarioAt(spike.scenario);
  return Math.min(43, BASELINE * (s.current / s.baseline));
};

/** Real article count to show for a chart height, in this spike's own scale. */
export const articlesAt = (chart: number, scenario: number) => {
  const s = scenarioAt(scenario);
  return Math.max(0, Math.round((chart / BASELINE) * s.baseline));
};

export function storiesAt(day: number, spikes: Spike[]) {
  let share = 0;
  let height = 0;
  for (const spike of spikes) {
    const p = pulse(day - spike.start);
    share = Math.max(share, p);
    height = Math.max(height, (peakOf(spike) - BASELINE) * p);
  }
  return BASELINE + wobble(day) * (1 - share) + height;
}

/** The pen is amber from the moment it crosses z 3 until the spike has settled back to flat. */
export function inkIsAmber(day: number, spikes: Spike[]) {
  return spikes.some((spike) => {
    const since = day - spike.start;
    return since >= crossUp(spike) && since < SPIKE_DAYS;
  });
}

/** Day ranges of amber ink, for drawing the record. */
export const amberSpan = (spike: Spike): [number, number] => [spike.start + crossUp(spike), spike.start + SPIKE_DAYS];

export type Phase = "Quiet" | "Spiking";

/** Spiking from the moment the needle starts to jump until it has settled, else Quiet. */
export function phaseAt(day: number, spikes: Spike[]): Phase {
  return spikes.some((spike) => day - spike.start >= 0 && day - spike.start < SPIKE_DAYS) ? "Spiking" : "Quiet";
}
