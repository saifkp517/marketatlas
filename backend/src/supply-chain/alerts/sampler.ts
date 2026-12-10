/**
 * Step 0: pick 2–3 representative, non-duplicate headlines and the cluster's median time.
 *
 * Headline-only, like the stories sampler: syndicated copies (duplicate_of set) and titles
 * that normalise to the same text are dropped, then headlines are ranked by closeness to
 * the cluster centroid (title embeddings) so the sample is the event's core, not a tangent.
 * Without embeddings (mock clusters) the earliest distinct headlines are taken.
 */
import type { Cluster, ClusterArticle } from './types';

export const SAMPLER = {
  size: 3,
  /** Two picks closer than this are the same headline reworded; keep one. */
  nearDuplicateCosine: 0.92,
};

export interface Sample {
  articles: ClusterArticle[];
  /** Median of the cluster's article times (all articles, copies included): the event time. */
  medianTs: Date | null;
  clusterSize: number;
}

/** "Qatar's Ras Laffan hit - Reuters" → "qatar s ras laffan hit" */
export const normTitle = (t: string) =>
  t
    .toLowerCase()
    .replace(/\s[-|–—]\s[^-|–—]{2,40}$/, '') // trailing " - Outlet"
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

const dot = (a: number[], b: number[]) =>
  a.reduce((s, x, i) => s + x * b[i], 0);
const norm = (a: number[]) => Math.sqrt(dot(a, a)) || 1;
const cosine = (a: number[], b: number[]) => dot(a, b) / (norm(a) * norm(b));

export function medianTime(articles: ClusterArticle[]): Date | null {
  const ts = articles
    .map((a) => a.ts?.getTime())
    .filter((t): t is number => typeof t === 'number')
    .sort((a, b) => a - b);
  if (!ts.length) return null;
  const mid = Math.floor(ts.length / 2);
  return new Date(ts.length % 2 ? ts[mid] : (ts[mid - 1] + ts[mid]) / 2);
}

export function sample(cluster: Cluster, size = SAMPLER.size): Sample {
  const seen = new Set<string>();
  const distinct = cluster.articles.filter((a) => {
    if (a.duplicateOf) return false;
    const k = normTitle(a.title);
    if (!k || seen.has(k)) return false;
    seen.add(k);
    return true;
  });

  const withVec = distinct.filter((a) => a.embedding?.length);
  let ranked: ClusterArticle[];
  if (withVec.length === distinct.length && withVec.length > 0) {
    const dim = withVec[0].embedding!.length;
    const centroid = new Array<number>(dim).fill(0);
    for (const a of withVec) a.embedding!.forEach((x, i) => (centroid[i] += x));
    ranked = [...withVec].sort(
      (a, b) => cosine(b.embedding!, centroid) - cosine(a.embedding!, centroid),
    );
  } else {
    ranked = [...distinct].sort(
      (a, b) => (a.ts?.getTime() ?? Infinity) - (b.ts?.getTime() ?? Infinity),
    );
  }

  const picked: ClusterArticle[] = [];
  for (const a of ranked) {
    if (picked.length >= size) break;
    const near = picked.some(
      (p) =>
        p.embedding &&
        a.embedding &&
        cosine(p.embedding, a.embedding) >= SAMPLER.nearDuplicateCosine,
    );
    if (!near) picked.push(a);
  }
  return {
    articles: picked,
    medianTs: medianTime(cluster.articles),
    clusterSize: cluster.articles.length,
  };
}
