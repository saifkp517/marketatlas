/**
 * One story as an investigation workspace, as of a moment (default: the project's now). Every
 * number is computed from the story's headlines before that moment; nothing after it is read.
 *
 *   coverage    headlines, originals, near-copies and first-time publishers per bucket
 *   novelty     each original headline against the earlier headlines of the story (embedding
 *               cosine): new (< newBelow), related, near-duplicate (>= nearAtLeast); dedup copies
 *   developments the new headlines in time order; every later headline supports the development
 *               it is most similar to (its original's, for a copy)
 *   drift       after each bucket: 1 - cosine(centroid of the originals so far, founding headline),
 *               the step from the previous bucket's centroid, and coherence (mean cosine to centroid)
 *   similar     other stories (as of the moment) ranked by centroid cosine to this one's centroid
 */
import type { Pool } from 'pg';
import { countryName } from '../analytics/reference';
import { HOUR_MS, OBS } from './config';
import { corpusOf, hourlyCoverage, type Corpus, type Headline } from './corpus';
import { storyAt } from './identity';
import { VecSum, dot } from './vec';

type Q = Pick<Pool, 'query'>;

export type Novelty = 'new' | 'related' | 'near' | 'copy';

export interface StoryHeadline {
  id: string;
  at: string;
  title: string;
  url: string;
  source: string;
  novelty: Novelty;
  /** Highest cosine to an earlier headline of the story; null for the first and for copies. */
  sim: number | null;
  /** Index of the development it is (new) or supports. */
  dev: number;
  /** incident / commentary from the classifier (>= 0.7 or human), null if unlabeled. */
  label: 'incident' | 'commentary' | null;
  /** Story it arrived in when that is not this one (it joined through a merge). */
  via: string | null;
}

export interface Development {
  i: number;
  at: string;
  title: string;
  url: string;
  source: string;
  /** Later headlines closest to it (copies included). */
  support: number;
  publishers: number;
}

export interface SeriesPoint {
  t: string;
  all: number;
  originals: number;
  copies: number;
  newPublishers: number;
  novel: number;
  related: number;
  near: number;
  /** Share of the bucket's expected files that were ingested; null when coverage was not recorded. */
  coverage: number | null;
}

export interface DriftPoint {
  t: string;
  originals: number;
  drift: number;
  step: number | null;
  coherence: number;
}

export interface SimilarStory {
  id: string;
  title: string;
  firstAt: string;
  lastAt: string;
  headlines: number;
  sim: number;
  relation: 'earlier' | 'concurrent' | 'later';
}

export interface StoryProfile {
  status: 'ready';
  id: string;
  asOf: string;
  projectAsOf: string;
  title: string;
  url: string;
  source: string;
  firstAt: string;
  lastAt: string;
  /** Merged into another story at or before asOf: the profile stops at the merge. */
  merged: { into: string; at: string; title: string } | null;
  /** Stories merged into this one by asOf. */
  absorbed: { id: string; at: string; title: string; headlines: number }[];
  bucketHours: number;
  series: SeriesPoint[];
  drift: DriftPoint[];
  developments: Development[];
  headlines: StoryHeadline[];
  similar: SimilarStory[];
  publishers: {
    source: string;
    headlines: number;
    copies: number;
    firstAt: string;
  }[];
  entities: Record<
    'places' | 'orgs' | 'persons' | 'countries',
    { name: string; n: number }[]
  >;
  coverage: { recorded: boolean; gapHours: number; lifeHours: number };
  thresholds: {
    newBelow: number;
    nearAtLeast: number;
    inactiveHours: number;
    attachCapHours: number;
  };
}

export interface NotYet {
  status: 'not-yet';
  firstAt: string;
  asOf: string;
}

const iso = (t: number) => new Date(t).toISOString();

