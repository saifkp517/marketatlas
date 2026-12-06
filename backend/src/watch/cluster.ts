/**
 * Steps 1-4 of the watch engine as pure in-memory logic, shared by the live engine and
 * previewWatch: prefilter, dedup, cluster, independence gate. No DB, no LLM.
 */
import { randomUUID } from 'node:crypto';
import { dot, normalize } from '../pipeline/stories/vectors';
import { WATCH_CONFIG } from './config';

export interface WatchRules {
  keywords: string[];
  threshold: number;
  minAccounts: number;
  windowMinutes: number;
  examples: number[][];
  negatives: number[][];
}

export interface WPost {
  id: string;
  did: string;
  handle: string;
  uri: string;
  text: string;
  at: Date;
  vec: number[];
  score: number;
  copyOf: string | null;
}

export interface WCluster {
  id: string;
  centroid: number[];
  posts: WPost[];
  firstAt: Date;
  lastAt: Date;
  checkedSize: number | null;
  alerted: boolean;
}

const maxSim = (v: number[], set: number[][]) =>
  set.reduce((m, e) => Math.max(m, dot(v, e)), -1);

/** Step 1. Returns the score (best example cosine) when the post passes, else null. */
export function prefilter(
  r: WatchRules,
  text: string,
  vec: number[],
): number | null {
  const low = text.toLowerCase();
  const kw = r.keywords.some((k) => k && low.includes(k.toLowerCase()));
  const ex = r.examples.length ? maxSim(vec, r.examples) : 0;
  const neg = r.negatives.length ? maxSim(vec, r.negatives) : -1;
  if (r.negatives.length && neg >= ex) return null;
  return kw || (r.examples.length > 0 && ex >= r.threshold) ? ex : null;
}

/**
 * Independence key of an account. Custom-domain handles collapse to their registrable domain
 * (two *.nytimes.com handles count once); *.bsky.social and similar hosted handles stay per DID.
 * TODO: follow-graph check (accounts that mostly repost each other are not independent).
 */
export function independenceKey(did: string, handle: string): string {
  const h = handle.toLowerCase();
  if (
    !h ||
    /\.(bsky\.social|bsky\.app|bsky\.team)$/.test(h) ||
    h === 'handle.invalid'
  )
    return did;
  const parts = h.split('.');
  return parts.length <= 2 ? h : parts.slice(-2).join('.');
}

/** Step 4: count of independent accounts in the cluster within the window ending at `now`. */
export function independentAccounts(
  c: WCluster,
  windowMinutes: number,
  now: Date,
): number {
  const from = now.getTime() - windowMinutes * 60_000;
  const keys = new Set<string>();
  for (const p of c.posts)
    if (p.at.getTime() >= from) keys.add(independenceKey(p.did, p.handle));
  return keys.size;
}

export type AddResult =
  | { kind: 'dropped'; reason: 'prefilter' | 'repeat' }
  | {
      kind: 'added';
      post: WPost;
      cluster: WCluster;
      created: boolean;
      accounts: number;
    };

/** One watch's open clusters. Feed posts in time order. */
export class WatchClusters {
  clusters: WCluster[] = [];

  constructor(readonly rules: WatchRules) {}

  add(p: Omit<WPost, 'id' | 'score' | 'copyOf'>): AddResult {
    const score = prefilter(this.rules, p.text, p.vec);
    if (score === null) return { kind: 'dropped', reason: 'prefilter' };
    const windowMs = this.rules.windowMinutes * 60_000;
    const from = p.at.getTime() - windowMs;
    this.clusters = this.clusters.filter(
      (c) => c.lastAt.getTime() >= from || c.alerted,
    );

    // Step 2: dedup against recent posts of this watch.
    let copyOf: string | null = null;
    for (const c of this.clusters)
      for (const q of c.posts) {
        if (
          q.at.getTime() < from ||
          dot(q.vec, p.vec) < WATCH_CONFIG.copyCosine
        )
          continue;
        if (q.did === p.did) return { kind: 'dropped', reason: 'repeat' };
        copyOf ??= q.id;
      }
    const post: WPost = { ...p, id: randomUUID(), score, copyOf };

    // Step 3: best open cluster in the window, else a new one.
    let best: WCluster | null = null;
    let bestSim: number = WATCH_CONFIG.clusterCosine;
    for (const c of this.clusters) {
      if (c.lastAt.getTime() < from) continue;
      const s = dot(c.centroid, p.vec);
      if (s >= bestSim) [best, bestSim] = [c, s];
    }
    const created = !best;
    const cluster: WCluster = best ?? {
      id: randomUUID(),
      centroid: p.vec,
      posts: [],
      firstAt: p.at,
      lastAt: p.at,
      checkedSize: null,
      alerted: false,
    };
    if (best) {
      const n = best.posts.length;
      best.centroid = normalize(best.centroid.map((x, i) => x * n + p.vec[i]));
      if (p.at > best.lastAt) best.lastAt = p.at;
    } else this.clusters.push(cluster);
    cluster.posts.push(post);
    return {
      kind: 'added',
      post,
      cluster,
      created,
      accounts: independentAccounts(cluster, this.rules.windowMinutes, p.at),
    };
  }
}

/**
 * Prefilter threshold from the embedded examples and negatives: midpoint between the mean
 * example-to-example cosine and the mean example-to-negative cosine, clamped.
 */
export function deriveThreshold(
  examples: number[][],
  negatives: number[][],
): number {
  const c = WATCH_CONFIG;
  if (examples.length < 2 || !negatives.length) return c.thresholdDefault;
  const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
  const pos: number[] = [];
  for (let i = 0; i < examples.length; i++)
    for (let j = i + 1; j < examples.length; j++)
      pos.push(dot(examples[i], examples[j]));
  const neg = examples.flatMap((e) => negatives.map((n) => dot(e, n)));
  const mid = (mean(pos) + mean(neg)) / 2;
  return Math.min(c.thresholdMax, Math.max(c.thresholdMin, mid));
}
