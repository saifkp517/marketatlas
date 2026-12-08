/**
 * One run function per label (A1–A10, B1–B9, C_*): calls the existing analytics / observatory
 * code and shapes its result small enough for an LLM. Numbers and flags only, no verdicts.
 */
import * as analytics from '../pipeline/analytics';
import type { Metric } from '../pipeline/analytics/history';
import { publisherRegion } from '../pipeline/analytics/reference';
import { DIMS, type DimKey } from '../pipeline/analytics/structure';
import type { Window } from '../pipeline/analytics/window';
import { storyProfile, views } from '../pipeline/observatory';
import type { StoryProfile } from '../pipeline/observatory/story';
import { change, cut, insuff, notFound, r, ready, sum, t, trend, TREND_RULE, windowOut, type Ctx, type Input, type RunOut } from './shape';
import { windowOf } from './window';

const HOUR = 3_600_000;
const top = <T>(xs: T[], n: number) => xs.slice(0, n);
const has = (s: string | null | undefined, q: string) => !!s && s.toLowerCase().includes(q.toLowerCase());

// ---------------------------------------------------------------------------------------------
// A: Overview analytics

export async function A1(c: Ctx, { w }: Input): Promise<RunOut> {
  const s = await analytics.summary(c.pool, c.projectId, w!);
  if (s.status !== 'ready') return insuff((s as any).need);
  const k = (x: { value: number | null; previous: number | null }) => ({
    now: x.value,
    before: x.previous,
    change: x.value === null ? null : change(x.value, x.previous),
  });
  return ready(
    {
      window: windowOut(w!),
      headlines: k(s.headlines),
      uniqueHeadlines: k(s.uniqueHeadlines),
      copyShare: { now: r(s.copyShare.value), before: r(s.copyShare.previous) },
      publishers: k(s.publishers),
      newIncidents: k(s.newIncidents),
      spikeHours: s.spikeHours,
      spikeEpisodes: s.episodes,
      labeledShare: r(s.labeledShare),
    },
    { before: 'the same length of time right before the window (null when under half covered)' },
  );
}

export async function A2(c: Ctx, { w }: Input): Promise<RunOut> {
  const a = await analytics.anomalies(c.pool, c.projectId, w!);
  if (a.status !== 'ready') return insuff(a.need);
  const drops = a.series.filter((p) => p.flag === 'drop').sort((x, y) => (x.z ?? 0) - (y.z ?? 0));
  const last = [...a.series].reverse().find((p) => p.expected !== null);
  return ready(
    {
      window: windowOut(w!),
      flag: a.episodes.length ? 'spikes' : drops.length ? 'drops_only' : 'nothing_unusual',
      totals: a.totals,
      spikes: [...a.episodes]
        .sort((x, y) => y.peakZ - x.peakZ)
        .slice(0, 5)
        .map((e) => ({ from: t(e.start), to: t(e.end), hours: e.hours, peakAt: t(e.peakAt), peakZ: r(e.peakZ, 1), observed: e.observed, expected: r(e.expected, 0), strength: e.strength })),
      drops: top(drops, 5).map((p) => ({ hour: t(p.t), observed: p.observed, expected: r(p.expected, 0), z: r(p.z, 1) })),
      latestHour: last ? { hour: t(last.t), observed: last.observed, expected: r(last.expected, 0), z: r(last.z, 1) } : null,
    },
    {
      spike: `z >= ${a.model.zThreshold}, at least ${a.model.minObserved} headlines and 3 above expected, per hour`,
      expected: `trailing ${a.model.trailingHours}h baseline (${a.model.mode})`,
      partialHourExcluded: a.partialHourExcluded,
    },
  );
}

