/**
 * The workspace MCP gateway: one endpoint per workspace where an outside agent (the user's
 * Claude, Codex, ChatGPT...) fetches headlines from the shared corpus itself instead of going
 * through our chat. One tool, search_news. Arguments are checked and capped.
 *
 * Access is a workspace-scoped personal access token (agent/mcp-access.ts, Scope { orgId }).
 */
import { BadRequestException, HttpException } from '@nestjs/common';
import type { Pool } from 'pg';
import type { McpHandler, McpTool } from '../llm/mcp-http';
import { mcpRpc } from '../llm/mcp-http';
import { MAX_K, searchCorpus } from '../storage/search';
import {
  authenticateWorkspace,
  jsonError,
  McpReply,
  RateLimit,
} from './mcp-access';

type Q = Pick<Pool, 'query'>;

export const GATEWAY_CONFIG = {
  /** search_news: most headlines in one call (offset fetches the next ones, up to MAX_K). */
  searchPage: 100,
  /** Room for a full page of headlines and their URLs. */
  maxResultChars: 60_000,
};
const G = GATEWAY_CONFIG;

export interface GatewayDeps {
  db: Q;
}

interface Ctx extends GatewayDeps {
  orgId: string;
  userId: string;
}

// ---------------------------------------------------------------- input checks
const fail = (m: string): never => {
  throw new BadRequestException(m);
};
const str = (v: unknown, field: string, max: number) => {
  const s = typeof v === 'string' ? v.trim() : '';
  if (!s) fail(`${field} is required`);
  if (s.length > max) fail(`${field} is longer than ${max} characters`);
  return s;
};
function int(
  v: unknown,
  field: string,
  min: number,
  max: number,
): number | undefined;
function int(
  v: unknown,
  field: string,
  min: number,
  max: number,
  dflt: number,
): number;
function int(
  v: unknown,
  field: string,
  min: number,
  max: number,
  dflt?: number,
) {
  if (v === undefined || v === null) return dflt;
  if (!Number.isInteger(v) || (v as number) < min || (v as number) > max)
    fail(`${field} must be a whole number ${min}-${max}`);
  return v as number;
}

// ---------------------------------------------------------------- tools
const obj = (properties: Record<string, unknown>, required: string[] = []) => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
});

interface Tool extends McpTool {
  run(c: Ctx, a: Record<string, unknown>): Promise<unknown>;
}

/**
 * search_news: the shared 15-day headline corpus (storage/search.ts). Global, not org-scoped, so
 * there is nothing to check per workspace; the workspace token is still required and the search is logged against
 * the workspace (corpus_query.organization_id, source 'mcp').
 */
const SEARCH_NEWS: Tool = {
  name: 'search_news',
  description:
    'Search the last 15 days of English news headlines worldwide (GDELT, all topics). ' +
    "Ask in plain English; a time window in the question ('last 3 days', 'since " +
    "Monday', 'this week') is applied, otherwise 15 days. Returns the best-matching headlines (newest " +
    'article per headline, with source, URL, date and how many outlets ran it), best match first. ' +
    `To collect more than one page, keep calling with next_offset (up to ${MAX_K} headlines in all); the ` +
    'further down, the looser the match. ' +
    "Read them and summarize yourself. Use it for 'what's happening with X'.",
  inputSchema: obj(
    {
      question: {
        type: 'string',
        minLength: 3,
        maxLength: 300,
        description:
          "plain English, e.g. 'tanker attacks near Fujairah in the last 3 days'",
      },
      days: {
        type: 'integer',
        minimum: 1,
        maximum: 15,
        description:
          'look back this many days; overrides any window in the question',
      },
      k: {
        type: 'integer',
        minimum: 1,
        maximum: G.searchPage,
        description: `headlines per call (default 30, max ${G.searchPage})`,
      },
      offset: {
        type: 'integer',
        minimum: 0,
        maximum: MAX_K - 1,
        description:
          'skip this many: pass next_offset from the last result, with the same question and days, to get the next page',
      },
    },
    ['question'],
  ),
  async run(c, a) {
    const question = str(a.question, 'question', 300);
    if (question.length < 3) fail('question must be at least 3 characters');
    const days = int(a.days, 'days', 1, 15);
    const k = int(a.k, 'k', 1, G.searchPage, 30);
    const offset = int(a.offset, 'offset', 0, MAX_K - 1, 0);
    const end = Math.min(MAX_K, offset + k);
    const r = await searchCorpus(question, { days, k: end });
    if (r.query_id)
      await c.db.query(
        `UPDATE corpus_query SET organization_id = $2, source = 'mcp' WHERE id = $1`,
        [r.query_id, c.orgId],
      );
    if (r.error) fail(r.error);
    return {
      topic: r.topic,
      days: r.days,
      from: r.from,
      to: r.to,
      ...(r.results.length === end && end < MAX_K ? { next_offset: end } : {}),
      results: r.results
        .slice(offset)
        .map(({ n, title, source, url, published_at, copies }) => ({
          n,
          title,
          source,
          url,
          published_at,
          copies,
        })),
    };
  },
};

const TOOLS: Tool[] = [SEARCH_NEWS];

/** Thrown errors become tool errors the calling agent can read and fix. */
function gatewayHandler(c: Ctx): McpHandler {
  return {
    tools: TOOLS.map(({ name, description, inputSchema }) => ({
      name,
      description,
      inputSchema,
    })),
    async call(name, args) {
      const t = TOOLS.find((x) => x.name === name);
      if (!t) return { text: `unknown tool: ${name}`, isError: true };
      try {
        const a =
          args && typeof args === 'object' && !Array.isArray(args)
            ? (args as Record<string, unknown>)
            : {};
        const text = JSON.stringify(await t.run(c, a)) ?? 'null';
        return {
          text:
            text.length > G.maxResultChars
              ? `${text.slice(0, G.maxResultChars)}\n...[cut]`
              : text,
          isError: false,
        };
      } catch (e) {
        return { text: errorText(e), isError: true };
      }
    },
  };
}

function errorText(e: unknown): string {
  if (e instanceof HttpException) {
    const r = e.getResponse();
    const m = typeof r === 'string' ? r : (r as { message?: unknown }).message;
    if (Array.isArray(m)) return m.join('; ');
    return typeof m === 'string' ? m : e.message;
  }
  return `server error: ${(e as Error)?.message ?? String(e)}`;
}

/** Authenticates and answers one JSON-RPC message for a workspace. */
export class WorkspaceMcp {
  private readonly rate = new RateLimit();
  constructor(private readonly deps: GatewayDeps) {}

  async handle(a: {
    orgId: string;
    authorization: string | undefined;
    message: unknown;
  }): Promise<McpReply> {
    const who = await authenticateWorkspace(this.deps.db, a);
    if (!who)
      return jsonError(401, -32001, 'Missing, invalid or revoked token.', {
        'www-authenticate': 'Bearer realm="marketatlas"',
      });
    if (!this.rate.allow(who.tokenId))
      return jsonError(429, -32002, 'Too many requests. Slow down.', {
        'retry-after': '30',
      });
    const r = await mcpRpc(
      gatewayHandler({ ...this.deps, orgId: a.orgId, userId: who.userId }),
      a.message,
    );
    return { status: r.status, body: r.body };
  }
}
