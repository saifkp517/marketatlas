/**
 * The pure parts of the project Overview: how a story's life is shaped, how much of the daily
 * top 10 is new, and who counts as incident. Ported from the Hormuz analysis notebook; the
 * loading is in overview.ts.
 */

/** A story needs this many headlines before its day-by-day curve says anything. */
export const MIN_SHAPE_HEADLINES = 10;
/** Last day of the lifecycle chart: nothing in the Hormuz data lived past day 5. */
export const LIFECYCLE_DAYS = 5;
/** Size of the daily top list the churn is measured on. */
export const TOP_N = 10;

export type DetailedShape =
  | 'one-day spike'
  | 'slow build'
  | 'revival'
  | 'spike then tail'
  | 'short burst';
export type Behaviour = 'spike' | 'burst' | 'tail';

/**
 * The shape of one story from its headlines per day since the first headline (index = age in
 * days, zero-filled; at least one non-zero count).
 *   one-day spike    70% or more of all headlines on one day
 *   slow build       the peak is not the first day and 30% or more came before it
 *   revival          after the peak and a gap of two days, a day reaches half the peak again
 *   spike then tail  otherwise, if it kept going for more than two days
 *   short burst      otherwise (one or two active days)
 */
export function classifyShape(counts: number[]): DetailedShape {
  const total = counts.reduce((a, b) => a + b, 0);
  const max = Math.max(...counts);
  const peak = counts.indexOf(max);
  if (max / total >= 0.7) return 'one-day spike';
  if (
    peak > 0 &&
    counts.slice(0, peak).reduce((a, b) => a + b, 0) / total >= 0.3
  )
    return 'slow build';
  const after = counts.slice(peak + 1);
  if (after.length > 2 && Math.max(...after.slice(2)) >= 0.5 * max)
    return 'revival';
  return counts.filter((c) => c > 0).length > 2
    ? 'spike then tail'
    : 'short burst';
}

/** The three behaviours the Overview shows: slow builds, revivals and spike-then-tail are one long tail. */
export function behaviourOf(shape: DetailedShape): Behaviour {
  if (shape === 'one-day spike') return 'spike';
  if (shape === 'short burst') return 'burst';
  return 'tail';
}

export const BEHAVIOURS: { id: Behaviour; label: string }[] = [
  { id: 'spike', label: 'One-day spike' },
  { id: 'burst', label: 'Short burst' },
  { id: 'tail', label: 'Long tail' },
];

export interface LifecycleBehaviour {
  id: Behaviour;
  label: string;
  /** Stories of this behaviour. */
  stories: number;
  /**
   * Mean over the stories of each day's headlines as a share of the story's peak day, for days
   * 0..LIFECYCLE_DAYS since the first headline.
   */
  curve: number[];
}

const DAY_MS = 86_400_000;
const utcDay = (ms: number) => Math.floor(ms / DAY_MS);

/** Headlines per day since the story's first headline, zero-filled. Times in ms. */
export function dailyCurve(times: number[]): number[] {
  const first = utcDay(Math.min(...times));
  const out = new Array<number>(utcDay(Math.max(...times)) - first + 1).fill(0);
  for (const t of times) out[utcDay(t) - first]++;
  return out;
}

/** Group the stories with enough headlines by behaviour and average their normalized curves. */
export function lifecycle(storyTimes: number[][]): {
  behaviours: LifecycleBehaviour[];
  shaped: number;
} {
  const groups = new Map<Behaviour, number[][]>();
  let shaped = 0;
  for (const times of storyTimes) {
    if (times.length < MIN_SHAPE_HEADLINES) continue;
    const counts = dailyCurve(times);
    const peak = Math.max(...counts);
    const b = behaviourOf(classifyShape(counts));
    const norm = Array.from(
      { length: LIFECYCLE_DAYS + 1 },
      (_, age) => (counts[age] ?? 0) / peak,
    );
    groups.set(b, [...(groups.get(b) ?? []), norm]);
    shaped++;
  }
  return {
    shaped,
    behaviours: BEHAVIOURS.map(({ id, label }) => {
      const rows = groups.get(id) ?? [];
      return {
        id,
        label,
        stories: rows.length,
        curve: Array.from({ length: LIFECYCLE_DAYS + 1 }, (_, age) =>
          rows.length ? rows.reduce((s, r) => s + r[age], 0) / rows.length : 0,
        ),
      };
    }),
  };
}

/**
 * Share of each day's top list that was not in the previous day's: one entry per day, null for
 * the first day or a day with nothing ranked.
 */
export function churn(tops: (Set<string> | null)[]): (number | null)[] {
  return tops.map((today, i) => {
    const before = tops[i - 1];
    if (!today || !today.size || !before) return null;
    let fresh = 0;
    for (const id of today) if (!before.has(id)) fresh++;
    return fresh / today.size;
  });
}

/** A headline counts as incident when its label is incident and a human set it or the model was at least this sure. */
export const INCIDENT_CONFIDENCE = 0.7;

export function median(values: number[]): number | null {
  if (!values.length) return null;
  const v = [...values].sort((a, b) => a - b);
  const m = v.length >> 1;
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
}
