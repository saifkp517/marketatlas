/**
 * Theme-based watcher creation: a planning job's plan (agent/planner.ts) becomes a normal
 * zones/markets config project, run by the classifier (pipeline/classify) and filled by the
 * per-project fetcher like any other. The config comes from the plan's search results, not
 * from a model's guess:
 *   - one bucket per prompt
 *   - themes: the GKG themes of the articles behind that prompt's result titles, ranked by lift
 *     (their share in the bucket over their share in the whole 15-day corpus); a theme counts
 *     alone only when strong (strongLift, strongTitles, not broad), else only with a keyword
 *   - keywords: Sonnet picks a few from the prompt's and the titles' own words; any keyword that
 *     is not in that text is dropped
 *   - zones: the plan's country tags for local angles; an untagged angle's countries are those
 *     in >= COUNTRY_SHARE of its results. Zones are project-wide in the
 *     classifier (every zone x every bucket), so when any bucket has no dominant country the
 *     whole watcher is global: one world zone (see deriveZones)
 * Generic theme families (GENERIC_THEME_PREFIXES: TAX_, CRISISLEX_) are left out before ranking.
 * The theme baseline is computed from corpus_article for now (no daily theme counts table yet).
 */
import type { Pool } from 'pg';
import { db, pool as defaultPool, schema } from '../db/client';
import { runClaude } from '../llm/claude-cli';
import {
  buildRules,
  MarketsConfig,
  ZonesConfig,
} from '../pipeline/classify/classify';
import { allCountries } from '../setup/sources';
import { draftDomainLater } from './projects.service';

/**
 * GKG theme families left out of the lift ranking: word-list tags (TAX_: ethnicities, languages,
 * religions, foods...) and crisis-tweet categories (CRISISLEX_). They fire on single words or very
 * broad topics, so on a small sample they rank by chance. World Bank codes (WB_) stay: many are
 * precise (WB_166_RAILWAYS, WB_1797_SOLID_WASTE).
 */
export const GENERIC_THEME_PREFIXES = ['TAX_', 'CRISISLEX_'];

export const isGenericTheme = (t: string, prefixes = GENERIC_THEME_PREFIXES) =>
  prefixes.some((p) => t.startsWith(p));

export const WATCHER_CONFIG = {
  /** A theme is kept when its share in the bucket is at least this many times its corpus share. */
  minLift: 3,
  /** ... and it is on at least this many of the bucket's result titles. */
  minSupport: 3,
  maxThemes: 8,
  /** A theme on more than this share of all corpus articles is broad: it needs a keyword. */
  broadShare: 0.02,
  /** A theme counts alone (no keyword needed) only when it is this strong on the sample:
   * lift >= strongLift and on >= strongTitles result titles. Every other theme needs a keyword. */
  strongLift: 100,
  strongTitles: 5,
  /** A country in at least this share of a bucket's results is that bucket's place. */
  countryShare: 0.2,
  minKeywords: 3,
  maxKeywords: 8,
  backfillDays: 15,
  windowDays: 15,
  keywordModel: 'claude-sonnet-5-5',
};

type Q = Pick<Pool, 'query'>;

export interface PlanBucket {
  prompt: string;
  /** corpus_title hashes of the prompt's search results (bigint as text). */
  hashes: string[];
  /** The plan's country tags for a local angle (GDELT FIPS codes); untagged = from the results. */
  countries?: string[];
}

export interface ThemeStat {
  theme: string;
  lift: number;
  /** Result titles carrying it, and its share of all corpus articles. */
  titles: number;
  baseShare: number;
}

export interface BucketReport {
  id: string;
  prompt: string;
  titles: number;
  articles: number;
  themes: ThemeStat[];
  needKeyword: ThemeStat[];
  keywords: string[];
  countries: { cc: string; share: number }[];
}

export interface WatcherConfig {
  zones: ZonesConfig;
  markets: MarketsConfig;
  buckets: BucketReport[];
  /** 'countries' (zones per country) or 'global' (one world zone), and why. */
  scope: { kind: 'countries' | 'global'; countries: string[]; why: string };
  baseline: { articles: number; source: string };
}