/** Novelty of each member against the earlier members, and the developments. Pure. */
export function noveltyOf(members: Headline[]): {
  novelty: Novelty[];
  sim: (number | null)[];
  dev: number[];
  devs: number[];
} {
  const cfg = OBS.novelty;
  const novelty: Novelty[] = [];
  const sim: (number | null)[] = [];
  const dev: number[] = [];
  const devs: number[] = [];
  const pos = new Map<string, number>();
  members.forEach((h, i) => {
    pos.set(h.id, i);
    const orig = h.copyOf ? pos.get(h.copyOf) : undefined;
    if (h.copyOf || !h.emb) {
      novelty.push('copy');
      sim.push(null);
      dev.push(orig !== undefined ? dev[orig] : Math.max(0, devs.length - 1));
      return;
    }
    let best = -Infinity;
    for (let j = 0; j < i; j++) {
      const e = members[j].emb;
      if (e) best = Math.max(best, dot(h.emb, e));
    }
    const s = best === -Infinity ? null : best;
    sim.push(s);
    const kind: Novelty =
      s === null || s < cfg.newBelow
        ? 'new'
        : s >= cfg.nearAtLeast
          ? 'near'
          : 'related';
    novelty.push(kind);
    if (kind === 'new') {
      devs.push(i);
      dev.push(devs.length - 1);
    } else {
      let bd = 0;
      let bs = -Infinity;
      devs.forEach((d, k) => {
        const s2 = dot(h.emb!, members[d].emb!);
        if (s2 > bs) {
          bs = s2;
          bd = k;
        }
      });
      dev.push(bd);
    }
  });
  return { novelty, sim, dev, devs };
}

/** Bucket size for a story's life: hourly up to two days, then 3h, then 6h. */
export const storyBucketHours = (lifeMs: number) =>
  lifeMs <= 48 * HOUR_MS ? 1 : lifeMs <= 7 * 24 * HOUR_MS ? 3 : 6;

