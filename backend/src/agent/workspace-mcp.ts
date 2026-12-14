/**
 * The workspace MCP gateway: one endpoint per workspace where an outside agent (the user's
 * Claude, Codex, ChatGPT...) reads the workspace's projects (status, data, charts) and searches the shared headline corpus.
 * Project creation is switched off until it is rebuilt on the corpus search. Nothing a model
 * typed is trusted: every id is checked against the token's workspace, and strings are capped.
 *
 * Access is a workspace-scoped personal access token (agent/mcp-access.ts, Scope { orgId }).
 */
import { BadRequestException, HttpException } from '@nestjs/common';
import type { Pool } from 'pg';
import type { McpHandler, McpTool } from '../llm/mcp-http';
import { mcpRpc } from '../llm/mcp-http';
import { filesFor } from '../pipeline/fetch/fetch.service';
import { CAPABILITIES, CHART_CAPABILITIES, Capability } from './capabilities';
import { runTool } from '../research/tools';
import { runLabel } from '../labels/run';
import { defaultEmbedder } from '../pipeline/stories/embedder';
import { searchCorpus } from '../storage/search';
import {
  authenticateWorkspace,
  jsonError,
  McpReply,
  RateLimit,
} from './mcp-access';
import { VISIBLE_SQL } from '../projects/visibility';

type Q = Pick<Pool, 'query'>;

export const GATEWAY_CONFIG = {
  maxResultChars: 30_000,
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
const uuid = (v: unknown, field: string) => {
  const s = typeof v === 'string' ? v.trim() : '';
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s)
  )
    fail(`${field} must be an id from list_projects`);
  return s;
};

async function ownProject(c: Ctx, projectId: string): Promise<string> {
  const { rows } = await c.db.query<{ id: string }>(
    `SELECT id FROM project p WHERE id = $1 AND ${VISIBLE_SQL('p', '$2')} AND archived_at IS NULL`,
    [projectId, c.orgId],
  );
  if (!rows[0]) fail('project not found in this workspace (see list_projects)');
  return rows[0].id;
}

// ---------------------------------------------------------------- project status
/** Backfill progress and article counts, the same numbers as the sidebar and the ingest route. */
interface StatusRow {
  id: string;
  name: string;
  description: string | null;
  backfill_days: number;
  fetch_paused: boolean;
  launched_at: Date | null;
  created_at: Date;
  buckets: number;
  articles: number;
  files_done: number;
}

