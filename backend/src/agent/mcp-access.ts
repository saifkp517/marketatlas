/**
 * The project's MCP endpoint for outside clients (Claude Desktop, Claude Code, Cursor...): the
 * 8 read-only data tools of capabilities.ts, over the same JSON-RPC as the loopback server, for
 * one project. Nothing that writes or starts research is reachable here.
 *
 * Access is by personal access token: one user, one project. The token (mat_...) is shown once;
 * only its SHA-256 is stored (a token is 256 random bits, so no salt or slow hash is needed). A
 * request is accepted while the token is not revoked and its owner is still in the workspace.
 *
 * The same tokens also come workspace-scoped (organization_id instead of project_id): those open
 * the workspace MCP gateway (agent/workspace-mcp.ts) and nothing here. A Scope says which kind.
 *
 * Every request gets its own TurnCtx (call budget, result cut). The Registry is the one thing
 * kept between requests, per token and for a while: "story-A" in a result is only a name the
 * Registry gives, so a client that opens it with getStory in its next request needs the same one.
 */
import { createHash, randomBytes } from 'node:crypto';
import type { Pool } from 'pg';
import { mcpRpc } from '../llm/mcp-http';
import type { ToolCtx } from '../research/tools';
import { CAPABILITIES, mcpHandler, REPORT_CAPABILITY, TurnCtx } from './capabilities';
import { Registry } from './citations';

type Q = Pick<Pool, 'query'>;

