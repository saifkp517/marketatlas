/**
 * Shareable read-only views (table view_share). A share freezes one view of one project:
 *
 *   observatory  the Story Observatory for params.range as of params.at
 *   story        one story (targetId) as of params.asOf
 *   chat         one conversation (targetId) up to message params.uptoSeq, jobs created by params.at
 *   report       one finished research job (targetId) of conversation params.sessionId
 *   project      the whole project, live and read-only (Overview, Stories, Alerts): see share-read.ts
 *
 * Private shares open for members of the project's workspace (the app has no per-project
 * membership: a workspace member can open every project in it). Public shares open for anyone.
 * Every share but `project` is cut at its frozen moment, so the link never shows later data.
 */
import { randomBytes } from 'node:crypto';
import type { Pool } from 'pg';

type Q = Pick<Pool, 'query'>;

export const TARGETS = [
  'observatory',
  'story',
  'chat',
  'report',
  'project',
] as const;
export type Target = (typeof TARGETS)[number];
export const VISIBILITIES = ['private', 'public'] as const;
export type Visibility = (typeof VISIBILITIES)[number];

export interface Share {
  id: string;
  token: string;
  projectId: string;
  targetType: Target;
  targetId: string | null;
  params: Record<string, unknown>;
  visibility: Visibility;
  createdBy: string | null;
  createdAt: string;
  revokedAt: string | null;
}

const iso = (d: unknown) =>
  d instanceof Date ? d.toISOString() : typeof d === 'string' ? d : null;

const row = (r: Record<string, unknown>): Share => ({
  id: r.id as string,
  token: r.token as string,
  projectId: r.project_id as string,
  targetType: r.target_type as Target,
  targetId: (r.target_id as string | null) ?? null,
  params: (r.params as Record<string, unknown>) ?? {},
  visibility: r.visibility as Visibility,
  createdBy: (r.created_by as string | null) ?? null,
  createdAt: iso(r.created_at)!,
  revokedAt: iso(r.revoked_at),
});

/** 24 random bytes, URL-safe: 32 characters. */
export const newToken = () => randomBytes(24).toString('base64url');

export const isTarget = (x: unknown): x is Target =>
  TARGETS.includes(x as Target);
export const isVisibility = (x: unknown): x is Visibility =>
  VISIBILITIES.includes(x as Visibility);

export async function createShare(
  db: Q,
  s: Pick<
    Share,
    | 'projectId'
    | 'targetType'
    | 'targetId'
    | 'params'
    | 'visibility'
    | 'createdBy'
  >,
): Promise<Share> {
  const { rows } = await db.query<Record<string, unknown>>(
    `INSERT INTO view_share (token, project_id, target_type, target_id, params, visibility, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
    [
      newToken(),
      s.projectId,
      s.targetType,
      s.targetId,
      JSON.stringify(s.params),
      s.visibility,
      s.createdBy,
    ],
  );
  return row(rows[0]);
}

/** A project's live shares, newest first; optionally of one target. */
export async function listShares(
  db: Q,
  projectId: string,
  targetType?: Target,
  targetId?: string | null,
): Promise<Share[]> {
  const { rows } = await db.query<Record<string, unknown>>(
    `SELECT * FROM view_share
      WHERE project_id = $1 AND revoked_at IS NULL
        AND ($2::text IS NULL OR target_type = $2)
        AND ($3::text IS NULL OR target_id = $3)
      ORDER BY created_at DESC`,
    [projectId, targetType ?? null, targetId ?? null],
  );
  return rows.map(row);
}

export async function getShare(db: Q, id: string): Promise<Share | null> {
  const { rows } = await db.query<Record<string, unknown>>(
    `SELECT * FROM view_share WHERE id = $1`,
    [id],
  );
  return rows[0] ? row(rows[0]) : null;
}

export async function shareByToken(
  db: Q,
  token: string,
): Promise<Share | null> {
  if (!/^[A-Za-z0-9_-]{20,64}$/.test(token)) return null;
  const { rows } = await db.query<Record<string, unknown>>(
    `SELECT * FROM view_share WHERE token = $1`,
    [token],
  );
  return rows[0] ? row(rows[0]) : null;
}

export async function setVisibility(
  db: Q,
  id: string,
  v: Visibility,
): Promise<Share | null> {
  const { rows } = await db.query<Record<string, unknown>>(
    `UPDATE view_share SET visibility = $2 WHERE id = $1 AND revoked_at IS NULL RETURNING *`,
    [id, v],
  );
  return rows[0] ? row(rows[0]) : null;
}

export async function revoke(db: Q, id: string): Promise<Share | null> {
  const { rows } = await db.query<Record<string, unknown>>(
    `UPDATE view_share SET revoked_at = coalesce(revoked_at, now()) WHERE id = $1 RETURNING *`,
    [id],
  );
  return rows[0] ? row(rows[0]) : null;
}

/** Who may open a share: anyone for public, a member of the project's workspace for private. */
export function access(
  s: Pick<Share, 'visibility' | 'revokedAt'>,
  viewer: { signedIn: boolean; member: boolean },
): 'ok' | 'revoked' | 'sign-in' | 'forbidden' {
  if (s.revokedAt) return 'revoked';
  if (s.visibility === 'public') return 'ok';
  if (!viewer.signedIn) return 'sign-in';
  return viewer.member ? 'ok' : 'forbidden';
}

/**
 * Evidence a share may serve: within its frozen moment and, for a story share, that story only.
 * Returns the clamped span, or null when the request asks for anything outside the share.
 */
export function clampEvidence(
  s: Pick<Share, 'targetType' | 'targetId' | 'params'>,
  f: { story?: string; from: number; to: number },
  window?: { from: number },
): { from: number; to: number } | null {
  if (s.targetType === 'observatory') {
    const at = Date.parse(String(s.params.at));
    const from = Math.max(f.from, window?.from ?? -Infinity);
    const to = Math.min(f.to, at);
    return from < to ? { from, to } : null;
  }
  if (s.targetType === 'story') {
    if (!f.story || f.story !== s.targetId) return null;
    const to = Math.min(f.to, Date.parse(String(s.params.asOf)));
    return f.from < to ? { from: f.from, to } : null;
  }
  return null;
}
