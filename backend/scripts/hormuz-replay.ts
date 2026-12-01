/**
 * Replays the 15-day Hormuz dataset (experiments/hormuz-15d, real GDELT news, 2026-11-13 ..
 * 2026-11-29) through the pipeline on a replay clock, so the local database ends up holding what
 * the live loop would have written: stories, labels, detections and alerts (fired and
 * suppressed), hourly snapshots, storylines, daily rows, summaries, briefs and alert days.
 *
 * The clock walks 15-minute slices from the first to the last article. A slice only sees its
 * own articles (they are inserted when the clock reaches them, with their stored embeddings and
 * GDELT event links). For each slice it runs what fetch.service.ts runs after a slice is saved,
 * in the same order, with the slice time as "now":
 *     dedup -> label the new originals -> attach to stories (+ hourly snapshots) -> burst
 *     detectors and alerts
 * At the end of each UTC day the nightly run goes with that day's last instant as "now" (so the
 * daily rows carry the day of the news they summarise): story merge + dormant + retention,
 * storylines, storyline_day, alert_day, summaries and the daily brief, then the baseline refit.
 *
 * Everything is local: no GDELT, no Discord (webhook env removed, fetch to Discord refused,
 * alert senders deliver nowhere), no embedding calls. Language-model calls go through the
 * claude CLI. Headline labels do not depend on time, so they are asked for up front in batches
 * of 25 (a few at a time) and kept in a cache file; the replay's labeler then reads them as
 * each slice's originals come up. A cache miss falls back to a live CLI call.
 *
 *   npx ts-node --transpile-only scripts/hormuz-replay.ts --fresh     # drop and rebuild the project
 *   npx ts-node --transpile-only scripts/hormuz-replay.ts              # continue where it stopped
 *   npx ts-node --transpile-only scripts/hormuz-replay.ts --report     # per-day table, no replay
 *   flags: --until=2026-11-15 (stop after that day), --no-summaries (skip summaries and briefs),
 *          --org=<organization id> (default: the workspace of the oldest project),
 *          --name=<project name>, --label-jobs=4
 */
import '../src/env';
process.env.CLASSIFIER = 'claude-cli';
process.env.FETCH_ENABLED = '0'; // the services below are used as plain classes: no timers
// The alerts and the brief must never reach Discord, whatever .env says.
delete process.env.DISCORD_WEBHOOK_URL;
const realFetch = globalThis.fetch;
globalThis.fetch = ((
  input: Parameters<typeof fetch>[0],
  init?: RequestInit,
) => {
  const url =
    typeof input === 'string'
      ? input
      : input instanceof URL
        ? input.href
        : input.url;
  if (/discord/i.test(url)) throw new Error(`replay: refusing to call ${url}`);
  return realFetch(input, init);
}) as typeof fetch;

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { pool } from '../src/db/client';
import { buildRules } from '../src/pipeline/classify/classify';
import type {
  MarketsConfig,
  ZonesConfig,
} from '../src/pipeline/classify/classify';
import type { Senders } from '../src/pipeline/bursts/alerts';
import { BurstsService } from '../src/pipeline/bursts/bursts.service';
import { dateToStamp } from '../src/pipeline/fetch/gdelt';
import { ClaudeCliClassifier } from '../src/pipeline/labels/claude-cli';
import { saveDomain } from '../src/pipeline/labels/domain';
import type {
  ClassifierInput,
  ClassifierOutput,
  DomainDef,
  HeadlineClassifier,
} from '../src/pipeline/labels/types';
import {
  endOfDay,
  parseCsv,
  parseNpyF32,
  parsePgArray,
  sliceRange,
} from '../src/pipeline/replay/data';
import { StoriesService } from '../src/pipeline/stories/stories.service';
import { lockProject } from '../src/pipeline/stories/attach';
import { STORY_CONFIG } from '../src/pipeline/stories/config';
import { mergeProject } from '../src/pipeline/stories/nightly';
import { writeRankDay } from '../src/pipeline/stories/rank-day';
import { fitProject } from '../src/pipeline/bursts/detect';
import { writeAlertDay } from '../src/pipeline/bursts/history';
import { snapshotProject } from '../src/pipeline/storylines/daily';
import { runStorylines } from '../src/pipeline/storylines/storylines';
import { toSql } from '../src/pipeline/stories/vectors';
import { reportsEnabled, runReports } from '../src/pipeline/agent/report';
import { IncidentsService } from '../src/pipeline/storylines/incidents.service';
import { sampleConfig } from './sample-config';