export const MCP_ACCESS_CONFIG = {
  /** Tool calls allowed in one request (a request is one JSON-RPC message, so this is a backstop). */
  maxCalls: 4,
  maxResultChars: 20_000,
  /** Requests per token per minute. */
  ratePerMinute: 120,
  /** Live tokens one user may hold in one project. */
  maxTokens: 10,
  maxNameLength: 60,
  /** A token's Registry is dropped this long after its last request. */
  registryTtlMs: 60 * 60 * 1000,
  /** Registries kept at once; the least recently used is dropped past this. */
  registryMax: 200,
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

/** What a token opens: one project, or the whole workspace (the gateway). */
export type Scope = { projectId: string } | { orgId: string };
// Column and value for SQL; the column name is ours, never user input.
const scopeCol = (s: Scope) =>
  'projectId' in s ? 'project_id' : 'organization_id';
const scopeVal = (s: Scope) => ('projectId' in s ? s.projectId : s.orgId);

/** Creates a token; the plaintext is only in this return value. */
export async function createToken(
  db: Q,
  a: { scope: Scope; userId: string; name: string },
): Promise<TokenRow & { token: string }> {
  const col = scopeCol(a.scope);
  const live = await db.query(
    `SELECT count(*)::int AS n FROM mcp_token WHERE ${col} = $1 AND user_id = $2 AND revoked_at IS NULL`,
    [scopeVal(a.scope), a.userId],
  );
  const what = 'projectId' in a.scope ? 'project' : 'workspace';
  if (live.rows[0].n >= MCP_ACCESS_CONFIG.maxTokens)
    throw new TokenLimit(
      `You can have ${MCP_ACCESS_CONFIG.maxTokens} active tokens per ${what}. Revoke one first.`,
    );
  const token = newToken();
  const { rows } = await db.query(
    `INSERT INTO mcp_token (${col}, user_id, name, token_hash, token_prefix) VALUES ($1, $2, $3, $4, $5) RETURNING *`,
    [scopeVal(a.scope), a.userId, a.name, hashToken(token), token.slice(0, 8)],
  );
  return { ...row(rows[0]), token };
}

/** The user's own tokens in the scope, newest first (revoked ones included, marked). */
export async function listTokens(
  db: Q,
  scope: Scope,
  userId: string,
): Promise<TokenRow[]> {
  const { rows } = await db.query(
    `SELECT * FROM mcp_token WHERE ${scopeCol(scope)} = $1 AND user_id = $2 ORDER BY created_at DESC LIMIT 100`,
    [scopeVal(scope), userId],
  );
  return rows.map(row);
}

/** Revokes the user's token. False when it is not theirs, not in this scope or already revoked. */
export async function revokeToken(
  db: Q,
  scope: Scope,
  userId: string,
  id: string,
): Promise<boolean> {
  const { rowCount } = await db.query(
    `UPDATE mcp_token SET revoked_at = now() WHERE id = $1 AND ${scopeCol(scope)} = $2 AND user_id = $3 AND revoked_at IS NULL`,
    [id, scopeVal(scope), userId],
  );
  return (rowCount ?? 0) > 0;
}

export interface Authed {
  tokenId: string;
  userId: string;
}

/** The token behind an Authorization header, or null: unknown, revoked, for another project, or its owner left the workspace. */
export async function authenticate(
  db: Q,
  a: { orgId: string; projectId: string; authorization: string | undefined },
): Promise<Authed | null> {
  const m = /^Bearer\s+(\S+)$/i.exec(a.authorization ?? '');
  if (!m || !looksLikeToken(m[1])) return null;
  const { rows } = await db.query(
    `SELECT t.id, t.user_id, t.last_used_at
       FROM mcp_token t
       JOIN project p ON p.id = t.project_id
       JOIN member mb ON mb.organization_id = p.organization_id AND mb.user_id = t.user_id
      WHERE t.token_hash = $1 AND t.project_id = $2 AND p.organization_id = $3 AND t.revoked_at IS NULL`,
    [hashToken(m[1]), a.projectId, a.orgId],
  );
  return touch(db, rows[0]);
}

/** A workspace token behind an Authorization header, or null (unknown, revoked, other workspace, owner left). */
export async function authenticateWorkspace(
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

/** Authenticates and answers one JSON-RPC message for a project. */
export class McpAccess {
  private regs = new Map<string, { reg: Registry; at: number }>();
  private readonly rate: RateLimit;

  constructor(
    private readonly db: Q,
    private readonly tools: (projectId: string) => ToolCtx,
    private readonly now: () => number = Date.now,
  ) {
    this.rate = new RateLimit(now);
  }

  async handle(a: {
    orgId: string;
    projectId: string;
    authorization: string | undefined;
    message: unknown;
  }): Promise<McpReply> {
    const who = await authenticate(this.db, a);
    if (!who)
      return jsonError(401, -32001, 'Missing, invalid or revoked token.', {
        'www-authenticate': 'Bearer realm="marketatlas"',
      });
    if (!this.rate.allow(who.tokenId))
      return jsonError(429, -32002, 'Too many requests. Slow down.', {
        'retry-after': '30',
      });

    const t: TurnCtx = {
      tools: this.tools(a.projectId),
      reg: this.registry(who.tokenId),
      maxCalls: MCP_ACCESS_CONFIG.maxCalls,
      maxResultChars: MCP_ACCESS_CONFIG.maxResultChars,
      trace: [],
    };
    // CAPABILITIES is the read-only set plus create_report: research and project tools are never passed here.
    const r = await mcpRpc(mcpHandler(t, [...CAPABILITIES, REPORT_CAPABILITY]), a.message);
    return { status: r.status, body: r.body };
  }

  private registry(tokenId: string): Registry {
    const now = this.now();
    for (const [k, v] of this.regs)
      if (now - v.at > MCP_ACCESS_CONFIG.registryTtlMs) this.regs.delete(k);
    const kept = this.regs.get(tokenId);
    this.regs.delete(tokenId); // re-inserted below, so Map order is least recently used first
    const reg = kept?.reg ?? new Registry();
    this.regs.set(tokenId, { reg, at: now });
    if (this.regs.size > MCP_ACCESS_CONFIG.registryMax)
      this.regs.delete(this.regs.keys().next().value as string);
    return reg;
  }
}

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
