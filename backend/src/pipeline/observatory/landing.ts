/**
 * The Story Observatory landing: every story active in the range as a replayable object.
 *
 * Sent per story: its arrival-time headlines (minute offset, publisher, original-or-copy), its
 * founding headline, a stable colour, its merge (if any), and its shape over time (drift from the
 * founding headline and coherence, recomputed whenever it gained an original headline). The
 * frontend derives every lifecycle, momentum, share, survival and coverage view for a frame t
 * from the headlines with time < t only. Sent per frame: the similarity network of the stories
 * active at the frame's end, computed from the embeddings of headlines before it.
 *
 * No future leakage by construction: a story's identity at t follows only merges done by t
 * (identity.ts), its centroid at t averages only headlines before t, and its colour is picked
 * when it first appears from the stories alive at that moment.
 */
import type { Pool } from 'pg';
import {
  insufficient,
  meta,
  type Insufficient,
  type Meta,
  type Window,
} from '../analytics/window';
import { HOUR_MS, OBS } from './config';
import { corpusOf, hourlyCoverage, type Corpus, type Headline } from './corpus';
import { storyAt } from './identity';
import { VecSum, dot } from './vec';

type Q = Pick<Pool, 'query'>;
const MIN = 60_000;

export interface ObsStory {
  id: string;
  title: string;
  url: string;
  source: string;
  /** Colour slot 0..OBS.colors-1, fixed for the story's whole life. */
  color: number;
  /** Pool index of the story it was merged into, and when (minutes from origin); else null. */
  mergedInto: number | null;
  mergedAt: number | null;
  /** Its headlines by arrival, oldest first: minutes from origin, publisher index, 1 = original. */
  at: number[];
  src: number[];
  orig: number[];
  /** [minute, drift x1000, coherence x1000, originals] after each change, as of that minute. */
  shape: [number, number, number, number][];
}

export interface NetworkFrame {
  /** Frame index. */
  k: number;
  /** [pool index, headlines as of the frame, headlines in the last inactiveHours]. */
  nodes: [number, number, number][];
  /** [pool index, pool index, cosine x1000]. */
  edges: [number, number, number][];
}

export interface LeadLagCheck {
  label: string;
  met: boolean;
  detail: string;
}

export interface ObservatoryResult {
  status: 'ready';
  meta: Meta;
  frame: {
    /** Start of bucket 0 (ISO); every minute offset counts from here. */
    origin: string;
    bucketHours: number;
    /** Bucket index of the first frame; frame k ends at the end of bucket firstBucket + k. */
    firstBucket: number;
    frames: number;
    /** End of the last frame (the project's now). */
    asOf: string;
  };
  /** Hourly from origin: files ingested, files GDELT did not have, files expected. */
  coverage: {
    ok: number[];
    missing: number[];
    expected: number[];
    recorded: boolean;
  };
  /** All headlines of the project per bucket from origin (the share denominator). */
  totals: number[];
  sources: string[];
  stories: ObsStory[];
  network: {
    edgeMin: number;
    topK: number;
    maxNodes: number;
    frames: NetworkFrame[];
  };
  leadLag: { status: 'insufficient'; need: string; checks: LeadLagCheck[] };
  reconstruction: {
    id: string;
    title: string;
    mergedAt: string;
    recovered: number;
    expected: number | null;
    exact: boolean;
  }[];
  config: {
    inactiveHours: number;
    attachCapHours: number;
    minQuietCoverage: number;
    colors: number;
  };
}

export function frameHoursFor(spanMs: number): number {
  return (
    OBS.frameHours.find((h) => spanMs / (h * HOUR_MS) <= OBS.maxFrames) ??
    OBS.frameHours[OBS.frameHours.length - 1]
  );
}

/**
 * Colour slot per story, assigned when each story first appears: the slot used by the fewest
 * stories that had a headline in the last colorAliveHours, ties to the slot unused the longest.
 * Depends only on headlines up to each story's first one, so playback never repaints a story.
 */
export function assignColors(
  headlines: Pick<Headline, 'ts' | 'story'>[],
  slots: number = OBS.colors,
  aliveMs: number = OBS.colorAliveHours * HOUR_MS,
): Map<string, number> {
  const color = new Map<string, number>();
  const last = new Map<string, number>();
  const lastUse = Array<number>(slots).fill(-Infinity);
  for (const h of headlines) {
    if (!color.has(h.story)) {
      const load = Array<number>(slots).fill(0);
      for (const [s, t] of last) if (h.ts - t < aliveMs) load[color.get(s)!]++;
      let best = 0;
      for (let c = 1; c < slots; c++)
        if (
          load[c] < load[best] ||
          (load[c] === load[best] && lastUse[c] < lastUse[best])
        )
          best = c;
      color.set(h.story, best);
      lastUse[best] = h.ts;
    }
    last.set(h.story, h.ts);
  }
  return color;
}

