/**
 * CHAIN_* labels: several charts run in a fixed order with fixed picks. Code measures and sets
 * flags; it never combines them into a verdict. Every threshold below is a starting value to tune
 * (unverified against labelled cases).
 */
import * as analytics from '../pipeline/analytics';
import { ANOMALY } from '../pipeline/analytics/anomaly';
import { views } from '../pipeline/observatory';
import { STORY_CONFIG } from '../pipeline/stories/config';
import * as R from './runners';
import { cut, r, ready, t, trend, TREND_RULE, windowOut, type Ctx, type Input, type RunOut } from './shape';
import { customWindow, windowOf } from './window';

const HOUR = 3_600_000;

export const CHAIN = {
  lastDays: { stories: 5, headlinesPerStory: 3 },
  unusualToday: { stories: 3 },
  storyDefault: { mixedCoherenceBelow: 0.6, mixedDriftAbove: 0.3 },
  storyDied: { quietHours: STORY_CONFIG.dormantHours },
  credible: { headlines: 5 },
  sourcesDiffer: { publishers: 8, examplesPerGroup: 2, regionIfCountriesAbove: 8 },
};

type H = { at: string; source: string; title: string };
const line = (h: H) => ({ at: t(h.at), source: h.source, title: cut(h.title, 110) });

// ---------------------------------------------------------------------------------------------

/** B3 rank → B2 → 3 headlines per story (latest, earliest, most-copied; deduped). */
export async function CHAIN_last_days(c: Ctx, { w }: Input): Promise<RunOut> {
  const v = await views.loadViews(c.pool, c.projectId, w!);
  if (v.status !== 'ready') return { status: 'insufficient', need: v.need };
  const ranked = views.momentum(v).stories.slice(0, CHAIN.lastDays.stories);
  if (!ranked.length) return { status: 'insufficient', need: 'active stories with a headline in the last 24h' };
  const life = views.lifecycle(v, { storyIds: ranked.map((s) => s.id) });
  const stories = await Promise.all(
    ranked.map(async (s) => {
      const lc = life.stories.find((x) => x.id === s.id);
      const p = await R.profile(c, s.id);
      const hs = (p?.headlines ?? []).filter((h) => Date.parse(h.at) >= w!.from.getTime());
      const byTime = [...hs].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
      const copied = p ? [...p.developments].sort((a, b) => b.support - a.support)[0] : undefined;
      const want = [byTime[byTime.length - 1], byTime[0], copied && hs.find((h) => h.url === copied.url)].filter(Boolean) as H[];
      const seen = new Set<string>();
      const pick: H[] = [];
      for (const h of [...want, ...byTime.reverse()]) {
        const k = h.title.toLowerCase();
        if (seen.has(k)) continue;
        seen.add(k);
        pick.push(h);
        if (pick.length === CHAIN.lastDays.headlinesPerStory) break;
      }
      return {
        id: s.id,
        title: cut(s.title, 80),
        h24: s.headlines24h,
        growth: s.growth,
        quadrant: s.quadrant,
        phase: s.phase,
        inWindow: lc?.headlinesInRange ?? null,
        headlines: pick.map(line),
      };
    }),
  );
  return ready(
    { window: windowOut(w!), stories },
    { rank: 'most headlines in the last 24h (B3)', headlines: 'latest, earliest in the window, and the most-copied development; duplicates replaced by the next most recent' },
  );
}