const DATA = join(__dirname, '../../experiments/hormuz-15d');
const CACHE = join(homedir(), '.cache/marketatlas/hormuz-labels.json');
const arg = (k: string) =>
  process.argv.find((a) => a === `--${k}` || a.startsWith(`--${k}=`));
const val = (k: string) => arg(k)?.split('=')[1];
const NAME = val('name') ?? 'Strait of Hormuz (replay 2026-11-13..29)';
if (arg('no-summaries')) delete process.env.SUMMARIES;
else process.env.SUMMARIES = 'claude-cli';

// What "incident" means for this project. Written by hand, not drafted by the model, so a
// re-run labels under the same definition (labeler: domain version 1).
const DOMAIN = {
  domain: 'geopolitics',
  incidentDef:
    'An incident is a concrete event that happened, or an official decision taken, in or around the Strait of Hormuz and the wider Gulf: an attack or strike, a drone or missile launch or shoot-down, a mine, explosion, fire, collision or sinking, a ship seized, detained, boarded, stopped or turned back, a blockade, closure or transit ban imposed or lifted, sanctions or a naval deployment ordered, a ceasefire, deal or talks held, signed or rejected. It reports what happened, to whom and where.',
  commentaryDef:
    'Commentary is everything about the situation that is not itself a new event: opinion and analysis, explainers and features, previews, forecasts and speculation, oil, shipping-rate, insurance and stock-market moves and reactions, statements of concern or condemnation, news roundups and live blogs, and general-news pages that mention the region only in passing.',
};
// the version-1 rule the migration seeds; inserted here only if the table is empty
const ESCALATION_V1 = {
  minIncidents7d: 3,
  ratio: 2,
  baselineWeeks: 4,
  minBaselineWeekly: 0.5,
};

const incidents = new IncidentsService();
const stories = new StoriesService(incidents);
const bursts = new BurstsService();
// never embed: every article arrives with its stored embedding
(stories as unknown as { embedder: unknown }).embedder = {
  embed: () => Promise.reject(new Error('replay never embeds')),
};
// alerts are saved, but delivered nowhere (no in-app notices to workspace members either)
const QUIET: Senders = {
  notify: async () => undefined,
  discord: async () => 'skipped',
};

// ------------------------------------------------------------------ label cache
type Cache = Record<string, ClassifierOutput>;
const norm = (t: string) => t.trim().toLowerCase();
const domainKey = (d: DomainDef) =>
  createHash('sha256')
    .update(JSON.stringify([d.domain, d.incidentDef, d.commentaryDef]))
    .digest('hex')
    .slice(0, 12);

/** The claude-cli classifier, answering from the cache first (see the header). */
class CachedClassifier implements HeadlineClassifier {
  readonly name: string;
  readonly modelVersion: string;
  readonly batchSize: number;
  cache: Cache = existsSync(CACHE)
    ? (JSON.parse(readFileSync(CACHE, 'utf8')) as Cache)
    : {};
  constructor(private readonly inner: HeadlineClassifier) {
    this.name = inner.name;
    this.modelVersion = inner.modelVersion;
    this.batchSize = inner.batchSize;
  }
  key = (i: ClassifierInput) => `${domainKey(i.domain)}|${norm(i.headline)}`;
  save() {
    mkdirSync(dirname(CACHE), { recursive: true });
    writeFileSync(CACHE, JSON.stringify(this.cache));
  }
  async classify(inputs: ClassifierInput[]) {
    const out: (ClassifierOutput | Error)[] = inputs.map(
      (i) => this.cache[this.key(i)] ?? new Error('miss'),
    );
    const miss = inputs.flatMap((_, k) => (out[k] instanceof Error ? [k] : []));
    if (miss.length) {
      const got = await this.inner.classify(miss.map((k) => inputs[k]));
      miss.forEach((k, j) => {
        out[k] = got[j];
        if (!(got[j] instanceof Error))
          this.cache[this.key(inputs[k])] = got[j] as ClassifierOutput;
      });
      this.save();
    }
    return out;
  }
}

