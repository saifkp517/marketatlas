/**
 * What a project's pipeline has done so far, so an empty chart can name its real blocker
 * (backfill still running, no classifier domain, stories not built yet) instead of a count.
 */
import { pool } from '../../db/client';

const FILES_PER_DAY = 96;

export interface Readiness {
  backfillDays: number;
  /** 0-1 share of the backfill window's GDELT files processed. */
  backfill: number;
  backfillDone: boolean;
  domain: 'ok' | 'running' | 'fallback' | 'failed' | 'none';
}

export async function readiness(projectId: string): Promise<Readiness> {
  const { rows } = await pool.query<{
    days: number;
    done: number;
    has_domain: boolean;
    state: string | null;
  }>(
    `SELECT p.backfill_days AS days,
            (SELECT count(*)::int FROM ingest_log l
              WHERE l.project_id = p.id AND l.file_time >= now() - make_interval(days => p.backfill_days)) AS done,
            EXISTS (SELECT 1 FROM project_domain d WHERE d.project_id = p.id) AS has_domain,
            p.setup -> 'domain' ->> 'state' AS state
       FROM project p WHERE p.id = $1`,
    [projectId],
  );
  const r = rows[0];
  if (!r) return { backfillDays: 0, backfill: 0, backfillDone: false, domain: 'none' };
  const total = r.days * FILES_PER_DAY;
  const backfill = Math.min(1, r.done / Math.max(1, total));
  const state = (r.state ?? null) as Readiness['domain'] | null;
  return {
    backfillDays: r.days,
    backfill,
    backfillDone: r.done >= total - 2,
    domain: r.has_domain ? (state === 'fallback' ? 'fallback' : 'ok') : state === 'failed' ? 'failed' : state ? 'running' : 'none',
  };
}

export const pctOf = (x: number) => `${Math.round(x * 100)}%`;

/** "the backfill is 42% done" style tail for a message, or '' when it finished. */
export const backfillNote = (r: Readiness) =>
  r.backfillDone ? '' : ` (the ${r.backfillDays}-day backfill is ${pctOf(r.backfill)} done)`;