export async function A3(c: Ctx, { w }: Input): Promise<RunOut> {
  const a = await analytics.topics(c.pool, c.projectId, w!, 'cluster');
  if (a.status !== 'ready') return insuff(a.need);
  const tags: Record<string, number> = {};
  for (const x of a.topics) tags[x.tag] = (tags[x.tag] ?? 0) + 1;
  return ready(
    {
      window: windowOut(w!),
      headlines: a.headlines,
      topicsByTag: tags,
      topics: top(a.topics, 10).map((x) => ({ id: x.id, name: cut(x.name), headlines: x.total, tag: x.tag, firstSeen: t(x.firstSeen), lastQuarterVsBefore: r(x.ratio) })),
    },
    { tag: 'emerging/accelerating/steady/fading/ended from the latest quarter of the window vs the quarter before' },
  );
}

export async function A4(c: Ctx, { w, cmp }: Input): Promise<RunOut> {
  const [a, b] = await Promise.all([analytics.events(c.pool, c.projectId, w!), analytics.events(c.pool, c.projectId, cmp!.w)]);
  if (a.status !== 'ready') return insuff(a.need);
  const prev = b.status === 'ready' ? b.totals : null;
  const tot = (k: keyof typeof a.totals) => ({ now: a.totals[k], before: prev ? prev[k] : null, flag: trend(a.totals[k], prev ? prev[k] : null) });
  const stack = (now: typeof a.byType, before: typeof a.byType | null) =>
    top(now, 6).map((s) => {
      const n = sum(s.counts);
      const p = before ? sum(before.find((x) => x.key === s.key)?.counts ?? []) : null;
      return { type: s.label, now: n, before: p, flag: trend(n, p) };
    });
  return ready(
    {
      window: windowOut(w!),
      comparison: windowOut(cmp!.w),
      newIncidents: tot('newIncidents'),
      continuing: tot('continuing'),
      commentary: tot('commentary'),
      headlines: tot('headlines'),
      copies: tot('copies'),
      newIncidentsByType: stack(a.byType, b.status === 'ready' ? b.byType : null),
      newIncidentsByCameo: stack(a.byCameo, b.status === 'ready' ? b.byCameo : null),
    },
    { counts: 'story clusters, not headlines (except headlines/copies)', flag: TREND_RULE },
  );
}

const METRIC: Record<string, Metric> = {
  headlines: 'volume',
  volume: 'volume',
  'new incidents': 'incidents',
  incidents: 'incidents',
  'active topics': 'topics',
  topics: 'topics',
};
export const METRIC_VALUES = ['headlines', 'new incidents', 'active topics'];

export async function A5(c: Ctx, { w, cmp, p }: Input): Promise<RunOut> {
  const metric = METRIC[String(p.metric).toLowerCase()];
  const a = await analytics.history(c.pool, c.projectId, w!, metric);
  if (a.status !== 'ready') return insuff(a.need);
  const peak = a.current.counts.indexOf(Math.max(...a.current.counts));
  let comparisons: unknown;
  if (cmp && !cmp.adjacent) {
    const b = await analytics.history(c.pool, c.projectId, cmp.w, metric);
    const n = b.status === 'ready' ? b.current.total : null;
    comparisons = [{ period: 'asked comparison', ...windowOut(cmp.w), total: n, flag: trend(a.current.total, n) }];
  } else {
    comparisons = a.comparisons.map((s) =>
      s.available
        ? { period: s.label, from: t(s.from), total: s.total, covered: r(s.covered), flag: trend(a.current.total, s.total) }
        : { period: s.label, unavailable: s.reason },
    );
  }
  return ready(
    {
      window: windowOut(w!),
      metric: p.metric,
      bucketHours: w!.bucketMs / HOUR,
      current: { total: a.current.total, perBucket: r(a.current.mean, 1), busiestBucket: { from: t(a.timeline[peak]), n: a.current.counts[peak] } },
      comparisons,
    },
    { flag: TREND_RULE, periods: 'previous = equal length right before; 7/14 days earlier = same window shifted' },
  );
}