// ------------------------------------------------------------------------- data
interface ArticleRow {
  id: string;
  stamp: string;
  ts: Date;
  source: string;
  url: string;
  title: string;
  places: string[];
  orgs: string[];
  persons: string[];
  countries: string[];
  themes: string[];
  tone: number | null;
  embedding: number[];
}
type Csv = Record<string, string>;
interface Data {
  articles: ArticleRow[];
  events: Csv[];
  linksBy: Map<string, Csv[]>;
  droppedBy: Map<string, Csv[]>;
  byStamp: Map<string, ArticleRow[]>;
}

const num = (s: string) => (s === '' ? null : Number(s));
const nul = (s: string) => (s === '' ? null : s);
const utc = (s: string) => new Date(s.replace(' ', 'T').replace(/\+00$/, 'Z'));
const group = <T>(xs: T[], key: (x: T) => string) => {
  const m = new Map<string, T[]>();
  for (const x of xs) m.set(key(x), [...(m.get(key(x)) ?? []), x]);
  return m;
};

function loadData(): Data {
  const csv = (f: string) => parseCsv(readFileSync(join(DATA, f), 'utf8'));
  const emb = parseNpyF32(readFileSync(join(DATA, 'embeddings.npy')));
  const articles: ArticleRow[] = csv('articles.csv').map((r, i) => ({
    id: r.id,
    stamp: r.id.split('-')[0],
    ts: utc(r.ts),
    source: r.source,
    url: r.url,
    title: r.title,
    places: parsePgArray(r.places),
    orgs: parsePgArray(r.orgs),
    persons: parsePgArray(r.persons),
    countries: parsePgArray(r.countries),
    themes: parsePgArray(r.themes),
    tone: num(r.tone),
    embedding: emb[i],
  }));
  if (emb.length !== articles.length)
    throw new Error('embeddings.npy rows differ from articles.csv');
  const ids = new Set(articles.map((a) => a.id));
  // links to articles the relevance filter did not keep have no row to hang on
  const links = csv('article_events.csv').filter((l) => ids.has(l.article_id));
  return {
    articles,
    events: csv('gdelt_events.csv'),
    linksBy: group(links, (l) => l.article_id),
    droppedBy: group(csv('dropped_articles.csv'), (x) =>
      dateToStamp(utc(x.slice_ts)),
    ),
    byStamp: group(articles, (a) => a.stamp),
  };
}

async function loadEvents(events: Csv[]) {
  for (let i = 0; i < events.length; i += 1000) {
    const rows = events.slice(i, i + 1000).map((e) => ({
      id: Number(e.global_event_id),
      d: nul(e.event_date),
      a1: nul(e.actor1_name),
      a1c: nul(e.actor1_country),
      a1t: nul(e.actor1_type),
      a2: nul(e.actor2_name),
      a2c: nul(e.actor2_country),
      a2t: nul(e.actor2_type),
      c: nul(e.event_code),
      b: nul(e.event_base_code),
      r: nul(e.event_root_code),
      q: num(e.quad_class),
      g: num(e.goldstein),
      nm: num(e.num_mentions),
      ns: num(e.num_sources),
      na: num(e.num_articles),
      t: num(e.avg_tone),
      gn: nul(e.action_geo_name),
      gc: nul(e.action_geo_country),
      la: num(e.action_geo_lat),
      lo: num(e.action_geo_lon),
    }));
    await pool.query(
      `INSERT INTO gdelt_event (global_event_id, event_date, actor1_name, actor1_country, actor1_type,
          actor2_name, actor2_country, actor2_type, event_code, event_base_code, event_root_code,
          quad_class, goldstein, num_mentions, num_sources, num_articles, avg_tone,
          action_geo_name, action_geo_country, action_geo_lat, action_geo_lon)
       SELECT id, d, a1, a1c, a1t, a2, a2c, a2t, c, b, r, q, g, nm, ns, na, t, gn, gc, la, lo
         FROM jsonb_to_recordset($1::jsonb) AS x(id bigint, d date, a1 text, a1c text, a1t text,
              a2 text, a2c text, a2t text, c text, b text, r text, q int, g float8, nm int, ns int,
              na int, t float8, gn text, gc text, la float8, lo float8)
       ON CONFLICT DO NOTHING`,
      [JSON.stringify(rows)],
    );
  }
}

