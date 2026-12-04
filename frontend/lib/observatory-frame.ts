// Shapes of GET observatory/* (backend/src/pipeline/observatory) and the pure frame logic the
// Stories pages share. A frame is the state of every story at one moment t, derived ONLY from
// headlines with time < t: playback can never show what a story will become. No imports, so the
// node test runner can load it directly (observatory-frame.test.ts).

type Meta = {
  range: string;
  asOf: string;
  from: string;
  to: string;
  bucketHours: number;
  buckets: number;
  prev: { from: string; to: string; covered: number } | null;
  firstHeadline: string;
};

export type ObsStory = {
  id: string;
  title: string;
  url: string;
  source: string;
  color: number;
  mergedInto: number | null;
  mergedAt: number | null;
  at: number[];
  src: number[];
  orig: number[];
  shape: [number, number, number, number][];
};

export type LeadLag = { status: "insufficient"; need: string; checks: { label: string; met: boolean; detail: string }[] };

export type Observatory = {
  status: "ready";
  meta: Meta;
  frame: { origin: string; bucketHours: number; firstBucket: number; frames: number; asOf: string };
  coverage: { ok: number[]; missing: number[]; expected: number[]; recorded: boolean };
  totals: number[];
  sources: string[];
  stories: ObsStory[];
  network: { edgeMin: number; topK: number; maxNodes: number; frames: { k: number; nodes: [number, number, number][]; edges: [number, number, number][] }[] };
  leadLag: LeadLag;
  reconstruction: { id: string; title: string; mergedAt: string; recovered: number; expected: number | null; exact: boolean }[];
  config: { inactiveHours: number; attachCapHours: number; minQuietCoverage: number; colors: number };
};

export type ObsResp = Observatory | { status: "insufficient"; need: string } | { status: "empty" };

export type Novelty = "new" | "related" | "near" | "copy";
export type StoryProfile = {
  status: "ready";
  id: string;
  asOf: string;
  projectAsOf: string;
  title: string;
  url: string;
  source: string;
  firstAt: string;
  lastAt: string;
  merged: { into: string; at: string; title: string } | null;
  absorbed: { id: string; at: string; title: string; headlines: number }[];
  bucketHours: number;
  series: { t: string; all: number; originals: number; copies: number; newPublishers: number; novel: number; related: number; near: number; coverage: number | null }[];
  drift: { t: string; originals: number; drift: number; step: number | null; coherence: number }[];
  developments: { i: number; at: string; title: string; url: string; source: string; support: number; publishers: number }[];
  headlines: { id: string; at: string; title: string; url: string; source: string; novelty: Novelty; sim: number | null; dev: number; label: "incident" | "commentary" | null; via: string | null }[];
  similar: { id: string; title: string; firstAt: string; lastAt: string; headlines: number; sim: number; relation: "earlier" | "concurrent" | "later" }[];
  publishers: { source: string; headlines: number; copies: number; firstAt: string }[];
  entities: Record<"places" | "orgs" | "persons" | "countries", { name: string; n: number }[]>;
  coverage: { recorded: boolean; gapHours: number; lifeHours: number };
  thresholds: { newBelow: number; nearAtLeast: number; inactiveHours: number; attachCapHours: number };
};
export type ProfileResp = StoryProfile | { status: "not-yet"; firstAt: string; asOf: string };

// ---------------------------------------------------------------------------------------------
// Pure frame logic
// ---------------------------------------------------------------------------------------------

export const HOUR = 3_600_000;
const MIN = 60_000;

/** Lifecycle phase of a story at t: a rule over its headline times before t (inferred). */
export type Phase = "emerging" | "growing" | "peaking" | "declining" | "inactive" | "unobserved" | "merged";

export const PHASE_RULES = {
  /** Window for "recent" vs "the window before" (hours). */
  windowHours: 12,
  /** emerging: first headline less than this long ago. */
  emergingHours: 12,
  /** growing: recent window above prior by this factor (and by at least 1 headline). */
  growFactor: 1.25,
  /** peaking: recent window at least this share of the busiest window so far. */
  peakShare: 0.6,
};

/** Count of sorted `xs` in [from, to). */
export function countIn(xs: number[], from: number, to: number): number {
  const lb = (x: number) => {
    let lo = 0;
    let hi = xs.length;
    while (lo < hi) {
      const m = (lo + hi) >> 1;
      if (xs[m] < x) lo = m + 1;
      else hi = m;
    }
    return lo;
  };
  return lb(to) - lb(from);
}

/** Busiest `windowHours` span among windows ending on whole hours up to t. */
export function peakWindow(times: number[], t: number, windowHours = PHASE_RULES.windowHours): { n: number; end: number } {
  if (!times.length) return { n: 0, end: t };
  const W = windowHours * HOUR;
  let best = { n: 0, end: t };
  const start = Math.floor(times[0] / HOUR) * HOUR + HOUR;
  // windows ending after the last headline + W only lose headlines: stop there
  const stop = Math.min(t, times[times.length - 1] + W + HOUR);
  for (let e = start; e <= stop + HOUR - 1; e += HOUR) {
    const end = Math.min(e, t);
    const n = countIn(times, end - W, end);
    if (n > best.n) best = { n, end };
    if (end === t) break;
  }
  return best;
}