async function projectStatus(c: Ctx, projectId?: string) {
  const { rows } = await c.db.query<StatusRow>(
    `SELECT p.id, p.name, p.description, p.backfill_days, p.fetch_paused, p.launched_at, p.created_at,
            (SELECT count(*)::int FROM project_bucket b WHERE b.project_id = p.id) AS buckets,
            (SELECT count(*)::int FROM article a WHERE a.project_id = p.id) AS articles,
            (SELECT count(*)::int FROM ingest_log l WHERE l.project_id = p.id AND l.status IN ('ok','missing','error')
               AND l.file_time >= now() - make_interval(days => p.backfill_days)) AS files_done
       FROM project p
      WHERE ${VISIBLE_SQL('p', '$1')} AND p.archived_at IS NULL AND ($2::uuid IS NULL OR p.id = $2)
      ORDER BY p.created_at DESC`,
    [c.orgId, projectId ?? null],
  );
  return rows.map((p) => {
    const total = filesFor(p.backfill_days);
    const status = !p.launched_at
      ? 'draft'
      : p.fetch_paused
        ? 'paused'
        : p.files_done < total - 2 // the newest 15-min file is "missing" for a moment
          ? 'backfilling'
          : 'running';
    return {
      projectId: p.id,
      name: p.name,
      description: p.description,
      kind: p.buckets ? 'semantic' : 'zones/markets',
      status,
      backfillDays: p.backfill_days,
      backfillProgress:
        Math.round(Math.min(1, p.files_done / total) * 100) / 100,
      articles: p.articles,
      createdAt: p.created_at,
    };
  });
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

const TOOLS: Tool[] = [
  {
    name: 'list_projects',
    description:
      "The workspace's projects with status (backfilling / running / paused / draft), backfill progress and article counts.",
    inputSchema: obj({}),
    run: (c) => projectStatus(c),
  },
  {
    name: 'get_project_status',
    description:
      "One project's backfill progress (0-1) and article count. Call it after create_project to tell the user how far along it is.",
    inputSchema: obj({ projectId: { type: 'string' } }, ['projectId']),
    run: async (c, a) =>
      (
        await projectStatus(
          c,
          await ownProject(c, uuid(a.projectId, 'projectId')),
        )
      )[0],
  },
];

/** The steward's read and chart tools, for outside agents. MCP calls share no state, so there are
 * no story-A names: results carry raw ids, and ids passed back are the same ids. Every call names
 * its project, checked against the token's workspace. */
/** Steward tools that research/tools.ts doesn't run (yet). */
const NOT_IN_RUNTOOL = new Set(['listStorylines', 'getStorylineHistory']);
function dataTool(cap: Capability, chart: boolean): Tool {
  const schema = JSON.parse(
    JSON.stringify(cap.inputSchema).replace(/(story|storyline) name from an earlier result, e\.g\. (story|line)-A/g, '$1 id from an earlier result'),
  );
  schema.properties = { projectId: { type: 'string', description: 'from list_projects' }, ...schema.properties };
  schema.required = ['projectId', ...(schema.required ?? [])];
  const description = cap.description
    .replace(/story-A/g, 'a story id')
    .replace(/\b(getStory|searchHeadlines|listIncidents|getStorylineHistory)\b/g, (m) => `project_${m}`);
  return {
    name: chart ? cap.name : `project_${cap.name}`,
    description,
    inputSchema: schema,
    async run(c, a) {
      const { projectId, ...rest } = a;
      const id = await ownProject(c, uuid(projectId, 'projectId'));
      if (chart) return runLabel(c.db, id, cap.name.replace(/^chart_/, ''), rest);
      return runTool({ pool: c.db, projectId: id, embedder: defaultEmbedder() }, cap.name, rest);
    },
  };
}
TOOLS.push(
  ...CAPABILITIES.filter((x) => !NOT_IN_RUNTOOL.has(x.name)).map((x) => dataTool(x, false)),
  ...CHART_CAPABILITIES.map((x) => dataTool(x, true)),
);

/**
 * search_news: the shared 15-day headline corpus (storage/search.ts). Global, not org-scoped, so
 * no ownProject check; the workspace token is still required and the search is logged against
 * the workspace (corpus_query.organization_id, source 'mcp').
 */
TOOLS.push({
  name: 'search_news',
  description:
    'Search the last 15 days of English news headlines worldwide (GDELT, all topics, not limited to the ' +
    "workspace's projects). Ask in plain English; a time window in the question ('last 3 days', 'since " +
    "Monday', 'this week') is applied, otherwise 15 days. Returns the best-matching headlines (newest " +
    'article per headline, with source, URL, date and how many outlets ran it), best match first. ' +
    "Read them and summarize yourself. Use it for 'what's happening with X'; use the project_* tools for a " +
    "project's own saved data.",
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
        maximum: 50,
        description: 'number of headlines to return (default 30)',
      },
    },
    ['question'],
  ),
  async run(c, a) {
    const question = str(a.question, 'question', 300);
    if (question.length < 3) fail('question must be at least 3 characters');
    const days = int(a.days, 'days', 1, 15);
    const k = int(a.k, 'k', 1, 50, 30);
    const r = await searchCorpus(question, { days, k });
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
      results: r.results.map(
        ({ n, title, source, url, published_at, copies }) => ({
          n,
          title,
          source,
          url,
          published_at,
          copies,
        }),
      ),
    };
  },
});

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
        const text = JSON.stringify(await t.run(c, a), null, 1) ?? 'null';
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
