/** Small vector helpers. Centroids are unit length, so cosine is a dot product. */

export const EMBED_DIM = 384;

export function dot(a: number[], b: number[]): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
}

export function normalize(v: number[]): number[] {
  const n = Math.sqrt(dot(v, v));
  return n === 0 ? v.slice() : v.map((x) => x / n);
}

export interface Decayed {
  centroid: number[];
  weight: number;
  updatedAt: Date;
}

const HOUR_MS = 3_600_000;
const halve = (ms: number, halfLifeHours: number) =>
  Math.pow(0.5, ms / HOUR_MS / halfLifeHours);

/**
 * Fold article `v` (published at `ts`) into a time-decayed unit centroid.
 * In order:        decay = 0.5^((ts - updatedAt)/half_life);  w' = w*decay + 1
 *                  centroid = normalize(centroid*w*decay + v)
 * Out of order (ts < updatedAt): decay = 1 and v counts 0.5^((updatedAt - ts)/half_life)
 *                  instead of 1; updatedAt does not move back.
 */
export function decayBlend(
  s: Decayed,
  v: number[],
  ts: Date,
  halfLifeHours: number,
): Decayed {
  const late = ts.getTime() < s.updatedAt.getTime();
  const decay = late
    ? 1
    : halve(ts.getTime() - s.updatedAt.getTime(), halfLifeHours);
  const vw = late
    ? halve(s.updatedAt.getTime() - ts.getTime(), halfLifeHours)
    : 1;
  const w = s.weight * decay;
  return {
    centroid: normalize(s.centroid.map((c, i) => c * w + v[i] * vw)),
    weight: w + vw,
    updatedAt: late ? s.updatedAt : ts,
  };
}

/** Merge two stories' centroids at their later timestamp, each weighted by its decayed weight. */
export function decayMerge(
  a: Decayed,
  b: Decayed,
  halfLifeHours: number,
): Decayed {
  const t = Math.max(a.updatedAt.getTime(), b.updatedAt.getTime());
  const wa = a.weight * halve(t - a.updatedAt.getTime(), halfLifeHours);
  const wb = b.weight * halve(t - b.updatedAt.getTime(), halfLifeHours);
  return {
    centroid: normalize(a.centroid.map((c, i) => c * wa + b.centroid[i] * wb)),
    weight: wa + wb,
    updatedAt: new Date(t),
  };
}

/** pgvector text form, usable as `$1::vector`. */
export const toSql = (v: number[]): string => `[${v.join(',')}]`;

/** pgvector comes back from node-postgres as the string "[0.1,0.2,...]". */
export const fromSql = (s: string): number[] => JSON.parse(s) as number[];
