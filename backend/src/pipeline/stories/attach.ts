/**
 * Attach kept articles to persistent stories. Plain SQL on node-postgres.
 *
 * For one article (already embedded):
 *   candidates = the project's active stories seen within the window before the article,
 *                started at most maxAgeHours before it, whose anchor (founding headline's
 *                embedding, never updated) is within anchorFloor; the nearest `candidates` by centroid
 *   score      = cosine(article, centroid)
 *                + entity bonus: IDF-weighted over shared places/orgs/persons, counted over the
 *                  project's earlier articles, so common names ("Iran", "Hormuz") add nothing
 *                + eventBonus if they share a GDELT GlobalEventID
 *   score >= threshold -> join the best story, else start a new one
 *
 * Tuned offline on the 15-day Hormuz replay (experiments/clustering/cluster.py), which this
 * mirrors: the anchor stops slow drift, the age cap splits repeated incidents into stories.
 *
 * Joining a story:
 *   - a copy (cosine >= dupThreshold to an article already in it) bumps dup_count and
 *     leaves the centroid and article_count alone; otherwise article_count += 1 and the
 *     centroid is a time-decayed mean (see decayBlend: weights halve every centroidHalfLifeHours)
 *   - outlets / places / orgs / persons / event ids are merged and first_seen / last_seen widened either way.
 *
 * Story snapshots: attachPending walks the articles oldest to newest, and each time the next
 * article's SLICE time (its GDELT file stamp) crosses an hour boundary it first writes a
 * story_snapshot of the project's active stories, taken_at = that boundary. Because the stories
 * at that moment hold exactly the articles before the boundary, a backfill replay writes the
 * same history live would, whatever the wall-clock time. A boundary with no articles in it is
 * written too (same state) as long as a later article arrives; a snapshot is for stories
 * active at the boundary (not dormant, last_seen within dormantHours of it).
 *
 * Every attach runs in one transaction under a per-project advisory lock, so the
 * nightly merge and the ingest worker never interleave on the same project.
 */
import type { Pool, PoolClient } from 'pg';
import { stampToDate } from '../fetch/gdelt';
import { STORY_CONFIG, StoryConfig } from './config';
import { sameNumbers } from './dedup';
import type { Embedder } from './embedder';
import { decayBlend, fromSql, toSql } from './vectors';

export interface AttachInput {
  projectId: string;
  gkgRecordId: string;
  /** When the article was published (falls back to row creation time upstream). */
  ts: Date;
  source: string;
  places: string[];
  orgs: string[];
  persons?: string[];
  /** GDELT GlobalEventIDs the article mentions (article_event). */
  events?: number[];
  embedding: number[];
  /** Headline text: enables the numbers rule (dedup.ts sameNumbers). Optional for tests. */
  title?: string;
}

/** Entity keys as the IDF counts them: one namespace per GKG field. */
const entityKeys = (places: string[], orgs: string[], persons: string[]) =>
  new Set([
    ...places.filter(Boolean).map((x) => 'p:' + x),
    ...orgs.filter(Boolean).map((x) => 'o:' + x),
    ...persons.filter(Boolean).map((x) => 'n:' + x),
  ]);

/**
 * IDF of each key over the project's already-attached articles from the last idfDays before ts:
 * ln((n + 1) / (df + 1)).
 */
