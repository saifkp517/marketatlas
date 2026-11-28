/**
 * GDELT 2.0 Events + Mentions for one 15-minute slice, linked to a project's kept articles.
 * Runs after the slice's GKG file is saved and can never fail the slice: callers log and go on.
 *
 * Linking is by the Mentions table, not by Events.SOURCEURL (that is only the first reporter):
 *   Mentions.MentionIdentifier (the article URL) == article.url of a kept article of this project
 *   from the 72 hours up to this slice  ->  article_event(article, GlobalEventID, confidence)
 *
 * Per slice (Mentions are streamed first, then Events; nothing is held but the matches):
 *   1. read the slice's Mentions file; keep rows whose URL is a kept article's URL
 *   2. event ids to store = matched ids not already in gdelt_event, plus the ids in
 *      gdelt_event_pending that belong to this slice (matched earlier, row not yet seen; the
 *      Mentions row says which slice's Events file holds an event: EventTimeDate)
 *   3. read the slice's Events file (skipped when step 2 is empty) and keep those events
 *   4. in one transaction: save events, save links, drop found ids from the pending set, and add
 *      matched ids whose row was not in this file to the pending set
 *
 * Why a pending set: a mention can point at an event first recorded in an EARLIER slice, whose
 * Events file is not the one being read. The link is saved at once, the event row is filled in
 * if that earlier slice's Events file is read later (which is what happens in a newest-first
 * backfill: the older slice comes after), and the id is forgotten after 72 hours. In live
 * (oldest-first) running an older event that was not already stored stays link-only.
 *
 * Only events with at least one link are ever stored. Only web mentions (MentionType 1) count.
 */
import type { Pool } from 'pg';
import { dateToStamp, eventsUrl, mentionsUrl, stampToDate } from './gdelt';
import type { OpenLines } from './stream';

const HOUR_MS = 3_600_000;
export const EVENT_WINDOW_HOURS = 72;

// Mentions table (16 tab-separated columns, GDELT 2.0 Event Codebook "Mentions table")
const M_EVENT = 0,
  M_EVENT_TIME = 1,
  M_TYPE = 3,
  M_URL = 5,
  M_CONFIDENCE = 11;
const M_MIN_COLS = 12;

// Events table (61 columns: Actor1Geo/Actor2Geo/ActionGeo are 8 fields each, incl. ADM2Code)
const E_ID = 0,
  E_DATE = 1,
  E_A1_NAME = 6,
  E_A1_COUNTRY = 7,
  E_A1_TYPE = 12, // Actor1Type1Code
  E_A2_NAME = 16,
  E_A2_COUNTRY = 17,
  E_A2_TYPE = 22, // Actor2Type1Code
  E_CODE = 26,
  E_BASE = 27,
  E_ROOT = 28,
  E_QUAD = 29,
  E_GOLDSTEIN = 30,
  E_MENTIONS = 31,
  E_SOURCES = 32,
  E_ARTICLES = 33,
  E_TONE = 34,
  E_GEO_NAME = 52,
  E_GEO_COUNTRY = 53,
  E_GEO_LAT = 56,
  E_GEO_LON = 57;
const E_COLS = 61;

export interface Mention {
  eventId: number;
  /** Slice (file stamp) of the event's own Events file: Mentions.EventTimeDate. */
  eventStamp: string | null;
  url: string;
  confidence: number | null;
}

export interface GdeltEventRow {
  globalEventId: number;
  eventDate: string | null; // YYYY-MM-DD
  actor1Name: string | null;
  actor1Country: string | null;
  actor1Type: string | null;
  actor2Name: string | null;
  actor2Country: string | null;
  actor2Type: string | null;
  eventCode: string | null;
  eventBaseCode: string | null;
  eventRootCode: string | null;
  quadClass: number | null;
  goldstein: number | null;
  numMentions: number | null;
  numSources: number | null;
  numArticles: number | null;
  avgTone: number | null;
  actionGeoName: string | null;
  actionGeoCountry: string | null;
  actionGeoLat: number | null;
  actionGeoLon: number | null;
}

