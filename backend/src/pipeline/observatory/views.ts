/**
 * The Observatory charts (B1–B9) as server functions: what each chart on the Stories page shows
 * at the latest frame, as plain JSON with story ids and titles instead of pool indices. The math
 * is the frontend's (components/observatory/*.tsx, frame logic in ./frame.ts), moved here so the
 * research agent reads the same numbers a person sees. Same defaults as the charts.
 *
 *   const v = await loadViews(pool, projectId, window);
 *   if (v.status === 'ready') momentum(v);
 */
import type { Pool } from 'pg';
import type { Insufficient, Window } from '../analytics/window';
import { buildModel, frameAt, HOUR, isActive, kaplanMeier, rootAt, type Frame, type Model, type Phase } from './frame';
import { observatory } from './landing';

type Q = Pick<Pool, 'query'>;

/** The model and its latest frame: the input of every view below. */
export interface Views {
  status: 'ready';
  m: Model;
  f: Frame;
}

export async function loadViews(pool: Q, projectId: string, w: Window): Promise<Views | Insufficient> {
  const d = await observatory(pool, projectId, w);
  if (d.status !== 'ready') return d;
  const m = buildModel(d);
  return { status: 'ready', m, f: frameAt(m, d.frame.frames - 1) };
}

export interface StoryRef {
  id: string;
  title: string;
}

const iso = (t: number) => new Date(t).toISOString();
const ref = (m: Model, i: number): StoryRef => ({ id: m.d.stories[i].id, title: m.d.stories[i].title });
const round = (x: number, d = 3) => Math.round(x * 10 ** d) / 10 ** d;
/** Pool index of a story id, at its identity in frame f (null when not in view). */
function indexOf(m: Model, f: Frame, storyId: string): number | null {
  const i = m.d.stories.findIndex((s) => s.id === storyId);
  return i < 0 ? null : rootAt(m, i, f.t);
}

// ---------------------------------------------------------------------------------------------
// B1 This-moment KPIs (observatory.tsx FrameKpis)

export function kpis({ m, f }: Views) {
  const real = f.states.filter((s) => s.phase !== 'merged' && s.n >= 2);
  const active = real.filter((s) => isActive(s.phase));
  const lead = [...active].sort((a, b) => b.v24 - a.v24)[0];
  const allDay = f.states.filter((s) => s.phase !== 'merged').reduce((a, s) => a + s.v24, 0);
  const cov = m.coverage(m.windowStart, f.t);
  return {
    asOf: iso(f.t),
    activeStories: active.length,
    emerging: real.filter((s) => s.phase === 'emerging').length,
    endedInRange: real.filter((s) => (s.phase === 'inactive' || s.phase === 'unobserved') && s.lastAt >= m.windowStart).length,
    storyHeadlines24h: real.reduce((a, s) => a + s.v24, 0),
    allHeadlines24h: allDay,
    topStory: lead && allDay ? { ...ref(m, lead.i), headlines24h: lead.v24, share24h: round(lead.v24 / allDay) } : null,
    ingestCoverage: cov === null ? null : round(cov),
    rules: { activeMeans: `2+ headlines, one in the last ${m.d.config.inactiveHours}h`, emergingMeans: 'first headline under 12h ago' },
  };
}

// ---------------------------------------------------------------------------------------------
// B2 Lifecycle and B4 Attention displacement (flows.tsx streamData): the same bucketed counts

const TOP = 9;

interface Stream {
  top: number[];
  rows: { from: number; to: number; counts: number[]; other: number; single: number; total: number; coverage: number | null }[];
}

