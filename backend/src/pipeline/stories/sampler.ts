/**
 * Story ranking, the way the sampler does it (backend/python-scripts/sampler, SAMPLER_DESIGN_NOTES.md §5-7).
 * Pure: counts and vectors in, scores and labels out. Loading and the day-by-day rebuild are in ranked.ts.
 *
 *   score = 0.45*sources + 0.25*size + 0.20*velocity + 0.10*coherence
 *
 * Each term is clipped to its 5th-95th percentile across the stories, then min-max scaled to 0..1.
 */

export const SAMPLER_CONFIG = {
  weights: { sources: 0.45, size: 0.25, velocity: 0.2, coherence: 0.1 },
  /** Terms are capped at this percentile from either end before min-max. */
  clipPct: 5,
  /** Velocity window ending at asOf, split in two equal halves. */
  windowDays: 7,
  /** |velocity| below this is set to 0 (steady). */
  deadZone: 0.3,
  coverage: { wideRatio: 0.6, wideMinOutlets: 3 },
  momentum: { surging: 1.1, fadingFast: -1.1 },
  focus: { tight: 0.85, focused: 0.7 },
  freshness: { freshHours: 24, recentHours: 72 },
};

export type SamplerConfig = typeof SAMPLER_CONFIG;
export type TermName = keyof SamplerConfig['weights'];
export const TERMS: TermName[] = ['sources', 'size', 'velocity', 'coherence'];

export type Coverage = 'WIDE' | 'CONCENTRATED';
export type Momentum =
  'SURGING' | 'RISING' | 'STEADY' | 'FADING' | 'FADING FAST';
export type Focus = 'TIGHT' | 'FOCUSED' | 'BROAD';
export type Freshness = 'FRESH' | 'RECENT' | 'OLD';

export interface StoryLabels {
  coverage: Coverage;
  momentum: Momentum;
  /** exp(velocity) when SURGING ("~Nx its earlier share"), else null. */
  momentumMultiple: number | null;
  focus: Focus;
  freshness: Freshness;
}

// Second-level labels that go with a country code (co.uk, com.pk, gov.in ...).
const GENERIC_SECOND = new Set([
  'co',
  'com',
  'org',
  'net',
  'gov',
  'edu',
  'ac',
  'or',
  'ne',
  'go',
]);

/**
 * An outlet by name, so reuters.com = www.Reuters.com = Reuters = reuters. The registrable
 * name without its public suffix; names with no dot are kept as they are.
 */