/** run.ts refuses a comparison that does not end where the window starts: structure() needs that. */
export async function A6(c: Ctx, { w, p }: Input): Promise<RunOut> {
  const a = await analytics.structure(c.pool, c.projectId, w!);
  if (a.status !== 'ready') return insuff(a.need);
  const want = p.dimension ? String(p.dimension).toLowerCase() : null;
  const dims = [...a.dims, a.sources].filter((d) => !want || d.key === want);
  return ready(
    {
      window: windowOut(w!),
      comparison: { from: t(a.previous.from), to: t(a.previous.to) },
      publisherMixMoved: a.reportingShift,
      dims: dims.map((d) => {
        if ('status' in d) return { dim: d.key, insufficient: d.need };
        const share = (n: number, of: number) => (of ? n / of : 0);
        const movers = [...d.items]
          .map((x) => ({ label: cut(x.label, 60), before: r(share(x.previous, d.previousHeadlines)), now: r(share(x.current, d.currentHeadlines)) }))
          .sort((x, y) => Math.abs(y.now! - y.before!) - Math.abs(x.now! - x.before!));
        return { dim: d.key, flag: d.verdict, shift: r(d.shift), shiftHeldMix: r(d.shiftHeldMix), p: r(d.p, 4), topMovers: top(movers, 4) };
      }),
    },
    {
      flag: 'stable = no significant change; reporting = only the publisher mix changed; content = the mix of what is covered changed; shifted = both',
      shares: 'share of tagged headlines in each period',
    },
  );
}
export const DIMENSIONS = [...DIMS, 'sources'] as const;
export const isDim = (x: unknown): x is DimKey | 'sources' => (DIMENSIONS as readonly string[]).includes(String(x).toLowerCase());

export async function A7(c: Ctx, { w, p }: Input): Promise<RunOut> {
  const a = await analytics.geography(c.pool, c.projectId, w!);
  if (a.status !== 'ready') return insuff(a.need);
  const loc: string | undefined = p.location;
  const countries = loc ? a.countries.filter((x) => has(x.name, loc) || x.cc.toLowerCase() === loc.toLowerCase()) : top(a.countries, 8);
  const places = loc ? a.places.filter((x) => has(x.name, loc)) : top(a.places, 8);
  if (loc && !countries.length && !places.length) return notFound(`location "${loc}" in this window's countries or places`);
  return ready(
    {
      window: windowOut(w!),
      headlines: a.headlines,
      locatedEvents: a.locatedEvents,
      countries: countries.map((x) => ({ name: x.name, mentions: x.mentions, share: r(x.share), events: x.events, eventShare: r(x.eventShare) })),
      places: places.map((x) => ({ name: x.name, mentions: x.mentions, share: r(x.share) })),
      rising: a.hotspots ? top(a.hotspots.filter((h) => !loc || has(h.name, loc)), 5).map((h) => ({ name: h.name, kind: h.kind, now: h.current, before: h.previous, z: r(h.z, 1), new: h.isNew })) : null,
      risingNote: a.hotspotsNote,
    },
    { mentions: 'headlines naming the place', events: 'GDELT events located there', rising: 'share up vs the equal window before, z >= 2' },
  );
}

export async function A8(c: Ctx, { w, p }: Input): Promise<RunOut> {
  const a = await analytics.entities(c.pool, c.projectId, w!);
  if (a.status !== 'ready') return insuff(a.need);
  const name = new Map(a.nodes.map((n) => [n.id, n.name]));
  let nodes = a.nodes;
  let edges = [...a.edges].sort((x, y) => y.weight - x.weight);
  if (p.entity) {
    const hit = a.nodes.filter((n) => has(n.name, p.entity));
    if (!hit.length) return notFound(`entity "${p.entity}" among the ${a.nodes.length} most named entities`);
    const ids = new Set(hit.map((n) => n.id));
    edges = edges.filter((e) => ids.has(e.source) || ids.has(e.target));
    const keep = new Set([...ids, ...edges.flatMap((e) => [e.source, e.target])]);
    nodes = nodes.filter((n) => keep.has(n.id));
  }
  return ready(
    {
      window: windowOut(w!),
      headlines: a.headlines,
      entities: top([...nodes].sort((x, y) => y.count - x.count), 15).map((n) => ({ name: n.name, type: n.type, headlines: n.count, before: n.previous })),
      pairs: top(edges, 12).map((e) => ({ a: name.get(e.source), b: name.get(e.target), together: e.weight })),
    },
    { together: 'headlines naming both', before: 'the equal window right before' },
  );
}