/** Bucket rows up to the frame. `pick` replaces the default top stories (most headlines in range). */
function stream(m: Model, f: Frame, pick?: number[]): Stream {
  const fb = m.d.frame.firstBucket;
  const bk = fb + f.k;
  const t = f.t;
  const inRange = (i: number) => {
    let s = 0;
    for (let b = fb; b <= bk; b++) s += m.buckets[i][b];
    return s;
  };
  // single = arrival stories whose story has one headline as of t; they are not stories yet
  const single = new Set<number>();
  m.d.stories.forEach((_, i) => {
    const st = f.byIdx.get(rootAt(m, i, t));
    if (st && st.n === 1) single.add(i);
  });
  const top =
    pick ??
    m.d.stories
      .map((_, i) => ({ i, n: single.has(i) ? 0 : inRange(i) }))
      .filter((x) => x.n > 0)
      .sort((a, b) => b.n - a.n || a.i - b.i)
      .slice(0, TOP)
      .map((x) => x.i);
  const rows: Stream['rows'] = [];
  for (let b = fb; b <= bk; b++) {
    const total = m.d.totals[b] ?? 0;
    const counts = top.map((i) => m.buckets[i][b]);
    const used = counts.reduce((a, n) => a + n, 0);
    let s = 0;
    for (const i of single) if (!top.includes(i)) s += m.buckets[i][b];
    const start = m.origin + b * m.B;
    const end = Math.min(start + m.B, m.asOf);
    const c = m.coverage(start, end);
    rows.push({ from: start, to: end, counts, other: Math.max(0, total - used - s), single: s, total, coverage: c === null ? null : round(c) });
  }
  return { top, rows };
}

/** Story pool indices for ids (their identity at f), unknown ids dropped. */
function picks(m: Model, f: Frame, storyIds?: string[]): number[] | undefined {
  if (!storyIds?.length) return undefined;
  return [...new Set(storyIds.map((id) => indexOf(m, f, id)).filter((i): i is number => i !== null))];
}

/** B2: headlines per bucket for the top stories (or `storyIds`), plus other stories and singles. */
export function lifecycle(v: Views, o: { storyIds?: string[] } = {}) {
  const { m, f } = v;
  const s = stream(m, f, picks(m, f, o.storyIds));
  return {
    bucketHours: m.d.frame.bucketHours,
    from: iso(m.windowStart),
    to: iso(f.t),
    stories: s.top.map((i, j) => {
      const st = f.byIdx.get(rootAt(m, i, f.t));
      return {
        ...ref(m, i),
        headlinesInRange: s.rows.reduce((a, r) => a + r.counts[j], 0),
        phase: (st?.phase ?? 'merged') as Phase,
        firstAt: st ? iso(st.firstAt) : null,
        lastAt: st ? iso(st.lastAt) : null,
      };
    }),
    series: s.rows.map((r) => ({ from: iso(r.from), to: iso(r.to), counts: r.counts, other: r.other, single: r.single, total: r.total })),
    /** Buckets with GDELT files missing: low volume there is missing data. */
    gaps: s.rows.filter((r) => r.coverage !== null && r.coverage < 0.999).map((r) => ({ from: iso(r.from), to: iso(r.to), coverage: r.coverage })),
  };
}

/** B4: each top story's share of all headlines per bucket, and who leads the latest bucket. */
export function displacement(v: Views, o: { storyId?: string } = {}) {
  const { m, f } = v;
  const s = stream(m, f);
  // a story asked about but outside the top gets its own line
  const extra = o.storyId ? indexOf(m, f, o.storyId) : null;
  const top = extra !== null && !s.top.includes(extra) ? [...s.top, extra] : s.top;
  const rows = top === s.top ? s.rows : stream(m, f, top).rows;
  const share = (n: number, total: number) => (total ? round(n / total) : null);
  // the latest bucket with headlines: the frame's last bucket is often a few empty minutes
  const last = [...rows].reverse().find((r) => r.total > 0) ?? rows[rows.length - 1];
  let lead: { i: number; n: number } | null = null;
  if (last) top.forEach((i, j) => (last.counts[j] > (lead?.n ?? 0) ? (lead = { i, n: last.counts[j] }) : null));
  const l = lead as { i: number; n: number } | null;
  return {
    bucketHours: m.d.frame.bucketHours,
    stories: top.map((i) => ref(m, i)),
    series: rows.map((r) => ({
      from: iso(r.from),
      to: iso(r.to),
      total: r.total,
      shares: r.counts.map((n) => share(n, r.total)),
      other: share(r.other, r.total),
      single: share(r.single, r.total),
    })),
    latest: last
      ? { from: iso(last.from), to: iso(last.to), total: last.total, leader: l ? { ...ref(m, l.i), share: share(l.n, last.total) } : null }
      : null,
  };
}