export function buildProfile(
  c: Corpus,
  storyId: string,
  asOfReq: number,
  projectAsOf: number,
): StoryProfile | NotYet | null {
  const exists =
    c.headlines.some((h) => h.story === storyId) || c.merges.has(storyId);
  if (!exists) return null;
  const merge = c.merges.get(storyId);
  // A story merged before the moment asked for ends at the merge.
  const asOf = merge && merge.at < asOfReq ? merge.at : asOfReq;
  const known = c.headlines.filter((h) => h.ts < asOf);
  const members = known.filter(
    (h) => storyAt(c.merges, h.story, asOf) === storyId,
  );
  if (!members.length) {
    const first = c.headlines.find((h) => h.story === storyId);
    return {
      status: 'not-yet',
      firstAt: iso(first?.ts ?? asOf),
      asOf: iso(asOfReq),
    };
  }

  const first = members[0].ts;
  const last = members[members.length - 1].ts;
  const bh = storyBucketHours(asOf - first);
  const B = bh * HOUR_MS;
  const origin = Math.floor(first / B) * B;
  // the life so far, plus the quiet stretch after it (up to the inactive threshold) when there is one
  const end = Math.min(
    asOf,
    Math.max(last + B, last + OBS.inactiveHours * HOUR_MS),
  );
  const nb = Math.max(1, Math.ceil((end - origin) / B));
  const { novelty, sim, dev, devs } = noveltyOf(members);

  const hours = Math.ceil((origin + nb * B - origin) / HOUR_MS);
  const cov = hourlyCoverage(c, origin, hours, asOf);
  const recorded = c.filesOk.length + c.filesMissing.length > 0;
  const series: SeriesPoint[] = Array.from({ length: nb }, (_, b) => {
    let ok = 0;
    let exp = 0;
    for (let h = b * bh; h < (b + 1) * bh && h < hours; h++) {
      ok += Math.min(cov.ok[h], cov.expected[h]);
      exp += cov.expected[h];
    }
    return {
      t: iso(origin + b * B),
      all: 0,
      originals: 0,
      copies: 0,
      newPublishers: 0,
      novel: 0,
      related: 0,
      near: 0,
      coverage: recorded && exp > 0 ? ok / exp : null,
    };
  });
  const seenPub = new Set<string>();
  members.forEach((h, i) => {
    const p = series[Math.floor((h.ts - origin) / B)];
    if (!p) return;
    p.all++;
    if (h.copyOf) p.copies++;
    else p.originals++;
    if (!seenPub.has(h.source)) {
      seenPub.add(h.source);
      p.newPublishers++;
    }
    if (novelty[i] === 'new') p.novel++;
    else if (novelty[i] === 'related') p.related++;
    else p.near++;
  });

  // drift and coherence after each bucket that added an original
  const drift: DriftPoint[] = [];
  const anchor = members.find((h) => h.emb)?.emb ?? null;
  if (anchor) {
    const s = new VecSum(c.dim);
    let prev: Float32Array | null = null;
    for (let b = 0; b < nb; b++) {
      const bEnd = origin + (b + 1) * B;
      let added = false;
      for (const h of members)
        if (h.emb && h.ts >= origin + b * B && h.ts < bEnd) {
          s.add(h.emb);
          added = true;
        }
      if (!added) continue;
      const cen = s.centroid()!;
      drift.push({
        t: iso(Math.min(bEnd, asOf)),
        originals: s.n,
        drift: 1 - dot(cen, anchor),
        step: prev ? 1 - dot(cen, prev) : null,
        coherence: s.coherence()!,
      });
      prev = cen;
    }
  }

  const supportPubs = devs.map(() => new Set<string>());
  const support = devs.map(() => 0);
  members.forEach((h, i) => {
    supportPubs[dev[i]]?.add(h.source);
    if (novelty[i] !== 'new') support[dev[i]] = (support[dev[i]] ?? 0) + 1;
  });
  const developments: Development[] = devs.map((d, k) => ({
    i: k,
    at: iso(members[d].ts),
    title: members[d].title,
    url: members[d].url,
    source: members[d].source,
    support: support[k],
    publishers: supportPubs[k].size,
  }));

  // similar stories: centroids of every story (identity as of asOf) from originals before asOf
  const groups = new Map<
    string,
    {
      sum: VecSum;
      n: number;
      first: number;
      last: number;
      title: string | null;
    }
  >();
  for (const h of known) {
    const r = storyAt(c.merges, h.story, asOf);
    let g = groups.get(r);
    if (!g)
      groups.set(
        r,
        (g = {
          sum: new VecSum(c.dim),
          n: 0,
          first: h.ts,
          last: h.ts,
          title: null,
        }),
      );
    g.n++;
    g.last = h.ts;
    if (h.emb) {
      g.sum.add(h.emb);
      if (g.title === null) g.title = h.title;
    }
  }
  const mine = groups.get(storyId)?.sum.centroid() ?? null;
  const similar: SimilarStory[] = [];
  if (mine)
    for (const [id, g] of groups) {
      if (id === storyId || g.n < OBS.similar.minHeadlines) continue;
      const cen = g.sum.centroid();
      if (!cen) continue;
      const s = dot(mine, cen);
      if (s < OBS.similar.minSim) continue;
      similar.push({
        id,
        title: g.title ?? '',
        firstAt: iso(g.first),
        lastAt: iso(g.last),
        headlines: g.n,
        sim: s,
        relation:
          g.last < first ? 'earlier' : g.first > last ? 'later' : 'concurrent',
      });
    }
  similar.sort((a, b) => b.sim - a.sim);

  const pubs = new Map<
    string,
    { headlines: number; copies: number; firstAt: number }
  >();
  for (const h of members) {
    const p = pubs.get(h.source);
    if (p) {
      p.headlines++;
      if (h.copyOf) p.copies++;
    } else
      pubs.set(h.source, {
        headlines: 1,
        copies: h.copyOf ? 1 : 0,
        firstAt: h.ts,
      });
  }

  // hours of the story's life (first headline to the end shown) with no ingested file
  let gapHours = 0;
  for (let h = 0; h < hours; h++)
    if (cov.expected[h] > 0 && cov.ok[h] < cov.expected[h])
      gapHours += (cov.expected[h] - Math.min(cov.ok[h], cov.expected[h])) / 4;

  const absorbed = [...c.merges]
    .filter(([, m]) => m.into === storyId && m.at < asOf)
    .map(([id, m]) => {
      const own = c.headlines.filter((h) => h.story === id && h.ts < m.at);
      return {
        id,
        at: iso(m.at),
        title: own.find((h) => !h.copyOf)?.title ?? own[0]?.title ?? id,
        headlines: own.length,
      };
    });
  const into = merge && merge.at < asOfReq ? merge.into : null;
  const firstOrig = members.find((h) => !h.copyOf) ?? members[0];

  return {
    status: 'ready',
    id: storyId,
    asOf: iso(asOf),
    projectAsOf: iso(projectAsOf),
    title: firstOrig.title,
    url: firstOrig.url,
    source: firstOrig.source,
    firstAt: iso(first),
    lastAt: iso(last),
    merged: into
      ? {
          into,
          at: iso(merge!.at),
          title:
            c.headlines.find((h) => h.story === into && !h.copyOf)?.title ??
            into,
        }
      : null,
    absorbed,
    bucketHours: bh,
    series,
    drift,
    developments,
    headlines: members.map((h, i) => ({
      id: h.id,
      at: iso(h.ts),
      title: h.title,
      url: h.url,
      source: h.source,
      novelty: novelty[i],
      sim: sim[i] === null ? null : Math.round(sim[i] * 1000) / 1000,
      dev: dev[i],
      label: null,
      via: h.story === storyId ? null : h.story,
    })),
    similar: similar.slice(0, OBS.similar.top),
    publishers: [...pubs]
      .map(([source, p]) => ({
        source,
        headlines: p.headlines,
        copies: p.copies,
        firstAt: iso(p.firstAt),
      }))
      .sort(
        (a, b) =>
          b.headlines - a.headlines || a.firstAt.localeCompare(b.firstAt),
      ),
    entities: { places: [], orgs: [], persons: [], countries: [] },
    coverage: {
      recorded,
      gapHours: Math.round(gapHours * 100) / 100,
      lifeHours: (last - first) / HOUR_MS,
    },
    thresholds: {
      newBelow: OBS.novelty.newBelow,
      nearAtLeast: OBS.novelty.nearAtLeast,
      inactiveHours: OBS.inactiveHours,
      attachCapHours: OBS.attachCapHours,
    },
  };
}

