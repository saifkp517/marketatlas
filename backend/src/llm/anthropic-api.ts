/**
 * The production LLM transport: the Anthropic API (ANTHROPIC_API_KEY), in place of the `claude`
 * CLI the dev machine uses. Same contracts as claude-cli.ts (one call) and claude-agent.ts (one
 * agent turn with tools), so callers never know which one ran. Used only with
 * NODE_ENV=production (backend.ts); it refuses to run anywhere else.
 *
 * Built-in CLI tools map to server tools: 'WebSearch' -> web_search. Agent tools (McpHandler)
 * are called in-process: no loopback MCP server is needed here.
 */
import Anthropic from '@anthropic-ai/sdk';
import { isProduction } from './backend';
import type { ClaudeCall, ClaudeReply } from './claude-cli';
import {
  AgentCancelled,
  type AgentRunner,
  type AgentTurn,
  type AgentTurnResult,
} from './claude-agent';

type Msg = Anthropic.Beta.BetaMessage;
type Param = Anthropic.Beta.BetaMessageParam;
type Tool = Anthropic.Beta.BetaToolUnion;

let client: Anthropic | null = null;
function api(): Anthropic {
  // Belt and braces: API keys are for production only, dev uses the CLI.
  if (!isProduction())
    throw new Error('the Anthropic API is used only with NODE_ENV=production');
  return (client ??= new Anthropic({ maxRetries: 2 }));
}

/** Refusal fallback: Sonnet and Opus re-run a declined request on the server; Haiku has none. */
const FALLBACK_BETA = 'server-side-fallback-2026-07-01';
const fallback = (model: string) =>
  /^claude-(sonnet|opus)-/.test(model)
    ? { betas: [FALLBACK_BETA], fallbacks: 'default' as const }
    : {};

const SERVER_TOOLS: Record<string, Tool> = {
  WebSearch: { type: 'web_search_20260318', name: 'web_search', max_uses: 5 },
};
const serverTools = (names: string[] = []): Tool[] =>
  names.map((n) => {
    const t = SERVER_TOOLS[n];
    if (!t) throw new Error(`no API equivalent for CLI tool ${n}`);
    return t;
  });

/** $ per million tokens: input, output. Cache reads 0.1x input, cache writes 1.25x input. */
const PRICES: Record<string, [number, number]> = {
  'claude-haiku-5-5': [0.1, 0.5],
  'claude-sonnet-5-5': [2, 10],
  'claude-opus-5-5': [4, 20],
};

type Usage = {
  input: number;
  output: number;
  cacheRead: number;
  cacheCreate: number;
};
const zero = (): Usage => ({
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheCreate: 0,
});
function add(u: Usage, m: Msg) {
  u.input += m.usage.input_tokens ?? 0;
  u.output += m.usage.output_tokens ?? 0;
  u.cacheRead += m.usage.cache_read_input_tokens ?? 0;
  u.cacheCreate += m.usage.cache_creation_input_tokens ?? 0;
}
function cost(model: string, u: Usage): number | undefined {
  const p = PRICES[model];
  if (!p) return undefined;
  return (
    (u.input * p[0] +
      u.cacheRead * p[0] * 0.1 +
      u.cacheCreate * p[0] * 1.25 +
      u.output * p[1]) /
    1e6
  );
}

const textOf = (m: Msg) =>
  m.content
    .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === 'text')
    .map((b) => b.text)
    .join('');

function refused(m: Msg): Error | null {
  if (m.stop_reason !== 'refusal') return null;
  const d = m.stop_details;
  return new Error(`model declined${d?.category ? ` (${d.category})` : ''}`);
}