// ---------------------------------------------------------------------------------------------
// B3 Momentum (objects.tsx MomentumPanel)

export function momentum({ m, f }: Views) {
  const pts = f.states.filter((s) => isActive(s.phase) && s.n >= 2 && s.v24 >= 1);
  const xs = pts.map((p) => p.v24).sort((a, b) => a - b);
  const midX = xs.length ? xs[Math.floor(xs.length / 2)] : 1;
  return {
    asOf: iso(f.t),
    medianHeadlines24h: midX,
    /** Most headlines in the last 24h first. Quadrant: volume vs the median, growth vs zero. */
    stories: [...pts]
      .sort((a, b) => b.v24 - a.v24 || b.growth - a.growth || a.i - b.i)
      .map((s) => ({
        ...ref(m, s.i),
        headlines24h: s.v24,
        last12h: s.recent12,
        prior12h: s.prior12,
        growth: round(s.growth, 2),
        publishers: s.publishers,
        headlines: s.n,
        phase: s.phase,
        quadrant: s.v24 >= midX ? (s.growth > 0 ? 'dominant' : 'cooling') : s.growth > 0 ? 'emerging' : 'fading',
      })),
    rules: { growth: 'log2((last 12h + 1) / (12h before + 1))', quadrant: 'a reading of position, not a forecast' },
  };
}

// ---------------------------------------------------------------------------------------------
// B5 Lifespans (objects.tsx LifespanPanel)

const MAX_ROWS = 48;

export function lifespans({ m, f }: Views, o: { minHeadlines?: number } = {}) {
  const minN = o.minHeadlines ?? 5;
  const all = f.states.filter((s) => s.n >= minN && (s.lastAt >= m.windowStart || isActive(s.phase)));
  const picked = [...all].sort((a, b) => b.n - a.n || a.i - b.i).slice(0, MAX_ROWS);
  return {
    asOf: iso(f.t),
    minHeadlines: minN,
    shown: picked.length,
    total: all.length,
    /** Ordered by first headline. activeHours = first to last headline. */
    stories: picked
      .sort((a, b) => a.firstAt - b.firstAt || a.i - b.i)
      .map((s) => ({
        ...ref(m, s.i),
        firstAt: iso(s.firstAt),
        lastAt: iso(s.lastAt),
        busiest12hFrom: s.peakN > 0 ? iso(s.peakAt) : null,
        busiest12hHeadlines: s.peakN,
        headlines: s.n,
        activeHours: round((s.lastAt - s.firstAt) / HOUR, 1),
        hoursSinceLast: round((f.t - s.lastAt) / HOUR, 1),
        phase: s.phase,
      })),
    rules: {
      inactiveHours: m.d.config.inactiveHours,
      attachCapHours: m.d.config.attachCapHours,
      note: 'unobserved = quiet during an ingest gap, not known to have ended',
    },
  };
}

// ---------------------------------------------------------------------------------------------
// B6 Similarity network (network.tsx; the graph itself is computed in landing.ts)

export function network({ m, f }: Views, o: { storyId?: string } = {}) {
  const net = m.d.network.frames.find((x) => x.k === f.k) ?? m.d.network.frames[m.d.network.frames.length - 1];
  if (!net) return { asOf: iso(f.t), stories: [], links: [] };
  let nodes = net.nodes;
  let edges = net.edges;
  const focus = o.storyId ? indexOf(m, f, o.storyId) : null;
  if (focus !== null) {
    edges = edges.filter(([a, b]) => a === focus || b === focus);
    const keep = new Set([focus, ...edges.flatMap(([a, b]) => [a, b])]);
    nodes = nodes.filter(([i]) => keep.has(i));
  }
  return {
    asOf: iso(f.t),
    minSimilarity: m.d.network.edgeMin / 1000,
    stories: [...nodes]
      .sort((a, b) => b[2] - a[2] || a[0] - b[0])
      .map(([i, n, recent]) => ({ ...ref(m, i), headlines: n, recentHeadlines: recent })),
    /** Cosine similarity of the stories' headline centroids, strongest first. */
    links: [...edges]
      .sort((a, b) => b[2] - a[2])
      .map(([a, b, s]) => ({ a: m.d.stories[a].id, b: m.d.stories[b].id, similarity: s / 1000 })),
  };
}