const TOP_ENTITIES = 10;

export async function storyProfile(
  pool: Q,
  projectId: string,
  storyId: string,
  asOfReq: number,
  projectAsOf: number,
): Promise<StoryProfile | NotYet | null> {
  const c = await corpusOf(pool, projectId);
  const shell = buildProfile(
    c,
    storyId,
    Math.min(asOfReq, projectAsOf),
    projectAsOf,
  );
  if (!shell || shell.status !== 'ready') return shell;
  const byId = new Map(c.headlines.map((h) => [h.id, h]));
  const ids = shell.headlines.map((h) => h.id);
  const [labels, ents] = await Promise.all([
    pool.query<{ id: string; incident: boolean }>(
      `SELECT l.gkg_record_id AS id, (l.label = 'incident' AND (l.source = 'human' OR l.confidence >= 0.7)) AS incident
         FROM article_label_current l
        WHERE l.project_id = $1 AND l.gkg_record_id = ANY($2::text[])`,
      [projectId, ids],
    ),
    pool.query<{ kind: string; name: string; n: number }>(
      `WITH m AS (SELECT * FROM article WHERE project_id = $1 AND gkg_record_id = ANY($2::text[]))
       SELECT kind, name, n FROM (
         SELECT kind, name, count(*)::int AS n,
                row_number() OVER (PARTITION BY kind ORDER BY count(*) DESC, name) AS r
           FROM (
             SELECT 'places' AS kind, x AS name FROM m, unnest(m.places) x
             UNION ALL SELECT 'orgs', x FROM m, unnest(m.orgs) x
             UNION ALL SELECT 'persons', x FROM m, unnest(coalesce(m.persons, '{}')) x
             UNION ALL SELECT 'countries', x FROM m, unnest(m.countries) x
           ) e WHERE name <> '' GROUP BY kind, name) t
        WHERE r <= ${TOP_ENTITIES} ORDER BY kind, n DESC, name`,
      [projectId, ids],
    ),
  ]);
  const entities: StoryProfile['entities'] = {
    places: [],
    orgs: [],
    persons: [],
    countries: [],
  };
  for (const r of ents.rows)
    entities[r.kind as keyof StoryProfile['entities']].push({
      name: r.kind === 'countries' ? countryName(r.name) : r.name,
      n: r.n,
    });
  const lab = new Map(
    labels.rows.map((r) => [
      r.id,
      r.incident ? ('incident' as const) : ('commentary' as const),
    ]),
  );
  return {
    ...shell,
    entities,
    headlines: shell.headlines.map((h) => ({
      ...h,
      label: lab.get(byId.get(h.id)?.copyOf ?? h.id) ?? null,
    })),
  };
}
