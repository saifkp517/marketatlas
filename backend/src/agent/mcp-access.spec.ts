/**
 * The project MCP endpoint for outside clients. The first block runs without a database (a fake
 * pool answers the token lookup and the tools' queries); the second runs real SQL when
 * TEST_DATABASE_URL is set (see pipeline/test-db.ts).
 */
import { createTestDb, sqlDescribe } from '../pipeline/test-db';
import { CAPABILITIES, RESEARCH_CAPABILITIES } from './capabilities';
import {
  authenticate,
  createToken,
  hashToken,
  listTokens,
  MCP_ACCESS_CONFIG,
  McpAccess,
  newToken,
  revokeToken,
} from './mcp-access';

const READ_TOOLS = [
  'searchHeadlines',
  'getStory',
  'listStorylines',
  'getStorylineHistory',
  'getDay',
  'dailyCounts',
  'listIncidents',
  'listEntities',
];

const rpc = (method: string, params?: unknown, id: number | null = 1) => ({ jsonrpc: '2.0', id, method, params });

describe('tokens', () => {
  it('are random, prefixed and hashed with SHA-256', () => {
    const a = newToken();
    expect(a).toMatch(/^mat_[A-Za-z0-9_-]{43}$/);
    expect(newToken()).not.toBe(a);
    expect(hashToken(a)).toMatch(/^[0-9a-f]{64}$/);
    expect(hashToken(a)).not.toContain(a);
    expect(hashToken('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });
});

/** A fake pool: one token (by hash) that is live or revoked, and empty tables for the tools. */
function fakeDb(live: Record<string, { id: string; userId: string }>) {
  const calls: { sql: string; params: unknown[] }[] = [];
  return {
    calls,
    query: (async (sql: string, params: unknown[] = []) => {
      calls.push({ sql, params });
      if (/FROM mcp_token t/.test(sql)) {
        const t = live[params[0] as string];
        // the real query also filters project, organisation, revoked and membership
        return { rows: t ? [{ id: t.id, user_id: t.userId, last_used_at: null }] : [] } as any;
      }
      return { rows: [], rowCount: 0 } as any;
    }) as any,
  };
}

describe('McpAccess (no database)', () => {
  const token = newToken();
  const ids = { orgId: 'org1', projectId: 'p1' };
  const setup = () => {
    const db = fakeDb({ [hashToken(token)]: { id: 't1', userId: 'u1' } });
    return { db, access: new McpAccess(db, (projectId) => ({ pool: db as any, projectId })) };
  };
  const call = (access: McpAccess, authorization: string | undefined, message: unknown) =>
    access.handle({ ...ids, authorization, message });

  it('answers 401 with no header, a malformed one, an unknown token or a revoked one', async () => {
    const { access, db } = setup();
    for (const h of [undefined, '', 'Bearer', `Basic ${token}`, 'Bearer nope', `Bearer ${newToken()}`]) {
      const r = await call(access, h, rpc('tools/list'));
      expect(r.status).toBe(401);
      expect(r.headers?.['www-authenticate']).toMatch(/^Bearer/);
      expect(JSON.stringify(r.body)).not.toContain('tools');
    }
    // a revoked token is not returned by the lookup: same answer
    const revoked = new McpAccess(fakeDb({}), (projectId) => ({ pool: db as any, projectId }));
    expect((await call(revoked, `Bearer ${token}`, rpc('tools/list'))).status).toBe(401);
  });

  it('looks tokens up by hash only', async () => {
    const { access, db } = setup();
    await call(access, `Bearer ${token}`, rpc('ping'));
    const lookup = db.calls.find((c) => /FROM mcp_token t/.test(c.sql))!;
    expect(lookup.params).toEqual([hashToken(token), 'p1', 'org1']);
    expect(JSON.stringify(db.calls)).not.toContain(token);
  });

  it('initialize and ping work', async () => {
    const { access } = setup();
    const init = await call(access, `Bearer ${token}`, rpc('initialize', { protocolVersion: '2025-03-26' }));
    expect(init.status).toBe(200);
    expect((init.body as any).result).toMatchObject({ capabilities: { tools: {} }, serverInfo: { name: 'marketatlas' } });
    expect((await call(access, `Bearer ${token}`, rpc('ping'))).body).toMatchObject({ result: {} });
    expect((await call(access, `Bearer ${token}`, rpc('notifications/initialized', undefined, null))).status).toBe(202);
  });

  it('tools/list returns the read tools and nothing else', async () => {
    const { access } = setup();
    const r = await call(access, `Bearer ${token}`, rpc('tools/list'));
    const names = (r.body as any).result.tools.map((t: any) => t.name);
    expect(names.sort()).toEqual([...READ_TOOLS].sort());
    for (const w of RESEARCH_CAPABILITIES) expect(names).not.toContain(w.name);
    expect(CAPABILITIES.map((c) => c.name).sort()).toEqual([...READ_TOOLS].sort());
  });

  it('refuses a research tool by name', async () => {
    const { access } = setup();
    for (const name of ['startResearch', 'proposeProject', 'launchProject']) {
      const r = await call(access, `Bearer ${token}`, rpc('tools/call', { name, arguments: {} }));
      expect((r.body as any).result.isError).toBe(true);
      expect((r.body as any).result.content[0].text).toMatch(/unknown tool/);
    }
  });

  it('tools/call runs a read tool against the project', async () => {
    const { access, db } = setup();
    const r = await call(access, `Bearer ${token}`, rpc('tools/call', { name: 'dailyCounts', arguments: { from: '2026-11-01', to: '2026-11-02' } }));
    expect(r.status).toBe(200);
    const res = (r.body as any).result;
    expect(res.isError).toBe(false);
    expect(res.content[0].type).toBe('text');
    // the tool queried with this project's id, not anything from the request
    const q = db.calls.filter((c) => !/mcp_token/.test(c.sql));
    expect(q.length).toBeGreaterThan(0);
    expect(q.some((c) => c.params.includes('p1'))).toBe(true);
  });

  it('a bad argument comes back as a tool error, not a failed request', async () => {
    const { access } = setup();
    const r = await call(access, `Bearer ${token}`, rpc('tools/call', { name: 'getStory', arguments: { id: 'story-A' } }));
    expect(r.status).toBe(200);
    expect((r.body as any).result.isError).toBe(true);
  });

  it('rate limits per token', async () => {
    let now = 1_000_000;
    const db = fakeDb({ [hashToken(token)]: { id: 't1', userId: 'u1' } });
    const access = new McpAccess(db, (projectId) => ({ pool: db as any, projectId }), () => now);
    for (let i = 0; i < MCP_ACCESS_CONFIG.ratePerMinute; i++)
      expect((await call(access, `Bearer ${token}`, rpc('ping'))).status).toBe(200);
    expect((await call(access, `Bearer ${token}`, rpc('ping'))).status).toBe(429);
    now += 61_000;
    expect((await call(access, `Bearer ${token}`, rpc('ping'))).status).toBe(200);
  });
});

sqlDescribe('mcp tokens (SQL)', () => {
  let t: Awaited<ReturnType<typeof createTestDb>>;
  let projectId: string;
  let otherProject: string;
  beforeAll(async () => {
    t = await createTestDb('mcp');
    projectId = await t.project();
    otherProject = await t.project();
    await t.pool.query(`INSERT INTO "user" (id, name, email) VALUES ('u1', 'U', 'u1@x.io'), ('u2', 'V', 'u2@x.io')`);
    await t.pool.query(`INSERT INTO member (id, organization_id, user_id, role, created_at) VALUES ('m1', 'org1', 'u1', 'member', now())`);
  });
  afterAll(() => t.close());

  const auth = (token: string, p = projectId, orgId = 'org1') =>
    authenticate(t.pool, { orgId, projectId: p, authorization: `Bearer ${token}` });

  it('stores only the hash and shows the plaintext once', async () => {
    const made = await createToken(t.pool, { projectId, userId: 'u1', name: 'Claude Code' });
    expect(made.token).toMatch(/^mat_/);
    const { rows } = await t.pool.query(`SELECT * FROM mcp_token WHERE id = $1`, [made.id]);
    expect(rows[0].token_hash).toBe(hashToken(made.token));
    expect(JSON.stringify(rows[0])).not.toContain(made.token);
    expect(rows[0].token_prefix).toBe(made.token.slice(0, 8));
    const listed = await listTokens(t.pool, projectId, 'u1');
    expect(listed.map((x) => x.id)).toEqual([made.id]);
    expect(JSON.stringify(listed)).not.toContain(made.token);
  });

  it('authenticates a live token, stamps last_used_at, and only for its own project and workspace', async () => {
    const { token, id } = await createToken(t.pool, { projectId, userId: 'u1', name: 'a' });
    expect(await auth(token)).toEqual({ tokenId: id, userId: 'u1' });
    await new Promise((r) => setTimeout(r, 50));
    const { rows } = await t.pool.query(`SELECT last_used_at FROM mcp_token WHERE id = $1`, [id]);
    expect(rows[0].last_used_at).not.toBeNull();
    expect(await auth(token, otherProject)).toBeNull();
    expect(await auth(token, projectId, 'org2')).toBeNull();
    expect(await auth(token + 'x')).toBeNull();
  });

  it('stops working once revoked, and only its owner can revoke it', async () => {
    const { token, id } = await createToken(t.pool, { projectId, userId: 'u1', name: 'b' });
    expect(await revokeToken(t.pool, projectId, 'u2', id)).toBe(false);
    expect(await auth(token)).not.toBeNull();
    expect(await revokeToken(t.pool, projectId, 'u1', id)).toBe(true);
    expect(await auth(token)).toBeNull();
    expect(await revokeToken(t.pool, projectId, 'u1', id)).toBe(false);
    const access = new McpAccess(t.pool, (p) => ({ pool: t.pool, projectId: p }));
    expect((await access.handle({ orgId: 'org1', projectId, authorization: `Bearer ${token}`, message: rpc('tools/list') })).status).toBe(401);
  });

  it('stops working when the owner leaves the workspace', async () => {
    await t.pool.query(`INSERT INTO member (id, organization_id, user_id, role, created_at) VALUES ('m2', 'org1', 'u2', 'member', now())`);
    const { token } = await createToken(t.pool, { projectId, userId: 'u2', name: 'c' });
    expect(await auth(token)).not.toBeNull();
    await t.pool.query(`DELETE FROM member WHERE id = 'm2'`);
    expect(await auth(token)).toBeNull();
  });

  it('serves tools/list and a real tools/call', async () => {
    const { token } = await createToken(t.pool, { projectId, userId: 'u1', name: 'd' });
    const access = new McpAccess(t.pool, (p) => ({ pool: t.pool, projectId: p }));
    const h = `Bearer ${token}`;
    const list = await access.handle({ orgId: 'org1', projectId, authorization: h, message: rpc('tools/list') });
    expect((list.body as any).result.tools).toHaveLength(READ_TOOLS.length);
    const call = await access.handle({
      orgId: 'org1',
      projectId,
      authorization: h,
      message: rpc('tools/call', { name: 'listStorylines', arguments: {} }),
    });
    expect((call.body as any).result.isError).toBe(false);
  });

  it('caps live tokens per user and project', async () => {
    const uid = 'u1';
    await t.pool.query(`UPDATE mcp_token SET revoked_at = now() WHERE project_id = $1`, [otherProject]);
    for (let i = 0; i < MCP_ACCESS_CONFIG.maxTokens; i++) await createToken(t.pool, { projectId: otherProject, userId: uid, name: `n${i}` });
    await expect(createToken(t.pool, { projectId: otherProject, userId: uid, name: 'over' })).rejects.toThrow(/active tokens/);
  });
});
