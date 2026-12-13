/**
 * How far a project's backfill has got, per day, read from ingest_log (nothing is estimated
 * from a timer). Only slots with a corpus file count (projects read the corpus). The window is the one the fetch worker works through (fetch.service.ts
 * nextFiles): the last `backfill_days` days of 15-minute files, ending now (incoming news is
 * always collected; pause/play is the only switch). A file is done once ingest_log has it as ok
 * or missing, or as an error that used up its attempts.
 */
import type { Pool } from 'pg';
import { dateToStamp, recentStamps } from '../fetch/gdelt';

type Q = Pick<Pool, 'query'>;

const STEP_MS = 900_000;
const MAX_ATTEMPTS = 3;
/** The newest file is "missing" for a moment, so a window this close to done counts as done. */
const SLACK_FILES = 2;
/** Pace = the last PACE_FILES finished files over the time they took. Measuring between
 *  finished files (not over a fixed clock window) means a restart or downtime doesn't
 *  count as slowness once a few new files are in. */
const PACE_FILES = 16;
const MIN_PACE_FILES = 3;
/** No file finished for this long: the worker is stalled or down, so give no ETA. */
const STALE_MS = 5 * 60_000;

export type CellState = 'done' | 'active' | 'pending';

export interface BackfillDay {
  /** UTC day, YYYY-MM-DD. */
  day: string;
  state: CellState;
  /** Files of the window on this day, and how many are done. */
  files: number;
  done: number;
  /** The window covers only part of this day (its first or last day). */
  partial: boolean;
}

export interface BackfillProgress {
  /** draft: not launched. running: files still to fetch. paused: the user paused fetching. done: window filled. */
  state: 'draft' | 'running' | 'paused' | 'done';
  filesDone: number;
  filesTotal: number;
  /** Oldest day first. Empty for a draft. */
  days: BackfillDay[];
  daysDone: number;
  /** Seconds left at the pace of the last few minutes; null when too few files finished lately to say. */
  etaSeconds: number | null;
  /** When the project's newest ingest_log row was written; null if it has none. */
  lastSyncedAt: string | null;
}

/** The window's file stamps, newest first. */
export function windowStamps(
  launchedAt: Date,
  backfillDays: number,
  now: Date,
  incoming: boolean,
): string[] {
  const floor = (d: Date) =>
    new Date(Math.floor(d.getTime() / STEP_MS) * STEP_MS);
  const end = incoming && now > launchedAt ? floor(now) : floor(launchedAt);
  return recentStamps(dateToStamp(end), backfillDays * 24);
}

/**
 * The per-day cells. The worker takes the newest missing file first, so the newest day that is
 * not complete is the one in progress and every older unfinished day is pending.
 */
export function backfillDays(
  stamps: string[],
  done: Set<string>,
): BackfillDay[] {
  const by = new Map<string, { files: number; done: number }>();
  for (const s of stamps) {
    const day = `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
    const d = by.get(day) ?? { files: 0, done: 0 };
    d.files++;
    if (done.has(s)) d.done++;
    by.set(day, d);
  }
  const days = [...by]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([day, d]) => ({ day, ...d, partial: d.files < 96 }));
  const active = [...days].reverse().find((d) => d.done < d.files)?.day;
  return days.map((d) => ({
    ...d,
    state: d.done >= d.files ? 'done' : d.day === active ? 'active' : 'pending',
  }));
}

export async function backfillProgress(
  pool: Q,
  projectId: string,
  opts: { now?: Date; incoming?: boolean } = {},
): Promise<BackfillProgress> {
  const now = opts.now ?? new Date();
  const { rows } = await pool.query<{
    launched_at: Date | null;
    backfill_days: number;
    fetch_paused: boolean;
  }>(
    `SELECT launched_at, backfill_days, fetch_paused FROM project WHERE id = $1`,
    [projectId],
  );
  const p = rows[0];
  const sync = await pool.query<{ at: Date | null }>(
    `SELECT max(updated_at) AS at FROM ingest_log WHERE project_id = $1`,
    [projectId],
  );
  const lastSyncedAt = sync.rows[0]?.at?.toISOString() ?? null;
  if (!p?.launched_at)
    return {
      state: 'draft',
      filesDone: 0,
      filesTotal: 0,
      days: [],
      daysDone: 0,
      etaSeconds: null,
      lastSyncedAt,
    };

  // Only slots the corpus has a file for: GDELT skips some, and projects read the corpus.
  const slots = windowStamps(
    p.launched_at,
    p.backfill_days,
    now,
    opts.incoming ?? false,
  );
  const inCorpus = await pool.query<{ file_stamp: string }>(
    `SELECT file_stamp FROM corpus_ingest_log WHERE file_stamp = ANY($1::text[])`,
    [slots],
  );
  const have = new Set(inCorpus.rows.map((r) => r.file_stamp));
  const stamps = slots.filter((s) => have.has(s));
  const logged = await pool.query<{ file_stamp: string; updated_at: Date }>(
    `SELECT file_stamp, updated_at FROM ingest_log
      WHERE project_id = $1 AND file_stamp = ANY($2::text[])
        AND (status IN ('ok', 'missing') OR attempts >= $3)`,
    [projectId, stamps, MAX_ATTEMPTS],
  );
  const done = new Set(logged.rows.map((r) => r.file_stamp));
  // "partial" = the window covers only part of the day (by slots, not by GDELT's gaps).
  const slotsPerDay = new Map<string, number>();
  for (const s of slots) {
    const day = `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
    slotsPerDay.set(day, (slotsPerDay.get(day) ?? 0) + 1);
  }
  const days = backfillDays(stamps, done).map((d) => ({
    ...d,
    partial: (slotsPerDay.get(d.day) ?? 0) < 96,
  }));
  const filesDone = done.size;
  const remaining = stamps.length - filesDone;

  const times = logged.rows
    .map((r) => r.updated_at.getTime())
    .sort((a, b) => b - a)
    .slice(0, PACE_FILES);
  const span = times.length ? times[0] - times[times.length - 1] : 0;
  const fresh = times.length > 0 && now.getTime() - times[0] < STALE_MS;
  const etaSeconds =
    remaining > SLACK_FILES &&
    fresh &&
    times.length >= MIN_PACE_FILES &&
    span > 0
      ? Math.round((remaining * span) / (times.length - 1) / 1000)
      : null;

  return {
    state: p.fetch_paused
      ? 'paused'
      : remaining > SLACK_FILES
        ? 'running'
        : 'done',
    filesDone,
    filesTotal: stamps.length,
    days,
    daysDone: days.filter((d) => d.state === 'done').length,
    etaSeconds,
    lastSyncedAt,
  };
}