interface Arrival {
  id: string;
  items: Headline[];
}

/** Identity groups at time t: root -> arrival stories in it. */
function groupsAt(
  c: Corpus,
  ids: Iterable<string>,
  t: number,
): Map<string, string[]> {
  const g = new Map<string, string[]>();
  for (const id of ids) {
    const r = storyAt(c.merges, id, t);
    const list = g.get(r);
    if (list) list.push(id);
    else g.set(r, [id]);
  }
  return g;
}

/** Count of sorted `times` in [from, to). */
function countIn(times: number[], from: number, to: number): number {
  const lb = (x: number) => {
    let lo = 0;
    let hi = times.length;
    while (lo < hi) {
      const m = (lo + hi) >> 1;
      if (times[m] < x) lo = m + 1;
      else hi = m;
    }
    return lo;
  };
  return lb(to) - lb(from);
}

/**
 * Similarity network at time t over the stories active then (identity at t, 2+ headlines,
 * a headline within inactiveHours). Centroids average only headlines before t.
 */
export function networkAt(
  c: Corpus,
  byStory: Map<string, Arrival>,
  t: number,
  indexOf: Map<string, number>,
  dim: number,
): Omit<NetworkFrame, 'k'> {
  const cfg = OBS.network;
  const since = t - OBS.inactiveHours * HOUR_MS;
  const alive = [...byStory.values()].filter((a) => a.items[0].ts < t);
  const groups = groupsAt(
    c,
    alive.map((a) => a.id),
    t,
  );
  const cands: { root: string; n: number; recent: number }[] = [];
  for (const [root, members] of groups) {
    let n = 0;
    let recent = 0;
    let last = -Infinity;
    for (const m of members) {
      const times = byStory.get(m)!.items.map((h) => h.ts);
      n += countIn(times, -Infinity, t);
      recent += countIn(times, since, t);
      const k = countIn(times, -Infinity, t);
      if (k) last = Math.max(last, times[k - 1]);
    }
    if (n >= cfg.minHeadlines && last >= since && indexOf.has(root))
      cands.push({ root, n, recent });
  }
  cands.sort(
    (a, b) => b.recent - a.recent || b.n - a.n || a.root.localeCompare(b.root),
  );
  const picked = cands.slice(0, cfg.maxNodes);
  const cents = picked.map((p) => {
    const s = new VecSum(dim);
    for (const m of groups.get(p.root)!)
      for (const h of byStory.get(m)!.items)
        if (h.ts < t && h.emb) s.add(h.emb);
    return s.centroid();
  });
  const pairs: { i: number; j: number; sim: number }[] = [];
  for (let i = 0; i < picked.length; i++)
    for (let j = i + 1; j < picked.length; j++) {
      const a = cents[i];
      const b = cents[j];
      if (!a || !b) continue;
      const sim = dot(a, b);
      if (sim >= cfg.edgeMin) pairs.push({ i, j, sim });
    }
  // keep an edge when it is among the topK strongest of either end
  const keep = new Set<number>();
  for (let i = 0; i < picked.length; i++)
    pairs
      .map((p, x) => ({ p, x }))
      .filter(({ p }) => p.i === i || p.j === i)
      .sort((a, b) => b.p.sim - a.p.sim)
      .slice(0, cfg.topK)
      .forEach(({ x }) => keep.add(x));
  return {
    nodes: picked.map((p) => [indexOf.get(p.root)!, p.n, p.recent]),
    edges: pairs
      .filter((_, x) => keep.has(x))
      .map((p) => {
        const a = indexOf.get(picked[p.i].root)!;
        const b = indexOf.get(picked[p.j].root)!;
        return [Math.min(a, b), Math.max(a, b), Math.round(p.sim * 1000)] as [
          number,
          number,
          number,
        ];
      }),
  };
}