/** A4 → A5 → A7 → A6 → incident headlines. One flag per chart, no combined verdict. */
export async function CHAIN_escalation(c: Ctx, inp: Input): Promise<RunOut> {
  const { w, cmp } = inp;
  const prevW = cmp!.w;
  const [ev, evP, hist, volP, geo, geoP, st, heads] = await Promise.all([
    analytics.events(c.pool, c.projectId, w!),
    analytics.events(c.pool, c.projectId, prevW),
    analytics.history(c.pool, c.projectId, w!, 'volume'),
    analytics.history(c.pool, c.projectId, prevW, 'volume'),
    analytics.geography(c.pool, c.projectId, w!),
    analytics.geography(c.pool, c.projectId, prevW),
    cmp!.adjacent ? analytics.structure(c.pool, c.projectId, w!) : Promise.resolve(null),
    analytics.headlines(c.pool, c.projectId, { from: w!.from, to: w!.to, label: 'incident', limit: 5 }),
  ]);
  const n = (x: { status: string; totals?: { newIncidents: number } } | null) => (x && x.status === 'ready' ? (x as any).totals.newIncidents : null);
  const vol = hist.status === 'ready' ? hist.current.total : null;
  const volPrev = volP.status === 'ready' ? volP.current.total : null;
  const topShare = (g: typeof geo) => (g.status === 'ready' && g.countries[0] ? { name: g.countries[0].name, share: g.countries[0].share } : null);
  const g0 = topShare(geo);
  const g1 = topShare(geoP);
  const geoFlag = !g0 || !g1 ? 'no_comparison' : g0.share > g1.share * 1.2 ? 'up' : g0.share < g1.share * 0.8 ? 'down' : 'flat';
  return ready(
    {
      window: windowOut(w!),
      comparison: windowOut(prevW),
      newIncidents: { now: n(ev as any), before: n(evP as any), flag: n(ev as any) === null ? 'insufficient' : trend(n(ev as any), n(evP as any)) },
      headlineVolume: { now: vol, before: volPrev, flag: vol === null ? 'insufficient' : trend(vol, volPrev) },
      geography: {
        topCountryNow: g0 && { name: g0.name, share: r(g0.share) },
        topCountryBefore: g1 && { name: g1.name, share: r(g1.share) },
        concentrationFlag: geoFlag,
        rising: geo.status === 'ready' && geo.hotspots ? geo.hotspots.slice(0, 3).map((h) => h.name) : [],
      },
      structure: st
        ? st.status === 'ready'
          ? Object.fromEntries([...st.dims, st.sources].map((d) => [d.key, 'status' in d ? 'insufficient' : d.verdict]))
          : { insufficient: st.need }
        : { unavailable: 'structure compares only with the period right before the window' },
      incidentHeadlines: heads.rows.map((x) => line({ at: x.ts, source: x.source, title: x.title })),
    },
    {
      flag: TREND_RULE,
      concentrationFlag: 'top country’s share of headlines, ±20% relative = flat',
      structure: 'stable / reporting (publisher mix only) / content / shifted per dimension',
      note: 'four separate readings; the code does not combine them',
    },
  );
}

/** Spikes → B3 → C_story_chart (coverage + novelty) for the stories behind the top spikes. */
export async function CHAIN_unusual_today(c: Ctx, { w }: Input): Promise<RunOut> {
  const a = await analytics.anomalies(c.pool, c.projectId, w!);
  if (a.status !== 'ready') return { status: 'insufficient', need: a.need };
  // stories need a longer view than today to be ranked: 3 days ending now
  const vw = customWindow(c.clock, c.clock.asOf.getTime() - 72 * HOUR, c.clock.asOf.getTime(), '3d');
  const v = await views.loadViews(c.pool, c.projectId, vw);
  if (v.status !== 'ready') return { status: 'insufficient', need: v.need };
  const mom = views.momentum(v).stories;
  const drops = a.series.filter((p) => p.flag === 'drop').map((p) => ({ hour: t(p.t), observed: p.observed, expected: r(p.expected, 0) }));
  const rules = {
    spike: `hour with z >= ${ANOMALY.zSpike}, >= ${ANOMALY.minObserved} headlines and >= ${ANOMALY.minExcess} above expected`,
    stories: 'stories with the most headlines inside the spike hours',
  };
  if (!a.episodes.length)
    return ready(
      {
        window: windowOut(w!),
        flag: 'nothing_unusual',
        drops,
        topByMomentum: mom.slice(0, CHAIN.unusualToday.stories).map((s) => ({ id: s.id, title: cut(s.title), h24: s.headlines24h, growth: s.growth, quadrant: s.quadrant })),
      },
      rules,
    );
  const spikes = [...a.episodes].sort((x, y) => y.peakZ - x.peakZ);
  const top = spikes[0];
  const inSpike = v.m.d.stories
    .map((s, i) => ({ id: s.id, n: v.m.times[i].filter((x) => x >= Date.parse(top.start) && x < Date.parse(top.end)).length }))
    .filter((x) => x.n > 0);
  const byRoot = new Map<string, number>();
  for (const x of inSpike) {
    const i = v.m.d.stories.findIndex((s) => s.id === x.id);
    let j = i;
    while (v.m.d.stories[j].mergedInto !== null) j = v.m.d.stories[j].mergedInto!;
    const id = v.m.d.stories[j].id;
    byRoot.set(id, (byRoot.get(id) ?? 0) + x.n);
  }
  const picked = [...byRoot].sort((a0, b) => b[1] - a0[1]).slice(0, CHAIN.unusualToday.stories);
  const stories = await Promise.all(
    picked.map(async ([id, n]) => {
      const p = await R.profile(c, id);
      const m = mom.find((s) => s.id === id);
      return p
        ? { ...R.storyProps(p), inSpike: n, momentum: m ? { h24: m.headlines24h, growth: m.growth, quadrant: m.quadrant } : null, ...R.storyMeasures(p, ['coverage', 'novelty']) }
        : { id, inSpike: n };
    }),
  );
  return ready(
    {
      window: windowOut(w!),
      flag: 'spikes',
      spikes: spikes.slice(0, 3).map((e) => ({ from: t(e.start), to: t(e.end), peakZ: r(e.peakZ, 1), observed: e.observed, expected: r(e.expected, 0), strength: e.strength })),
      drops,
      storiesBehindTopSpike: stories,
    },
    rules,
  );
}