export const SOURCE_METRICS = ['volume', 'earliest', 'delay', 'near-copy share'];

export async function A9(c: Ctx, { w, p }: Input): Promise<RunOut> {
  const a = await analytics.sources(c.pool, c.projectId, w!);
  if (a.status !== 'ready') return insuff(a.need);
  const pick = <T extends { source: string }>(xs: T[]) => (p.source ? xs.filter((x) => has(x.source, p.source)) : top(xs, 8));
  const m = String(p.source_metric);
  const rows =
    m === 'earliest'
      ? pick(a.earliest).map((x) => ({ source: x.source, firstIn: x.firstCredit, ofClusters: x.clusters, firstShare: r(x.firstShare) }))
      : m === 'delay'
        ? pick(a.delay).map((x) => ({ source: x.source, medianMinutesBehindFirst: x.medianDelayMin, clusters: x.clusters }))
        : m === 'near-copy share'
          ? pick(a.syndicated).map((x) => ({ source: x.source, headlines: x.headlines, nearCopies: x.copies, share: r(x.copyShare) }))
          : pick(a.active).map((x) => ({ source: x.source, headlines: x.headlines, copyShare: r(x.copyShare) }));
  if (p.source && !rows.length) return notFound(`publisher "${p.source}" in this window's ${m} table`);
  return ready(
    { window: windowOut(w!), metric: m, headlines: a.headlines, publishers: a.publishers, clustersUsed: a.clusters, rows },
    { timing: 'earliest/delay use clusters new in the window with 3+ publishers', nearCopy: 'headline near-identical to an earlier one' },
  );
}

export async function A10(c: Ctx, { w, p }: Input): Promise<RunOut> {
  const by = String(p.source_grouping) === 'publisher' ? 'publisher' : 'region';
  const a = await analytics.narrative(c.pool, c.projectId, w!, by, 'type');
  if (a.status !== 'ready') return insuff(a.need);
  return ready(narrativeOut(a, w!, p.source ? (g) => has(g, p.source) : undefined), NARRATIVE_RULES);
}
export const NARRATIVE_RULES = { divergence: 'Jensen–Shannon divergence of a group’s mix from all publishers combined (0 = same)', mix: 'share of the group’s tagged headlines per type' };
export function narrativeOut(a: Extract<Awaited<ReturnType<typeof analytics.narrative>>, { status: 'ready' }>, w: Window, keep?: (g: string) => boolean) {
  const lab = a.categories.map((x) => x.label);
  const mix = (sh: number[]) =>
    Object.fromEntries(
      sh
        .map((s, i) => [lab[i], r(s)] as const)
        .filter(([, s]) => (s ?? 0) >= 0.05)
        .sort((x, y) => (y[1] ?? 0) - (x[1] ?? 0))
        .slice(0, 4),
    );
  return {
    window: windowOut(w),
    groupedBy: a.by,
    overall: mix(a.overall),
    groups: a.groups.filter((g) => !keep || keep(g.name)).map((g) => ({ name: g.name, headlines: g.n, divergence: r(g.divergence, 3), mix: mix(g.shares) })),
    groupsLeftOut: a.excluded,
  };
}

// ---------------------------------------------------------------------------------------------
// B: Observatory charts at the latest frame

async function V(c: Ctx, w: Window) {
  return views.loadViews(c.pool, c.projectId, w);
}

export async function B1(c: Ctx, { w }: Input): Promise<RunOut> {
  const v = await V(c, w!);
  return v.status === 'ready' ? ready(views.kpis(v)) : insuff(v.need);
}

