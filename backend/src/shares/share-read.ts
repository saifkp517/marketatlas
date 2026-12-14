/**
 * Live read-only access to a whole project through a `project` share link.
 *
 * GET /api/shares/:token/project/<path> is checked here (token, visibility, revocation), then
 * rewritten to the project's normal read route /api/workspaces/:orgId/projects/:projectId/<path>.
 * Only the read routes the shared Overview, Stories and Alerts pages need are allowed. The
 * controllers' membership checks pass such a request as a viewer of that workspace (sharedReader),
 * so every editor check still refuses it.
 */
import { fromNodeHeaders } from 'better-auth/node';
import { and, eq } from 'drizzle-orm';
import type { NextFunction, Request, Response } from 'express';
import { auth } from '../auth/auth';
import { db, pool, schema } from '../db/client';
import { access, shareByToken } from './shares';

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const ALLOWED = new RegExp(
  '^(' +
    [
      '', // the project itself
      '/analytics/(summary|anomalies|topics|events|entities|geography|sources|narrative|history|structure|headlines)',
      '/overview(/summary|/backfill)?',
      '/alerts',
      '/places',
      '/stories/ranked',
      `/stories/${UUID}/history`,
      '/observatory(/evidence)?',
      `/observatory/stories/${UUID}`,
    ].join('|') +
    ')/?$',
  'i',
);

const ROUTE =
  /^\/api\/shares\/([A-Za-z0-9_-]{20,64})\/project(\/[^?]*)?(\?.*)?$/;

type Shared = { orgId: string; projectId: string };
const KEY = Symbol('shareRead');

/** The workspace member a share-link request acts as, or null for a normal request. */
export function sharedReader(req: Request, orgId: string) {
  const s = (req as unknown as Record<symbol, Shared | undefined>)[KEY];
  return s && s.orgId === orgId
    ? ({ role: 'viewer' } as typeof schema.member.$inferSelect)
    : null;
}

const fail = (res: Response, status: number, message: string) =>
  res.status(status).json({ statusCode: status, message });

export async function shareReadMiddleware(
  req: Request,
  res: Response,
  next: NextFunction,
) {
  const m = ROUTE.exec(req.originalUrl);
  if (!m) return next();
  if (req.method !== 'GET')
    return fail(res, 405, 'Shared projects are read-only.');
  const [, token, rest = '', query = ''] = m;
  try {
    const s = await shareByToken(pool, token);
    if (!s || s.targetType !== 'project')
      return fail(res, 404, 'This link does not exist.');
    const [p] = await db
      .select({ orgId: schema.project.organizationId })
      .from(schema.project)
      .where(eq(schema.project.id, s.projectId));
    // Supply chains (no org) are open to every signed-in user and have no share links.
    if (!p?.orgId) return fail(res, 404, 'This link does not exist.');
    let signedIn = false;
    let member = false;
    if (s.visibility === 'private' && !s.revokedAt) {
      const session = await auth.api.getSession({
        headers: fromNodeHeaders(req.headers),
      });
      signedIn = !!session;
      if (session) {
        const [row] = await db
          .select({ id: schema.member.id })
          .from(schema.member)
          .where(
            and(
              eq(schema.member.organizationId, p.orgId),
              eq(schema.member.userId, session.user.id),
            ),
          );
        member = !!row;
      }
    }
    const verdict = access(s, { signedIn, member });
    if (verdict === 'revoked') return fail(res, 410, 'This link was revoked.');
    if (verdict === 'sign-in')
      return fail(
        res,
        401,
        'This link is private: sign in with an account in its workspace.',
      );
    if (verdict === 'forbidden')
      return fail(
        res,
        403,
        'This link is private to members of its workspace.',
      );
    if (!ALLOWED.test(rest)) return fail(res, 404, 'Not part of this link.');
    (req as unknown as Record<symbol, Shared>)[KEY] = {
      orgId: p.orgId as string,
      projectId: s.projectId,
    };
    req.url = `/api/workspaces/${p.orgId}/projects/${s.projectId}${rest}${query}`;
    next();
  } catch (e) {
    next(e);
  }
}
