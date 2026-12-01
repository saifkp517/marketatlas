/**
 * Read-only research tools over a project's saved news data. Every function runs SELECTs only
 * (`select` below refuses anything else) and returns ids, timestamps, outlet and URL, so an
 * answer built from them can be traced back to a headline. Nothing here computes a label,
 * cluster, rank or storyline: it reads what the pipeline saved, following merged_into
 * (STORY_ROOTS) so a story merged since is shown as the story it became.
 *
 * Headlines are per article; near copies (duplicate_of) carry no label of their own and read
 * the original's. A headline "counts" as an incident the way story_label_current counts it:
 * label incident at confidence >= LABEL_CONFIG.storyIncidentMin, or a human label.
 */
import type { Pool } from 'pg';
import { alertDays } from '../pipeline/bursts/alert-days';
import { incidentFacts, rootsOf } from '../pipeline/agent/facts';
import { LABEL_CONFIG } from '../pipeline/labels/config';
import { defaultEmbedder, Embedder } from '../pipeline/stories/embedder';
import { toSql } from '../pipeline/stories/vectors';
import { storylineHistory, storyHeads } from '../pipeline/storylines/history';
import { STORY_ROOTS } from '../pipeline/storylines/sql';
import { listStorylines as savedStorylines } from '../pipeline/storylines/views';

type Q = Pick<Pool, 'query'>;