export async function B2(c: Ctx, { w }: Input): Promise<RunOut> {
  const v = await V(c, w!);
  if (v.status !== 'ready') return insuff(v.need);
  const l = views.lifecycle(v);
  const totals = l.series.map((s) => s.total);
  return ready(
    {
      window: { from: t(l.from), to: t(l.to) },
      bucketHours: l.bucketHours,
      headlines: sum(totals),
      stories: l.stories.map((s, j) => {
        const counts = l.series.map((b) => b.counts[j]);
        const pk = counts.indexOf(Math.max(...counts));
        return { id: s.id, title: cut(s.title), headlines: s.headlinesInRange, phase: s.phase, firstAt: t(s.firstAt), lastAt: t(s.lastAt), busiestBucket: t(l.series[pk]?.from) };
      }),
      otherStories: sum(l.series.map((s) => s.other)),
      singleHeadlines: sum(l.series.map((s) => s.single)),
      ingestGaps: l.gaps.length,
    },
    { phase: 'emerging < 12h old; growing = last 12h ≥ 1.25× the 12h before; peaking ≥ 60% of its busiest 12h; inactive = 72h quiet', gaps: 'buckets with GDELT files missing: low volume there is missing data' },
  );
}

export async function B3(c: Ctx, { w }: Input): Promise<RunOut> {
  const v = await V(c, w!);
  if (v.status !== 'ready') return insuff(v.need);
  const m = views.momentum(v);
  const q: Record<string, number> = {};
  for (const s of m.stories) q[s.quadrant] = (q[s.quadrant] ?? 0) + 1;
  return ready(
    {
      asOf: t(m.asOf),
      activeStories: m.stories.length,
      medianHeadlines24h: m.medianHeadlines24h,
      byQuadrant: q,
      stories: top(m.stories, 10).map((s) => ({ id: s.id, title: cut(s.title), h24: s.headlines24h, last12h: s.last12h, prior12h: s.prior12h, growth: s.growth, publishers: s.publishers, phase: s.phase, quadrant: s.quadrant })),
    },
    { ...m.rules, quadrants: 'dominant/cooling = above the median 24h volume, growing or not; emerging/fading = below it' },
  );
}

export async function B4(c: Ctx, { w, p }: Input): Promise<RunOut> {
  const v = await V(c, w!);
  if (v.status !== 'ready') return insuff(v.need);
  const d = views.displacement(v, { storyId: p.story_id });
  if (p.story_id && !d.stories.some((s) => s.id === p.story_id)) return notFound(`story ${p.story_id} in this window`);
  const filled = d.series.filter((s) => s.total > 0);
  let leaderChanges = 0;
  let prevLead = -1;
  for (const s of filled) {
    const sh = s.shares.map((x) => x ?? 0);
    const i = sh.indexOf(Math.max(...sh));
    if (prevLead >= 0 && i !== prevLead) leaderChanges++;
    prevLead = i;
  }
  return ready(
    {
      window: windowOut(w!),
      bucketHours: d.bucketHours,
      stories: d.stories.map((s, j) => {
        const sh = filled.map((b) => b.shares[j] ?? 0);
        return { id: s.id, title: cut(s.title), avgShare: r(sum(sh) / (sh.length || 1)), maxShare: r(Math.max(0, ...sh)), latestShare: r(d.latest ? filled[filled.length - 1]?.shares[j] : null) };
      }),
      latest: d.latest && { from: t(d.latest.from), headlines: d.latest.total, leader: d.latest.leader && { id: d.latest.leader.id, title: cut(d.latest.leader.title), share: d.latest.leader.share } },
      leaderChanges,
    },
    { share: 'story headlines / all headlines in the bucket', leaderChanges: 'times the top story of a bucket changed between non-empty buckets' },
  );
}