// ------------------------------------------------------------------------ setup
async function ensureProject(first: Date): Promise<string> {
  if (arg('fresh'))
    await pool.query(`DELETE FROM project WHERE name = $1`, [NAME]);
  const have = await pool.query<{ id: string }>(
    `SELECT id FROM project WHERE name = $1 AND archived_at IS NULL`,
    [NAME],
  );
  if (have.rows[0]) return have.rows[0].id;

  const org =
    val('org') ??
    (
      await pool.query<{ id: string }>(
        `SELECT organization_id AS id FROM project ORDER BY created_at LIMIT 1`,
      )
    ).rows[0]?.id ??
    (
      await pool.query<{ id: string }>(
        `SELECT id FROM organization ORDER BY created_at LIMIT 1`,
      )
    ).rows[0]?.id;
  if (!org)
    throw new Error('no workspace (organization) in the database; pass --org');
  const { zones, markets } = sampleConfig();
  buildRules(
    zones as unknown as ZonesConfig,
    markets as unknown as MarketsConfig,
  ); // validates
  // paused and with no webhook: a running worker never fetches for it or posts for it
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO project (organization_id, name, description, backfill_days, fetch_paused, launched_at, discord_webhook_url)
     VALUES ($1, $2, $3, 15, true, $4, NULL) RETURNING id`,
    [
      org,
      NAME,
      'Replay of 15 days of real GDELT news about the Strait of Hormuz (2026-11-13 to 2026-11-29).',
      first,
    ],
  );
  const id = rows[0].id;
  await pool.query(
    `INSERT INTO project_config (project_id, version, zones, markets) VALUES ($1, 1, $2::jsonb, $3::jsonb)`,
    [id, JSON.stringify(zones), JSON.stringify(markets)],
  );
  await saveDomain(pool, id, DOMAIN, null);
  console.log(`created project ${id} in workspace ${org}`);
  return id;
}

/** Ask the model for every headline up front, a few batches at a time. */
async function prefetchLabels(
  d: Data,
  domain: DomainDef,
  c: CachedClassifier,
  jobs: number,
) {
  const ev = new Map(d.events.map((e) => [e.global_event_id, e]));
  const seen = new Set<string>();
  const todo: ClassifierInput[] = [];
  for (const a of d.articles) {
    // the labeler's input: places and orgs capped at 6, the top three linked events by
    // Mentions confidence
    const events = (d.linksBy.get(a.id) ?? [])
      .flatMap((l) =>
        ev.has(l.global_event_id) ? [{ l, e: ev.get(l.global_event_id)! }] : [],
      )
      .sort((x, y) => (num(y.l.confidence) ?? -1) - (num(x.l.confidence) ?? -1))
      .slice(0, 3)
      .map(({ e }) => ({
        rootCode: nul(e.event_root_code),
        actor1: nul(e.actor1_name),
        actor2: nul(e.actor2_name),
        place: nul(e.action_geo_name),
        articles: 1,
      }));
    const input: ClassifierInput = {
      headline: a.title,
      places: a.places.slice(0, 6),
      orgs: a.orgs.slice(0, 6),
      events,
      domain,
    };
    const k = c.key(input);
    if (seen.has(k) || c.cache[k]) continue;
    seen.add(k);
    todo.push(input);
  }
  const inner = new ClaudeCliClassifier();
  const batches: ClassifierInput[][] = [];
  for (let i = 0; i < todo.length; i += inner.batchSize)
    batches.push(todo.slice(i, i + inner.batchSize));
  console.log(
    `labels: ${todo.length} headlines to ask for in ${batches.length} calls (${Object.keys(c.cache).length} already cached)`,
  );
  let next = 0;
  let done = 0;
  let failed = 0;
  await Promise.all(
    Array.from({ length: jobs }, async () => {
      while (next < batches.length) {
        const b = batches[next++];
        const out = await inner.classify(b);
        out.forEach((o, k) => {
          if (o instanceof Error) failed++;
          else c.cache[c.key(b[k])] = o;
        });
        c.save();
        if (++done % 10 === 0)
          console.log(
            `labels: ${done}/${batches.length} calls, ${failed} headlines failed`,
          );
      }
    }),
  );
  console.log(
    `labels: done, ${failed} headlines failed (the replay asks for those again as they come up)`,
  );
}

// -------------------------------------------------------------------------- run
const q = async <T extends object>(sql: string, p: unknown[] = []) =>
  (await pool.query<T>(sql, p)).rows;

/** The slice's files arrive: its ingest_log row, kept articles, event links, dropped samples. */
async function insertSlice(pid: string, t: Date, d: Data) {
  const stamp = dateToStamp(t);
  const rows = d.byStamp.get(stamp) ?? [];
  await pool.query(
    `INSERT INTO ingest_log (project_id, file_stamp, file_time, status, row_count, updated_at)
     VALUES ($1, $2, $3, 'ok', $4, $3) ON CONFLICT DO NOTHING`,
    [pid, stamp, t, rows.length],
  );
  for (const a of rows)
    await pool.query(
      // locations stay null: articles.csv carries no GDELT coordinates
      `INSERT INTO article (project_id, gkg_record_id, file_stamp, ts, source, url, title, countries,
                            places, locations, themes, orgs, persons, tone, embedding, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, NULL, $10, $11, $12, $13, $14::vector, $15)
       ON CONFLICT DO NOTHING`,
      [
        pid,
        a.id,
        a.stamp,
        a.ts,
        a.source,
        a.url,
        a.title,
        a.countries,
        a.places,
        a.themes,
        a.orgs,
        a.persons,
        a.tone,
        toSql(a.embedding),
        t,
      ],
    );
  const links = rows.flatMap((a) => d.linksBy.get(a.id) ?? []);
  if (links.length)
    await pool.query(
      `INSERT INTO article_event (project_id, article_id, global_event_id, confidence, created_at)
       SELECT $1, x.a, x.e, x.c, $3 FROM jsonb_to_recordset($2::jsonb) AS x(a text, e bigint, c int)
       ON CONFLICT DO NOTHING`,
      [
        pid,
        JSON.stringify(
          links.map((l) => ({
            a: l.article_id,
            e: Number(l.global_event_id),
            c: num(l.confidence),
          })),
        ),
        t,
      ],
    );
  for (const x of d.droppedBy.get(stamp) ?? [])
    await pool.query(
      `INSERT INTO dropped_article (project_id, gkg_record_id, title, url, stage, slice_ts, dropped_at)
       VALUES ($1, $2, $3, $4, $5, $6, $6) ON CONFLICT DO NOTHING`,
      [pid, x.id, x.title, x.url, x.stage, t],
    );
}

/** One slice, as the fetch loop does it once the slice is saved. */
async function runSlice(pid: string, t: Date, d: Data) {
  await insertSlice(pid, t, d);
  // dedup -> label originals -> attach (+ hourly snapshots) -> burst detectors and alerts
  if (await stories.dedupPending(pid)) await incidents.label(pid);
  if (await stories.attachPending(pid)) await bursts.afterAttach(pid, t, QUIET);
  const [b] = await q<{ last: Date | null }>(
    `SELECT last_slice_ts AS last FROM project_baselines WHERE project_id = $1`,
    [pid],
  );
  if (b?.last?.getTime() !== t.getTime())
    throw new Error(
      `burst pass did not reach slice ${t.toISOString()} (see the warning above)`,
    );
}

/** Labels first (storylines read them), then the nightly steps, then the baseline refit. */
async function nightly(pid: string, now: Date) {
  const day = now.toISOString().slice(0, 10);
  for (let i = 0; i < 8; i++) {
    const s = await incidents.label(pid, 500);
    if (!s || s.labeled + s.reused === 0) break;
  }
  // The nightly steps of stories.nightly / incidents.daily / bursts.nightly, for THIS project
  // only: those loop over every project in the database, and a replay must never touch another
  // one (the project the replay was first written for, for instance). Retention is skipped.
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    await lockProject(c, pid);
    await mergeProject(c, pid, STORY_CONFIG, now);
    await c.query('COMMIT');
  } catch (e) {
    await c.query('ROLLBACK').catch(() => undefined);
    throw e;
  } finally {
    c.release();
  }
  await pool.query(
    `UPDATE stories SET status = 'dormant'
      WHERE project_id = $1 AND status = 'active'
        AND last_seen < $2::timestamptz - make_interval(hours => $3::int)`,
    [pid, now, STORY_CONFIG.dormantHours],
  );
  await incidents.label(pid, 500);
  await runStorylines(pool, pid, now);
  await snapshotProject(pool, pid, now);
  await writeAlertDay(pool, pid, now);
  if (reportsEnabled()) await runReports(pool, pid, now);
  await fitProject(pool, pid, now);
  // The ranking of the day as the clusters stand at its end.
  const saved = await writeRankDay(pool, pid, day);
  console.log(`${day}: ${saved} story_rank_day rows saved`);
  const [st] = await q<{
    lines: number;
    alerts: number;
    brief: number;
    candidates: number;
  }>(
    `SELECT (SELECT count(*)::int FROM storyline_day WHERE project_id = $1 AND day = $2::date) AS lines,
            (SELECT count(*)::int FROM alert_day WHERE project_id = $1 AND day = $2::date) AS alerts,
            (SELECT count(*)::int FROM brief WHERE project_id = $1 AND day = $2::date) AS brief,
            (SELECT count(*)::int FROM storyline_day WHERE project_id = $1 AND day = $2::date
               AND cardinality(incident_ids) > 0) AS candidates`,
    [pid, day],
  );
  if (!st.alerts)
    throw new Error(`${day}: no alert_day row (see the errors above)`);
  // the CLI may have failed mid-way: the reports step skips what it already wrote, so run it again
  for (
    let i = 0;
    reportsEnabled() && st.candidates && !st.brief && i < 3;
    i++
  ) {
    const r = await runReports(pool, pid, now);
    console.log(
      `${day}: reports retry: ${r.summaries} summaries, brief ${r.brief ? 'written' : 'none'}${r.errors.length ? `, ${r.errors.join('; ')}` : ''}`,
    );
    if (r.brief) st.brief = 1;
  }
  console.log(
    `${day}: nightly done (${st.lines} storyline rows, alert day saved, brief ${st.brief ? 'yes' : !reportsEnabled() ? 'off' : st.candidates ? 'MISSING' : 'none: no incidents yet'})`,
  );
}

async function report(pid: string) {
  const rows = await q(
    `WITH days AS (SELECT d::date AS day FROM generate_series('2026-11-13'::date, '2026-11-29'::date, '1 day') d),
     s AS (SELECT s.first_seen::date AS day, count(*)::int AS stories,
                  count(*) FILTER (WHERE l.label = 'incident' AND s.merged_into IS NULL)::int AS incident_stories
             FROM stories s LEFT JOIN story_label_current l ON l.story_id = s.id
            WHERE s.project_id = $1 GROUP BY 1),
     a AS (SELECT ts::date AS day, count(*)::int AS articles FROM article WHERE project_id = $1 GROUP BY 1),
     t AS (SELECT day, count(*) FILTER (WHERE trend = 'new')::int AS n_new,
                  count(*) FILTER (WHERE trend = 'escalating')::int AS n_esc,
                  count(*) FILTER (WHERE trend = 'steady')::int AS n_steady, count(*)::int AS lines
             FROM storyline_day WHERE project_id = $1 GROUP BY 1),
     b AS (SELECT DISTINCT ON (day) day, (numbers_ok AND links_ok) AS ok FROM brief
            WHERE project_id = $1 ORDER BY day, created_at DESC)
     SELECT days.day::text, coalesce(a.articles, 0) AS articles, coalesce(s.stories, 0) AS stories,
            coalesce(s.incident_stories, 0) AS incidents, coalesce(t.n_new, 0) AS "new",
            coalesce(t.n_esc, 0) AS esc, coalesce(t.n_steady, 0) AS steady, coalesce(t.lines, 0) AS lines,
            coalesce(ad.fired, 0) AS fired, coalesce(ad.suppressed, 0) AS suppressed,
            ad.day IS NOT NULL AS alert_day,
            CASE WHEN b.day IS NULL THEN 'no' ELSE 'yes' END AS brief,
            CASE WHEN b.day IS NULL THEN '-' WHEN b.ok THEN 'no' ELSE 'YES' END AS flagged
       FROM days LEFT JOIN a USING (day) LEFT JOIN s USING (day) LEFT JOIN t USING (day) LEFT JOIN b USING (day)
       LEFT JOIN alert_day ad ON ad.project_id = $1 AND ad.day = days.day
      ORDER BY days.day`,
    [pid],
  );
  console.table(rows);
  console.table(
    await q(
      `SELECT coalesce(reason, outcome) AS what, count(*)::int AS hits FROM detections
        WHERE project_id = $1 GROUP BY 1 ORDER BY 2 DESC`,
      [pid],
    ),
  );
}

async function main() {
  await pool.query(
    `INSERT INTO escalation_rule (version, params) VALUES (1, $1::jsonb) ON CONFLICT DO NOTHING`,
    [JSON.stringify(ESCALATION_V1)],
  );
  const d = loadData();
  const times = d.articles.map((a) => a.ts.getTime());
  const slices = sliceRange(
    new Date(Math.min(...times)),
    new Date(Math.max(...times)),
  );

  const pid = await ensureProject(slices[0]);
  if (arg('report')) return report(pid);

  await loadEvents(d.events);
  const [dom] = await q<{
    version: number;
    domain: string;
    incident_def: string;
    commentary_def: string;
  }>(
    `SELECT version, domain, incident_def, commentary_def FROM project_domain
      WHERE project_id = $1 ORDER BY version DESC LIMIT 1`,
    [pid],
  );
  const domain: DomainDef = {
    version: dom.version,
    domain: dom.domain,
    incidentDef: dom.incident_def,
    commentaryDef: dom.commentary_def,
  };
  const cached = new CachedClassifier(incidents.classifier);
  incidents.classifier = cached;
  await prefetchLabels(d, domain, cached, Number(val('label-jobs') ?? 4));

  // resume: continue with the last slice the database has (every step skips what it already
  // wrote); a day whose nightly did not finish is run again
  const [last] = await q<{ t: Date | null }>(
    `SELECT max(file_time) AS t FROM ingest_log WHERE project_id = $1`,
    [pid],
  );
  const from = last?.t
    ? slices.findIndex((s) => s.getTime() === last.t!.getTime())
    : 0;
  const until = val('until')
    ? endOfDay(new Date(`${val('until')}T00:00:00Z`))
    : null;
  console.log(
    `replay: ${slices.length} slices, starting at ${slices[from].toISOString()}`,
  );
  const t0 = Date.now();
  for (let i = from; i < slices.length; i++) {
    const t = slices[i];
    if (until && t > until) break;
    await runSlice(pid, t, d);
    const dayEnds =
      i + 1 === slices.length || slices[i + 1].getUTCDate() !== t.getUTCDate();
    if (dayEnds) await nightly(pid, endOfDay(t));
    if (t.getUTCMinutes() === 0 && t.getUTCHours() % 6 === 0)
      console.log(
        `${t.toISOString()}  (${((Date.now() - t0) / 60000).toFixed(1)} min)`,
      );
  }
  console.log('replay finished');
  await report(pid);
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