const text = (s: string | undefined) =>
  s ? s.split(String.fromCharCode(0)).join('') : null;
const num = (s: string | undefined) => {
  if (s === undefined || s.trim() === '') return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
};
const int = (s: string | undefined) => {
  const n = num(s);
  return n === null ? null : Math.trunc(n);
};

/** One Mentions line. Null for non-web mentions (citations, DOIs...) and malformed lines. */
export function parseMention(line: string): Mention | null {
  const c = line.replace(/[\r\n]+$/, '').split('\t');
  if (c.length < M_MIN_COLS || c[M_TYPE] !== '1' || !c[M_URL]) return null;
  const eventId = int(c[M_EVENT]);
  if (eventId === null || eventId <= 0) return null;
  return {
    eventId,
    eventStamp: /^\d{14}$/.test(c[M_EVENT_TIME]) ? c[M_EVENT_TIME] : null,
    url: c[M_URL],
    confidence: int(c[M_CONFIDENCE]),
  };
}

/** The GlobalEventID at the start of an Events line, without splitting the line. */
export function eventIdOf(line: string): number {
  const i = line.indexOf('\t');
  return Number(i < 0 ? line : line.slice(0, i));
}

/** One Events line (61 columns). Null if the line has a different shape. */
export function parseEvent(line: string): GdeltEventRow | null {
  const c = line.replace(/[\r\n]+$/, '').split('\t');
  if (c.length < E_COLS) return null;
  const id = int(c[E_ID]);
  if (id === null || id <= 0) return null;
  const d = /^(\d{4})(\d{2})(\d{2})$/.exec(c[E_DATE]);
  const real =
    d && new Date(Date.UTC(+d[1], +d[2] - 1, +d[3])).getUTCDate() === +d[3];
  return {
    globalEventId: id,
    eventDate: d && real ? `${d[1]}-${d[2]}-${d[3]}` : null,
    actor1Name: text(c[E_A1_NAME]),
    actor1Country: text(c[E_A1_COUNTRY]),
    actor1Type: text(c[E_A1_TYPE]),
    actor2Name: text(c[E_A2_NAME]),
    actor2Country: text(c[E_A2_COUNTRY]),
    actor2Type: text(c[E_A2_TYPE]),
    eventCode: text(c[E_CODE]),
    eventBaseCode: text(c[E_BASE]),
    eventRootCode: text(c[E_ROOT]),
    quadClass: int(c[E_QUAD]),
    goldstein: num(c[E_GOLDSTEIN]),
    numMentions: int(c[E_MENTIONS]),
    numSources: int(c[E_SOURCES]),
    numArticles: int(c[E_ARTICLES]),
    avgTone: num(c[E_TONE]),
    actionGeoName: text(c[E_GEO_NAME]),
    actionGeoCountry: text(c[E_GEO_COUNTRY]),
    actionGeoLat: num(c[E_GEO_LAT]),
    actionGeoLon: num(c[E_GEO_LON]),
  };
}

export type FileState = 'ok' | 'missing' | 'error' | 'skipped';

export interface LinkStats {
  mentions: FileState;
  events: FileState;
  mentionRows: number;
  links: number;
  eventsStored: number;
  pendingAdded: number;
  pendingResolved: number;
}

export interface LinkOptions {
  projectId: string;
  /** The slice (GDELT file stamp). */
  stamp: string;
  open: OpenLines;
  /** Failures are reported here (never thrown). */
  warn?: (msg: string) => void;
}

/** Events this slice's mentions or the pending set want, as the events file is scanned. */
async function readEvents(
  lines: AsyncIterable<string>,
  want: Set<number>,
): Promise<Map<number, GdeltEventRow>> {
  const found = new Map<number, GdeltEventRow>();
  for await (const line of lines) {
    if (!want.has(eventIdOf(line))) continue;
    const ev = parseEvent(line);
    if (ev) found.set(ev.globalEventId, ev);
  }
  return found;
}

