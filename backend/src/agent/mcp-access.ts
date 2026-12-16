/**
 * Access to the workspace MCP gateway (agent/workspace-mcp.ts): personal access tokens, one user
 * and one workspace each. The token (mat_...) is shown once; only its SHA-256 is stored (a token
 * is 256 random bits, so no salt or slow hash is needed). A request is accepted while the token is
 * not revoked and its owner is still in the workspace. Rows with a project_id are from the
 * per-project endpoint that was removed; they open nothing.
 */
import { createHash, randomBytes } from 'node:crypto';
import type { Pool } from 'pg';

type Q = Pick<Pool, 'query'>;

export const MCP_ACCESS_CONFIG = {
  /** Requests per token per minute. */
  ratePerMinute: 120,
  /** Live tokens one user may hold in one workspace. */
  maxTokens: 10,
  maxNameLength: 60,
  /** last_used_at is written at most this often per token. */
  touchEveryMs: 60 * 1000,
};

const PREFIX = 'mat_';

export const hashToken = (token: string) =>
  createHash('sha256').update(token).digest('hex');
export const newToken = () => PREFIX + randomBytes(32).toString('base64url');
/** Cheap shape check before the database is asked. */
const looksLikeToken = (t: string) =>
  t.startsWith(PREFIX) && t.length >= 20 && t.length <= 100;

export interface TokenRow {
  id: string;
  name: string;
  prefix: string;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

const row = (r: any): TokenRow => ({
  id: r.id,
  name: r.name,
  prefix: r.token_prefix,
  createdAt: new Date(r.created_at).toISOString(),
  lastUsedAt: r.last_used_at ? new Date(r.last_used_at).toISOString() : null,
  revokedAt: r.revoked_at ? new Date(r.revoked_at).toISOString() : null,
});

export class TokenLimit extends Error {}

/** Creates a token; the plaintext is only in this return value. */
export async function createToken(
  db: Q,
  a: { orgId: string; userId: string; name: string },
): Promise<TokenRow & { token: string }> {
  const live = await db.query(
    `SELECT count(*)::int AS n FROM mcp_token WHERE organization_id = $1 AND user_id = $2 AND revoked_at IS NULL`,
    [a.orgId, a.userId],
  );
  if (live.rows[0].n >= MCP_ACCESS_CONFIG.maxTokens)
    throw new TokenLimit(
      `You can have ${MCP_ACCESS_CONFIG.maxTokens} active tokens per workspace. Revoke one first.`,
    );
  const token = newToken();
  const { rows } = await db.query(
    `INSERT INTO mcp_token (organization_id, user_id, name, token_hash, token_prefix) VALUES ($1, $2, $3, $4, $5) RETURNING *`,
    [a.orgId, a.userId, a.name, hashToken(token), token.slice(0, 8)],
  );
  return { ...row(rows[0]), token };
}

/** The user's own tokens in the workspace, newest first (revoked ones included, marked). */
export async function listTokens(
  db: Q,
  orgId: string,
  userId: string,
): Promise<TokenRow[]> {
  const { rows } = await db.query(
    `SELECT * FROM mcp_token WHERE organization_id = $1 AND user_id = $2 ORDER BY created_at DESC LIMIT 100`,
    [orgId, userId],
  );
  return rows.map(row);
}

/** Revokes the user's token. False when it is not theirs, not in this workspace or already revoked. */
export async function revokeToken(
  db: Q,
  orgId: string,
  userId: string,
  id: string,
): Promise<boolean> {
  const { rowCount } = await db.query(
    `UPDATE mcp_token SET revoked_at = now() WHERE id = $1 AND organization_id = $2 AND user_id = $3 AND revoked_at IS NULL`,
    [id, orgId, userId],
  );
  return (rowCount ?? 0) > 0;
}

export interface Authed {
  tokenId: string;
  userId: string;
}

/** The token behind an Authorization header, or null (unknown, revoked, other workspace, owner left). */
export async function authenticate(
  db: Q,
  a: { orgId: string; authorization: string | undefined },
): Promise<Authed | null> {
  const m = /^Bearer\s+(\S+)$/i.exec(a.authorization ?? '');
  if (!m || !looksLikeToken(m[1])) return null;
  const { rows } = await db.query(
    `SELECT t.id, t.user_id, t.last_used_at
       FROM mcp_token t
       JOIN member mb ON mb.organization_id = t.organization_id AND mb.user_id = t.user_id
      WHERE t.token_hash = $1 AND t.organization_id = $2 AND t.revoked_at IS NULL`,
    [hashToken(m[1]), a.orgId],
  );
  return touch(db, rows[0]);
}

function touch(db: Q, r: any): Authed | null {
  if (!r) return null;
  const last = r.last_used_at ? new Date(r.last_used_at).getTime() : 0;
  if (Date.now() - last >= MCP_ACCESS_CONFIG.touchEveryMs)
    void db
      .query(`UPDATE mcp_token SET last_used_at = now() WHERE id = $1`, [r.id])
      .catch(() => undefined);
  return { tokenId: r.id, userId: r.user_id };
}

export interface McpReply {
  status: number;
  body?: unknown;
  headers?: Record<string, string>;
}

export const jsonError = (
  status: number,
  code: number,
  message: string,
  headers?: Record<string, string>,
): McpReply => ({
  status,
  body: { jsonrpc: '2.0', id: null, error: { code, message } },
  headers,
});

/** MCP_ACCESS_CONFIG.ratePerMinute requests per token per fixed minute. */
export class RateLimit {
  private hits = new Map<string, { from: number; n: number }>();
  constructor(private readonly now: () => number = Date.now) {}

  allow(tokenId: string): boolean {
    const now = this.now();
    const h = this.hits.get(tokenId);
    if (!h || now - h.from >= 60_000) {
      this.hits.set(tokenId, { from: now, n: 1 });
      if (this.hits.size > 1000)
        for (const [k, v] of this.hits)
          if (now - v.from >= 60_000) this.hits.delete(k);
      return true;
    }
    return ++h.n <= MCP_ACCESS_CONFIG.ratePerMinute;
  }
}
