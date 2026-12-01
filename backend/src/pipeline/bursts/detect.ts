/**
 * Burst detectors. They only read articles / stories and write `detections` rows
 * (plus the small running state: project CUSUM score, story EWMA and CUSUM score).
 *
 * One pass per project, run right after the project's articles are attached to stories:
 *   - baseline: fit if missing, or when the backfill grew a lot since the last fit
 *   - every ok 15-min slice newer than the last one seen is processed oldest to newest
 *   - the first pass over a project (its backfill, replayed) and any slice older than
 *     maxAlertAgeMinutes only WARM the state (EWMA, CUSUM scores); they write no detections,
 *     so nothing downstream can alert on them
 *   - a live slice runs, for the project and for each active story:
 *       Poisson  (kind=spike):    last 60 min against the sum of the slice baselines
 *       CUSUM    (kind=building): this slice only, so windows never overlap
 *
 * A slice is a GDELT 15-min file: counts are articles by article.file_stamp.
 * Slices that were not ok (missing / failed files) are gaps: left out of counts and expectations.
 */
import type { Pool, PoolClient } from 'pg';
import { lockProject } from '../stories/attach';
import { dateToStamp } from '../fetch/gdelt';
import { BURST_CONFIG, BurstConfig } from './config';
import {
  Baseline,
  cusumStep,
  ewmaStep,
  expectedAt,
  fitBaseline,
  spikeCheck,
  storyExpectedAt,
  windowSlices,
} from './math';

export type DetectionKind = 'spike' | 'building';

export interface Detection {
  id: string;
  projectId: string;
  storyId: string | null;
  kind: DetectionKind;
  sliceTs: Date;
  observed: number;
  expected: number;
  luckChance: number | null;
  cusumScore: number | null;
}

export interface BaselineRow extends Baseline {
  daysOfData: number;
  slicesUsed: number;
  cusumScore: number;
  lastSliceTs: Date | null;
}

const SLICE_MS = 15 * 60_000;

export async function loadBaseline(
  q: Pick<Pool, 'query'>,
  projectId: string,
): Promise<BaselineRow | null> {
  const { rows } = await q.query<{
    mode: Baseline['mode'];
    level: number;
    hour_factors: number[];
    weekday_factors: number[] | null;
    days_of_data: number;
    slices_used: number;
    cusum_score: number;
    last_slice_ts: Date | null;
  }>(
    `SELECT mode, level, hour_factors, weekday_factors, days_of_data, slices_used, cusum_score, last_slice_ts
       FROM project_baselines WHERE project_id = $1`,
    [projectId],
  );
  const r = rows[0];
  if (!r) return null;
  return {
    mode: r.mode,
    level: r.level,
    hour: r.hour_factors,
    weekday: r.weekday_factors,
    daysOfData: r.days_of_data,
    slicesUsed: r.slices_used,
    cusumScore: r.cusum_score,
    lastSliceTs: r.last_slice_ts,
  };
}

/** Ok slices of the project in the fit window with their article counts (zeros included). */
async function fitSlices(
  q: Pick<Pool, 'query'>,
  projectId: string,
  now: Date,
  cfg: BurstConfig,
) {
  const { rows } = await q.query<{ t: Date; n: number }>(
    `SELECT l.file_time AS t, count(a.gkg_record_id)::int AS n
       FROM ingest_log l
       LEFT JOIN article a ON a.project_id = l.project_id AND a.file_stamp = l.file_stamp
      WHERE l.project_id = $1 AND l.status = 'ok'
        AND l.file_time >= $2::timestamptz - make_interval(days => $3::int)
        AND l.file_time <= $2::timestamptz
      GROUP BY l.file_time
      ORDER BY l.file_time`,
    [projectId, now, cfg.fitDays],
  );
  return rows.map((r) => ({ t: r.t, count: r.n }));
}

/** (Re)fit the project's seasonal baseline from its kept articles. Keeps CUSUM state. */
export async function fitProject(
  pool: Pick<Pool, 'query'>,
  projectId: string,
  now: Date = new Date(),
  cfg: BurstConfig = BURST_CONFIG,
) {
  const fit = fitBaseline(await fitSlices(pool, projectId, now, cfg), cfg);
  await pool.query(
    `INSERT INTO project_baselines
        (project_id, mode, level, hour_factors, weekday_factors, days_of_data, slices_used, fitted_at)
     VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, $6, $7, $8)
     ON CONFLICT (project_id) DO UPDATE SET
        mode = EXCLUDED.mode, level = EXCLUDED.level, hour_factors = EXCLUDED.hour_factors,
        weekday_factors = EXCLUDED.weekday_factors, days_of_data = EXCLUDED.days_of_data,
        slices_used = EXCLUDED.slices_used, fitted_at = EXCLUDED.fitted_at`,
    [
      projectId,
      fit.mode,
      fit.level,
      JSON.stringify(fit.hour),
      fit.weekday ? JSON.stringify(fit.weekday) : null,
      fit.daysOfData,
      fit.slicesUsed,
      now,
    ],
  );
  return fit;
}