/** runClaude over the API: one request, plus continuations while a server tool pauses the turn. */
export async function runClaudeApi(c: ClaudeCall): Promise<ClaudeReply> {
  const messages: Param[] = [{ role: 'user', content: c.prompt }];
  const tools = serverTools(c.tools);
  const usage = zero();
  for (let i = 0; i < 5; i++) {
    const m = await api().beta.messages.create(
      {
        model: c.model,
        max_tokens: 16000,
        system: c.system,
        messages,
        ...(tools.length ? { tools } : {}),
        ...fallback(c.model),
      },
      { timeout: c.timeoutMs ?? 120_000 },
    );
    add(usage, m);
    const r = refused(m);
    if (r) throw r;
    if (m.stop_reason === 'pause_turn') {
      messages.push({ role: 'assistant', content: m.content });
      continue;
    }
    return { text: textOf(m), model: m.model, usage };
  }
  throw new Error('turn still paused after 5 continuations');
}

/** Every {title, url} a web_search result block carries. */
function searchLinks(b: Anthropic.Beta.BetaContentBlock) {
  if (b.type !== 'web_search_tool_result' || !Array.isArray(b.content))
    return [];
  return b.content.map((r) => ({ title: r.title || r.url, url: r.url }));
}

/**
 * One agent turn over the API: the model calls the turn's tools (run in this process) until it
 * answers. Streams text through onText, reports web searches through onSearch, stops on abort.
 */
export const apiRunner: AgentRunner = {
  async runTurn(t: AgentTurn): Promise<AgentTurnResult> {
    if (t.signal?.aborted) throw new AgentCancelled();
    const tools: Tool[] = [
      ...t.tools.tools.map((x): Tool => ({
        name: x.name,
        description: x.description,
        input_schema: x.inputSchema as Anthropic.Beta.BetaTool.InputSchema,
      })),
      ...serverTools(t.builtinTools),
    ];
    const known = new Set(t.tools.tools.map((x) => x.name));
    const messages: Param[] = [{ role: 'user', content: t.prompt }];
    const usage = zero();
    const deadline = Date.now() + (t.timeoutMs ?? 600_000);
    let turns = 0;
    let model = t.model;
    try {
      while (true) {
        if (Date.now() > deadline) throw new Error('agent turn timed out');
        turns++;
        t.onText?.(null);
        const stream = api().beta.messages.stream(
          {
            model: t.model,
            max_tokens: 32000,
            system: t.system,
            messages,
            tools,
            ...fallback(t.model),
          },
          { signal: t.signal, timeout: Math.max(1000, deadline - Date.now()) },
        );
        if (t.onText) stream.on('text', (d) => t.onText!(d));
        const m = await stream.finalMessage();
        add(usage, m);
        model = m.model;
        if (t.onSearch)
          for (const b of m.content) {
            if (b.type === 'server_tool_use' && b.name === 'web_search') {
              const q = (b.input as { query?: unknown })?.query;
              t.onSearch({ query: typeof q === 'string' ? q : '' });
            }
            const links = searchLinks(b);
            if (links.length) t.onSearch({ links });
          }
        const r = refused(m);
        if (r) throw r;
        if (m.stop_reason === 'pause_turn') {
          messages.push({ role: 'assistant', content: m.content });
          continue;
        }
        const calls = m.content.filter(
          (b): b is Anthropic.Beta.BetaToolUseBlock => b.type === 'tool_use',
        );
        if (!calls.length)
          return {
            text: textOf(m),
            model,
            usage,
            costUsd: cost(t.model, usage),
            numTurns: turns,
          };
        if (m.stop_reason === 'max_tokens')
          throw new Error('reply cut off at max_tokens during a tool call');
        messages.push({ role: 'assistant', content: m.content });
        const results: Anthropic.Beta.BetaToolResultBlockParam[] = [];
        for (const c of calls) {
          if (t.signal?.aborted) throw new AgentCancelled();
          const out = known.has(c.name)
            ? await t.tools
                .call(c.name, c.input)
                .catch((e: Error) => ({ text: e.message, isError: true }))
            : { text: `unknown tool ${c.name}`, isError: true };
          results.push({
            type: 'tool_result',
            tool_use_id: c.id,
            content: out.text,
            ...(out.isError ? { is_error: true } : {}),
          });
        }
        messages.push({ role: 'user', content: results });
      }
    } catch (e) {
      if (t.signal?.aborted || e instanceof Anthropic.APIUserAbortError)
        throw new AgentCancelled();
      throw e;
    }
  },
};