// ---------------------------------------------------------------------------------------------
// B7 Survival (objects.tsx SurvivalPanel)

export function survival({ m, f }: Views, o: { minHeadlines?: number } = {}) {
  const minN = o.minHeadlines ?? 3;
  const cohort = f.states.filter((s) => s.firstAt >= m.windowStart && s.n >= minN);
  const items = cohort.map((s) => ({ d: (s.lastAt - s.firstAt) / HOUR, event: s.phase === 'inactive' }));
  const base = { minHeadlines: minN, stories: items.length, attachCapHours: m.d.config.attachCapHours };
  if (items.length < 5) return { status: 'insufficient' as const, need: `5 or more stories with ${minN}+ headlines first seen in the range`, ...base };
  const km = kaplanMeier(items);
  const ended = items.filter((x) => x.event).length;
  return {
    status: 'ready' as const,
    ...base,
    ended,
    censored: items.length - ended,
    medianLifetimeHours: km.median === null ? null : round(km.median, 1),
    curve: km.curve.map((p) => ({ hours: round(p.t, 1), stillActive: round(p.s), atRisk: p.atRisk, ended: p.events })),
    rules: {
      lifetime: 'first to last headline',
      ended: `no headline for ${m.d.config.inactiveHours}h`,
      censored: 'still active, merged, or silent during an ingest gap',
      note: `survival past the ${m.d.config.attachCapHours}h attach cap is a property of the clustering, not of the news`,
    },
  };
}

// ---------------------------------------------------------------------------------------------
// B8 Source coverage (heatmap.tsx HeatmapPanel)

const STORIES = 12;
const PUBLISHERS = 16;

export function sourceCoverage({ m, f }: Views, o: { source?: string } = {}) {
  const t = f.t;
  const from = m.windowStart;
  const rows = f.states
    .filter((s) => s.phase !== 'merged')
    .map((s) => {
      const per = new Map<number, number>();
      let n = 0;
      for (const i of s.members) {
        const st = m.d.stories[i];
        m.times[i].forEach((x, k) => {
          if (x >= from && x < t) {
            per.set(st.src[k], (per.get(st.src[k]) ?? 0) + 1);
            n++;
          }
        });
      }
      return { s, per, n };
    })
    .filter((r) => r.n > 0)
    .sort((a, b) => b.n - a.n || a.s.i - b.s.i)
    .slice(0, STORIES);
  const pubTotals = new Map<number, number>();
  for (const r of rows) for (const [p, n] of r.per) pubTotals.set(p, (pubTotals.get(p) ?? 0) + n);
  let pubs = [...pubTotals].sort((a, b) => b[1] - a[1] || a[0] - b[0]).slice(0, PUBLISHERS).map(([p]) => p);
  // a publisher asked about is kept even when outside the top
  const asked = o.source ? m.d.sources.findIndex((x) => x.toLowerCase() === o.source!.toLowerCase()) : -1;
  if (asked >= 0 && !pubs.includes(asked)) pubs = [...pubs, asked];
  return {
    from: iso(from),
    to: iso(t),
    publishers: pubs.map((p) => m.d.sources[p]),
    /** Busiest stories in the range; breadth = how many publishers covered it at all. */
    stories: rows.map((r) => ({
      ...ref(m, r.s.i),
      headlines: r.n,
      publishers: r.per.size,
      byPublisher: pubs.map((p) => r.per.get(p) ?? 0),
    })),
  };
}

// ---------------------------------------------------------------------------------------------
// B9 Lead–lag (computed in landing.ts; the chart only shows its checks)

export function leadLag({ m }: Views) {
  return m.d.leadLag;
}