export type PhaseInput = {
  t: number;
  /** Headline times before t, sorted. */
  times: number[];
  inactiveHours: number;
  minQuietCoverage: number;
  /** Share of expected files ingested over [from, to), null when unknown. */
  coverage: (from: number, to: number) => number | null;
};

export function phaseAt({ t, times, inactiveHours, minQuietCoverage, coverage }: PhaseInput): Phase | null {
  if (!times.length) return null;
  const first = times[0];
  const last = times[times.length - 1];
  const W = PHASE_RULES.windowHours * HOUR;
  if (t - last >= inactiveHours * HOUR) {
    const c = coverage(last, t);
    return c !== null && c < minQuietCoverage ? "unobserved" : "inactive";
  }
  if (t - first < PHASE_RULES.emergingHours * HOUR) return "emerging";
  const recent = countIn(times, t - W, t);
  const prior = countIn(times, t - 2 * W, t - W);
  if (recent >= prior * PHASE_RULES.growFactor && recent - prior >= 1) return "growing";
  const peak = peakWindow(times, t).n;
  if (recent > 0 && recent >= PHASE_RULES.peakShare * peak) return "peaking";
  return "declining";
}

/** Kaplan–Meier estimate. durations in hours; event false = censored. */
export function kaplanMeier(items: { d: number; event: boolean }[]) {
  const sorted = [...items].sort((a, b) => a.d - b.d || Number(b.event) - Number(a.event));
  const times = [...new Set(sorted.filter((x) => x.event).map((x) => x.d))].sort((a, b) => a - b);
  const curve: { t: number; s: number; atRisk: number; events: number }[] = [{ t: 0, s: 1, atRisk: items.length, events: 0 }];
  let s = 1;
  for (const tt of times) {
    const atRisk = sorted.filter((x) => x.d >= tt).length;
    const events = sorted.filter((x) => x.event && x.d === tt).length;
    if (atRisk === 0) continue;
    s *= 1 - events / atRisk;
    curve.push({ t: tt, s, atRisk, events });
  }
  const median = curve.find((p) => p.s <= 0.5)?.t ?? null;
  return { curve, median, censored: sorted.filter((x) => !x.event).map((x) => x.d) };
}

export type StoryState = {
  /** Pool index of the story (the identity at t). */
  i: number;
  /** Pool indices of the arrival stories in it at t. */
  members: number[];
  times: number[];
  n: number;
  originals: number;
  publishers: number;
  firstAt: number;
  lastAt: number;
  peakAt: number;
  peakN: number;
  recent12: number;
  prior12: number;
  v24: number;
  /** log2((recent12 + 1) / (prior12 + 1)). */
  growth: number;
  phase: Phase;
  drift: number | null;
  coherence: number | null;
};

export type Frame = { k: number; t: number; states: StoryState[]; byIdx: Map<number, StoryState> };

export type Model = {
  d: Observatory;
  origin: number;
  B: number;
  asOf: number;
  /** Absolute ms of every headline, per story (arrival). */
  times: number[][];
  /** Bucket counts per story (arrival), from origin. */
  buckets: Int32Array[];
  frameEnd: (k: number) => number;
  windowStart: number;
  coverage: (from: number, to: number) => number | null;
};

export function buildModel(d: Observatory): Model {
  const origin = Date.parse(d.frame.origin);
  const B = d.frame.bucketHours * HOUR;
  const asOf = Date.parse(d.frame.asOf);
  const nb = d.totals.length;
  const times = d.stories.map((s) => s.at.map((m) => origin + m * MIN));
  const buckets = d.stories.map((s) => {
    const a = new Int32Array(nb);
    for (const m of s.at) {
      const b = Math.floor((m * MIN) / B);
      if (b >= 0 && b < nb) a[b]++;
    }
    return a;
  });
  const { ok, expected } = d.coverage;
  const coverage = (from: number, to: number): number | null => {
    if (!d.coverage.recorded) return null;
    let o = 0;
    let e = 0;
    const h0 = Math.max(0, Math.floor((from - origin) / HOUR));
    const h1 = Math.min(expected.length, Math.ceil((to - origin) / HOUR));
    for (let h = h0; h < h1; h++) {
      o += Math.min(ok[h], expected[h]);
      e += expected[h];
    }
    return e > 0 ? o / e : null;
  };
  return {
    d,
    origin,
    B,
    asOf,
    times,
    buckets,
    frameEnd: (k) => Math.min(origin + (d.frame.firstBucket + k + 1) * B, asOf),
    windowStart: origin + d.frame.firstBucket * B,
    coverage,
  };
}