export interface ToolCtx {
  pool: Q;
  projectId: string;
  /** Embeds a free-text query; defaults to the pipeline's embedder (the one the stored vectors came from). */
  embedder?: Embedder;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const MIN_CONF = LABEL_CONFIG.storyIncidentMin;

/** The one door to the database: SELECT / WITH only. */
async function select<T = Record<string, any>>(
  c: ToolCtx,
  sql: string,
  params: unknown[] = [],
): Promise<T[]> {
  if (
    !/^\s*(select|with)\b/i.test(sql) ||
    /\b(insert|update|delete|drop|alter|truncate|create)\s/i.test(sql.replace(/'[^']*'/g, "''"))
  )
    throw new Error('research tools are read-only: SELECT only');
  return (await c.pool.query(sql, params)).rows as T[];
}

const iso = (d: unknown) => (d instanceof Date ? d.toISOString() : d ? String(d) : null);

function checkDay(v: unknown, name: string): string | undefined {
  if (v === undefined || v === null || v === '') return undefined;
  if (typeof v !== 'string' || !DAY.test(v) || isNaN(Date.parse(v)))
    throw new Error(`${name} must be a date YYYY-MM-DD`);
  return v;
}

const clampInt = (v: unknown, def: number, min: number, max: number) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.max(min, Math.min(max, Math.floor(n))) : def;
};

/** A full story/storyline id from a uuid or a unique prefix (8+ chars); throws if none or ambiguous. */
async function resolveId(
  c: ToolCtx,
  table: 'stories' | 'storyline',
  id: unknown,
): Promise<string> {
  const s = String(id ?? '').trim().toLowerCase();
  const what = table === 'stories' ? 'story' : 'storyline';
  if (UUID.test(s)) {
    const r = await select(c, `SELECT id FROM ${table} WHERE id = $1 AND project_id = $2`, [s, c.projectId]);
    if (!r.length) throw new Error(`no ${what} ${s}`);
    return s;
  }
  if (!/^[0-9a-f]{8,}/.test(s)) throw new Error(`bad ${what} id "${s}"`);
  const r = await select(
    c,
    `SELECT id FROM ${table} WHERE project_id = $1 AND id::text LIKE $2 LIMIT 2`,
    [c.projectId, s + '%'],
  );
  if (r.length !== 1) throw new Error(r.length ? `id prefix "${s}" is ambiguous` : `no ${what} id starts with "${s}"`);
  return r[0].id;
}

// ---------------------------------------------------------------------------------------------
// searchHeadlines

export interface SearchArgs {
  /** Free text. Matched by embedding similarity and by words in the headline, fused by rank. */
  query?: string;
  /** Inclusive UTC days, YYYY-MM-DD, on the headline's timestamp. */
  from?: string;
  to?: string;
  /** Substring of a place name GDELT found in the article (case-insensitive). */
  place?: string;
  /** Substring of an organisation name GDELT found in the article. */
  org?: string;
  /** Substring of the outlet's domain. */
  outlet?: string;
  /** incident: counts as an incident (confidence >= 0.7 or human); commentary: anything else. */
  label?: 'incident' | 'commentary';
  limit?: number;
  offset?: number;
}

export interface HeadlineHit {
  gkgRecordId: string;
  title: string;
  url: string;
  outlet: string;
  ts: string | null;
  /** Root story the headline belongs to. */
  story: string | null;
  label: 'incident' | 'commentary' | null;
  confidence: number | null;
  /** Counts as an incident under the pipeline rule (see file header). */
  counted: boolean;
  /** Near copies of this headline from other outlets (they share its label and story). */
  copies: number;
  /** Outlets that ran this headline: its own plus its copies'. */
  outletCount: number;
  /** Cosine similarity to the query, when there is one. */
  sim?: number;
  /** Query words found in the headline, when there is a query. */
  words?: number;
}

export interface SearchResult {
  /** Original headlines that pass the filters (before the query ranks them). */
  matching: number;
  offset: number;
  results: HeadlineHit[];
  note?: string;
}

const STOP = new Set(
  ('the and for with that this from have has had was were are been which what when where who whom how why did does ' +
    'any all not but into over than then there their them they about after before between during also more most ' +
    'some such only other its our out off can could would should will may might one two three near around ' +
    'happen happened happening incident incidents event events news report reported reports')
    .split(' '),
);

/** Query words as LIKE stems: "seizure" and "seized" both become "seiz". */
export function stems(query: string): string[] {
  const words = ((query.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}'-]*/gu) ?? []) as string[]).filter(
    (w) => w.length >= 3 && !STOP.has(w),
  );
  return [...new Set(words.map((w) => (w.length <= 4 ? w : w.slice(0, Math.max(4, w.length - 3)))))];
}

const like = (s: string) => '%' + s.replace(/[\\%_]/g, (m) => '\\' + m) + '%';

const HEAD_COLS = `a.gkg_record_id, a.title, a.url, a.source, a.ts, r.root AS story, l.label, l.confidence,
  (l.label = 'incident' AND (l.source = 'human' OR l.confidence >= ${MIN_CONF})) AS counted,
  cp.copies, cp.outlets AS copy_outlets`;
const HEAD_FROM = `FROM article a
  LEFT JOIN story_root r ON r.id = a.story_id
  LEFT JOIN article_label_current l ON l.project_id = a.project_id AND l.gkg_record_id = a.gkg_record_id
  LEFT JOIN LATERAL (
    SELECT count(*)::int AS copies, array_agg(DISTINCT c.source) AS outlets
      FROM article c WHERE c.project_id = a.project_id AND c.duplicate_of = a.gkg_record_id) cp ON true`;

function hit(r: Record<string, any>): HeadlineHit {
  const outlets = new Set<string>([r.source, ...(r.copy_outlets ?? [])]);
  return {
    gkgRecordId: r.gkg_record_id,
    title: r.title,
    url: r.url,
    outlet: r.source,
    ts: iso(r.ts),
    story: r.story ?? null,
    label: r.label ?? null,
    confidence: r.confidence ?? null,
    counted: !!r.counted,
    copies: r.copies ?? 0,
    outletCount: outlets.size,
  };
}

/**
 * Original headlines (copies are folded into `copies`/`outletCount`), filtered, and ranked by
 * a fusion of embedding similarity and word matches when a query is given, else oldest first.
 */
export async function searchHeadlines(c: ToolCtx, a: SearchArgs): Promise<SearchResult> {
  const limit = clampInt(a.limit, 20, 1, 50);
  const offset = clampInt(a.offset, 0, 0, 100000);
  const from = checkDay(a.from, 'from');
  const to = checkDay(a.to, 'to');
  const query = typeof a.query === 'string' ? a.query.trim().slice(0, 300) : '';
  if (a.label && a.label !== 'incident' && a.label !== 'commentary')
    throw new Error('label must be incident or commentary');

  const params: unknown[] = [c.projectId];
  const p = (v: unknown) => (params.push(v), `$${params.length}`);
  const where = ['a.project_id = $1', 'a.duplicate_of IS NULL'];
  if (from) where.push(`a.ts >= ${p(from)}::date`);
  if (to) where.push(`a.ts < ${p(to)}::date + 1`);
  if (a.place) where.push(`EXISTS (SELECT 1 FROM unnest(a.places) x WHERE x ILIKE ${p(like(String(a.place)))})`);
  if (a.org) where.push(`EXISTS (SELECT 1 FROM unnest(a.orgs) x WHERE x ILIKE ${p(like(String(a.org)))})`);
  if (a.outlet) {
    const o = p(like(String(a.outlet)));
    where.push(
      `(a.source ILIKE ${o} OR EXISTS (SELECT 1 FROM article c WHERE c.project_id = a.project_id AND c.duplicate_of = a.gkg_record_id AND c.source ILIKE ${o}))`,
    );
  }
  const counted = `(l.label = 'incident' AND (l.source = 'human' OR l.confidence >= ${MIN_CONF}))`;
  if (a.label === 'incident') where.push(counted);
  if (a.label === 'commentary') where.push(`NOT coalesce(${counted}, false)`);
  const W = where.join(' AND ');
  const base = `WITH RECURSIVE ${STORY_ROOTS}`;

  const [{ n }] = await select<{ n: number }>(c, `${base} SELECT count(*)::int AS n ${HEAD_FROM} WHERE ${W}`, params);

  if (!query) {
    const rows = await select(
      c,
      `${base} SELECT ${HEAD_COLS} ${HEAD_FROM} WHERE ${W} ORDER BY a.ts, a.gkg_record_id LIMIT ${p(limit)} OFFSET ${p(offset)}`,
      params,
    );
    return { matching: n, offset, results: rows.map(hit) };
  }

  // 1. embedding similarity, exact (a project holds thousands of headlines, not millions)
  const [vec] = await (c.embedder ?? defaultEmbedder()).embed([query]);
  const vp = [...params, toSql(vec)];
  const vrows = await select(
    c,
    `${base} SELECT ${HEAD_COLS}, 1 - (a.embedding <=> $${vp.length}::vector) AS sim ${HEAD_FROM}
      WHERE ${W} AND a.embedding IS NOT NULL ORDER BY a.embedding <=> $${vp.length}::vector LIMIT 120`,
    vp,
  );

  // 2. words: how many of the query's stems the headline contains
  const terms = stems(query);
  let trows: Record<string, any>[] = [];
  if (terms.length) {
    const tp = [...params];
    const sum = terms.map((t) => (tp.push(like(t)), `(a.title ILIKE $${tp.length})::int`)).join(' + ');
    trows = await select(
      c,
      `${base} SELECT * FROM (SELECT ${HEAD_COLS}, (${sum}) AS words ${HEAD_FROM} WHERE ${W}) t
        WHERE words > 0 ORDER BY words DESC, ts, gkg_record_id LIMIT 120`,
      tp,
    );
  }

  // 3. reciprocal-rank fusion; a word match only counts when the headline has at least half the words
  const K = 60;
  const need = Math.max(1, Math.ceil(terms.length / 2));
  const fused = new Map<string, { row: Record<string, any>; score: number; sim?: number; words?: number }>();
  vrows.forEach((r, i) => {
    fused.set(r.gkg_record_id, { row: r, score: 1 / (K + i), sim: Number(r.sim) });
  });
  trows
    .filter((r) => r.words >= need)
    .forEach((r, i) => {
      const f = fused.get(r.gkg_record_id);
      const s = 1 / (K + i);
      if (f) {
        f.score += s;
        f.words = r.words;
      } else fused.set(r.gkg_record_id, { row: r, score: s, words: r.words });
    });
  const MIN_SIM = 0.2; // below this a vector-only hit is noise
  const ranked = [...fused.values()]
    .filter((f) => f.words !== undefined || (f.sim ?? 0) >= MIN_SIM)
    .sort((x, y) => y.score - x.score || String(x.row.ts).localeCompare(String(y.row.ts)))
    .slice(offset, offset + limit)
    .map((f) => ({
      ...hit(f.row),
      sim: f.sim !== undefined ? Math.round(f.sim * 1000) / 1000 : undefined,
      words: f.words,
    }));
  return {
    matching: n,
    offset,
    results: ranked,
    note: ranked.length
      ? undefined
      : 'nothing in the data matches this query closely (no similar headline, no headline with the words)',
  };
}

// ---------------------------------------------------------------------------------------------
// getStory

export interface StoryHeadline {
  gkgRecordId: string;
  title: string;
  url: string;
  outlet: string;
  ts: string | null;
  /** True when a near copy of another headline (the original's gkg id is in copyOf). */
  copy: boolean;
  copyOf: string | null;
  /** The story id the headline was attached to, when it differs from the root (merged since). */
  attachedTo: string | null;
  label: 'incident' | 'commentary' | null;
  confidence: number | null;
}

export interface StoryView {
  story: string;
  status: string;
  firstSeen: string;
  lastSeen: string;
  articleCount: number;
  dupCount: number;
  outlets: string[];
  places: string[];
  orgs: string[];
  /** Stories merged into this one. */
  mergedIds: string[];
  /** How the pipeline labels the story as a whole (any counted incident headline makes it one). */
  label: {
    label: string;
    reason: string | null;
    confidence: number | null;
    incidentHeadlines: number;
    labeledHeadlines: number;
  } | null;
  /** The earliest original headline and the reason the story was labelled an incident. */
  founding: { story: string; ts: string; title: string; url: string; reason: string | null } | null;
  storylines: { id: string; title: string }[];
  headlineTotal: number;
  offset: number;
  headlines: StoryHeadline[];
}

export async function getStory(
  c: ToolCtx,
  a: { id: string; limit?: number; offset?: number },
): Promise<StoryView> {
  const asked = await resolveId(c, 'stories', a.id);
  const root = (await rootsOf(c.pool, [asked])).get(asked) ?? asked;
  const limit = clampInt(a.limit, 80, 1, 200);
  const offset = clampInt(a.offset, 0, 0, 100000);

  const [s] = await select(
    c,
    `SELECT id, status, first_seen, last_seen, article_count, dup_count, outlets, places, orgs FROM stories WHERE id = $1`,
    [root],
  );
  const members = await select<{ id: string }>(
    c,
    `WITH RECURSIVE ${STORY_ROOTS} SELECT id FROM story_root WHERE root = $2 ORDER BY id`,
    [c.projectId, root],
  );
  const ids = members.map((m) => m.id);
  const [{ n }] = await select<{ n: number }>(
    c,
    `SELECT count(*)::int AS n FROM article WHERE project_id = $1 AND story_id = ANY($2::uuid[])`,
    [c.projectId, ids],
  );
  const rows = await select(
    c,
    `SELECT a.gkg_record_id, a.title, a.url, a.source, a.ts, a.duplicate_of, a.story_id, l.label, l.confidence
       FROM article a
       LEFT JOIN article_label_current l ON l.project_id = a.project_id AND l.gkg_record_id = coalesce(a.duplicate_of, a.gkg_record_id)
      WHERE a.project_id = $1 AND a.story_id = ANY($2::uuid[])
      ORDER BY a.ts, a.gkg_record_id LIMIT $3 OFFSET $4`,
    [c.projectId, ids, limit, offset],
  );
  const [lab] = await select(
    c,
    `SELECT label, reason, confidence, labeled_headlines, incident_headlines FROM story_label_current WHERE story_id = $1`,
    [root],
  );
  const lines = await select(
    c,
    `WITH RECURSIVE ${STORY_ROOTS}
     SELECT DISTINCT l.id, l.title FROM storyline_story m
       JOIN story_root r ON r.id = m.story_id AND r.root = $2
       JOIN storyline l ON l.id = m.storyline_id AND l.merged_into IS NULL
      WHERE m.removed_at IS NULL`,
    [c.projectId, root],
  );
  const f = (await incidentFacts(c.pool, [root])).get(root);
  return {
    story: root,
    status: s.status,
    firstSeen: iso(s.first_seen)!,
    lastSeen: iso(s.last_seen)!,
    articleCount: s.article_count,
    dupCount: s.dup_count,
    outlets: s.outlets,
    places: (s.places as string[]).slice(0, 20),
    orgs: (s.orgs as string[]).slice(0, 20),
    mergedIds: ids.filter((i) => i !== root),
    label: lab
      ? {
          label: lab.label,
          reason: lab.reason ?? null,
          confidence: lab.confidence ?? null,
          incidentHeadlines: lab.incident_headlines,
          labeledHeadlines: lab.labeled_headlines,
        }
      : null,
    founding: f ? { story: root, ts: f.at, title: f.headline, url: f.url, reason: f.reason } : null,
    storylines: lines.map((l) => ({ id: l.id, title: l.title })),
    headlineTotal: n,
    offset,
    headlines: rows.map((r) => ({
      gkgRecordId: r.gkg_record_id,
      title: r.title,
      url: r.url,
      outlet: r.source,
      ts: iso(r.ts),
      copy: !!r.duplicate_of,
      copyOf: r.duplicate_of ?? null,
      attachedTo: r.story_id === root ? null : r.story_id,
      label: r.label ?? null,
      confidence: r.confidence ?? null,
    })),
  };
}

// ---------------------------------------------------------------------------------------------
// storylines


interface AlertLike {
  id?: string | null;
  sliceTs: string;
  storyId: string | null;
  outcome: string;
  reason: string | null;
  kinds: string[];
  headline?: { title: string | null; url: string | null; source: string | null } | null;
  storylineTitle?: string | null;
}

/**
 * A story's detector hits repeat every 15 minutes: one entry per story, outcome and reason, with
 * the slice range. Hits with no story are project-wide volume alerts and are listed by the caller.
 */
function groupAlerts(entries: AlertLike[]) {
  const g = new Map<string, any>();
  for (const e of [...entries].filter((x) => x.storyId).sort((x, y) => x.sliceTs.localeCompare(y.sliceTs))) {
    const k = `${e.storyId}|${e.outcome}|${e.reason}`;
    const cur = g.get(k);
    if (cur) {
      cur.lastSliceTs = e.sliceTs;
      cur.slices++;
      for (const x of e.kinds) if (!cur.kinds.includes(x)) cur.kinds.push(x);
    } else
      g.set(k, {
        scope: 'story',
        story: e.storyId,
        storyline: e.storylineTitle ?? undefined,
        outcome: e.outcome,
        reason: e.reason,
        kinds: [...e.kinds],
        firstSliceTs: e.sliceTs,
        lastSliceTs: e.sliceTs,
        slices: 1,
        title: e.headline?.title ?? null,
        url: e.headline?.url ?? null,
        outlet: e.headline?.source ?? null,
      });
  }
  return [...g.values()];
}

/**
 * Project-wide alerts (no story): a fired one is a saved burst_alert whose facts say what the
 * detector saw (articles in the slice against what was expected); slices close in time are
 * merged into one burst. Suppressed ones are only counted by reason.
 */
async function projectAlerts(c: ToolCtx, entries: (AlertLike & { id: string | null })[]) {
  const mine = entries.filter((e) => !e.storyId);
  const fired = mine.filter((e) => e.outcome === 'fired' && e.id);
  const facts = fired.length
    ? await select(c, `SELECT id, facts FROM burst_alert WHERE project_id = $1 AND id = ANY($2::uuid[])`, [c.projectId, fired.map((e) => e.id)])
    : [];
  const byId = new Map(facts.map((f) => [f.id, f.facts as Record<string, any>]));
  const suppressed: Record<string, number> = {};
  for (const e of mine.filter((x) => x.outcome !== 'fired')) suppressed[e.reason ?? '?'] = (suppressed[e.reason ?? '?'] ?? 0) + 1;
  // consecutive slices (within an hour of each other) are one burst
  type Burst = {
    scope: string;
    from: string;
    to: string;
    slices: number;
    kinds: string[];
    maxArticles?: number;
    maxOutlets?: number;
    spike?: { maxObserved: number; meanExpected: number; minLuckChance: number };
    building?: { maxObserved: number; meanExpected: number };
  };
  const bursts: Burst[] = [];
  const acc = new Map<Burst, { se: number[]; be: number[] }>();
  for (const e of fired.sort((x, y) => x.sliceTs.localeCompare(y.sliceTs))) {
    const f = byId.get(e.id!) ?? {};
    let b = bursts[bursts.length - 1];
    if (!b || Date.parse(e.sliceTs) - Date.parse(b.to) > 3_600_000) {
      b = { scope: 'project', from: e.sliceTs, to: e.sliceTs, slices: 0, kinds: [] };
      bursts.push(b);
      acc.set(b, { se: [], be: [] });
    }
    b.to = e.sliceTs;
    b.slices++;
    for (const k of e.kinds) if (!b.kinds.includes(k)) b.kinds.push(k);
    if (typeof f.articleCount === 'number') b.maxArticles = Math.max(b.maxArticles ?? 0, f.articleCount);
    if (typeof f.outletCount === 'number') b.maxOutlets = Math.max(b.maxOutlets ?? 0, f.outletCount);
    if (f.spike) {
      b.spike = {
        maxObserved: Math.max(b.spike?.maxObserved ?? 0, f.spike.observed),
        meanExpected: 0,
        minLuckChance: Math.min(b.spike?.minLuckChance ?? 1, f.spike.luckChance ?? 1),
      };
      acc.get(b)!.se.push(f.spike.expected);
    }
    if (f.building) {
      b.building = { maxObserved: Math.max(b.building?.maxObserved ?? 0, f.building.observed), meanExpected: 0 };
      acc.get(b)!.be.push(f.building.expected);
    }
  }
  const mean = (xs: number[]) => Math.round((xs.reduce((a, x) => a + x, 0) / xs.length) * 100) / 100;
  for (const b of bursts) {
    const { se, be } = acc.get(b)!;
    if (b.spike) b.spike.meanExpected = mean(se);
    if (b.building) b.building.meanExpected = mean(be);
    if (b.spike) b.spike.minLuckChance = Number(b.spike.minLuckChance.toPrecision(2));
  }
  return { firedBursts: bursts, suppressedByReason: suppressed };
}

const trendWord = (t: string | null) => (t === 'steady' ? 'normal' : t);

export async function listStorylines(c: ToolCtx) {
  const lines = await savedStorylines(c.pool, c.projectId);
  return lines.map((l) => ({
    id: l.id,
    title: l.title,
    incidents: l.incidents,
    commentary: l.commentary,
    firstSeen: l.firstSeen,
    lastSeen: l.lastSeen,
    latestDay: l.day,
    n7: l.n7,
    n30: l.n30,
    baselineWeekly: l.baselineWeekly,
    trend: trendWord(l.trend),
  }));
}

/**
 * The saved day-by-day history of a storyline, trimmed for reading: counts, trend, the incident
 * stories that began each day (at most 5 a day, newest last) and how many of the day's alerts were
 * on this storyline's stories (`alerts: true` lists them). The written summaries are left out
 * (they are model prose, not evidence).
 */
export async function getStorylineHistory(c: ToolCtx, a: { id: string; alerts?: boolean }) {
  const id = await resolveId(c, 'storyline', a.id);
  const h = await storylineHistory(c.pool, c.projectId, id);
  if (!h) throw new Error('no such storyline');
  return {
    id: h.storylineId,
    title: h.title,
    mergedInto: h.mergedInto,
    mergedStorylines: h.merged.map((m) => ({ id: m.id, title: m.title })),
    /** Consecutive days with the same trend. */
    trendRuns: h.days.reduce<{ trend: string | null; from: string; to: string; days: number }[]>((runs, d) => {
      const t = trendWord(d.trend);
      const last = runs[runs.length - 1];
      if (last && last.trend === t) {
        last.to = d.day;
        last.days++;
      } else runs.push({ trend: t, from: d.day, to: d.day, days: 1 });
      return runs;
    }, []),
    days: h.days.map((d) => ({
      day: d.day,
      n7: d.n7,
      n14: d.n14,
      n30: d.n30,
      baselineWeekly: d.baselineWeekly,
      trend: trendWord(d.trend),
      trendChange: d.trendChange ? { from: trendWord(d.trendChange.from), to: trendWord(d.trendChange.to) } : null,
      incidentsCounted: d.incidents,
      newIncidentsTotal: d.newIncidents.length,
      newIncidents: d.newIncidents.slice(-5).map((x) => ({
        story: x.id,
        title: x.title,
        url: x.url,
        firstSeen: x.firstSeen,
      })),
      ...(a.alerts
        ? { alerts: groupAlerts(d.alerts) }
        : { alertSlicesOnItsStories: d.alerts.length, firedSlicesOnItsStories: d.alerts.filter((e) => e.outcome === 'fired').length }),
    })),
  };
}

// ---------------------------------------------------------------------------------------------
// getDay

/** What the saved rows say about one UTC day: storyline rows, alerts (fired / suppressed) and incidents first seen. */
export async function getDay(c: ToolCtx, a: { date: string }) {
  const date = checkDay(a.date, 'date');
  if (!date) throw new Error('date is required (YYYY-MM-DD)');

  const dayRows = await select(
    c,
    `SELECT d.storyline_id, l.title, d.n7, d.n14, d.n30, d.baseline_weekly, d.trend, d.rule_version,
            cardinality(d.incident_ids) AS incidents, d.new_incident_ids
       FROM storyline_day d JOIN storyline l ON l.id = d.storyline_id
      WHERE d.project_id = $1 AND d.day = $2::date ORDER BY l.title`,
    [c.projectId, date],
  );
  const heads = await storyHeads(
    c.pool,
    c.projectId,
    [...new Set(dayRows.flatMap((r) => r.new_incident_ids as string[]))],
  );
  const storylines = dayRows.map((r) => ({
    storyline: r.storyline_id,
    title: r.title,
    n7: r.n7,
    n14: r.n14,
    n30: r.n30,
    baselineWeekly: r.baseline_weekly,
    trend: trendWord(r.trend),
    ruleVersion: r.rule_version,
    incidentsCounted: r.incidents,
    newIncidents: [
      ...new Map(
        (r.new_incident_ids as string[]).flatMap((i) => heads.get(i) ?? []).map((h) => [h.id, h]),
      ).values(),
    ]
      .sort((x, y) => x.firstSeen.localeCompare(y.firstSeen))
      .map((h) => ({ story: h.id, title: h.title, url: h.url, outlet: h.source, firstSeen: h.firstSeen })),
  }));

  const [alertDay] = await alertDays(c.pool, c.projectId, { from: date, to: date });
  const alerts = alertDay
    ? {
        /** alert_day's own counts: slices (15 min) that fired / were suppressed that day. */
        firedSlices: alertDay.fired,
        suppressedSlices: alertDay.suppressed,
        /** Alerts about the project as a whole (volume spikes), not about a story. */
        project: await projectAlerts(c, alertDay.alerts),
        /** Alerts about one story's burst. */
        byStory: groupAlerts(alertDay.alerts),
      }
    : null;

  const firstSeen = await select(
    c,
    `SELECT s.id, s.first_seen, s.article_count, cardinality(s.outlets) AS outlets,
            lab.reason, h.title, h.url, h.source
       FROM stories s
       JOIN story_label_current lab ON lab.story_id = s.id AND lab.label = 'incident'
       LEFT JOIN LATERAL (
         SELECT a.title, a.url, a.source FROM article a
          WHERE a.project_id = s.project_id AND a.story_id = s.id
          ORDER BY (a.duplicate_of IS NOT NULL), a.ts, a.gkg_record_id LIMIT 1) h ON true
      WHERE s.project_id = $1 AND s.merged_into IS NULL AND s.first_seen >= $2::date AND s.first_seen < $2::date + 1
      ORDER BY s.first_seen, s.id`,
    [c.projectId, date],
  );
  return {
    date,
    storylines,
    alerts,
    incidentsFirstSeenTotal: firstSeen.length,
    incidentsFirstSeen: firstSeen.slice(0, 50).map((r) => ({
      story: r.id,
      firstSeen: iso(r.first_seen),
      reason: r.reason,
      title: r.title,
      url: r.url,
      outlet: r.source,
      headlines: r.article_count,
      outlets: r.outlets,
    })),
  };
}

/** Per-day totals over a range: headlines, counted-incident headlines, incident stories begun, alerts. */
export async function dailyCounts(c: ToolCtx, a: { from?: string; to?: string }) {
  const from = checkDay(a.from, 'from');
  const to = checkDay(a.to, 'to');
  const rows = await select(
    c,
    `WITH h AS (
       SELECT (a.ts AT TIME ZONE 'UTC')::date AS day,
              count(*) FILTER (WHERE a.duplicate_of IS NULL)::int AS originals,
              count(*) FILTER (WHERE a.duplicate_of IS NOT NULL)::int AS copies,
              count(*) FILTER (WHERE a.duplicate_of IS NULL AND l.label = 'incident' AND (l.source = 'human' OR l.confidence >= ${MIN_CONF}))::int AS incident_headlines
         FROM article a LEFT JOIN article_label_current l ON l.project_id = a.project_id AND l.gkg_record_id = a.gkg_record_id
        WHERE a.project_id = $1 AND a.ts IS NOT NULL GROUP BY 1),
     s AS (
       SELECT (s.first_seen AT TIME ZONE 'UTC')::date AS day, count(*)::int AS n FROM stories s
         JOIN story_label_current lab ON lab.story_id = s.id AND lab.label = 'incident'
        WHERE s.project_id = $1 AND s.merged_into IS NULL GROUP BY 1)
     SELECT to_char(h.day, 'YYYY-MM-DD') AS day, h.originals, h.copies, h.incident_headlines,
            coalesce(s.n, 0) AS incident_stories_begun,
            coalesce(ad.fired, 0) AS alerts_fired, coalesce(ad.suppressed, 0) AS alerts_suppressed
       FROM h LEFT JOIN s ON s.day = h.day
       LEFT JOIN alert_day ad ON ad.project_id = $1 AND ad.day = h.day
      WHERE ($2::date IS NULL OR h.day >= $2::date) AND ($3::date IS NULL OR h.day <= $3::date)
      ORDER BY h.day`,
    [c.projectId, from ?? null, to ?? null],
  );
  return rows.map((r) => ({
    day: r.day,
    headlines: r.originals,
    nearCopies: r.copies,
    incidentHeadlines: r.incident_headlines,
    incidentStoriesBegun: r.incident_stories_begun,
    alertsFired: r.alerts_fired,
    alertsSuppressed: r.alerts_suppressed,
  }));
}

// ---------------------------------------------------------------------------------------------
// listIncidents

/**
 * Every incident story (root stories only) first seen in a date range, oldest first, one line
 * each: its earliest original headline, reason, size and last seen. Exhaustive, not ranked, so
 * the researcher can read the complete list instead of sampling it through search.
 * `contains` keeps stories where any original headline matches the substring.
 */
export async function listIncidents(
  c: ToolCtx,
  a: { from?: string; to?: string; contains?: string; limit?: number; offset?: number },
) {
  const from = checkDay(a.from, 'from');
  const to = checkDay(a.to, 'to');
  const limit = clampInt(a.limit, 150, 1, 200);
  const offset = clampInt(a.offset, 0, 0, 100000);
  const params: unknown[] = [c.projectId, from ?? null, to ?? null];
  let filter = '';
  if (a.contains) {
    params.push(like(String(a.contains)));
    filter = `AND EXISTS (SELECT 1 FROM article x WHERE x.project_id = s.project_id AND x.story_id = s.id
                            AND x.duplicate_of IS NULL AND x.title ILIKE $${params.length})`;
  }
  const rows = await select(
    c,
    `SELECT s.id, s.first_seen, s.last_seen, s.article_count, cardinality(s.outlets) AS outlets,
            lab.reason, h.title, h.url, h.source, count(*) OVER ()::int AS total
       FROM stories s
       JOIN story_label_current lab ON lab.story_id = s.id AND lab.label = 'incident'
       LEFT JOIN LATERAL (
         SELECT a.title, a.url, a.source FROM article a
          WHERE a.project_id = s.project_id AND a.story_id = s.id
          ORDER BY (a.duplicate_of IS NOT NULL), a.ts, a.gkg_record_id LIMIT 1) h ON true
      WHERE s.project_id = $1 AND s.merged_into IS NULL
        AND ($2::date IS NULL OR s.first_seen >= $2::date)
        AND ($3::date IS NULL OR s.first_seen < $3::date + 1) ${filter}
      ORDER BY s.first_seen, s.id
      LIMIT ${limit} OFFSET ${offset}`,
    params,
  );
  return {
    total: rows[0]?.total ?? 0,
    offset,
    incidents: rows.map((r) => ({
      story: r.id,
      firstSeen: iso(r.first_seen),
      lastSeen: iso(r.last_seen),
      reason: r.reason,
      title: r.title,
      url: r.url,
      outlet: r.source,
      headlines: r.article_count,
      outlets: r.outlets,
    })),
  };
}

// ---------------------------------------------------------------------------------------------
// listEntities

export type EntityType = 'place' | 'org' | 'outlet';

/**
 * Places, organisations (as GDELT found them in stories) or outlets, with how many stories
 * carry them and how many of those are incident stories. Names are GDELT's raw strings:
 * noisy ("American", "Army Navy"). `contains` narrows by substring.
 */
export async function listEntities(
  c: ToolCtx,
  a: { type: EntityType; contains?: string; limit?: number },
) {
  if (!['place', 'org', 'outlet'].includes(a.type)) throw new Error('type must be place, org or outlet');
  const col = a.type === 'place' ? 'places' : a.type === 'org' ? 'orgs' : 'outlets';
  const limit = clampInt(a.limit, 40, 1, 150);
  const params: unknown[] = [c.projectId];
  let filter = '';
  if (a.contains) {
    params.push(like(String(a.contains)));
    filter = `AND e ILIKE $2`;
  }
  params.push(limit);
  const rows = await select(
    c,
    `SELECT e AS name, count(*)::int AS stories, count(*) FILTER (WHERE lab.label = 'incident')::int AS incident_stories,
            sum(s.article_count)::int AS headlines
       FROM stories s CROSS JOIN LATERAL unnest(s.${col}) e
       LEFT JOIN story_label_current lab ON lab.story_id = s.id
      WHERE s.project_id = $1 AND s.merged_into IS NULL ${filter}
      GROUP BY e ORDER BY incident_stories DESC, stories DESC, e LIMIT $${params.length}`,
    params,
  );
  return rows.map((r) => ({
    name: r.name,
    stories: r.stories,
    incidentStories: r.incident_stories,
    headlines: r.headlines,
  }));
}

// ---------------------------------------------------------------------------------------------

export const TOOLS = {
  searchHeadlines,
  getStory,
  listStorylines,
  getStorylineHistory,
  getDay,
  dailyCounts,
  listIncidents,
  listEntities,
} as const;
export type ToolName = keyof typeof TOOLS;

/** Runs a tool by name with model-supplied args (validated inside each tool). */
export async function runTool(c: ToolCtx, name: string, args: unknown): Promise<unknown> {
  if (!(name in TOOLS)) throw new Error(`unknown tool "${name}"; tools: ${Object.keys(TOOLS).join(', ')}`);
  const a = (args && typeof args === 'object' ? args : {}) as any;
  return (TOOLS[name as ToolName] as (c: ToolCtx, a: any) => Promise<unknown>)(c, a);
}
