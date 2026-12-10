/**
 * The workspace MCP gateway: one endpoint per workspace where an outside agent (the user's
 * Claude, Codex, ChatGPT...) sets up projects and Bluesky watches. That agent knows the user's
 * context and pays for its own thinking, so it writes the specs; this server supplies real-world
 * data (account search, previews) and checks everything it is sent. Nothing a model typed is
 * trusted: handles are resolved against Bluesky, thresholds and embeddings are computed here,
 * every id is checked against the token's workspace, and strings and lists are capped.
 *
 * Access is a workspace-scoped personal access token (agent/mcp-access.ts, Scope { orgId }).
 *
 * TODO: an intent-only create_watch (we write the watch spec, like create_project_from_intent)
 * for agents that can't search; for now the calling agent writes it.
 */
import { BadRequestException, HttpException } from '@nestjs/common';
import type { Pool } from 'pg';
import type { McpHandler, McpTool } from '../llm/mcp-http';
import { mcpRpc } from '../llm/mcp-http';
import { filesFor } from '../pipeline/fetch/fetch.service';
import {
  createProjectFromSpec,
  intentToProject,
  SPEC_LIMITS,
} from '../projects/semantic-create';
import { previewSpec } from '../projects/spec-preview';
import { WATCH_CONFIG } from '../watch/config';
import type {
  WatchPatch,
  WatchService,
  WatchSpec,
} from '../watch/watch.service';
import { CAPABILITIES, CHART_CAPABILITIES, Capability } from './capabilities';
import { runTool } from '../research/tools';
import { runLabel } from '../labels/run';
import { defaultEmbedder } from '../pipeline/stories/embedder';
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
  nameChars: 80,
  conditionChars: 500,
  textChars: 300,
  keywords: 12,
  examples: 20,
  negatives: 10,
  searchLimitMax: 25,
  previewHoursMax: 72,
  previewHoursDefault: 24,
  windowMinutesMin: 5,
  windowMinutesMax: 24 * 60,
  alertsMax: 50,
};
const G = GATEWAY_CONFIG;