async function idfOf(
  c: PoolClient,
  projectId: string,
  ts: Date,
  keys: string[],
  cfg: StoryConfig,
): Promise<Map<string, number>> {
  const pick = (k: string) =>
    keys.filter((x) => x.startsWith(k)).map((x) => x.slice(2));
  const { rows } = await c.query<{ k: string; df: number; n: number }>(
    `WITH seen AS (
       SELECT places, orgs, COALESCE(persons, '{}') AS persons FROM article
        WHERE project_id = $1 AND story_id IS NOT NULL
          AND COALESCE(ts, created_at) >= $2::timestamptz - make_interval(days => $3::int))
     SELECT k, count(*)::int AS df, (SELECT count(*)::int FROM seen) AS n FROM (
       SELECT 'p:' || e AS k FROM seen, unnest(places) e WHERE e = ANY($4::text[])
       UNION ALL SELECT 'o:' || e FROM seen, unnest(orgs) e WHERE e = ANY($5::text[])
       UNION ALL SELECT 'n:' || e FROM seen, unnest(persons) e WHERE e = ANY($6::text[])
     ) t GROUP BY k`,
    [projectId, ts, cfg.idfDays, pick('p:'), pick('o:'), pick('n:')],
  );
  const n =
    rows[0]?.n ??
    (
      await c.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM article WHERE project_id = $1 AND story_id IS NOT NULL
            AND COALESCE(ts, created_at) >= $2::timestamptz - make_interval(days => $3::int)`,
        [projectId, ts, cfg.idfDays],
      )
    ).rows[0].n;
  const df = new Map(rows.map((r) => [r.k, r.df]));
  return new Map(
    keys.map((k) => [k, Math.log((n + 1) / ((df.get(k) ?? 0) + 1))]),
  );
}

export type AttachOutcome = 'created' | 'attached' | 'dup';

export const lockProject = (c: PoolClient, projectId: string) =>
  c.query('SELECT pg_advisory_xact_lock(hashtext($1))', [projectId]);

/** SQL for "union of two text[]" that keeps the array sorted and distinct. */
export const unionArr = (col: string, param: string) =>
  `ARRAY(SELECT DISTINCT x FROM unnest(${col} || ${param}::text[]) x WHERE x <> '' ORDER BY x)`;

export async function attachArticle(
  pool: Pool,
  a: AttachInput,
  cfg: StoryConfig = STORY_CONFIG,
): Promise<{ storyId: string; outcome: AttachOutcome }> {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    await lockProject(c, a.projectId);
    const vec = toSql(a.embedding);

    const persons = a.persons ?? [];
    const events = a.events ?? [];
    const cands = await c.query<{
      id: string;
      centroid: string;
      centroid_weight: number;
      centroid_updated_at: Date;
      places: string[];
      orgs: string[];
      persons: string[];
      shares_event: boolean;
      cos: number;
      first_seen: Date;
      founding: string | null;
    }>(
      `SELECT id, centroid::text AS centroid, centroid_weight, centroid_updated_at,
              places, orgs, persons, event_ids && $7::bigint[] AS shares_event,
              1 - (centroid <=> $2::vector) AS cos, first_seen,
              (SELECT f.title FROM article f WHERE f.story_id = stories.id
                ORDER BY f.ts, f.gkg_record_id LIMIT 1) AS founding
         FROM stories
        WHERE project_id = $1 AND status = 'active'
          AND last_seen > $3::timestamptz - make_interval(hours => $4::int)
          AND first_seen >= $3::timestamptz - make_interval(hours => $5::int)
          AND 1 - (COALESCE(anchor, centroid) <=> $2::vector) >= $6::float8
        ORDER BY centroid <=> $2::vector
        LIMIT $8`,
      [
        a.projectId,
        vec,
        a.ts,
        cfg.windowHours,
        cfg.maxAgeHours,
        cfg.anchorFloor,
        events,
        cfg.candidates,
      ],
    );

    // numbers rule: a headline stating other numbers than the story's founding headline does
    // not join a story that started more than numbersLateJoinHours before it (a repeat event)
    if (a.title)
      cands.rows = cands.rows.filter(
        (s) =>
          !s.founding ||
          a.ts.getTime() - s.first_seen.getTime() <=
            cfg.numbersLateJoinHours * 3_600_000 ||
          sameNumbers(s.founding, a.title as string),
      );

    // entity bonus: only rare shared entities count, so IDF is looked up only when something is shared
    const mine = entityKeys(a.places, a.orgs, persons);
    const shared = cands.rows.map((s) =>
      [...entityKeys(s.places, s.orgs, s.persons)].filter((k) => mine.has(k)),
    );
    const anyShared = [...new Set(shared.flat())];
    const idf = anyShared.length
      ? await idfOf(c, a.projectId, a.ts, anyShared, cfg)
      : new Map<string, number>();
    let hit: (typeof cands.rows)[number] | undefined;
    let hitScore = -Infinity;
    cands.rows.forEach((s, i) => {
      const w = shared[i]
        .map((k) => idf.get(k) ?? 0)
        .filter((x) => x >= cfg.idfMin)
        .reduce((x, y) => x + y, 0);
      const score =
        s.cos +
        cfg.entityBonus * Math.min(1, w / cfg.idfFull) +
        (s.shares_event ? cfg.eventBonus : 0);
      if (score > hitScore) {
        hit = s;
        hitScore = score;
      }
    });

    let storyId: string;
    let outcome: AttachOutcome;
    if (hit && hitScore >= cfg.attachThreshold) {
      storyId = hit.id;
      // a copy = as similar as dupThreshold to an article already in the story AND stating the
      // same numbers (else "three tankers" would be a copy of "two tankers")
      const copy = await c.query<{ title: string }>(
        `SELECT title FROM article
          WHERE project_id = $1 AND story_id = $2 AND embedding IS NOT NULL
            AND 1 - (embedding <=> $3::vector) >= $4::float8
          LIMIT 5`,
        [a.projectId, storyId, vec, cfg.dupThreshold],
      );
      const isCopy = copy.rows.some(
        (r) => !a.title || sameNumbers(r.title, a.title),
      );
      outcome = isCopy ? 'dup' : 'attached';
      // A copy adds no new information: the centroid and its weight stay as they are.
      const next =
        outcome === 'dup'
          ? null
          : decayBlend(
              {
                centroid: fromSql(hit.centroid),
                weight: hit.centroid_weight,
                updatedAt: hit.centroid_updated_at,
              },
              a.embedding,
              a.ts,
              cfg.centroidHalfLifeHours,
            );
      await c.query(
        `UPDATE stories SET
           centroid = COALESCE($2::vector, centroid),
           centroid_weight = COALESCE($9::float8, centroid_weight),
           centroid_updated_at = COALESCE($10::timestamptz, centroid_updated_at),
           article_count = article_count + $3::int,
           dup_count = dup_count + $4::int,
           outlets = ${unionArr('outlets', '$5')},
           places = ${unionArr('places', '$6')},
           orgs = ${unionArr('orgs', '$7')},
           persons = ${unionArr('persons', '$11')},
           event_ids = ARRAY(SELECT DISTINCT x FROM unnest(event_ids || $12::bigint[]) x ORDER BY x),
           first_seen = LEAST(first_seen, $8::timestamptz),
           last_seen = GREATEST(last_seen, $8::timestamptz)
         WHERE id = $1`,
        [
          storyId,
          next ? toSql(next.centroid) : null,
          outcome === 'dup' ? 0 : 1,
          outcome === 'dup' ? 1 : 0,
          [a.source],
          a.places,
          a.orgs,
          a.ts,
          next?.weight ?? null,
          next?.updatedAt ?? null,
          persons,
          events,
        ],
      );
    } else {
      outcome = 'created';
      const ins = await c.query<{ id: string }>(
        `INSERT INTO stories (project_id, centroid, anchor, centroid_weight, centroid_updated_at, outlets, places, orgs, persons, event_ids, first_seen, last_seen)
         VALUES ($1, $2::vector, $2::vector, 1, $6, $3::text[], $4::text[], $5::text[], $7::text[], $8::bigint[], $6, $6)
         RETURNING id`,
        [
          a.projectId,
          vec,
          [a.source].filter(Boolean),
          [...new Set(a.places.filter(Boolean))].sort(),
          [...new Set(a.orgs.filter(Boolean))].sort(),
          a.ts,
          [...new Set(persons.filter(Boolean))].sort(),
          [...new Set(events)].sort((x, y) => x - y),
        ],
      );
      storyId = ins.rows[0].id;
    }

    await c.query(
      `UPDATE article SET story_id = $3 WHERE project_id = $1 AND gkg_record_id = $2`,
      [a.projectId, a.gkgRecordId, storyId],
    );
    await c.query('COMMIT');
    return { storyId, outcome };
  } catch (e) {
    await c.query('ROLLBACK').catch(() => undefined);
    throw e;
  } finally {
    c.release();
  }
}

/** Put a near copy into its original's story: dup_count + 1, entities and seen-times widened. */
async function attachCopy(
  pool: Pool,
  projectId: string,
  r: PendingRow,
  storyId: string,
) {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    await lockProject(c, projectId);
    await c.query(
      `UPDATE stories SET
         dup_count = dup_count + 1,
         outlets = ${unionArr('outlets', '$2')},
         places = ${unionArr('places', '$3')},
         orgs = ${unionArr('orgs', '$4')},
         persons = ${unionArr('persons', '$5')},
         event_ids = ARRAY(SELECT DISTINCT x FROM unnest(event_ids || $6::bigint[]) x ORDER BY x),
         first_seen = LEAST(first_seen, $7::timestamptz),
         last_seen = GREATEST(last_seen, $7::timestamptz)
       WHERE id = $1`,
      [
        storyId,
        [r.source],
        r.places,
        r.orgs,
        r.persons ?? [],
        r.events.map(Number),
        r.at,
      ],
    );
    await c.query(
      `UPDATE article SET story_id = $3 WHERE project_id = $1 AND gkg_record_id = $2`,
      [projectId, r.gkg_record_id, storyId],
    );
    await c.query('COMMIT');
  } catch (e) {
    await c.query('ROLLBACK').catch(() => undefined);
    throw e;
  } finally {
    c.release();
  }
}

interface PendingRow {
  gkg_record_id: string;
  file_stamp: string;
  at: Date;
  source: string;
  title: string;
  places: string[];
  orgs: string[];
  persons: string[] | null;
  events: string[];
  embedding: string | null;
  /** Story of the original this headline is a near copy of (dedup.ts), if attached. */
  copy_story: string | null;
}

export interface AttachStats {
  embedded: number;
  created: number;
  attached: number;
  dup: number;
  /** story_snapshot rows written. */
  snapshots: number;
}

const HOUR_MS = 3_600_000;
/** Never write more than this many boundaries for one gap in the news (30 days of hours). */
const MAX_GAP_BOUNDARIES = 24 * 30;
const hourOf = (t: Date) => Math.floor(t.getTime() / HOUR_MS) * HOUR_MS;

/** Slice time of an article row: its GDELT file stamp, else its own timestamp. */
const sliceTime = (r: { file_stamp: string; at: Date }): Date =>
  /^\d{14}$/.test(r.file_stamp) ? stampToDate(r.file_stamp) : r.at;

/**
 * Write the snapshot of one project's active stories as of `takenAt` (an hour boundary).
 * Idempotent: a story already snapshotted at that boundary keeps its row.
 */
export async function snapshotStories(
  q: Pick<Pool, 'query'>,
  projectId: string,
  takenAt: Date,
  cfg: StoryConfig = STORY_CONFIG,
): Promise<number> {
  const r = await q.query(
    `INSERT INTO story_snapshot (story_id, project_id, taken_at, article_count, dup_count, outlet_count, status, rank_score)
     SELECT s.id, s.project_id, $2::timestamptz, s.article_count, s.dup_count, cardinality(s.outlets), s.status,
            ln(1 + cardinality(s.outlets)) + ln(1 + s.article_count)
              + exp(-GREATEST(extract(epoch FROM ($2::timestamptz - s.last_seen)), 0) / 3600.0 / $4::float8)
       FROM stories s
      WHERE s.project_id = $1 AND s.status = 'active'
        AND s.last_seen > $2::timestamptz - make_interval(hours => $3::int)
     ON CONFLICT (story_id, taken_at) DO NOTHING`,
    [projectId, takenAt, cfg.dormantHours, cfg.recencyDecayHours],
  );
  return r.rowCount ?? 0;
}

/** Slice time of the newest article already attached: where the snapshots left off. */
async function lastAttachedSlice(
  pool: Pool,
  projectId: string,
): Promise<Date | null> {
  const { rows } = await pool.query<{ stamp: string | null; at: Date | null }>(
    `SELECT max(file_stamp) FILTER (WHERE file_stamp ~ '^[0-9]{14}$') AS stamp,
            max(COALESCE(ts, created_at)) AS at
       FROM article WHERE project_id = $1 AND story_id IS NOT NULL`,
    [projectId],
  );
  const r = rows[0];
  if (r?.stamp) return stampToDate(r.stamp);
  return r?.at ?? null;
}

/**
 * Embed (once) and attach every unattached article of one project, oldest to newest,
 * so stories build in the order the news happened. Safe to re-run: attached rows are
 * skipped, so a second run changes nothing and story ids stay put.
 */
export async function attachPending(
  pool: Pool,
  embedder: Embedder,
  projectId: string,
  cfg: StoryConfig = STORY_CONFIG,
): Promise<AttachStats> {
  const stats: AttachStats = {
    embedded: 0,
    created: 0,
    attached: 0,
    dup: 0,
    snapshots: 0,
  };
  // the hour (slice time) the stories are currently "in"; null until the first article is seen
  const done = await lastAttachedSlice(pool, projectId);
  let hour: number | null = done ? hourOf(done) : null;
  for (;;) {
    const { rows } = await pool.query<PendingRow>(
      `SELECT gkg_record_id, file_stamp, COALESCE(ts, created_at) AS at, source, title, places, orgs,
              persons, embedding::text AS embedding,
              (SELECT o.story_id FROM article o
                WHERE o.project_id = article.project_id AND o.gkg_record_id = article.duplicate_of) AS copy_story,
              ARRAY(SELECT global_event_id::text FROM article_event e
                     WHERE e.project_id = article.project_id AND e.article_id = article.gkg_record_id) AS events
         FROM article
        WHERE project_id = $1 AND story_id IS NULL AND title <> ''
        ORDER BY COALESCE(ts, created_at), gkg_record_id
        LIMIT $2`,
      [projectId, cfg.embedBatch],
    );
    if (!rows.length) return stats;

    const vectors = rows.map((r) =>
      r.embedding ? fromSql(r.embedding) : null,
    );
    const todo = rows.flatMap((r, i) => (vectors[i] ? [] : [i]));
    if (todo.length) {
      const fresh = await embedder.embed(todo.map((i) => rows[i].title));
      await pool.query(
        `UPDATE article a SET embedding = v.e::vector
           FROM unnest($2::text[], $3::text[]) AS v(id, e)
          WHERE a.project_id = $1 AND a.gkg_record_id = v.id`,
        [projectId, todo.map((i) => rows[i].gkg_record_id), fresh.map(toSql)],
      );
      todo.forEach((i, k) => (vectors[i] = fresh[k]));
      stats.embedded += todo.length;
    }

    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      const h = hourOf(sliceTime(r));
      if (hour === null) hour = h;
      else if (h > hour) {
        // crossing into a later hour: the stories now are the stories at each boundary passed
        for (
          let b = Math.max(hour + HOUR_MS, h - MAX_GAP_BOUNDARIES * HOUR_MS);
          b <= h;
          b += HOUR_MS
        )
          stats.snapshots += await snapshotStories(
            pool,
            projectId,
            new Date(b),
            cfg,
          );
        hour = h;
      }
      // a near copy (dedup.ts) follows its original into its story as a dup
      if (r.copy_story) {
        await attachCopy(pool, projectId, r, r.copy_story);
        stats.dup++;
        continue;
      }
      const { outcome } = await attachArticle(
        pool,
        {
          projectId,
          gkgRecordId: r.gkg_record_id,
          ts: r.at,
          source: r.source,
          places: r.places,
          orgs: r.orgs,
          persons: r.persons ?? [],
          events: r.events.map(Number),
          embedding: vectors[i] as number[],
          title: r.title,
        },
        cfg,
      );
      stats[outcome]++;
    }
  }
}
