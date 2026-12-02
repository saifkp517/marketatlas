/**
 * Capabilities and the loopback MCP server, without the CLI: JSON-RPC is posted to the server
 * the way `claude -p` posts it.
 */
import { Registry } from './citations';
import { Capability, CAPABILITIES, callCapability, mcpHandler, TurnCtx, usedEvidence } from './capabilities';
import { LoopbackMcp } from '../llm/mcp-http';

const turn = (maxCalls = 3): TurnCtx => ({
  tools: { pool: { query: async () => ({ rows: [] }) } as any, projectId: 'p' },
  reg: new Registry(),
  maxCalls,
  maxResultChars: 20_000,
  trace: [],
});

const echo: Capability = {
  name: 'echo',
  description: 'returns its args',
  inputSchema: { type: 'object' },
  evidence: false,
  run: async (_t, a) => JSON.stringify(a),
};
const headlines: Capability = {
  name: 'headlines',
  description: 'one headline',
  inputSchema: { type: 'object' },
  evidence: true,
  run: async (t) => {
    const text = JSON.stringify(t.reg.present([{ url: 'https://a', title: 'Tanker seized' }]));
    t.reg.markShown(text);
    return text;
  },
};
const boom: Capability = { ...echo, name: 'boom', run: async () => { throw new Error('bad args'); } };

describe('callCapability', () => {
  it('runs a tool and records it', async () => {
    const t = turn();
    expect(await callCapability(t, [echo], 'echo', { a: 1 })).toEqual({ text: '{"a":1}', isError: false });
    expect(t.trace).toMatchObject([{ tool: 'echo', args: { a: 1 } }]);
    expect(usedEvidence(t, [echo])).toBe(false);
  });

  it('evidence tools number headlines through the registry', async () => {
    const t = turn();
    const r = await callCapability(t, [headlines], 'headlines', {});
    expect(r.text).toBe('[{"n":1,"title":"Tanker seized"}]');
    expect([...t.reg.shown]).toEqual([1]);
    expect(usedEvidence(t, [headlines])).toBe(true);
  });

  it('errors and unknown tools come back as text the model reads', async () => {
    const t = turn();
    expect(await callCapability(t, [boom], 'boom', {})).toEqual({ text: 'bad args', isError: true });
    expect((await callCapability(t, [echo], 'nope', {})).isError).toBe(true);
    expect(usedEvidence(t, [boom])).toBe(false);
  });

  it('refuses calls past the budget', async () => {
    const t = turn(2);
    await callCapability(t, [echo], 'echo', {});
    await callCapability(t, [echo], 'echo', {});
    const r = await callCapability(t, [echo], 'echo', {});
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/answer now/);
  });

  it('every read tool has an object schema and is evidence', () => {
    expect(CAPABILITIES.map((c) => c.name)).toEqual([
      'searchHeadlines', 'getStory', 'listStorylines', 'getStorylineHistory',
      'getDay', 'dailyCounts', 'listIncidents', 'listEntities',
    ]);
    for (const c of CAPABILITIES) {
      expect(c.inputSchema.type).toBe('object');
      expect(c.evidence).toBe(true);
    }
  });
});

describe('LoopbackMcp', () => {
  const mcp = new LoopbackMcp();
  afterAll(() => mcp.stop());

  const post = (url: string, body: unknown) =>
    fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

  it('serves a turn its tools over JSON-RPC, and forgets them when the turn closes', async () => {
    const t = turn();
    const { url, close } = await mcp.register(mcpHandler(t, [echo]));

    const init = await (await post(url, { jsonrpc: '2.0', id: 0, method: 'initialize', params: { protocolVersion: '2025-11-25' } })).json();
    expect(init.result.protocolVersion).toBe('2025-11-25');
    expect((await post(url, { jsonrpc: '2.0', method: 'notifications/initialized' })).status).toBe(202);

    const list = await (await post(url, { jsonrpc: '2.0', id: 1, method: 'tools/list' })).json();
    expect(list.result.tools).toEqual([{ name: 'echo', description: 'returns its args', inputSchema: { type: 'object' } }]);

    const call = await (await post(url, { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'echo', arguments: { q: 'x' } } })).json();
    expect(call.result).toEqual({ content: [{ type: 'text', text: '{"q":"x"}' }], isError: false });

    const unknown = await (await post(url, { jsonrpc: '2.0', id: 3, method: 'server/discover' })).json();
    expect(unknown.error.code).toBe(-32601);
    expect((await fetch(url)).status).toBe(405);

    close();
    expect((await post(url, { jsonrpc: '2.0', id: 4, method: 'tools/list' })).status).toBe(404);
  });
});