export async function B5(c: Ctx, { w, p }: Input): Promise<RunOut> {
  const v = await V(c, w!);
  if (v.status !== 'ready') return insuff(v.need);
  const l = views.lifespans(v);
  const list = p.story_id ? l.stories.filter((s) => s.id === p.story_id) : [...l.stories].sort((a, b) => b.headlines - a.headlines).slice(0, 8);
  const hours = l.stories.map((s) => s.activeHours).sort((a, b) => a - b);
  return ready(
    {
      asOf: t(l.asOf),
      stories5plus: l.total,
      medianActiveHours: hours.length ? hours[Math.floor(hours.length / 2)] : null,
      stories: list.map((s) => ({ id: s.id, title: cut(s.title), firstAt: t(s.firstAt), lastAt: t(s.lastAt), activeHours: s.activeHours, hoursSinceLast: s.hoursSinceLast, headlines: s.headlines, phase: s.phase })),
    },
    { activeHours: 'first to last headline', ...l.rules },
  );
}

export async function B6(c: Ctx, { w, p }: Input): Promise<RunOut> {
  const v = await V(c, w!);
  if (v.status !== 'ready') return insuff(v.need);
  const n0 = views.network(v, { storyId: p.story_id });
  type Node = { id: string; title: string; headlines: number; recentHeadlines: number };
  const n = { ...n0, stories: n0.stories as Node[], links: n0.links as { a: string; b: string; similarity: number }[] };
  if (p.story_id && !n.stories.some((s) => s.id === p.story_id)) return notFound(`story ${p.story_id} in the similarity network`);
  const title = new Map(n.stories.map((s) => [s.id, cut(s.title, 50)]));
  return ready(
    {
      asOf: t(n.asOf),
      minSimilarity: n.minSimilarity,
      stories: top(n.stories, 8).map((s) => ({ id: s.id, title: cut(s.title, 80), headlines: s.headlines, recent: s.recentHeadlines })),
      links: top(n.links, 8).map((l) => ({ a: title.get(l.a), b: title.get(l.b), similarity: r(l.similarity) })),
      linksTotal: n.links.length,
    },
    { similarity: 'cosine of the stories’ headline centroids' },
  );
}

export async function B7(c: Ctx, { w }: Input): Promise<RunOut> {
  const v = await V(c, w!);
  if (v.status !== 'ready') return insuff(v.need);
  const s = views.survival(v);
  if (s.status !== 'ready') return insuff(s.need);
  const step = Math.max(1, Math.ceil(s.curve.length / 8));
  return ready(
    {
      window: windowOut(w!),
      stories: s.stories,
      ended: s.ended,
      stillOpen: s.censored,
      medianLifetimeHours: s.medianLifetimeHours,
      curve: s.curve.filter((_, i) => i % step === 0 || i === s.curve.length - 1).map((x) => ({ hours: x.hours, stillActive: x.stillActive })),
    },
    s.rules,
  );
}

export async function B8(c: Ctx, { w, p }: Input): Promise<RunOut> {
  const v = await V(c, w!);
  if (v.status !== 'ready') return insuff(v.need);
  const s = views.sourceCoverage(v, { source: p.source });
  const pi = p.source ? s.publishers.findIndex((x) => x.toLowerCase() === String(p.source).toLowerCase()) : -1;
  if (p.source && pi < 0) return notFound(`publisher "${p.source}" in this window`);
  return ready(
    {
      window: { from: t(s.from), to: t(s.to) },
      stories: s.stories.map((r0) => {
        const tops = r0.byPublisher
          .map((n, i) => [s.publishers[i], n] as const)
          .filter(([, n]) => n > 0)
          .sort((a, b) => b[1] - a[1])
          .slice(0, 3)
          .map(([name, n]) => `${name} ${n}`);
        return { id: r0.id, title: cut(r0.title), headlines: r0.headlines, publishers: r0.publishers, ...(pi >= 0 ? { fromAsked: r0.byPublisher[pi] } : { topPublishers: tops }) };
      }),
    },
    { publishers: 'distinct publishers that covered the story in the window' },
  );
}

export async function B9(c: Ctx, { w }: Input): Promise<RunOut> {
  const v = await V(c, w!);
  if (v.status !== 'ready') return insuff(v.need);
  const l = views.leadLag(v);
  return { status: 'unsupported', reason: l.need, detail: l.checks };
}