/** Properties → timeline → coverage + novelty (+ drift only when the story looks mixed). */
export async function CHAIN_story_default(c: Ctx, { p }: Input): Promise<RunOut> {
  const s = await R.profile(c, p.story_id);
  if (!s) return { status: 'not_found', what: `story ${p.story_id}` };
  const last = s.drift[s.drift.length - 1];
  const k = CHAIN.storyDefault;
  const mixed = !!last && (last.coherence < k.mixedCoherenceBelow || last.drift > k.mixedDriftAbove);
  const m = R.storyMeasures(s, mixed ? ['coverage', 'novelty', 'drift'] : ['coverage', 'novelty']);
  return ready(
    {
      properties: R.storyProps(s),
      timeline: s.developments.slice(0, 10).map((d) => ({ at: t(d.at), source: d.source, title: cut(d.title, 140), support: d.support })),
      developmentsTotal: s.developments.length,
      ...m,
      mixedFlag: mixed,
    },
    {
      mixedFlag: `coherence < ${k.mixedCoherenceBelow} or drift > ${k.mixedDriftAbove} at the latest point (thresholds unverified)`,
      drift: '1 − cosine to the founding headline',
      coherence: 'mean cosine of originals to their centroid',
    },
  );
}

/** Coverage + acceleration → its lifespan vs the typical one (B5 survival median). */
export async function CHAIN_story_died(c: Ctx, { p }: Input): Promise<RunOut> {
  const s = await R.profile(c, p.story_id);
  if (!s) return { status: 'not_found', what: `story ${p.story_id}` };
  const props = R.storyProps(s);
  const w = windowOf(c.clock, '30d');
  const v = await views.loadViews(c.pool, c.projectId, w);
  let typical: number | null = null;
  let ownPhase: string | null = null;
  if (v.status === 'ready') {
    const sv = views.survival(v);
    typical = sv.status === 'ready' ? sv.medianLifetimeHours : null;
    ownPhase = views.lifespans(v, { minHeadlines: 1 }).stories.find((x) => x.id === s.id)?.phase ?? null;
  }
  const active = r((Date.parse(s.lastAt) - Date.parse(s.firstAt)) / HOUR, 1);
  return ready(
    {
      properties: props,
      quietFlag: (props.hoursSinceLast ?? 0) >= CHAIN.storyDied.quietHours,
      phase: ownPhase,
      ...R.storyMeasures(s, ['coverage', 'acceleration']),
      lifespan: { activeHours: active, typicalMedianHours: typical },
    },
    {
      quietFlag: `no headline for ${CHAIN.storyDied.quietHours}h: quiet in coverage, not that the event ended`,
      typical: 'median first-to-last-headline time of stories first seen in the last 30 days (3+ headlines, Kaplan–Meier)',
    },
  );
}

/** Publishers → 5 headlines from different publishers. No credibility score. */
export async function CHAIN_credible(c: Ctx, { p }: Input): Promise<RunOut> {
  const s = await R.profile(c, p.story_id);
  if (!s) return { status: 'not_found', what: `story ${p.story_id}` };
  const n = s.headlines.length;
  const near = s.headlines.filter((h) => h.novelty === 'near' || h.novelty === 'copy').length;
  const pool = [...s.headlines].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const pick: typeof pool = [];
  const used = new Set<string>();
  for (const h of pool) {
    if (pick.length && (h.novelty === 'copy' || h.novelty === 'near')) continue;
    if (used.has(h.source)) continue;
    used.add(h.source);
    pick.push(h);
    if (pick.length === CHAIN.credible.headlines) break;
  }
  return ready(
    {
      claim: p.claim ?? null,
      story: { id: s.id, title: cut(s.title), headlines: n },
      publishers: s.publishers.length,
      nearCopyShare: r(n ? near / n : null),
      topPublishers: s.publishers.slice(0, 6).map((x) => `${x.source} ${x.headlines}`),
      headlines: pick.map((h) => ({ ...line(h), novelty: h.novelty, label: h.label })),
    },
    {
      headlines: 'the earliest, then one per publisher, skipping near-copies',
      note: 'counts of who reported it; the code does not judge whether the claim is true',
    },
  );
}