export function outletKey(source: string): string {
  let s = source
    .trim()
    .toLowerCase()
    .replace(/^[a-z]+:\/\//, '');
  s = s.split(/[/?#]/)[0].replace(/:\d+$/, '');
  if (!s.includes('.')) return s.replace(/[^a-z0-9]/g, '');
  const parts = s.split('.').filter(Boolean);
  const n = parts.length;
  let drop = 1;
  if (n >= 3 && parts[n - 1].length === 2 && GENERIC_SECOND.has(parts[n - 2]))
    drop = 2;
  const kept = parts.slice(0, Math.max(1, n - drop));
  return kept[kept.length - 1].replace(/[^a-z0-9]/g, '');
}

/** Percentile `p` (0..100) of ascending `sorted`, linear between neighbours. */
export function percentile(sorted: number[], p: number): number {
  if (!sorted.length) return 0;
  const at = ((sorted.length - 1) * p) / 100;
  const lo = Math.floor(at);
  const hi = Math.ceil(at);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (at - lo);
}

/** Clip to the clipPct..100-clipPct percentile range, then min-max to 0..1 (0.5 if flat). */
export function clipNormalize(values: number[], clipPct: number): number[] {
  if (!values.length) return [];
  const sorted = [...values].sort((a, b) => a - b);
  const lo = percentile(sorted, clipPct);
  const hi = percentile(sorted, 100 - clipPct);
  if (hi === lo) return values.map(() => 0.5);
  return values.map((v) => (Math.min(Math.max(v, lo), hi) - lo) / (hi - lo));
}

/**
 * Share-based velocity: ln(recent_share / previous_share), each share add-one smoothed on the
 * counts and relative to all headlines of its half. Zero inside the dead zone.
 */
export function velocity(
  recent: number,
  previous: number,
  allRecent: number,
  allPrevious: number,
  nTopics: number,
  deadZone = SAMPLER_CONFIG.deadZone,
): number {
  const r = (recent + 1) / (allRecent + nTopics);
  const p = (previous + 1) / (allPrevious + nTopics);
  const v = Math.log(r / p);
  return Math.abs(v) < deadZone ? 0 : v;
}

function unit(v: number[]): number[] {
  let n = 0;
  for (const x of v) n += x * x;
  n = Math.sqrt(n);
  return n === 0 ? v : v.map((x) => x / n);
}

/**
 * Mean cosine similarity of the vectors to their weighted centroid, weighted by `weights`
 * (1 + duplicate count). One vector, or none, is 1.
 */
export function coherence(vectors: number[][], weights: number[]): number {
  if (vectors.length <= 1) return 1;
  const dim = vectors[0].length;
  const units = vectors.map(unit);
  const centroid = new Array<number>(dim).fill(0);
  units.forEach((u, i) => {
    for (let k = 0; k < dim; k++) centroid[k] += weights[i] * u[k];
  });
  const c = unit(centroid);
  let sum = 0;
  let wsum = 0;
  units.forEach((u, i) => {
    let d = 0;
    for (let k = 0; k < dim; k++) d += u[k] * c[k];
    sum += weights[i] * d;
    wsum += weights[i];
  });
  return wsum === 0 ? 1 : sum / wsum;
}

export function median(xs: number[]): number {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

export function coverageLabel(
  outlets: number,
  headlines: number,
  cfg: SamplerConfig = SAMPLER_CONFIG,
): Coverage {
  return headlines > 0 &&
    outlets / headlines >= cfg.coverage.wideRatio &&
    outlets >= cfg.coverage.wideMinOutlets
    ? 'WIDE'
    : 'CONCENTRATED';
}

export function momentumLabel(
  v: number,
  cfg: SamplerConfig = SAMPLER_CONFIG,
): Momentum {
  if (v >= cfg.momentum.surging) return 'SURGING';
  if (v > 0) return 'RISING';
  if (v === 0) return 'STEADY';
  if (v > cfg.momentum.fadingFast) return 'FADING';
  return 'FADING FAST';
}

export function focusLabel(
  c: number,
  cfg: SamplerConfig = SAMPLER_CONFIG,
): Focus {
  if (c >= cfg.focus.tight) return 'TIGHT';
  if (c >= cfg.focus.focused) return 'FOCUSED';
  return 'BROAD';
}

export function freshnessLabel(
  medianAgeHours: number,
  cfg: SamplerConfig = SAMPLER_CONFIG,
): Freshness {
  if (medianAgeHours < cfg.freshness.freshHours) return 'FRESH';
  if (medianAgeHours < cfg.freshness.recentHours) return 'RECENT';
  return 'OLD';
}

export function storyLabels(
  m: {
    outlets: number;
    headlines: number;
    velocity: number;
    coherence: number;
    medianAgeHours: number;
  },
  cfg: SamplerConfig = SAMPLER_CONFIG,
): StoryLabels {
  const momentum = momentumLabel(m.velocity, cfg);
  return {
    coverage: coverageLabel(m.outlets, m.headlines, cfg),
    momentum,
    momentumMultiple: momentum === 'SURGING' ? Math.exp(m.velocity) : null,
    focus: focusLabel(m.coherence, cfg),
    freshness: freshnessLabel(m.medianAgeHours, cfg),
  };
}

/** What the score needs of one story, counted as of the ranking day. */
export interface StoryMetrics {
  id: string;
  /** Distinct outlets, by name. */
  outlets: number;
  /** Headlines including duplicates. */
  headlines: number;
  /** Headlines in the recent / previous half of the velocity window. */
  recent: number;
  previous: number;
  coherence: number;
  medianAgeHours: number;
}

export interface TermValue {
  /** The plain quantity: outlets, headlines, velocity, coherence. */
  raw: number;
  /** After the log for sources and size; same as raw for velocity and coherence. */
  scaled: number;
  /** Clipped min-max, 0..1. */
  norm: number;
  /** weight * norm: this term's part of the score. */
  weighted: number;
}

export interface ScoredStory extends StoryMetrics {
  rank: number;
  score: number;
  velocity: number;
  terms: Record<TermName, TermValue>;
  labels: StoryLabels;
}

/**
 * Score and rank stories as of one day. Velocity shares are relative to all headlines of the
 * given stories in each half, so filtering the input first filters the denominators too.
 * Ties: more headlines, then id.
 */
export function scoreStories<T extends StoryMetrics>(
  stories: T[],
  cfg: SamplerConfig = SAMPLER_CONFIG,
): (T & ScoredStory)[] {
  const n = stories.length;
  if (!n) return [];
  const allRecent = stories.reduce((s, x) => s + x.recent, 0);
  const allPrevious = stories.reduce((s, x) => s + x.previous, 0);
  const vel = stories.map((x) =>
    velocity(x.recent, x.previous, allRecent, allPrevious, n, cfg.deadZone),
  );
  const scaled: Record<TermName, number[]> = {
    sources: stories.map((x) => Math.log(Math.max(x.outlets, 1))),
    size: stories.map((x) => Math.log(Math.max(x.headlines, 1))),
    velocity: vel,
    coherence: stories.map((x) => x.coherence),
  };
  const norm = Object.fromEntries(
    TERMS.map((t) => [t, clipNormalize(scaled[t], cfg.clipPct)]),
  ) as Record<TermName, number[]>;

  const out = stories.map((x, i): T & ScoredStory => {
    const raw: Record<TermName, number> = {
      sources: x.outlets,
      size: x.headlines,
      velocity: vel[i],
      coherence: x.coherence,
    };
    const terms = Object.fromEntries(
      TERMS.map((t) => [
        t,
        {
          raw: raw[t],
          scaled: scaled[t][i],
          norm: norm[t][i],
          weighted: cfg.weights[t] * norm[t][i],
        },
      ]),
    ) as Record<TermName, TermValue>;
    return {
      ...x,
      rank: 0,
      velocity: vel[i],
      terms,
      score: TERMS.reduce((s, t) => s + terms[t].weighted, 0),
      labels: storyLabels({ ...x, velocity: vel[i] }, cfg),
    };
  });
  out.sort(
    (a, b) =>
      b.score - a.score ||
      b.headlines - a.headlines ||
      a.id.localeCompare(b.id),
  );
  out.forEach((s, i) => (s.rank = i + 1));
  return out;
}