interface StoryState {
  id: string;
  ewma: number;
  cusum: number;
  /** Per-slice article counts, keyed by stamp. */
  counts: Map<string, number>;
  /** Earliest slice (ms) with an article: the story does not exist before it. */
  start: number;
}

export interface DetectStats {
  mode: 'replay' | 'live' | 'idle';
  slices: number;
  warmed: number;
}

export interface DetectResult {
  stats: DetectStats;
  /** Rows written for live slices, oldest first. These are the ones that may alert. */
  detections: Detection[];
}

export async function detectProject(
  pool: Pool,
  projectId: string,
  now: Date = new Date(),
  cfg: BurstConfig = BURST_CONFIG,
): Promise<DetectResult> {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    await lockProject(c, projectId);
    const res = await run(c, projectId, now, cfg);
    await c.query('COMMIT');
    return res;
  } catch (e) {
    await c.query('ROLLBACK').catch(() => undefined);
    throw e;
  } finally {
    c.release();
  }
}

async function run(
  c: PoolClient,
  projectId: string,
  now: Date,
  cfg: BurstConfig,
): Promise<DetectResult> {
  const idle: DetectResult = {
    stats: { mode: 'idle', slices: 0, warmed: 0 },
    detections: [],
  };

  // 1. baseline: fit when missing or when much more data exists than the last fit used
  let base = await loadBaseline(c, projectId);
  const okCount = await c.query<{ n: number }>(
    `SELECT count(*)::int n FROM ingest_log
      WHERE project_id = $1 AND status = 'ok'
        AND file_time >= $2::timestamptz - make_interval(days => $3::int)`,
    [projectId, now, cfg.fitDays],
  );
  if (!base || okCount.rows[0].n >= base.slicesUsed + cfg.refitIfSlicesGrewBy) {
    if (!okCount.rows[0].n) return idle; // nothing ingested yet
    await fitProject(c, projectId, now, cfg);
    base = await loadBaseline(c, projectId);
  }
  if (!base) return idle;

  // 2. slices not yet seen, oldest first. The first pass is a replay of the backfill.
  const replay = base.lastSliceTs === null;
  const pending = await c.query<{ t: Date }>(
    `SELECT file_time AS t FROM ingest_log
      WHERE project_id = $1 AND status = 'ok'
        AND file_time > COALESCE($2::timestamptz, '-infinity'::timestamptz)
        AND file_time >= $3::timestamptz - make_interval(days => $4::int)
      ORDER BY file_time`,
    [projectId, base.lastSliceTs, now, cfg.fitDays],
  );
  if (!pending.rowCount) return idle;
  const slices = pending.rows.map((r) => r.t);

  // 3. counts: the pending slices plus the window before the first one
  const first = slices[0].getTime() - (cfg.spikeSlices - 1) * SLICE_MS;
  const last = slices[slices.length - 1].getTime();
  const okRows = await c.query<{ t: Date }>(
    `SELECT file_time AS t FROM ingest_log
      WHERE project_id = $1 AND status = 'ok' AND file_time BETWEEN $2 AND $3`,
    [projectId, new Date(first), new Date(last)],
  );
  const ok = new Set(okRows.rows.map((r) => r.t.getTime()));
  const stamps: string[] = [];
  for (let t = first; t <= last; t += SLICE_MS)
    if (ok.has(t)) stamps.push(dateToStamp(new Date(t)));

  const projCounts = new Map<string, number>();
  for (const r of (
    await c.query<{ s: string; n: number }>(
      `SELECT file_stamp AS s, count(*)::int n FROM article
        WHERE project_id = $1 AND file_stamp = ANY($2::text[]) GROUP BY file_stamp`,
      [projectId, stamps],
    )
  ).rows)
    projCounts.set(r.s, r.n);

  const storyRows = await c.query<{
    id: string;
    slice_ewma: number;
    cusum_score: number;
  }>(
    `SELECT id, slice_ewma, cusum_score FROM stories WHERE project_id = $1 AND status = 'active'`,
    [projectId],
  );
  const stories = new Map<string, StoryState>();
  for (const r of storyRows.rows)
    stories.set(r.id, {
      id: r.id,
      ewma: replay ? 0 : r.slice_ewma,
      cusum: replay ? 0 : r.cusum_score,
      counts: new Map(),
      // Replay: a story exists from its first article. Live: it has state already.
      start: replay ? Infinity : -Infinity,
    });
  for (const r of (
    await c.query<{ id: string; s: string; n: number }>(
      `SELECT story_id AS id, file_stamp AS s, count(*)::int n FROM article
        WHERE project_id = $1 AND story_id IS NOT NULL AND file_stamp = ANY($2::text[])
        GROUP BY story_id, file_stamp`,
      [projectId, stamps],
    )
  ).rows) {
    const st = stories.get(r.id);
    if (!st) continue;
    st.counts.set(r.s, r.n);
    st.start = Math.min(st.start, stampMs(r.s));
  }

  // 4. walk the slices
  const out: Detection[] = [];
  const pendingRows: Omit<Detection, 'id'>[] = [];
  let cusum = replay ? 0 : base.cusumScore;
  let warmed = 0;
  for (const sliceTs of slices) {
    const warm =
      replay ||
      now.getTime() - sliceTs.getTime() > cfg.maxAlertAgeMinutes * 60_000;
    if (warm) warmed++;
    const stamp = dateToStamp(sliceTs);
    const win = windowSlices(sliceTs, cfg.spikeSlices).filter((t) =>
      ok.has(t.getTime()),
    );
    const emit = (d: Omit<Detection, 'id' | 'projectId' | 'sliceTs'>) => {
      if (!warm) pendingRows.push({ ...d, projectId, sliceTs });
    };

    // project level
    const n = projCounts.get(stamp) ?? 0;
    const e = expectedAt(base, sliceTs, cfg);
    const cu = cusumStep(cusum, n, e, cfg);
    cusum = cu.score;
    if (cu.fired)
      emit({
        storyId: null,
        kind: 'building',
        observed: n,
        expected: e,
        luckChance: null,
        cusumScore: cu.reached,
      });
    if (!warm) {
      const obs = win.reduce(
        (s, t) => s + (projCounts.get(dateToStamp(t)) ?? 0),
        0,
      );
      const exp = win.reduce((s, t) => s + expectedAt(base, t, cfg), 0);
      const sp = spikeCheck(obs, exp, cfg);
      if (sp.fired)
        emit({
          storyId: null,
          kind: 'spike',
          observed: obs,
          expected: exp,
          luckChance: sp.luck,
          cusumScore: null,
        });
    }

    // story level (active stories only; a story does not exist before its first article)
    for (const st of stories.values()) {
      if (st.start > sliceTs.getTime()) continue;
      const sn = st.counts.get(stamp) ?? 0;
      const se = storyExpectedAt(st.ewma, base, sliceTs, cfg);
      const sc = cusumStep(st.cusum, sn, se, cfg);
      if (sc.fired)
        emit({
          storyId: st.id,
          kind: 'building',
          observed: sn,
          expected: se,
          luckChance: null,
          cusumScore: sc.reached,
        });
      if (!warm) {
        const obs = win.reduce(
          (s, t) => s + (st.counts.get(dateToStamp(t)) ?? 0),
          0,
        );
        const exp = win.reduce(
          (s, t) => s + storyExpectedAt(st.ewma, base, t, cfg),
          0,
        );
        const sp = spikeCheck(obs, exp, cfg);
        if (sp.fired)
          emit({
            storyId: st.id,
            kind: 'spike',
            observed: obs,
            expected: exp,
            luckChance: sp.luck,
            cusumScore: null,
          });
      }
      st.cusum = sc.score;
      st.ewma = ewmaStep(st.ewma, sn, cfg);
    }
  }

  // 5. write detections and the new state
  for (const d of pendingRows) {
    const { rows } = await c.query<{ id: string }>(
      `INSERT INTO detections (project_id, story_id, kind, slice_ts, observed, expected, luck_chance, cusum_score, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
      [
        d.projectId,
        d.storyId,
        d.kind,
        d.sliceTs,
        d.observed,
        d.expected,
        d.luckChance,
        d.cusumScore,
        now,
      ],
    );
    out.push({ id: rows[0].id, ...d });
  }
  const touched = [...stories.values()];
  if (touched.length)
    await c.query(
      `UPDATE stories s SET slice_ewma = v.e, cusum_score = v.c
         FROM unnest($1::uuid[], $2::float8[], $3::float8[]) AS v(id, e, c)
        WHERE s.id = v.id`,
      [
        touched.map((s) => s.id),
        touched.map((s) => s.ewma),
        touched.map((s) => s.cusum),
      ],
    );
  await c.query(
    `UPDATE project_baselines SET cusum_score = $2, last_slice_ts = $3 WHERE project_id = $1`,
    [projectId, cusum, slices[slices.length - 1]],
  );
  return {
    stats: { mode: replay ? 'replay' : 'live', slices: slices.length, warmed },
    detections: out,
  };
}

/** GDELT stamp (UTC) -> ms. */
function stampMs(s: string): number {
  return Date.UTC(
    +s.slice(0, 4),
    +s.slice(4, 6) - 1,
    +s.slice(6, 8),
    +s.slice(8, 10),
    +s.slice(10, 12),
    +s.slice(12, 14),
  );
}
