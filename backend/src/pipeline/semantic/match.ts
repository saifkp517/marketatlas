/**
 * Semantic matching: is a headline about one of a project's buckets? Pure, no I/O.
 *
 * For headline embedding h and bucket b:
 *   simPos = max cosine(h, b.examples), simNeg = max cosine(h, b.negatives)
 *   keep in b  iff  (keyword hit in the title OR simPos >= b.threshold) AND simPos > simNeg
 * A headline may match several buckets; the one with the highest simPos is its primary.
 * Negatives are "close but off topic" headlines, so the second clause stops a bucket from
 * swallowing its neighbours even when a keyword hits.
 */
import { dot, normalize } from '../stories/vectors';

/** Every number of semantic projects (matching and creation) in one place. */
export const SEMANTIC_CONFIG = {
  /** Per-bucket threshold is clamped into this range. */
  thresholdMin: 0.45,
  thresholdMax: 0.8,
  /** Buckets the intent is split into. */
  bucketsMin: 3,
  bucketsMax: 8,
  /** Headlines wanted per bucket from the web-search step; fewer only warns (keywords still match). */
  examplesMin: 5,
  examplesMax: 20,
  negativesMin: 3,
  negativesMax: 10,
  /** OpenAI embeddings take at most 2048 inputs per request. */
  embedBatch: 2000,
  /** One Sonnet call with web search writes the whole project (buckets + real headlines). */
  intentModel: 'claude-sonnet-5-5',
  intentTimeoutMs: 300_000,
};

export interface BucketVectors {
  id: string;
  keywords: string[];
  threshold: number;
  /** Unit vectors. */
  examples: number[][];
  negatives: number[][];
}

export interface BucketHit {
  bucketId: string;
  simPos: number;
  simNeg: number;
  keywordHit: boolean;
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Case-insensitive, whole-word: "ECDSA" hits "ECDSA broken" but not "ECDSAx". Null if no keywords. */
export function keywordRegex(keywords: string[]): RegExp | null {
  const ks = keywords.map((k) => k.trim()).filter(Boolean);
  if (!ks.length) return null;
  return new RegExp(
    `(?<![\\p{L}\\p{N}])(?:${ks.map(escape).join('|')})(?![\\p{L}\\p{N}])`,
    'iu',
  );
}

const maxSim = (h: number[], vs: number[][]) =>
  vs.reduce((m, v) => Math.max(m, dot(h, v)), -1);

/** A bucket prepared once (keyword regex built, vectors unit length) and reused per headline. */
export interface PreparedBucket extends BucketVectors {
  re: RegExp | null;
}

export function prepareBuckets(bs: BucketVectors[]): PreparedBucket[] {
  return bs.map((b) => ({
    ...b,
    examples: b.examples.map(normalize),
    negatives: b.negatives.map(normalize),
    re: keywordRegex(b.keywords),
  }));
}

/** Buckets this headline belongs to, best (primary) first. Empty = drop the headline. */
export function matchHeadline(
  title: string,
  embedding: number[],
  buckets: PreparedBucket[],
): BucketHit[] {
  const h = normalize(embedding);
  const out: BucketHit[] = [];
  for (const b of buckets) {
    if (!b.examples.length) continue;
    const simPos = maxSim(h, b.examples);
    const simNeg = maxSim(h, b.negatives);
    const keywordHit = Boolean(b.re?.test(title));
    if ((keywordHit || simPos >= b.threshold) && simPos > simNeg)
      out.push({ bucketId: b.id, simPos, simNeg, keywordHit });
  }
  return out.sort((a, b) => b.simPos - a.simPos);
}

/**
 * A bucket's threshold from its labeled headlines: midway between how alike the examples are
 * (mean pairwise cosine) and how close the nearest negative gets to an example, clamped.
 * Without negatives the example mean alone is used; with < 2 examples, thresholdMax.
 */
export function bucketThreshold(
  examples: number[][],
  negatives: number[][],
): number {
  const ex = examples.map(normalize);
  const neg = negatives.map(normalize);
  const { thresholdMin: lo, thresholdMax: hi } = SEMANTIC_CONFIG;
  if (ex.length < 2) return hi;
  let sum = 0;
  let n = 0;
  for (let i = 0; i < ex.length; i++)
    for (let j = i + 1; j < ex.length; j++) {
      sum += dot(ex[i], ex[j]);
      n++;
    }
  const meanEx = sum / n;
  const maxNeg = neg.length
    ? Math.max(...neg.map((v) => maxSim(v, ex)))
    : meanEx;
  return Math.min(hi, Math.max(lo, (meanEx + maxNeg) / 2));
}