// ---------------------------------------------------------------------------------------------
// C: one story

/** The story profile as of the project's now; null when the id is unknown. */
export async function profile(c: Ctx, storyId: string): Promise<StoryProfile | null> {
  const now = c.clock.asOf.getTime();
  const p = await storyProfile(c.pool, c.projectId, storyId, now, now);
  return p && p.status === 'ready' ? p : null;
}

export const MEASURES = ['coverage', 'velocity', 'acceleration', 'novelty', 'drift', 'coherence'] as const;

export function storyProps(s: StoryProfile) {
  const n = s.headlines.length;
  return {
    id: s.id,
    title: cut(s.title),
    firstAt: t(s.firstAt),
    lastAt: t(s.lastAt),
    hoursSinceLast: r((Date.parse(s.projectAsOf) - Date.parse(s.lastAt)) / HOUR, 1),
    headlines: n,
    publishers: s.publishers.length,
    developments: s.developments.length,
    merged: s.merged && { into: s.merged.into, at: t(s.merged.at), title: cut(s.merged.title) },
    absorbedStories: s.absorbed.length,
    ingestGapHours: s.coverage.gapHours,
  };
}

/** Story measures over [from, to) of its own series. */
export function storyMeasures(s: StoryProfile, want: string[], from?: number, to?: number) {
  const series = s.series.filter((p) => (from === undefined || Date.parse(p.t) >= from) && (to === undefined || Date.parse(p.t) < to));
  const out: Record<string, unknown> = { bucketHours: s.bucketHours };
  const end = Date.parse(s.projectAsOf);
  const times = s.headlines.map((h) => Date.parse(h.at));
  const inSpan = (a: number, b: number) => times.filter((x) => x >= a && x < b).length;
  if (want.includes('coverage')) {
    const pk = series.reduce((b, p) => (p.all > (b?.all ?? -1) ? p : b), null as (typeof series)[number] | null);
    out.coverage = {
      headlines: sum(series.map((p) => p.all)),
      originals: sum(series.map((p) => p.originals)),
      copies: sum(series.map((p) => p.copies)),
      busiestBucket: pk && { from: t(pk.t), headlines: pk.all },
      lastBuckets: series.slice(-4).map((p) => ({ from: t(p.t), headlines: p.all })),
    };
  }
  if (want.includes('velocity')) {
    const life = Math.max(1, (Date.parse(s.lastAt) - Date.parse(s.firstAt)) / HOUR);
    out.velocity = { last24h: inSpan(end - 24 * HOUR, end), perHourOverLife: r(s.headlines.length / life, 2) };
  }
  if (want.includes('acceleration')) {
    const a = inSpan(end - 12 * HOUR, end);
    const b = inSpan(end - 24 * HOUR, end - 12 * HOUR);
    out.acceleration = { last12h: a, prior12h: b, change: a - b };
  }
  if (want.includes('novelty')) {
    const k = { new: 0, related: 0, near: 0, copy: 0 };
    for (const h of s.headlines) if (from === undefined || Date.parse(h.at) >= from) k[h.novelty]++;
    const n = k.new + k.related + k.near + k.copy;
    out.novelty = { ...k, newShare: r(n ? k.new / n : null), nearOrCopyShare: r(n ? (k.near + k.copy) / n : null) };
  }
  if (want.includes('drift') || want.includes('coherence')) {
    const d = s.drift;
    const last = d[d.length - 1];
    out.drift = last
      ? { latest: { at: t(last.t), drift: r(last.drift), coherence: r(last.coherence) }, maxDrift: r(Math.max(...d.map((x) => x.drift))), minCoherence: r(Math.min(...d.map((x) => x.coherence))) }
      : null;
  }
  return out;
}
export const STORY_RULES = {
  novelty: 'new = unlike every earlier headline; near/copy = near-identical to an earlier one',
  drift: '1 − cosine of the latest originals to the founding headline',
  coherence: 'mean cosine of the story’s originals to their centroid',
};