/** Why a lead-lag matrix is (not) supported, measured on the stories as of asOf. */
export function leadLagChecks(
  c: Corpus,
  asOf: number,
): ObservatoryResult['leadLag'] {
  const cfg = OBS.leadLag;
  const known = c.headlines.filter((h) => h.ts < asOf);
  const spans = new Map<string, { n: number; first: number; last: number }>();
  for (const h of known) {
    const r = storyAt(c.merges, h.story, asOf);
    const s = spans.get(r);
    if (s) {
      s.n++;
      s.last = Math.max(s.last, h.ts);
      s.first = Math.min(s.first, h.ts);
    } else spans.set(r, { n: 1, first: h.ts, last: h.ts });
  }
  const big = [...spans.values()].filter((s) => s.n >= cfg.minHeadlines);
  let pairs = 0;
  for (let i = 0; i < big.length; i++)
    for (let j = i + 1; j < big.length; j++) {
      const overlap =
        Math.min(big[i].last, big[j].last) -
        Math.max(big[i].first, big[j].first);
      if (overlap >= cfg.minOverlapHours * HOUR_MS) pairs++;
    }
  const longest = Math.max(0, ...big.map((s) => (s.last - s.first) / HOUR_MS));
  const checks: LeadLagCheck[] = [
    {
      label: 'Testable story pairs',
      met: pairs >= cfg.minPairs,
      detail: `${pairs} pairs of stories with ${cfg.minHeadlines}+ headlines each overlap by ${cfg.minOverlapHours}h or more; at least ${cfg.minPairs} are needed.`,
    },
    {
      label: 'Groupings that outlast the lags tested',
      met: longest >= cfg.minSpanHours,
      detail: `Testing lags up to ±${cfg.maxLagHours}h needs groupings spanning ${cfg.minSpanHours}h or more. Stories stop taking new headlines ${OBS.attachCapHours}h after their first one (attach cap); the longest here spans ${Math.round(longest)}h. Persistent groupings (storylines) are not built.`,
    },
    {
      label: 'Validated cluster purity',
      met: false,
      detail:
        'No labelled sample measures whether a story holds one development only; large stories are known to absorb follow-ups (see drift on each story page).',
    },
  ];
  return {
    status: 'insufficient',
    need: 'persistent, validated story groupings with enough overlapping history to estimate which coverage moves first',
    checks,
  };
}