const STOP = new Set(
  'a an and are as at be by for from has have in into is it its of on or over says the their this to was were will with after amid new more than up down out'.split(
    ' ',
  ),
);

export function bucketId(prompt: string, taken: Set<string>): string {
  let id = prompt
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 36)
    .replace(/_+$/, '');
  if (!/^[a-z]/.test(id)) id = `b_${id}`;
  if (id === 'other' || id.length < 2) id = `${id}_bucket`;
  let out = id;
  for (let i = 2; taken.has(out); i++) out = `${id}_${i}`;
  taken.add(out);
  return out;
}

const wordRe = (k: string) =>
  new RegExp(
    `(?<![\\p{L}\\p{N}])${k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}])`,
    'iu',
  );

/** Keywords that really occur in the prompt or a title, cleaned and deduplicated. */
export function keepKeywords(cands: unknown, text: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const c of Array.isArray(cands) ? cands : []) {
    if (typeof c !== 'string') continue;
    const k = c.replace(/\s+/g, ' ').trim().toLowerCase();
    if (k.length < 3 || k.split(' ').length > 3 || STOP.has(k) || seen.has(k))
      continue;
    if (!text.some((t) => wordRe(k).test(t))) continue;
    seen.add(k);
    out.push(k);
  }
  return out.slice(0, WATCHER_CONFIG.maxKeywords);
}

/** The prompt's own content words: the fallback when the keyword pick fails. */
const promptWords = (prompt: string) =>
  [...new Set(prompt.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? [])].filter(
    (w) => !STOP.has(w),
  );

async function pickKeywords(
  buckets: { prompt: string; titles: string[] }[],
  signal?: AbortSignal,
): Promise<unknown[][]> {
  const r = await runClaude({
    model: WATCHER_CONFIG.keywordModel,
    system: [
      'You pick keywords for a news classifier. For each bucket you get its search prompt and the headlines it found.',
      `Pick ${WATCHER_CONFIG.minKeywords} to ${WATCHER_CONFIG.maxKeywords} keywords per bucket: single words or short phrases (at most 3 words) that mark a headline as being about that bucket.`,
      "- Use only words that appear in that bucket's prompt or headlines, exactly as written. Never invent or translate.",
      '- Distinctive words only: not generic ones like "india", "news", "prices", "report", "government" on their own.',
      'Reply with only JSON: {"buckets": [["kw", ...], ...]}, one list per bucket, in order.',
    ].join('\n'),
    prompt: buckets
      .map(
        (b, i) =>
          `BUCKET ${i + 1}: ${b.prompt}\n${b.titles.map((t) => `- ${t}`).join('\n')}`,
      )
      .join('\n\n'),
    timeoutMs: 180_000,
    signal,
  });
  const m = r.text.match(/\{[\s\S]*\}/);
  if (!m) return buckets.map(() => []);
  try {
    const j = JSON.parse(m[0].replace(/,\s*([\]}])/g, '$1')) as {
      buckets?: unknown;
    };
    return Array.isArray(j.buckets)
      ? (j.buckets as unknown[]).map((x) =>
          Array.isArray(x) ? (x as unknown[]) : [],
        )
      : [];
  } catch {
    return buckets.map(() => []);
  }
}

interface ArticleRow {
  h: string;
  themes: string[] | null;
  locations: { cc?: string }[] | null;
}