/** Narrative mix → A9 on the same top publishers → busiest stories each covered → example headlines. */
export async function CHAIN_sources_differ(c: Ctx, { w, p }: Input): Promise<RunOut> {
  const k = CHAIN.sourcesDiffer;
  const src = await analytics.sources(c.pool, c.projectId, w!);
  if (src.status !== 'ready') return { status: 'insufficient', need: src.need };
  let pubs = src.active.slice(0, k.publishers).map((x) => x.source);
  let story: { id: string; title: string } | null = null;
  if (p.story_id) {
    const s = await R.profile(c, p.story_id);
    if (!s) return { status: 'not_found', what: `story ${p.story_id}` };
    story = { id: s.id, title: cut(s.title) };
    pubs = s.publishers.slice(0, k.publishers).map((x) => x.source);
  }
  if (p.source && !pubs.some((x) => x.toLowerCase() === String(p.source).toLowerCase())) pubs = [...pubs.slice(0, k.publishers - 1), p.source];
  const countries = new Set(src.active.map((x) => R.countryOf(x.source)).filter(Boolean));
  const byRegion = countries.size > k.regionIfCountriesAbove;
  const [nPub, nReg, v] = await Promise.all([
    analytics.narrative(c.pool, c.projectId, w!, 'publisher', 'type'),
    byRegion ? analytics.narrative(c.pool, c.projectId, w!, 'region', 'type') : Promise.resolve(null),
    story ? Promise.resolve(null) : views.loadViews(c.pool, c.projectId, w!),
  ]);
  let busiestStories: unknown = null;
  if (v && v.status === 'ready') {
    const sc = views.sourceCoverage(v, { source: p.source });
    busiestStories = sc.stories.slice(0, 6).map((r0) => ({
      id: r0.id,
      title: cut(r0.title, 80),
      headlines: r0.headlines,
      publishers: r0.publishers,
      topPublishers: r0.byPublisher
        .map((n, i) => [sc.publishers[i], n] as const)
        .filter(([, n]) => n > 0)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 3)
        .map(([name, n]) => `${name} ${n}`),
    }));
  }
  const set = new Set(pubs.map((x) => x.toLowerCase()));
  const timing = (xs: typeof src.earliest) => Object.fromEntries(xs.filter((x) => set.has(x.source.toLowerCase())).map((x) => [x.source, x]));
  const early = timing(src.earliest);
  const examples = await Promise.all(
    pubs.map(async (pb) => {
      const d = await analytics.headlines(c.pool, c.projectId, { from: w!.from, to: w!.to, source: pb, story: story?.id, limit: k.examplesPerGroup });
      return [pb, d.rows.map((x) => cut(x.title, 90))] as const;
    }),
  );
  return ready(
    {
      window: windowOut(w!),
      story,
      publishers: pubs.map((pb) => {
        const a = src.active.find((x) => x.source === pb);
        const e = early[pb];
        return {
          source: pb,
          country: R.countryOf(pb),
          headlines: a?.headlines ?? null,
          copyShare: a ? r(a.copyShare) : null,
          firstIn: e ? `${e.firstCredit}/${e.clusters}` : null,
          medianMinutesBehind: e?.medianDelayMin ?? null,
          examples: Object.fromEntries(examples)[pb],
        };
      }),
      narrativeByPublisher: nPub.status === 'ready' ? R.narrativeOut(nPub, w!, (g) => set.has(g.toLowerCase())) : { insufficient: nPub.need },
      busiestStories,
      narrativeByCountry: nReg ? (nReg.status === 'ready' ? R.narrativeOut(nReg, w!) : { insufficient: nReg.need }) : null,
    },
    {
      publishers: `top ${k.publishers} by headline volume${story ? ' in the story' : ''}, the same set for every part`,
      busiestStories: 'without story_id: the busiest stories in the window and the publishers that covered each most',
      byCountry: `added when publishers span more than ${k.regionIfCountriesAbove} countries (by web domain)`,
      ...R.NARRATIVE_RULES,
    },
  );
}