export interface GatewayDeps {
  db: Q;
  watches: WatchService;
  /** Called after a project is saved: starts its backfill. */
  kick: () => void;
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
const list = (v: unknown, field: string, max: number, chars = G.textChars) => {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) fail(`${field} must be a list of strings`);
  const xs = (v as unknown[])
    .filter((x): x is string => typeof x === 'string')
    .map((x) => x.trim())
    .filter(Boolean);
  if (xs.length > max) fail(`${field}: at most ${max} items`);
  return xs.map((x) => x.slice(0, chars));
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
    fail(`${field} must be an id from list_projects / list_watches`);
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

async function ownWatch(c: Ctx, watchId: string) {
  const { rows } = await c.db.query(
    `SELECT id FROM watch WHERE id = $1 AND organization_id = $2`,
    [watchId, c.orgId],
  );
  if (!rows[0]) fail('watch not found in this workspace (see list_watches)');
}

/** The watch fields an agent may set; discord webhooks are not reachable from here. */
async function watchFields(
  c: Ctx,
  a: Record<string, unknown>,
  partial: boolean,
): Promise<WatchPatch> {
  const out: WatchPatch = {};
  const has = (k: string) => !partial || a[k] !== undefined;
  if (has('name')) out.name = str(a.name, 'name', G.nameChars);
  if (has('condition'))
    out.condition = str(a.condition, 'condition', G.conditionChars);
  if (has('keywords'))
    out.keywords = list(a.keywords, 'keywords', G.keywords, 60);
  if (has('examples')) out.examples = list(a.examples, 'examples', G.examples);
  if (has('negatives'))
    out.negatives = list(a.negatives, 'negatives', G.negatives);
  if (has('accounts')) {
    const handles = list(a.accounts, 'accounts', WATCH_CONFIG.maxAccounts, 260);
    if (handles.length < WATCH_CONFIG.minAccounts)
      fail('accounts: list at least one handle from search_accounts');
    out.accounts = handles.map((handle) => ({ handle }));
  }
  if (a.minAccounts !== undefined)
    out.minAccounts = int(
      a.minAccounts,
      'minAccounts',
      1,
      out.accounts?.length ?? WATCH_CONFIG.maxAccounts,
    );
  if (a.windowMinutes !== undefined)
    out.windowMinutes = int(
      a.windowMinutes,
      'windowMinutes',
      G.windowMinutesMin,
      G.windowMinutesMax,
    );
  if (a.projectId !== undefined && a.projectId !== null)
    out.projectId = await ownProject(c, uuid(a.projectId, 'projectId'));
  return out;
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
const strings = (description: string) => ({
  type: 'array',
  items: { type: 'string' },
  description,
});

const WATCH_PROPS = {
  name: { type: 'string', description: 'Short name for the watch.' },
  condition: {
    type: 'string',
    description:
      'One plain sentence: what must be happening for an alert (e.g. "several researchers report the same new exploit").',
  },
  keywords: strings(
    'Optional words that almost only appear in on-topic posts (prefilter).',
  ),
  examples: strings(
    'Example posts that SHOULD match (3-20 recommended). Write them like real short posts.',
  ),
  negatives: strings(
    'Close but wrong posts that should NOT match (3-10 recommended).',
  ),
  accounts: strings(
    'Bluesky handles taken from search_accounts results (never guess handles).',
  ),
  projectId: {
    type: 'string',
    description: 'Optional project this watch belongs to.',
  },
  minAccounts: {
    type: 'integer',
    description:
      'Independent accounts needed in one cluster to alert. Default 3.',
  },
  windowMinutes: {
    type: 'integer',
    description: 'Time window for those accounts. Default 60.',
  },
};

const BUCKET = obj(
  {
    name: { type: 'string' },
    description: {
      type: 'string',
      description: 'What headlines belong in this bucket.',
    },
    keywords: strings('3-8 distinctive words or short phrases.'),
    examples: strings(
      '5-20 REAL recent English news headlines that belong (copy them exactly; search the web).',
    ),
    negatives: strings(
      '3-10 real headlines that look close but do NOT belong.',
    ),
  },
  ['name', 'description'],
);

interface Tool extends McpTool {
  run(c: Ctx, a: Record<string, unknown>): Promise<unknown>;
}

const TOOLS: Tool[] = [
  {
    name: 'create_project',
    description:
      'Create a news-monitoring project from a spec YOU write. A project keeps English news headlines (GDELT) that match one of its buckets (sub-topics). ' +
      'Workflow: understand what the user wants from your conversation, search the web for real recent headlines, write 1-8 buckets, call this. ' +
      "Don't ask the user about thresholds or settings: the server embeds your headlines and computes each bucket's match threshold itself. " +
      'Afterwards explain the result in plain words (what each bucket catches, any warnings) and use get_project_status to follow the backfill.',
    inputSchema: obj(
      {
        name: { type: 'string' },
        description: { type: 'string', description: 'One sentence.' },
        backfillDays: {
          type: 'integer',
          description: `Days of history to fetch, default ${SPEC_LIMITS.defaultBackfillDays} (14 days are needed for weekday baselines).`,
        },
        buckets: {
          type: 'array',
          items: BUCKET,
          description: `1-${SPEC_LIMITS.bucketsMax} buckets; each needs >= 3 examples or >= 1 keyword.`,
        },
        allowSimilar: {
          type: 'boolean',
          description:
            'Only after the user confirmed they want a new project although a similar one exists.',
        },
      },
      ['name', 'buckets'],
    ),
    run: (c, a) =>
      createProjectFromSpec(c.orgId, c.userId, a, {
        source: 'user',
        onCreated: c.kick,
        allowSimilar: a.allowSimilar === true,
      }).then(projectSummary),
  },
  {
    name: 'preview_project',
    description:
      'Dry run of a create_project spec against the last 24h of GDELT, nothing saved. Returns estimated headlines/day per bucket, sample hits, near misses, and existing projects on the same topic. ' +
      'Call it before create_project; show the user the numbers; if a similar project exists, offer to edit it instead.',
    inputSchema: obj(
      {
        name: { type: 'string' },
        description: { type: 'string' },
        backfillDays: { type: 'integer' },
        buckets: { type: 'array', items: BUCKET },
      },
      ['name', 'buckets'],
    ),
    run: (c, a) => previewSpec(c.orgId, a),
  },
  {
    name: 'create_project_from_intent',
    description:
      'Fallback for agents that cannot search the web: give one plain-English intent and the server writes the buckets itself (slower, about 1 minute). ' +
      'Prefer create_project when you can find real headlines yourself.',
    inputSchema: obj(
      {
        intent: {
          type: 'string',
          description:
            "What to monitor, in the user's words plus any context you know.",
        },
        backfillDays: { type: 'integer' },
        allowSimilar: { type: 'boolean' },
      },
      ['intent'],
    ),
    run: (c, a) =>
      intentToProject(c.orgId, c.userId, str(a.intent, 'intent', 2000), {
        backfillDays: int(a.backfillDays, 'backfillDays', 1, 365),
        onCreated: c.kick,
        allowSimilar: a.allowSimilar === true,
      }).then(projectSummary),
  },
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
  {
    name: 'search_accounts',
    description:
      'Search real Bluesky accounts (handle, followers, posts, account age). Step 1 of setting up a watch: search a few queries, pick credible accounts ' +
      '(real people/orgs with history, not brand-new or empty ones), then preview_watch with their handles.',
    inputSchema: obj(
      {
        query: { type: 'string' },
        limit: {
          type: 'integer',
          description: `1-${G.searchLimitMax}, default 10.`,
        },
      },
      ['query'],
    ),
    run: (c, a) =>
      c.watches.searchAccounts(
        str(a.query, 'query', 100),
        int(a.limit, 'limit', 1, G.searchLimitMax, 10),
      ),
  },
  {
    name: 'preview_watch',
    description:
      "Step 2: dry run of a watch spec on the accounts' real posts from the last N hours: which clusters would have formed and which would have reached minAccounts. " +
      'No alerts, nothing saved. Use it to tune examples/negatives/accounts, then create_watch. Summarise the preview for the user in plain words.',
    inputSchema: obj(
      {
        ...WATCH_PROPS,
        hours: {
          type: 'integer',
          description: `1-${G.previewHoursMax}, default ${G.previewHoursDefault}.`,
        },
      },
      ['name', 'condition', 'accounts'],
    ),
    run: async (c, a) => {
      const f = await watchFields(c, a, false);
      const hours = int(
        a.hours,
        'hours',
        1,
        G.previewHoursMax,
        G.previewHoursDefault,
      );
      const r = await c.watches.previewWatch(
        { ...(f as WatchSpec), organizationId: c.orgId },
        hours,
      );
      return {
        ...r,
        clusters: r.clusters.slice(0, 10),
        clustersTotal: r.clusters.length,
      };
    },
  },
  {
    name: 'create_watch',
    description:
      'Step 3: save the watch. It then alerts live when minAccounts independent accounts post about the condition within windowMinutes. ' +
      "Handles are checked against Bluesky; if some don't resolve the call fails and names them. The threshold is computed from your examples/negatives. " +
      "Don't ask the user about settings; explain what will trigger an alert.",
    inputSchema: obj(WATCH_PROPS, ['name', 'condition', 'accounts']),
    run: async (c, a) => {
      const f = await watchFields(c, a, false);
      const r = await c.watches.createWatch({
        ...(f as WatchSpec),
        organizationId: c.orgId,
        createdBy: c.userId,
      });
      return {
        watchId: r.id,
        threshold: Math.round(r.threshold * 1000) / 1000,
        accounts: r.accounts,
      };
    },
  },
  {
    name: 'update_watch',
    description:
      'Change a watch: pass only the fields to change (lists replace the old ones). Use resume: true to reactivate a paused watch.',
    inputSchema: obj(
      {
        watchId: { type: 'string' },
        ...WATCH_PROPS,
        resume: { type: 'boolean' },
      },
      ['watchId'],
    ),
    run: async (c, a) => {
      const id = uuid(a.watchId, 'watchId');
      await ownWatch(c, id);
      const patch = await watchFields(c, a, true);
      if (a.resume === true) patch.status = 'active';
      return watchView(await c.watches.updateWatch(id, patch));
    },
  },
  {
    name: 'pause_watch',
    description:
      'Stop a watch from alerting (update_watch with resume: true turns it back on).',
    inputSchema: obj({ watchId: { type: 'string' } }, ['watchId']),
    run: async (c, a) => {
      const id = uuid(a.watchId, 'watchId');
      await ownWatch(c, id);
      return watchView(await c.watches.pauseWatch(id));
    },
  },
  {
    name: 'delete_watch',
    description:
      'Delete a watch and its alerts for good. Confirm with the user first.',
    inputSchema: obj({ watchId: { type: 'string' } }, ['watchId']),
    run: async (c, a) => {
      const id = uuid(a.watchId, 'watchId');
      await ownWatch(c, id);
      await c.watches.deleteWatch(id);
      return { deleted: id };
    },
  },
  {
    name: 'list_watches',
    description:
      "The workspace's watches with status, account count and last alert time.",
    inputSchema: obj({}),
    run: async (c) =>
      (await c.watches.listWatches(c.orgId)).map((w) => ({
        watchId: w.id,
        name: w.name,
        condition: w.condition,
        status: w.status,
        projectId: w.project_id,
        accounts: w.account_count,
        minAccounts: w.min_accounts,
        windowMinutes: w.window_minutes,
        threshold: w.threshold,
        lastAlertAt: w.last_alert_at,
      })),
  },
  {
    name: 'get_alerts',
    description:
      'Recent alerts with evidence posts, for one watch or (no watchId) every watch in the workspace.',
    inputSchema: obj({
      watchId: { type: 'string' },
      limit: { type: 'integer', description: `1-${G.alertsMax}, default 20.` },
    }),
    run: async (c, a) => {
      const limit = int(a.limit, 'limit', 1, G.alertsMax, 20);
      if (a.watchId !== undefined) {
        const id = uuid(a.watchId, 'watchId');
        await ownWatch(c, id);
        return c.watches.getAlerts(id, limit);
      }
      const { rows } = await c.db.query<Record<string, unknown>>(
        `SELECT al.*, w.name AS watch_name FROM watch_alert al JOIN watch w ON w.id = al.watch_id
          WHERE w.organization_id = $1 ORDER BY al.created_at DESC LIMIT $2`,
        [c.orgId, limit],
      );
      return rows;
    },
  },
];

function projectSummary(s: Awaited<ReturnType<typeof createProjectFromSpec>>) {
  const lines = s.buckets.map(
    (b) =>
      `- ${b.name}: ${b.examples} examples, ${b.negatives} negatives, threshold ${b.threshold}` +
      (b.keywords.length ? `, keywords ${b.keywords.join(', ')}` : ''),
  );
  const warn = s.warnings.length ? `\nWarnings: ${s.warnings.join('; ')}` : '';
  return {
    ...s,
    summary: `Created "${s.name}" (${s.buckets.length} buckets), backfilling ${s.backfillDays} days.\n${lines.join('\n')}${warn}`,
  };
}

const watchView = (w: Record<string, unknown>) => ({
  watchId: w.id,
  name: w.name,
  condition: w.condition,
  status: w.status,
  minAccounts: w.min_accounts,
  windowMinutes: w.window_minutes,
  threshold: w.threshold,
});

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
