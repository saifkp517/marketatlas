/**
 * A project's domain definition: what "incident" and "commentary" mean for it. Versions are
 * appended, never edited (project_domain; current = highest version).
 *
 * A new version does NOT relabel anything. Headlines are labeled once (labeler.ts) and each
 * label records the domain_version it was made under, and each storyline_day row records the
 * version behind its counts. Relabeling on every edit would
 *   - rewrite what past daily rows were counted from: the baseline of the weeks before would be
 *     counted under the new definition and the last 7 days under the old one (or the reverse),
 *     which makes the trend meaningless until all of it is relabeled;
 *   - spend a model call per headline for what may be a wording tweak.
 * So new headlines are labeled under the new version, old labels keep theirs, and GET reports
 * how many current labels are from an older version (staleLabels). Relabeling is a deliberate
 * step: labelArticles(..., { relabel: true }) appends new labels (the old rows stay).
 */
import type { Pool } from 'pg';
import { runClaude } from '../../llm/claude-cli';
import { LABEL_CONFIG } from './config';
import type { DomainDef } from './types';

export interface DomainInput {
  domain: string;
  incidentDef: string;
  commentaryDef: string;
}

export class DomainError extends Error {}

const LIMITS = { domain: 60, def: 2000 };

export function validateDomain(b: Partial<DomainInput> | null): DomainInput {
  const clean = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
  const domain = clean(b?.domain);
  const incidentDef = clean(b?.incidentDef);
  const commentaryDef = clean(b?.commentaryDef);
  if (!domain || !incidentDef || !commentaryDef)
    throw new DomainError(
      'domain, incidentDef and commentaryDef are required.',
    );
  if (domain.length > LIMITS.domain)
    throw new DomainError(`domain is at most ${LIMITS.domain} characters.`);
  if (incidentDef.length > LIMITS.def || commentaryDef.length > LIMITS.def)
    throw new DomainError(
      `The definitions are at most ${LIMITS.def} characters each.`,
    );
  return { domain, incidentDef, commentaryDef };
}

export interface SavedDomain extends DomainDef {
  createdAt: Date;
  /** Current headline labels made under an older domain version (or none). */
  staleLabels: number;
}

/** The current version and how many current labels are from an older one; null without one. */
export async function getDomain(
  pool: Pick<Pool, 'query'>,
  projectId: string,
): Promise<SavedDomain | null> {
  const { rows } = await pool.query(
    `SELECT d.version, d.domain, d.incident_def, d.commentary_def, d.created_at,
            (SELECT count(*)::int FROM article_label_current l
              WHERE l.project_id = d.project_id AND l.source <> 'human'
                AND coalesce(l.domain_version, 0) < d.version) AS stale
       FROM project_domain d WHERE d.project_id = $1 ORDER BY d.version DESC LIMIT 1`,
    [projectId],
  );
  if (!rows.length) return null;
  const r = rows[0];
  return {
    version: r.version,
    domain: r.domain,
    incidentDef: r.incident_def,
    commentaryDef: r.commentary_def,
    createdAt: r.created_at,
    staleLabels: r.stale,
  };
}

/**
 * Append the next version (1 for a project's first). Two saves at once race on the unique
 * (project, version) index: the loser gets a unique violation (23505) and should retry.
 */
export async function saveDomain(
  pool: Pick<Pool, 'query'>,
  projectId: string,
  input: DomainInput,
  userId: string | null,
): Promise<SavedDomain> {
  await pool.query(
    `INSERT INTO project_domain (project_id, version, domain, incident_def, commentary_def, created_by)
     SELECT $1, coalesce(max(version), 0) + 1, $2, $3, $4, $5 FROM project_domain WHERE project_id = $1`,
    [projectId, input.domain, input.incidentDef, input.commentaryDef, userId],
  );
  return (await getDomain(pool, projectId))!;
}

const DRAFT_SYSTEM = [
  'You write the domain definition a news classifier uses for one monitoring project: what',
  'counts as an INCIDENT (something that actually happened: an action, event or official',
  'decision) and what counts as COMMENTARY (reactions, price or market moves, opinion,',
  "analysis, features, previews, speculation) for this project's field.",
  'Be concrete to the field: name the kinds of events, 1-3 sentences each.',
  'Answer with JSON only: {"domain": "<one or two words, e.g. geopolitics, tech>",',
  '"incidentDef": "An incident is ...", "commentaryDef": "Commentary is ..."}',
].join('\n');

/** What the project tracks, from its name, description and latest config, for the drafter. */
async function projectBrief(pool: Pick<Pool, 'query'>, projectId: string) {
  const { rows } = await pool.query<{
    name: string;
    description: string | null;
    zones: Record<string, unknown> | null;
    markets: {
      buckets?: Record<string, { keywords?: string[]; orgs?: string[] }>;
    } | null;
  }>(
    `SELECT p.name, p.description, c.zones, c.markets
       FROM project p
       LEFT JOIN LATERAL (SELECT zones, markets FROM project_config WHERE project_id = p.id
                           ORDER BY version DESC LIMIT 1) c ON true
      WHERE p.id = $1`,
    [projectId],
  );
  const p = rows[0];
  if (!p) throw new DomainError('Project not found.');
  const zones = (p.zones?.zones ?? {}) as Record<string, unknown>;
  const buckets = p.markets?.buckets ?? {};
  return [
    `Project: ${p.name}`,
    p.description ? `Description: ${p.description}` : '',
    Object.keys(zones).length
      ? `Regions watched: ${Object.keys(zones).slice(0, 15).join(', ')}`
      : '',
    ...Object.entries(buckets)
      .slice(0, 8)
      .map(
        ([k, b]) =>
          `Topic "${k}": ${[...(b.keywords ?? []), ...(b.orgs ?? [])].slice(0, 25).join(', ')}`,
      ),
  ]
    .filter(Boolean)
    .join('\n');
}

/** Haiku's suggestion for a project's domain definition. Not saved. */
export async function draftDomain(
  pool: Pick<Pool, 'query'>,
  projectId: string,
): Promise<DomainInput> {
  const r = await runClaude({
    model: LABEL_CONFIG.summaryModel,
    system: DRAFT_SYSTEM,
    prompt: await projectBrief(pool, projectId),
  });
  const a = r.text.indexOf('{');
  const b = r.text.lastIndexOf('}');
  if (a < 0 || b < a) throw new DomainError('The draft had no JSON in it.');
  return validateDomain(
    JSON.parse(r.text.slice(a, b + 1)) as Partial<DomainInput>,
  );
}

/**
 * At launch: a project without a domain definition gets Haiku's draft saved as version 1 (no
 * author), so labeling starts without anyone writing one. Editing it later appends a version.
 * Does nothing if a definition exists (or appears meanwhile).
 */
export async function draftDomainIfMissing(
  pool: Pick<Pool, 'query'>,
  projectId: string,
): Promise<SavedDomain | null> {
  if (await getDomain(pool, projectId)) return null;
  const d = await draftDomain(pool, projectId);
  if (await getDomain(pool, projectId)) return null;
  return saveDomain(pool, projectId, d, null);
}