export async function C_story_chart(c: Ctx, { p }: Input): Promise<RunOut> {
  const s = await profile(c, p.story_id);
  if (!s) return notFound(`story ${p.story_id}`);
  const want: string[] = p.measures?.length ? p.measures : ['coverage'];
  let from: number | undefined;
  let to: number | undefined;
  if (p.time_range) {
    const w = windowOf(c.clock, p.time_range);
    from = w.from.getTime();
    to = w.to.getTime();
  }
  return ready(
    { properties: storyProps(s), ...storyMeasures(s, want, from, to) },
    { ...STORY_RULES, novelty: `new = cosine < ${s.thresholds.newBelow} to every earlier headline; near ≥ ${s.thresholds.nearAtLeast}; copy = same text` },
  );
}

export async function C_timeline(c: Ctx, { p }: Input): Promise<RunOut> {
  const s = await profile(c, p.story_id);
  if (!s) return notFound(`story ${p.story_id}`);
  const after = p.after_timestamp ? Date.parse(p.after_timestamp) : -Infinity;
  const devs = s.developments.filter((d) => Date.parse(d.at) > after);
  return ready(
    {
      story: { id: s.id, title: cut(s.title) },
      developments: devs.length,
      shown: Math.min(devs.length, 15),
      timeline: top(devs, 15).map((d) => ({ at: t(d.at), title: cut(d.title, 140), source: d.source, support: d.support, publishers: d.publishers })),
    },
    { development: `a headline with cosine < ${s.thresholds.newBelow} to every earlier one`, support: 'later headlines closest to it' },
  );
}

export async function C_similar_stories(c: Ctx, { p }: Input): Promise<RunOut> {
  const s = await profile(c, p.story_id);
  if (!s) return notFound(`story ${p.story_id}`);
  return ready(
    {
      story: { id: s.id, title: cut(s.title) },
      similar: top(s.similar, 8).map((x) => ({ id: x.id, title: cut(x.title), similarity: r(x.sim), relation: x.relation, firstAt: t(x.firstAt), lastAt: t(x.lastAt), headlines: x.headlines })),
    },
    { similarity: 'cosine of headline centroids', relation: 'earlier / concurrent / later than this story' },
  );
}

export async function C_evidence_lists(c: Ctx, { p }: Input): Promise<RunOut> {
  const s = await profile(c, p.story_id);
  if (!s) return notFound(`story ${p.story_id}`);
  let rows = s.headlines.filter((h) => !p.source || has(h.source, p.source));
  let filtered: string | null = null;
  if (p.entity || p.location) {
    const d = await analytics.headlines(c.pool, c.projectId, {
      from: new Date(s.firstAt),
      to: new Date(Date.parse(s.lastAt) + 60_000),
      story: s.id,
      entity: p.entity,
      place: p.location,
      source: p.source,
      limit: 30,
    });
    const urls = new Set(d.rows.map((x) => x.url));
    rows = rows.filter((h) => urls.has(h.url));
    filtered = `${d.total} headlines of the story name it`;
  }
  return ready(
    {
      story: { id: s.id, title: cut(s.title) },
      publishers: (p.source ? s.publishers.filter((x) => has(x.source, p.source)) : top(s.publishers, 6)).map((x) => ({ source: x.source, headlines: x.headlines, copies: x.copies, firstAt: t(x.firstAt) })),
      publishersTotal: s.publishers.length,
      entities: Object.fromEntries(Object.entries(s.entities).map(([k, v]) => [k, top(v, 4).map((e) => `${e.name} (${e.n})`)])),
      headlines: top(rows.filter((h) => h.novelty !== 'copy'), 8).map((h) => ({ at: t(h.at), source: h.source, title: cut(h.title, 120), novelty: h.novelty, label: h.label })),
      headlinesTotal: rows.length,
      filtered,
    },
    { list: 'earliest first, exact copies left out' },
  );
}

/** Publisher countries by TLD, for grouping. */
export const countryOf = (source: string) => publisherRegion(source);