/** The story a pool story belongs to at t (merges followed only when done by t). */
export function rootAt(m: Model, i: number, t: number): number {
  let s = i;
  for (let g = 0; g < 64; g++) {
    const st = m.d.stories[s];
    if (st.mergedInto === null || st.mergedAt === null || m.origin + st.mergedAt * MIN > t) return s;
    s = st.mergedInto;
  }
  return s;
}

/** Every story's state at frame k, from headlines before the frame's end only. */
export function frameAt(m: Model, k: number): Frame {
  const t = m.frameEnd(k);
  const groups = new Map<number, number[]>();
  m.d.stories.forEach((_, i) => {
    if (!m.times[i].length || m.times[i][0] >= t) return;
    const r = rootAt(m, i, t);
    const g = groups.get(r);
    if (g) g.push(i);
    else groups.set(r, [i]);
  });
  const states: StoryState[] = [];
  for (const [r, members] of groups) {
    const times: number[] = [];
    let originals = 0;
    const pubs = new Set<number>();
    for (const i of members) {
      const s = m.d.stories[i];
      const ts = m.times[i];
      for (let x = 0; x < ts.length && ts[x] < t; x++) {
        times.push(ts[x]);
        originals += s.orig[x];
        pubs.add(s.src[x]);
      }
    }
    times.sort((a, b) => a - b);
    if (!times.length) continue;
    const W = PHASE_RULES.windowHours * HOUR;
    const recent12 = countIn(times, t - W, t);
    const prior12 = countIn(times, t - 2 * W, t - W);
    const peak = peakWindow(times, t);
    const shape = m.d.stories[r].shape;
    let sh: [number, number, number, number] | null = null;
    for (const x of shape) if (m.origin + x[0] * MIN <= t) sh = x;
    states.push({
      i: r,
      members,
      times,
      n: times.length,
      originals,
      publishers: pubs.size,
      firstAt: times[0],
      lastAt: times[times.length - 1],
      peakAt: peak.end - W,
      peakN: peak.n,
      recent12,
      prior12,
      v24: countIn(times, t - 24 * HOUR, t),
      growth: Math.log2((recent12 + 1) / (prior12 + 1)),
      phase: phaseAt({ t, times, inactiveHours: m.d.config.inactiveHours, minQuietCoverage: m.d.config.minQuietCoverage, coverage: m.coverage })!,
      drift: sh ? sh[1] / 1000 : null,
      coherence: sh ? sh[2] / 1000 : null,
    });
  }
  // Absorbed stories stay visible, ended, as "merged" from the moment of their merge.
  m.d.stories.forEach((s, i) => {
    if (s.mergedAt === null || m.origin + s.mergedAt * MIN > t || !m.times[i].length) return;
    const times = m.times[i].filter((x) => x < t);
    if (!times.length) return;
    states.push({
      i,
      members: [i],
      times,
      n: times.length,
      originals: s.orig.slice(0, times.length).reduce((a, b) => a + b, 0),
      publishers: new Set(s.src.slice(0, times.length)).size,
      firstAt: times[0],
      lastAt: times[times.length - 1],
      peakAt: peakWindow(times, t).end - PHASE_RULES.windowHours * HOUR,
      peakN: peakWindow(times, t).n,
      recent12: 0,
      prior12: 0,
      v24: 0,
      growth: 0,
      phase: "merged",
      drift: null,
      coherence: null,
    });
  });
  return { k, t, states, byIdx: new Map(states.filter((s) => s.phase !== "merged").map((s) => [s.i, s])) };
}

export const ACTIVE: Phase[] = ["emerging", "growing", "peaking", "declining"];
export const isActive = (p: Phase) => ACTIVE.includes(p);

export const PHASE_LABEL: Record<Phase, string> = {
  emerging: "Emerging",
  growing: "Growing",
  peaking: "Peaking",
  declining: "Declining",
  inactive: "Inactive",
  unobserved: "Unobserved",
  merged: "Merged",
};
export const PHASE_HINT: Record<Phase, string> = {
  emerging: "First headline under 12h ago.",
  growing: "Last 12h at least 1.25× the 12h before (and 1+ more headline).",
  peaking: "Last 12h at least 60% of its busiest 12h so far.",
  declining: "Still active, below 60% of its busiest 12h and not growing.",
  inactive: "No headline for 72h (the pipeline's dormant rule) while files were ingested.",
  unobserved: "No headline for 72h, but under 75% of that quiet stretch was ingested: silence may be missing data.",
  merged: "Folded into another story by the nightly merge.",
};

const DAY = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
const DAY_Y = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
export const utcLabel = (t: number | string, withYear = false) => {
  const d = new Date(t);
  return `${(withYear ? DAY_Y : DAY).format(d)} ${d.toISOString().slice(11, 16)}`;
};

export const hoursLabel = (h: number) => (h < 1 ? `${Math.round(h * 60)} min` : h < 48 ? `${h.toFixed(h < 10 ? 1 : 0)} h` : `${(h / 24).toFixed(1)} d`);
