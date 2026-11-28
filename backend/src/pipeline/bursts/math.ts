/** Pure maths for burst detection: Poisson tail, CUSUM, seasonal baselines. No I/O. */
import { BURST_CONFIG, BurstConfig } from './config';

// ------------------------------------------------------------------- Poisson
/**
 * P(X >= k) for X ~ Poisson(lambda): the chance of seeing at least k by luck alone.
 * The upper tail is summed directly (not 1 - CDF), so tiny values keep their precision.
 */
export function poissonLuck(lambda: number, k: number): number {
  if (k <= 0) return 1;
  if (lambda <= 0) return 0;
  let logTerm = -lambda + k * Math.log(lambda);
  for (let j = 2; j <= k; j++) logTerm -= Math.log(j); // - ln(k!)
  let term = Math.exp(logTerm);
  let sum = 0;
  const stop = Math.max(k, lambda) + 40 * Math.sqrt(lambda + 1) + 50;
  for (let i = k; i < stop; i++) {
    sum += term;
    term *= lambda / (i + 1);
    if (term < sum * 1e-17) break;
  }
  return Math.min(1, sum);
}

// --------------------------------------------------------------------- CUSUM
export interface CusumResult {
  /** New score to store (0 after a fire). */
  score: number;
  fired: boolean;
  /** The score that crossed the limit (equals `score` when not fired). */
  reached: number;
  slack: number;
  limit: number;
}

export function cusumStep(
  score: number,
  count: number,
  expected: number,
  cfg: BurstConfig = BURST_CONFIG,
): CusumResult {
  const sd = Math.sqrt(Math.max(expected, 0));
  const slack = Math.max(cfg.slackFloor, cfg.slackSigma * sd);
  const limit = Math.max(cfg.limitFloor, cfg.limitSigma * sd);
  const reached = Math.max(0, score + count - expected - slack);
  const fired = reached >= limit;
  return { score: fired ? 0 : reached, fired, reached, slack, limit };
}

// ------------------------------------------------------------------ baseline
export type BaselineMode = 'flat' | 'hour' | 'hour_weekday';

export interface Baseline {
  mode: BaselineMode;
  /** Mean articles per 15-min slice. */
  level: number;
  /** 24 factors, UTC hour of day (all 1 when mode is flat). */
  hour: number[];
  /** 7 factors, UTC weekday, Sunday = 0 (null unless mode is hour_weekday). */
  weekday: number[] | null;
}

export interface Slice {
  t: Date;
  count: number;
}

const SLICE_MS = 15 * 60_000;
export const floorSlice = (t: Date) =>
  new Date(Math.floor(t.getTime() / SLICE_MS) * SLICE_MS);

/** Bucket mean over overall mean, both smoothed with +k pseudo-observations. */
function factors(
  slices: Slice[],
  buckets: number,
  of: (t: Date) => number,
  k: number,
): number[] {
  const sum = new Array<number>(buckets).fill(0);
  const n = new Array<number>(buckets).fill(0);
  let total = 0;
  for (const s of slices) {
    const b = of(s.t);
    sum[b] += s.count;
    n[b]++;
    total += s.count;
  }
  const overall = (total + k) / (slices.length + k);
  return sum.map((v, b) => (v + k) / (n[b] + k) / overall);
}

export interface Fit extends Baseline {
  daysOfData: number;
  slicesUsed: number;
}

/**
 * Fit level x hourOfDay x weekday from per-slice counts (ok slices only, zeros included).
 * Under minDaysForWeekday days of data there is no weekday factor, under minDaysForHour no hour factor.
 */
export function fitBaseline(
  slices: Slice[],
  cfg: BurstConfig = BURST_CONFIG,
): Fit {
  const n = slices.length;
  const level = n ? slices.reduce((s, x) => s + x.count, 0) / n : 0;
  const times = slices.map((s) => s.t.getTime());
  const days = n
    ? (Math.max(...times) - Math.min(...times) + SLICE_MS) / 864e5
    : 0;
  const flat = new Array<number>(24).fill(1);
  const base = { level, daysOfData: days, slicesUsed: n };
  if (days < cfg.minDaysForHour)
    return { ...base, mode: 'flat', hour: flat, weekday: null };
  const hour = factors(slices, 24, (t) => t.getUTCHours(), cfg.smoothing);
  if (days < cfg.minDaysForWeekday)
    return { ...base, mode: 'hour', hour, weekday: null };
  const weekday = factors(slices, 7, (t) => t.getUTCDay(), cfg.smoothing);
  return { ...base, mode: 'hour_weekday', hour, weekday };
}

/** Expected articles in the 15-min slice starting at t. */
export function expectedAt(
  b: Baseline,
  t: Date,
  cfg: BurstConfig = BURST_CONFIG,
): number {
  const e =
    b.level *
    b.hour[t.getUTCHours()] *
    (b.weekday ? b.weekday[t.getUTCDay()] : 1);
  return Math.max(cfg.projectExpectedFloor, e);
}

/** Expected articles for one story in the slice at t, from its EWMA and the project's hour factors. */
export function storyExpectedAt(
  ewma: number,
  b: Baseline,
  t: Date,
  cfg: BurstConfig = BURST_CONFIG,
): number {
  return Math.max(cfg.storyExpectedFloor, ewma) * b.hour[t.getUTCHours()];
}

export const ewmaStep = (
  ewma: number,
  count: number,
  cfg: BurstConfig = BURST_CONFIG,
) => cfg.ewmaAlpha * count + (1 - cfg.ewmaAlpha) * ewma;

/** The slice starts in the window ending at (and including) `end`, oldest first. */
export function windowSlices(end: Date, n: number): Date[] {
  return Array.from(
    { length: n },
    (_, i) => new Date(end.getTime() - (n - 1 - i) * SLICE_MS),
  );
}

/** Spike test on a window: fires on low luck and enough articles. */
export function spikeCheck(
  observed: number,
  expected: number,
  cfg: BurstConfig = BURST_CONFIG,
): { fired: boolean; luck: number } {
  const luck = poissonLuck(expected, observed);
  return {
    fired: observed >= cfg.spikeMinObserved && luck < cfg.spikeLuck,
    luck,
  };
}