/** Pure: the landing for a window over a loaded corpus. */
export function buildObservatory(
  c: Corpus,
  w: Window,
): ObservatoryResult | Insufficient {
  const asOf = w.to.getTime();
  const known = c.headlines.filter((h) => h.ts < asOf);
  if (!known.length)
    return insufficient('clustered headlines before the end of the range');

  const bucketHours = frameHoursFor(asOf - w.from.getTime());
  const B = bucketHours * HOUR_MS;
  const from = Math.floor(w.from.getTime() / B) * B;
  if (!known.some((h) => h.ts >= from))
    return insufficient('headlines in this time range');

  // Pool: stories with a headline in the range or active when it starts, plus merge partners.
  const byStory = new Map<string, Arrival>();
  for (const h of known) {
    const a = byStory.get(h.story);
    if (a) a.items.push(h);
    else byStory.set(h.story, { id: h.story, items: [h] });
  }
  const lookback = from - OBS.inactiveHours * HOUR_MS;
  const inPool = new Set<string>();
  for (const a of byStory.values())
    if (a.items[a.items.length - 1].ts >= lookback) inPool.add(a.id);
  for (let changed = true; changed;) {
    changed = false;
    for (const [id, m] of c.merges) {
      if (m.at >= asOf || !byStory.has(id) || !byStory.has(m.into)) continue;
      if (inPool.has(id) !== inPool.has(m.into)) {
        inPool.add(id);
        inPool.add(m.into);
        changed = true;
      }
    }
  }
  const pool = [...inPool]
    .map((id) => byStory.get(id)!)
    .sort((a, b) => a.items[0].ts - b.items[0].ts || a.id.localeCompare(b.id));
  const indexOf = new Map(pool.map((a, i) => [a.id, i]));
  const origin = Math.floor(pool[0].items[0].ts / B) * B;
  const buckets = Math.ceil((asOf - origin) / B);
  const firstBucket = Math.max(0, Math.round((from - origin) / B));
  const frames = buckets - firstBucket;
  const bucketEnd = (b: number) => Math.min(origin + (b + 1) * B, asOf);

  const colors = assignColors(known);
  const sources: string[] = [];
  const srcIdx = new Map<string, number>();
  const sIdx = (s: string) => {
    let i = srcIdx.get(s);
    if (i === undefined) {
      i = sources.push(s) - 1;
      srcIdx.set(s, i);
    }
    return i;
  };

  // Shape over time: after each bucket in which a story (identity at the bucket end) gained an
  // original headline or absorbed another story, its drift from the founding headline and its
  // coherence, from the originals before the bucket end.
  const dim = c.dim;
  const shape = new Map<string, ObsStory['shape']>();
  const sums = new Map<string, VecSum>();
  const anchor = new Map<string, Float32Array>();
  for (const a of pool) {
    const f = a.items.find((h) => h.emb);
    if (f?.emb) anchor.set(a.id, f.emb);
  }
  const byBucket = new Map<number, Headline[]>();
  for (const a of pool)
    for (const h of a.items) {
      const b = Math.floor((h.ts - origin) / B);
      const list = byBucket.get(b);
      if (list) list.push(h);
      else byBucket.set(b, [h]);
    }
  const mergeBucket = new Map<number, string[]>();
  for (const [id, m] of c.merges)
    if (inPool.has(id) && m.at < asOf) {
      const b = Math.floor((m.at - origin) / B);
      mergeBucket.set(b, [...(mergeBucket.get(b) ?? []), id]);
    }
  if (dim > 0)
    for (let b = 0; b < buckets; b++) {
      const t = bucketEnd(b);
      const touched = new Set<string>();
      for (const h of byBucket.get(b) ?? []) {
        if (!h.emb) continue;
        let s = sums.get(h.story);
        if (!s) sums.set(h.story, (s = new VecSum(dim)));
        s.add(h.emb);
        touched.add(storyAt(c.merges, h.story, t));
      }
      for (const id of mergeBucket.get(b) ?? [])
        touched.add(storyAt(c.merges, id, t));
      if (!touched.size) continue;
      const groups = groupsAt(c, sums.keys(), t);
      for (const root of touched) {
        const members = groups.get(root) ?? [];
        const total = new VecSum(dim);
        for (const m of members) {
          const s = sums.get(m)!;
          for (let i = 0; i < dim; i++) total.sum[i] += s.sum[i];
          total.n += s.n;
        }
        const cen = total.centroid();
        const anc = anchor.get(root);
        if (!cen || !anc) continue;
        const list = shape.get(root) ?? [];
        list.push([
          Math.round((t - origin) / MIN),
          Math.round((1 - dot(cen, anc)) * 1000),
          Math.round((total.coherence() ?? 1) * 1000),
          total.n,
        ]);
        shape.set(root, list);
      }
    }

  const stories: ObsStory[] = pool.map((a) => {
    const first = a.items.find((h) => !h.copyOf) ?? a.items[0];
    const m = c.merges.get(a.id);
    const merged = m && m.at < asOf && indexOf.has(m.into) ? m : null;
    return {
      id: a.id,
      title: first.title,
      url: first.url,
      source: first.source,
      color: colors.get(a.id) ?? 0,
      mergedInto: merged ? indexOf.get(merged.into)! : null,
      mergedAt: merged ? Math.round((merged.at - origin) / MIN) : null,
      at: a.items.map((h) => Math.round((h.ts - origin) / MIN)),
      src: a.items.map((h) => sIdx(h.source)),
      orig: a.items.map((h) => (h.copyOf ? 0 : 1)),
      shape: shape.get(a.id) ?? [],
    };
  });

  const totals = Array<number>(buckets).fill(0);
  for (const h of known) {
    const b = Math.floor((h.ts - origin) / B);
    if (b >= 0) totals[b]++;
  }

  const hours = Math.ceil((asOf - origin) / HOUR_MS);
  const cov = hourlyCoverage(c, origin, hours, asOf);

  const netFrames: NetworkFrame[] = [];
  if (dim > 0)
    for (let k = 0; k < frames; k++)
      netFrames.push({
        k,
        ...networkAt(c, byStory, bucketEnd(firstBucket + k), indexOf, dim),
      });

  return {
    status: 'ready',
    meta: meta(w),
    frame: {
      origin: new Date(origin).toISOString(),
      bucketHours,
      firstBucket,
      frames,
      asOf: new Date(asOf).toISOString(),
    },
    coverage: {
      ...cov,
      recorded: c.filesOk.length + c.filesMissing.length > 0,
    },
    totals,
    sources,
    stories,
    network: {
      edgeMin: OBS.network.edgeMin,
      topK: OBS.network.topK,
      maxNodes: OBS.network.maxNodes,
      frames: netFrames,
    },
    leadLag: leadLagChecks(c, asOf),
    reconstruction: c.reconstruction.map((r) => ({
      id: r.id,
      title: byStory.get(r.id)?.items.find((h) => !h.copyOf)?.title ?? r.id,
      mergedAt: new Date(r.mergedAt).toISOString(),
      recovered: r.recovered,
      expected: r.expected,
      exact: r.exact,
    })),
    config: {
      inactiveHours: OBS.inactiveHours,
      attachCapHours: OBS.attachCapHours,
      minQuietCoverage: OBS.minQuietCoverage,
      colors: OBS.colors,
    },
  };
}

export async function observatory(
  pool: Q,
  projectId: string,
  w: Window,
): Promise<ObservatoryResult | Insufficient> {
  return buildObservatory(await corpusOf(pool, projectId), w);
}