export async function linkSlice(
  pool: Pick<Pool, 'query' | 'connect'>,
  o: LinkOptions,
): Promise<LinkStats> {
  const warn = o.warn ?? (() => undefined);
  const st: LinkStats = {
    mentions: 'skipped',
    events: 'skipped',
    mentionRows: 0,
    links: 0,
    eventsStored: 0,
    pendingAdded: 0,
    pendingResolved: 0,
  };

  // kept articles of this project from the 72 hours up to this slice, by URL
  const from = dateToStamp(
    new Date(stampToDate(o.stamp).getTime() - EVENT_WINDOW_HOURS * HOUR_MS),
  );
  const arts = await pool.query<{ id: string; url: string }>(
    `SELECT gkg_record_id AS id, url FROM article
      WHERE project_id = $1 AND file_stamp > $2 AND file_stamp <= $3`,
    [o.projectId, from, o.stamp],
  );
  const byUrl = new Map<string, string[]>();
  for (const a of arts.rows) {
    const l = byUrl.get(a.url);
    if (l) l.push(a.id);
    else byUrl.set(a.url, [a.id]);
  }

  // 1. mentions -> links (best confidence per article + event)
  const links = new Map<
    string,
    { articleId: string; eventId: number; confidence: number | null }
  >();
  const eventStamps = new Map<number, string | null>();
  if (byUrl.size) {
    try {
      const src = await o.open(mentionsUrl(o.stamp));
      if (!src) st.mentions = 'missing';
      else {
        for await (const line of src) {
          st.mentionRows++;
          const m = parseMention(line);
          const ids = m && byUrl.get(m.url);
          if (!m || !ids) continue;
          eventStamps.set(m.eventId, m.eventStamp);
          for (const articleId of ids) {
            const key = `${articleId}|${m.eventId}`;
            const prev = links.get(key);
            if (!prev)
              links.set(key, {
                articleId,
                eventId: m.eventId,
                confidence: m.confidence,
              });
            else if ((m.confidence ?? -1) > (prev.confidence ?? -1))
              prev.confidence = m.confidence;
          }
        }
        st.mentions = 'ok';
      }
    } catch (e) {
      st.mentions = 'error';
      warn(`mentions ${o.stamp}: ${(e as Error).message}`);
      links.clear(); // a half-read file would give half a picture; the pending set still runs
      eventStamps.clear();
    }
  }
  const matched = new Set([...links.values()].map((l) => l.eventId));

  // 2. which event rows are wanted from this slice's Events file
  await pool.query(
    `DELETE FROM gdelt_event_pending WHERE created_at < now() - make_interval(hours => $1::int)`,
    [EVENT_WINDOW_HOURS],
  );
  const pending = new Set(
    (
      await pool.query<{ id: string }>(
        `SELECT global_event_id::text AS id FROM gdelt_event_pending
          WHERE event_stamp = $1 OR event_stamp IS NULL`,
        [o.stamp],
      )
    ).rows.map((r) => Number(r.id)),
  );
  const stored = new Set(
    matched.size
      ? (
          await pool.query<{ id: string }>(
            `SELECT global_event_id::text AS id FROM gdelt_event WHERE global_event_id = ANY($1::bigint[])`,
            [[...matched]],
          )
        ).rows.map((r) => Number(r.id))
      : [],
  );
  const want = new Set<number>(pending);
  for (const id of matched) if (!stored.has(id)) want.add(id);

  // 3. events
  let found = new Map<number, GdeltEventRow>();
  if (want.size) {
    try {
      const src = await o.open(eventsUrl(o.stamp));
      if (!src) st.events = 'missing';
      else {
        found = await readEvents(src, want);
        st.events = 'ok';
      }
    } catch (e) {
      st.events = 'error';
      warn(`events ${o.stamp}: ${(e as Error).message}`);
      found = new Map();
    }
  }

  // 4. save
  const toPending = [...matched].filter(
    (id) => !stored.has(id) && !found.has(id),
  );
  const resolved = [...found.keys()].filter((id) => pending.has(id));
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    if (found.size)
      await c.query(
        `INSERT INTO gdelt_event
           (global_event_id, event_date, actor1_name, actor1_country, actor1_type,
            actor2_name, actor2_country, actor2_type, event_code, event_base_code, event_root_code,
            quad_class, goldstein, num_mentions, num_sources, num_articles, avg_tone,
            action_geo_name, action_geo_country, action_geo_lat, action_geo_lon)
         SELECT x.* FROM jsonb_to_recordset($1::jsonb) AS x(
            global_event_id bigint, event_date date, actor1_name text, actor1_country text, actor1_type text,
            actor2_name text, actor2_country text, actor2_type text, event_code text, event_base_code text,
            event_root_code text, quad_class int, goldstein float8, num_mentions int, num_sources int,
            num_articles int, avg_tone float8, action_geo_name text, action_geo_country text,
            action_geo_lat float8, action_geo_lon float8)
         ON CONFLICT (global_event_id) DO NOTHING`,
        [JSON.stringify([...found.values()].map(toColumns))],
      );
    if (links.size)
      await c.query(
        `INSERT INTO article_event (project_id, article_id, global_event_id, confidence)
         SELECT $1::uuid, x.article_id, x.global_event_id, x.confidence
           FROM jsonb_to_recordset($2::jsonb) AS x(article_id text, global_event_id bigint, confidence int)
         ON CONFLICT (project_id, article_id, global_event_id)
           DO UPDATE SET confidence = GREATEST(article_event.confidence, EXCLUDED.confidence)`,
        [
          o.projectId,
          JSON.stringify(
            [...links.values()].map((l) => ({
              article_id: l.articleId,
              global_event_id: l.eventId,
              confidence: l.confidence,
            })),
          ),
        ],
      );
    if (found.size)
      await c.query(
        `DELETE FROM gdelt_event_pending WHERE global_event_id = ANY($1::bigint[])`,
        [[...found.keys()]],
      );
    if (toPending.length)
      await c.query(
        `INSERT INTO gdelt_event_pending (global_event_id, event_stamp)
         SELECT * FROM unnest($1::bigint[], $2::text[])
         ON CONFLICT DO NOTHING`,
        [toPending, toPending.map((id) => eventStamps.get(id) ?? null)],
      );
    await c.query('COMMIT');
  } catch (e) {
    await c.query('ROLLBACK').catch(() => undefined);
    throw e;
  } finally {
    c.release();
  }
  st.links = links.size;
  st.eventsStored = found.size;
  st.pendingAdded = toPending.length;
  st.pendingResolved = resolved.length;
  return st;
}

/** camelCase row -> the snake_case keys jsonb_to_recordset reads. */
function toColumns(e: GdeltEventRow) {
  return {
    global_event_id: e.globalEventId,
    event_date: e.eventDate,
    actor1_name: e.actor1Name,
    actor1_country: e.actor1Country,
    actor1_type: e.actor1Type,
    actor2_name: e.actor2Name,
    actor2_country: e.actor2Country,
    actor2_type: e.actor2Type,
    event_code: e.eventCode,
    event_base_code: e.eventBaseCode,
    event_root_code: e.eventRootCode,
    quad_class: e.quadClass,
    goldstein: e.goldstein,
    num_mentions: e.numMentions,
    num_sources: e.numSources,
    num_articles: e.numArticles,
    avg_tone: e.avgTone,
    action_geo_name: e.actionGeoName,
    action_geo_country: e.actionGeoCountry,
    action_geo_lat: e.actionGeoLat,
    action_geo_lon: e.actionGeoLon,
  };
}
