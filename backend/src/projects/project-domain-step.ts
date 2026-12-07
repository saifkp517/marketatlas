/**
 * Every launched project gets a classifier domain (labeling waits for one), and the attempt is
 * visible: project.setup.domain = running | ok | fallback | failed, with the last error.
 *
 *   1. Haiku drafts one (draftDomain), up to 3 tries
 *   2. still nothing: a plain fallback built from the bucket names, saved so labels start anyway
 *      (state 'fallback'; editing the domain later replaces it)
 * Also run at startup for launched projects that have no domain (older silent failures).
 */
import { Logger } from '@nestjs/common';
import type { Pool } from 'pg';
import {
  draftDomain,
  getDomain,
  saveDomain,
  type DomainInput,
} from '../pipeline/labels/domain';

type Q = Pick<Pool, 'query'>;
const log = new Logger('ProjectDomain');
export const DOMAIN_TRIES = 3;

export type StepState = 'running' | 'ok' | 'fallback' | 'failed';
export interface SetupStatus {
  domain?: { state: StepState; error?: string; attempts?: number; at: string };
}

export async function setStep(
  db: Q,
  projectId: string,
  step: keyof SetupStatus,
  v: Omit<NonNullable<SetupStatus['domain']>, 'at'>,
) {
  await db.query(
    `UPDATE project SET setup = jsonb_set(coalesce(setup, '{}'::jsonb), $2, $3::jsonb) WHERE id = $1`,
    [
      projectId,
      `{${step}}`,
      JSON.stringify({ ...v, at: new Date().toISOString() }),
    ],
  );
}

async function fallbackDomain(db: Q, projectId: string): Promise<DomainInput> {
  const { rows } = await db.query<{ name: string; buckets: string[] }>(
    `SELECT p.name, coalesce(array_agg(b.name) FILTER (WHERE b.id IS NOT NULL), '{}') AS buckets
       FROM project p LEFT JOIN project_bucket b ON b.project_id = p.id
      WHERE p.id = $1 GROUP BY p.id`,
    [projectId],
  );
  const name = rows[0]?.name ?? 'news';
  const about = rows[0]?.buckets.length ? rows[0].buckets.join('; ') : name;
  return {
    domain: name.slice(0, 60),
    incidentDef: `A headline reporting a specific new event about ${about}: something that happened or was done or decided (an attack, seizure, deal, ruling, announcement, price move, outage), with an actor or place.`,
    commentaryDef: `A headline about ${about} with no new event: analysis, opinion, explainers, outlooks, previews, market commentary or recaps of earlier events.`,
  };
}

/** Make sure the project has a domain. Never throws; the outcome is in project.setup.domain. */
export async function ensureDomain(
  db: Q,
  projectId: string,
  draft: (id: string) => Promise<DomainInput> = (id) => draftDomain(db, id),
): Promise<StepState> {
  try {
    if (await getDomain(db, projectId)) {
      await setStep(db, projectId, 'domain', { state: 'ok' });
      return 'ok';
    }
    await setStep(db, projectId, 'domain', { state: 'running', attempts: 0 });
    let error = '';
    for (let i = 1; i <= DOMAIN_TRIES; i++) {
      try {
        const d = await draft(projectId);
        if (!(await getDomain(db, projectId)))
          await saveDomain(db, projectId, d, null);
        await setStep(db, projectId, 'domain', { state: 'ok', attempts: i });
        log.log(`project ${projectId}: domain "${d.domain}" (try ${i})`);
        return 'ok';
      } catch (e) {
        error = (e as Error).message;
        log.warn(`project ${projectId}: domain try ${i} failed: ${error}`);
        await setStep(db, projectId, 'domain', {
          state: 'running',
          attempts: i,
          error,
        });
      }
    }
    await saveDomain(db, projectId, await fallbackDomain(db, projectId), null);
    await setStep(db, projectId, 'domain', {
      state: 'fallback',
      attempts: DOMAIN_TRIES,
      error,
    });
    return 'fallback';
  } catch (e) {
    const error = (e as Error).message;
    log.error(`project ${projectId}: domain step failed: ${error}`);
    await setStep(db, projectId, 'domain', { state: 'failed', error }).catch(
      () => undefined,
    );
    return 'failed';
  }
}

/** Startup: launched projects without a domain (e.g. a draft that failed silently before). */
export async function ensureMissingDomains(db: Q): Promise<void> {
  const { rows } = await db.query<{ id: string }>(
    `SELECT p.id FROM project p
      WHERE p.launched_at IS NOT NULL AND p.archived_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM project_domain d WHERE d.project_id = p.id)`,
  );
  for (const r of rows) await ensureDomain(db, r.id);
}