export async function deriveWatcher(
  buckets: PlanBucket[],
  o: {
    db?: Q;
    signal?: AbortSignal;
    keywords?: typeof pickKeywords;
    /** Theme prefixes to leave out (default GENERIC_THEME_PREFIXES; [] keeps every theme). */
    excludePrefixes?: string[];
  } = {},
): Promise<WatcherConfig> {
  const q = o.db ?? defaultPool;
  const C = WATCHER_CONFIG;
  const skip = o.excludePrefixes ?? GENERIC_THEME_PREFIXES;
  // alone only when strong and not broad; everything else needs a keyword
  const strong = (t: ThemeStat) =>
    t.baseShare <= C.broadShare &&
    t.lift >= C.strongLift &&
    t.titles >= C.strongTitles;
  const taken = new Set<string>();

  // per bucket: its articles' themes and countries, and its titles
  const per: {
    b: PlanBucket;
    id: string;
    arts: number;
    nTitles: number;
    themeArts: Map<string, number>;
    themeTitles: Map<string, Set<string>>;
    ccTitles: Map<string, Set<string>>;
    titles: string[];
  }[] = [];
  for (const b of buckets) {
    const { rows: arts } = await q.query<ArticleRow>(
      `SELECT title_hash::text AS h, themes, locations FROM corpus_article WHERE title_hash = ANY($1::bigint[])`,
      [b.hashes],
    );
    const { rows: ts } = await q.query<{ title: string }>(
      `SELECT title FROM corpus_title WHERE title_hash = ANY($1::bigint[])`,
      [b.hashes],
    );
    const themeArts = new Map<string, number>();
    const themeTitles = new Map<string, Set<string>>();
    const ccTitles = new Map<string, Set<string>>();
    for (const a of arts) {
      for (const t of new Set(a.themes ?? [])) {
        themeArts.set(t, (themeArts.get(t) ?? 0) + 1);
        (themeTitles.get(t) ?? themeTitles.set(t, new Set()).get(t)!).add(a.h);
      }
      for (const cc of new Set(
        (a.locations ?? []).map((l) => l.cc).filter((x): x is string => !!x),
      ))
        (ccTitles.get(cc) ?? ccTitles.set(cc, new Set()).get(cc)!).add(a.h);
    }
    const nTitles = new Set(arts.map((a) => a.h)).size;
    per.push({
      b,
      id: bucketId(b.prompt, taken),
      arts: arts.length,
      nTitles,
      themeArts,
      themeTitles,
      ccTitles,
      titles: ts.map((t) => t.title),
    });
  }

  // baseline: each candidate theme's share of all corpus articles in the window
  const cands = [
    ...new Set(
      per.flatMap((p) =>
        [...p.themeTitles]
          .filter(
            ([t, s]) => s.size >= C.minSupport && !isGenericTheme(t, skip),
          )
          .map(([t]) => t),
      ),
    ),
  ];
  const { rows: tot } = await q.query<{ n: string }>(
    `SELECT count(*) AS n FROM corpus_article WHERE published_at >= now() - $1 * interval '1 day'`,
    [C.windowDays],
  );
  const total = Number(tot[0].n);
  const base = new Map<string, number>();
  if (cands.length) {
    const { rows } = await q.query<{ t: string; n: string }>(
      `SELECT t, count(*) AS n FROM corpus_article, unnest(themes) AS t
        WHERE published_at >= now() - $1 * interval '1 day' AND t = ANY($2::text[])
        GROUP BY t`,
      [C.windowDays, cands],
    );
    for (const r of rows) base.set(r.t, Number(r.n) / Math.max(1, total));
  }

  const keywordPicks = await (o.keywords ?? pickKeywords)(
    per.map((p) => ({ prompt: p.b.prompt, titles: p.titles })),
    o.signal,
  );

  const reports: BucketReport[] = per.map((p, i) => {
    const stats: ThemeStat[] = [...p.themeTitles]
      .filter(
        ([t, s]) =>
          s.size >= C.minSupport && base.has(t) && !isGenericTheme(t, skip),
      )
      .map(([t, s]) => {
        const share = (p.themeArts.get(t) ?? 0) / Math.max(1, p.arts);
        const b = base.get(t)!;
        return {
          theme: t,
          lift: Math.round((share / b) * 10) / 10,
          titles: s.size,
          baseShare: b,
        };
      })
      .filter((s) => s.lift >= C.minLift)
      .sort((a, b) => b.lift - a.lift)
      .slice(0, C.maxThemes);
    let keywords = keepKeywords(keywordPicks[i], [p.b.prompt, ...p.titles]);
    if (keywords.length < C.minKeywords)
      keywords = keepKeywords(
        [...keywords, ...promptWords(p.b.prompt)],
        [p.b.prompt, ...p.titles],
      );
    return {
      id: p.id,
      prompt: p.b.prompt,
      titles: p.nTitles,
      articles: p.arts,
      themes: stats.filter((s) => strong(s)),
      needKeyword: stats.filter((s) => !strong(s)),
      keywords,
      countries: p.b.countries?.length
        ? p.b.countries.map((cc) => ({ cc, share: 1 }))
        : [...p.ccTitles]
            .map(([cc, s]) => ({
              cc,
              share: Math.round((s.size / Math.max(1, p.nTitles)) * 100) / 100,
            }))
            .filter((c) => c.share >= C.countryShare)
            .sort((a, b) => b.share - a.share),
    };
  });

  const { zones, scope } = await deriveZones(reports);
  const markets: MarketsConfig = {
    buckets: Object.fromEntries(
      reports.map((r) => [
        r.id,
        {
          themes: r.themes.map((t) => t.theme),
          themes_need_keyword: r.needKeyword.map((t) => t.theme),
          keywords: r.keywords,
        },
      ]),
    ),
  };
  buildRules(zones, markets); // throws if the classifier can't run it
  return {
    zones,
    markets,
    buckets: reports,
    scope,
    baseline: {
      articles: total,
      source: 'corpus_article (no daily theme counts table yet)',
    },
  };
}

/**
 * Zones from the buckets' countries. The classifier keeps an article only when it matches a
 * zone, and zones are not tied to buckets. So:
 *   - every bucket has a dominant country: one zone per country (matched by GDELT location
 *     name, country code as feature id, or the name in the title) and the line prefilter on
 *     those country codes
 *   - any bucket without one (a global angle): a single world zone over every location type,
 *     no prefilter; adding country zones too would narrow the prefilter and so the world zone
 * Zones are conditional: an article in a zone is kept only when a bucket matches (no "other").
 * Articles with no location at all can't match any zone and are not kept.
 */
async function deriveZones(
  reports: BucketReport[],
): Promise<{ zones: ZonesConfig; scope: WatcherConfig['scope'] }> {
  const global = reports
    .filter((r) => !r.countries.length)
    .map((r) => r.prompt);
  if (global.length) {
    return {
      zones: {
        coord_location_types: [1, 2, 3, 4, 5],
        prefilter_country_codes: [],
        zone_groups: { world: ['world'] },
        zones: {
          world: {
            polygon: [
              [-180, -90],
              [180, -90],
              [180, 90],
              [-180, 90],
              [-180, -90],
            ],
            names: [],
            feature_ids: [],
            conditional: true,
          },
        },
      },
      scope: {
        kind: 'global',
        countries: [],
        why: `no country dominates ${global.length === 1 ? 'the angle' : 'the angles'}: ${global.join('; ')}`,
      },
    };
  }
  const names = new Map((await allCountries()).map((c) => [c.fips, c.name]));
  const ccs = [
    ...new Set(reports.flatMap((r) => r.countries.map((c) => c.cc))),
  ].filter((cc) => names.has(cc));
  return {
    zones: {
      coord_location_types: [3, 4],
      prefilter_country_codes: ccs,
      zone_groups: Object.fromEntries(
        ccs.map((cc) => [cc.toLowerCase(), [cc.toLowerCase()]]),
      ),
      zones: Object.fromEntries(
        ccs.map((cc) => [
          cc.toLowerCase(),
          { names: [names.get(cc)!], feature_ids: [cc], conditional: true },
        ]),
      ),
    },
    scope: {
      kind: 'countries',
      countries: ccs.map((cc) => names.get(cc)!),
      why: 'every angle has a country in at least 20% of its results',
    },
  };
}

/** The config project for a derived watcher, launched with a 15-day backfill. */
export async function createWatcherProject(a: {
  orgId: string;
  userId: string | null;
  name: string;
  description: string;
  config: WatcherConfig;
}): Promise<{ id: string; name: string }> {
  const p = await db.transaction(async (tx) => {
    const [row] = await tx
      .insert(schema.project)
      .values({
        organizationId: a.orgId,
        name: a.name.trim().slice(0, 80),
        description: a.description.slice(0, 2000),
        backfillDays: WATCHER_CONFIG.backfillDays,
        launchedAt: new Date(),
        createdBy: a.userId,
      })
      .returning();
    await tx.insert(schema.projectConfig).values({
      projectId: row.id,
      version: 1,
      zones: a.config.zones,
      markets: a.config.markets,
      createdBy: a.userId,
    });
    return row;
  });
  draftDomainLater(p.id);
  return { id: p.id, name: p.name };
}
