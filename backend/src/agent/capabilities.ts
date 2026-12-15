/**
 * What the conversational agent can do, as native tools. Each capability has a JSON schema the
 * model sees, a flag saying whether its results are evidence (headlines the answer must cite),
 * and a handler that runs in this process.
 *
 * The 8 read tools of research/tools.ts are exposed as they are, through the turn's citation
 * Registry: names in the arguments (story-A, line-B) are resolved to ids, and the result is
 * presented with numbered headlines, letter names and no URLs, exactly as the researcher shows
 * them. The step budget lives here too: the CLI has no turn limit, so a call past the budget is
 * refused with "answer now".
 */
import { AREAS, Area, rulesFor } from './rules';
import { SEARCH_LIMIT } from './rules/core';
import { Registry } from './citations';
import { runTool, ToolCtx } from '../research/tools';
import { setSessionProject } from './sessions';
import { runLabel } from '../labels/run';
import { VISIBLE_SQL } from '../projects/visibility';
import { searchCorpus } from '../storage/search';

export interface CallTrace {
  tool: string;
  args: unknown;
  ms: number;
  error?: string;
  /** Characters of the result before any cut. */
  chars?: number;
  truncated?: boolean;
  /** The text the model was shown (for the admin chat log; never sent to clients). */
  result?: string;
}

/** What a reply shows inline: search results as a table, or (older replies) a project chart. */
export type ChartSpec = ProjectChart | HeadlineTable;

/** One searchNews call's results, stored whole with the reply so the table and its CSV export
 * survive the corpus rolling past them. */
export interface HeadlineTable {
  panel: 'headlines';
  /** The question as searched, without its time phrase. */
  topic: string;
  days: number;
  from: string;
  to: string;
  rows: HeadlineRow[];
}

export interface HeadlineRow {
  /** Citation number: [n] in the reply is this row. */
  n: number;
  title: string;
  outlet: string;
  url: string;
  publishedAt: string;
  /** Articles that ran this headline. */
  copies: number;
  /** Similarity to the question, 0 to 1. */
  match: number;
}

/** A project chart: which panel, over which window (or which story). */
export interface ProjectChart {
  panel:
    | 'momentum'
    | 'anomaly'
    | 'events'
    | 'entities'
    | 'geography'
    | 'sources'
    | 'lifecycle'
    | 'story';
  /** Analytics window (24h | 3d | 7d | 14d | 30d | all). */
  range?: string;
  /** The story's uuid (panel story). */
  storyId?: string;
}

/** One agent turn's state, shared by every tool call of the turn. */
export interface TurnCtx {
  tools: ToolCtx;
  reg: Registry;
  /** Tool calls allowed in this turn. */
  maxCalls: number;
  /** A tool result longer than this is cut (the model is told). */
  maxResultChars: number;
  trace: CallTrace[];
  /** Called after each tool call (progress for scripts and streams). */
  onCall?: (c: CallTrace) => void;
  /** Background planning jobs of the session (steward turns only). */
  kitchen?: KitchenHandle;
  /** Charts the turn's chart tools produced, in call order (shown inline with the reply). */
  charts?: ChartSpec[];
  /** Called as soon as a chart tool returns (streams the chart before the text is done). */
  onChart?: (c: ChartSpec) => void;
  /** Set by switchProject: the project the client should move the chat to. */
  switchTo?: { id: string; name: string };
  /** The workspace and session of a steward turn (project tools). tools.projectId is '' when the
   * session has no project yet. */
  workspace?: { orgId: string; sessionId: string };
}

/** What the steward's planning tools reach: the session's jobs (agent/kitchen.ts). */
export interface KitchenHandle {
  start(brief: string): Promise<string>;
  status(): Promise<string>;
  get(id: string): Promise<string>;
  cancel(id: string): Promise<string>;
  /** Builds the watcher from a done job's plan. */
  create(jobId: string): Promise<string>;
}

export interface Capability {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  /** Results are headlines: an answer that uses them is held to the citation check. */
  evidence: boolean;
  run(t: TurnCtx, args: Record<string, unknown>): Promise<string>;
}

export const AGENT_TOOL_CONFIG = {
  maxCalls: 16,
  maxResultChars: 20_000,
};

const DAY = { type: 'string', description: 'UTC day, YYYY-MM-DD' };
const NAME = (what: string) => ({
  type: 'string',
  description: `${what} name from an earlier result, e.g. ${what === 'story' ? 'story-A' : 'line-A'}`,
});
const INT = (d: string) => ({ type: 'integer', description: d });
const obj = (properties: Record<string, unknown>, required: string[] = []) => ({
  type: 'object',
  properties,
  ...(required.length ? { required } : {}),
  additionalProperties: false,
});

/** A read tool of research/tools.ts, presented through the Registry. */
function readTool(
  name: string,
  description: string,
  inputSchema: Record<string, unknown>,
): Capability {
  return {
    name,
    description,
    inputSchema,
    evidence: true,
    async run(t, args) {
      const result = await runTool(t.tools, name, t.reg.resolveArgs(args));
      let text = JSON.stringify(t.reg.present(result) ?? null);
      const chars = text.length;
      if (chars > t.maxResultChars)
        text =
          text.slice(0, t.maxResultChars) +
          ` …[result cut: ${chars} characters; narrow the call or page with limit/offset]`;
      t.reg.markShown(text);
      return text;
    },
  };
}

export const CAPABILITIES: Capability[] = [
  readTool(
    'searchHeadlines',
    'Search original headlines. Each result has n (its citation number), title, outlet, ts, story, label, confidence, ' +
      'counted (true = counted as an incident headline), copies and outletCount (near-identical copies by other outlets). ' +
      '"matching" is how many headlines pass the filters. query is free text ranked by meaning and by words (sim, words); ' +
      'without query, results are oldest first, so page with offset. A search for something absent returns weak hits or none: read sim.',
    obj({
      query: { type: 'string', description: 'free text' },
      from: DAY,
      to: DAY,
      place: { type: 'string', description: 'substring of a place name' },
      org: { type: 'string', description: 'substring of an organisation name' },
      outlet: {
        type: 'string',
        description: "substring of the outlet's domain",
      },
      label: { type: 'string', enum: ['incident', 'commentary'] },
      limit: INT('default 20, max 50'),
      offset: INT('for paging'),
    }),
  ),
  readTool(
    'getStory',
    'One story (automatic cluster of headlines about the same event): its headlines oldest first (copy:true marks near copies), ' +
      'outlets, places, orgs, first/last seen, its label, the storylines it is in, stories merged into it.',
    obj(
      {
        id: NAME('story'),
        limit: INT('headlines per page'),
        offset: INT('for paging'),
      },
      ['id'],
    ),
  ),
  readTool(
    'listStorylines',
    'Storylines (situations made of incident stories) with their latest counts and trend.',
    obj({}),
  ),
  readTool(
    'getStorylineHistory',
    'A storyline day by day: counts, trend (normal / new / escalating), incident stories that began each day (newest 5), ' +
      'runs of days with the same trend, how many alert slices touched its stories (alerts:true lists them).',
    obj({ id: NAME('storyline'), alerts: { type: 'boolean' } }, ['id']),
  ),
  readTool(
    'getDay',
    'One day: storyline rows, alerts and incident stories first seen that day. Alerts are "project" scope (a volume spike, ' +
      'no story) or "story" scope (one story\'s burst; fired or suppressed with a reason). A fired alert counts 15-minute slices.',
    obj({ date: DAY }, ['date']),
  ),
  readTool(
    'dailyCounts',
    'Per day: headlines, near copies, incident headlines, incident stories begun, alerts fired / suppressed.',
    obj({ from: DAY, to: DAY }),
  ),
  readTool(
    'listIncidents',
    'EVERY incident story first seen in the range, oldest first, one line each (earliest headline, reason, headlines, outlets, ' +
      'first/last seen). Complete, not ranked: use it for "what happened", "list all", timelines and counts, then open stories with ' +
      'getStory. contains = substring any headline must have. "total" says whether to page with offset. Several stories can be ' +
      'the same real event reported separately.',
    obj({
      from: DAY,
      to: DAY,
      contains: { type: 'string' },
      limit: INT('page size'),
      offset: INT('for paging'),
    }),
  ),
  readTool(
    'listEntities',
    'Places, organisations or outlets with how many stories and incident stories carry them. Names are raw GDELT strings (noisy). ' +
      'To find what an actor is linked to, search headlines with org=/place= and read them.',
    obj(
      {
        type: { type: 'string', enum: ['place', 'org', 'outlet'] },
        contains: { type: 'string' },
        limit: INT('max names'),
      },
      ['type'],
    ),
  ),
];

/** A research label (labels/registry.ts) as a tool: the code counts and ranks, the model gets
 * a few KB of figures and story names (story-A) to open with getStory, never the headlines in
 * bulk. Not evidence: the headlines the answer cites come from the read tools. */
function chartTool(
  label: string,
  description: string,
  properties: Record<string, unknown> = {},
): Capability {
  return {
    name: `chart_${label}`,
    description,
    inputSchema: obj(properties),
    evidence: false,
    async run(t, args) {
      if (!t.tools.projectId)
        throw new Error('no project is selected: switch to one first');
      const params = t.reg.resolveArgs(args) as Record<string, unknown>;
      const result = await runLabel(
        t.tools.pool,
        t.tools.projectId,
        label,
        params,
      );
      const chart = chartFor(label, params);
      if (
        chart &&
        !t.charts?.some(
          (c) =>
            c.panel !== 'headlines' &&
            c.panel === chart.panel &&
            c.range === chart.range &&
            c.storyId === chart.storyId,
        )
      ) {
        (t.charts ??= []).push(chart);
        t.onChart?.(chart);
      }
      let text = JSON.stringify(t.reg.present(storyIds(result)) ?? null);
      if (text.length > t.maxResultChars)
        text = text.slice(0, t.maxResultChars) + ' …[result cut]';
      return text;
    },
  };
}

/** Searches the corpus for the chat, logs the query against the workspace, numbers the headlines
 * in the session's registry, and returns them as a table. */
export async function searchTable(
  db: ToolCtx['pool'],
  orgId: string | undefined,
  reg: Registry,
  question: string,
  o: { days?: number; k: number },
): Promise<{ table: HeadlineTable; shown: { n: number }[] }> {
  const r = await searchCorpus(question, o);
  if (r.query_id && orgId)
    await db.query(
      `UPDATE corpus_query SET organization_id = $2, source = 'chat' WHERE id = $1`,
      [r.query_id, orgId],
    );
  if (r.error) throw new Error(`the search failed: ${r.error}`);
  const shown = reg.present(
    r.results.map((h) => ({
      url: h.url,
      title: h.title,
      outlet: h.source,
      ts: h.published_at,
      copies: h.copies,
    })),
  ) as { n: number }[];
  return {
    shown,
    table: {
      panel: 'headlines',
      topic: r.topic,
      days: r.days,
      from: r.from,
      to: r.to,
      rows: r.results.map((h, i) => ({
        n: shown[i].n,
        title: h.title,
        outlet: h.source,
        url: h.url,
        publishedAt: h.published_at,
        copies: h.copies,
        match: h.cosine,
      })),
    },
  };
}

/** The steward's one tool: the shared 15-day headline corpus. The user gets the rows as a table
 * (with CSV export); the model gets the same rows numbered, to write a short cited summary. */
export const SEARCH_CAPABILITIES: Capability[] = [
  {
    name: 'searchNews',
    description:
      'Search the last 15 days of English news headlines worldwide, all topics, by meaning. The user sees the results as a ' +
      'table under your reply, with a CSV export. Results are the closest headlines, best first, so the tail can be off topic: ' +
      'read the titles. Each has n (its citation number), title, outlet, ts and copies (articles that ran it).',
    inputSchema: obj(
      {
        question: {
          type: 'string',
          description:
            'what to find, in plain English and complete on its own, e.g. "tanker attacks near Fujairah". No dates: use days',
        },
        days: INT('look back this many days, 1 to 15 (default 15)'),
        limit: INT(
          `headlines to return, default ${SEARCH_LIMIT.default}, max ${SEARCH_LIMIT.max}`,
        ),
      },
      ['question'],
    ),
    evidence: true,
    async run(t, a) {
      const question = (typeof a.question === 'string' ? a.question : '')
        .trim()
        .slice(0, 300);
      if (question.length < 3) throw new Error('question is too short');
      const limit = Math.round(Number(a.limit)) || SEARCH_LIMIT.default;
      const { table, shown } = await searchTable(
        t.tools.pool,
        t.workspace?.orgId,
        t.reg,
        question,
        {
          days: Number(a.days) || undefined,
          k: Math.min(SEARCH_LIMIT.max, Math.max(1, limit)),
        },
      );
      // a retry after a failed citation check can run the same search again
      const again = t.charts?.some(
        (c) =>
          c.panel === 'headlines' &&
          c.topic === table.topic &&
          c.days === table.days &&
          c.rows.length === table.rows.length,
      );
      if (table.rows.length && !again) {
        (t.charts ??= []).push(table);
        t.onChart?.(table);
      }
      const text = JSON.stringify(
        t.reg.present({ days: table.days, returned: shown.length }),
      ).replace(/}$/, `,"headlines":${JSON.stringify(shown)}}`);
      t.reg.markShown(text);
      return text;
    },
  },
];

const PANEL: Record<string, ProjectChart['panel']> = {
  B3: 'momentum',
  CHAIN_unusual_today: 'anomaly',
  CHAIN_escalation: 'events',
  A4: 'events',
  A8: 'entities',
  A7: 'geography',
  A9: 'sources',
  B2: 'lifecycle',
  C_story_chart: 'story',
};
/** Each label's default window when the model gives none (labels/registry.ts). */
const DEFAULT_RANGE: Record<string, string> = {
  B3: '7d',
  CHAIN_unusual_today: '24h',
  B2: '7d',
};

/** The app panel that draws what a chart label computed. */
function chartFor(
  label: string,
  params: Record<string, unknown>,
): ProjectChart | null {
  const panel = PANEL[label];
  if (!panel) return null;
  if (panel === 'story')
    return typeof params.story_id === 'string' && UUID.test(params.story_id)
      ? { panel, storyId: params.story_id }
      : null;
  const r =
    typeof params.time_range === 'string'
      ? params.time_range
      : (DEFAULT_RANGE[label] ?? '7d');
  return { panel, range: r === 'today' ? '24h' : r };
}

/** Labels key a story's uuid as id; the registry names an id a storyline, so call it story. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function storyIds(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(storyIds);
  if (!v || typeof v !== 'object') return v;
  return Object.fromEntries(
    Object.entries(v).map(([k, x]) => [
      k === 'id' && typeof x === 'string' && UUID.test(x) ? 'story' : k,
      storyIds(x),
    ]),
  );
}

const RANGE = {
  type: 'string',
  enum: ['today', '24h', '3d', '7d', '14d', '30d', 'all'],
  description: "time window ending at the project's latest headline",
};

/** Charts that point somewhere: each returns stories, names or hours to read next. */
export const CHART_CAPABILITIES: Capability[] = [
  chartTool(
    'B3',
    'Which stories are biggest right now: active stories ranked by headlines in the last 24h, with growth and whether each is dominant, cooling, emerging or fading. Use for "what is going on", "what is big". Open the top ones with getStory.',
  ),
  chartTool(
    'CHAIN_unusual_today',
    'Unusual hours today: spikes or drops in headline volume against the expected level, and the stories behind the top spike. Use for "anything unusual", "why the jump".',
  ),
  chartTool(
    'CHAIN_escalation',
    'Is it escalating: new incidents, headline volume, the top country\'s share and the coverage mix, each now vs the period before with an up / flat / down flag, plus 5 incident headlines. Use for "is it getting worse", "escalating".',
    { time_range: RANGE },
  ),
  chartTool(
    'A8',
    'Who is involved: organisations, people and places named most, how that changed, and which appear together. Use for "who", "which actors". Then searchHeadlines with org= or place= to read.',
    {
      time_range: RANGE,
      entity: { type: 'string', description: 'focus on one name' },
    },
  ),
  chartTool(
    'A7',
    'Where: countries and places named most, and which are rising against the period before. Use for "where", "which countries". Then searchHeadlines with place= to read.',
    {
      time_range: RANGE,
      location: { type: 'string', description: 'focus on one place' },
    },
  ),
  chartTool(
    'A4',
    'Incidents over time: new incidents, continuing incidents and commentary per period, and by type. Use for "how many incidents", "is it picking up".',
    { time_range: RANGE },
  ),
  chartTool(
    'B2',
    'Story lifecycle: the top stories\' headlines over time and whether each is emerging, growing, peaking or fading. Use for "how did this develop", "what drove the coverage".',
    { time_range: RANGE },
  ),
  chartTool(
    'A9',
    'Sources: publishers by volume, who reports first, and how far coverage spreads. Use for "who is reporting this", "which outlets".',
    { time_range: RANGE },
  ),
  chartTool(
    'C_story_chart',
    'One story over time: its headlines per hour and its phase. Use when the user asks about one story; then getStory to read it.',
    {
      story_id: {
        type: 'string',
        description: 'story name from an earlier result, e.g. story-A',
      },
    },
  ),
  chartTool(
    'B6',
    'Related stories: stories close in content; with story_id, the ones most like it, earlier, at the same time or later. Use for "anything similar", "what led to this".',
    {
      story_id: {
        type: 'string',
        description: 'story name from an earlier result, e.g. story-A',
      },
    },
  ),
];

const kitchen = (t: TurnCtx) => {
  if (!t.kitchen) throw new Error('planning is not available here');
  return t.kitchen;
};

/** The steward's tools for planning a watcher in the background (agent/planner.ts). */
export const PLAN_CAPABILITIES: Capability[] = [
  {
    name: 'planWatcher',
    description:
      'Once you know who the user is, what they want watched, where and why, hand a short brief to the planner. ' +
      'It works in the background (about a minute) while you keep talking: it picks the angles to watch, reads the last 15 days of news ' +
      'and writes the user an explanation. Returns the job id. The brief must stand on its own: who they are, what to watch, where, why, ' +
      'and anything they asked to add, drop or change.',
    inputSchema: obj(
      {
        brief: {
          type: 'string',
          description:
            'who the user is, what to watch, where, and why; 2 to 6 plain sentences',
        },
      },
      ['brief'],
    ),
    evidence: false,
    run: (t, a) => kitchen(t).start(String(a.brief ?? '')),
  },
  {
    name: 'planStatus',
    description:
      'The planning jobs of this conversation: id, status (queued, running, done, failed, cancelled), how long.',
    inputSchema: obj({}),
    evidence: false,
    run: (t) => kitchen(t).status(),
  },
  {
    name: 'getPlan',
    description:
      "A finished planning job's message for the user, to show as written, and its plan (for you only).",
    inputSchema: obj({ id: { type: 'string', description: 'job id' } }, ['id']),
    evidence: false,
    run: (t, a) => kitchen(t).get(String(a.id ?? '')),
  },
  {
    name: 'create_watcher',
    description:
      "Set up the watcher from a finished planning job's plan. Call it only after the user said yes to setting it up.",
    inputSchema: obj(
      {
        jobId: {
          type: 'string',
          description: 'the planning job whose plan to use',
        },
      },
      ['jobId'],
    ),
    evidence: false,
    run: (t, a) => kitchen(t).create(String(a.jobId ?? '')),
  },
  {
    name: 'cancelPlan',
    description: 'Stop a queued or running planning job.',
    inputSchema: obj({ id: { type: 'string', description: 'job id' } }, ['id']),
    evidence: false,
    run: (t, a) => kitchen(t).cancel(String(a.id ?? '')),
  },
];

const workspace = (t: TurnCtx) => {
  if (!t.workspace) throw new Error('workspace tools are not available here');
  return t.workspace;
};

/** The steward's workspace tools: the projects, switching, and the current project's goal
 * (setProjectGoal only while a project is selected). */
export const PROJECT_CAPABILITIES: Capability[] = [
  {
    name: 'listProjects',
    description:
      'The projects of this workspace: id, name, status (draft, paused, collecting) and research goal. Marks the current one.',
    inputSchema: obj({}),
    evidence: false,
    run: async (t) => {
      const { rows } = await t.tools.pool.query(
        `SELECT p.id, p.name, p.description, p.launched_at, p.fetch_paused
           FROM project p
          WHERE p.archived_at IS NULL AND ${VISIBLE_SQL('p', '$1')}
          ORDER BY p.created_at DESC`,
        [workspace(t).orgId],
      );
      if (!rows.length) return 'no projects in this workspace yet';
      return rows
        .map(
          (r) =>
            `- ${r.name} (id ${r.id})${r.id === t.tools.projectId ? ' [CURRENT]' : ''}: ` +
            `${!r.launched_at ? 'draft' : r.fetch_paused ? 'paused' : 'collecting'}; goal: ${r.description?.trim() || 'not set'}`,
        )
        .join('\n');
    },
  },
  {
    name: 'switchProject',
    description:
      "Move this chat to a project of the workspace (by id from listProjects). The user's next messages are about that " +
      'project; your tools still read the current one (or none) in this turn, so do not answer about the new project now.',
    inputSchema: obj(
      {
        projectId: {
          type: 'string',
          description: 'project id from listProjects',
        },
      },
      ['projectId'],
    ),
    evidence: false,
    run: async (t, a) => {
      const id = String(a.projectId ?? '');
      const w = workspace(t);
      const { rows } = await t.tools.pool.query(
        `SELECT id, name FROM project p WHERE id::text = $1 AND archived_at IS NULL AND ${VISIBLE_SQL('p', '$2')}`,
        [id, w.orgId],
      );
      if (!rows[0])
        throw new Error('no such project in this workspace: call listProjects');
      await setSessionProject(t.tools.pool, w.sessionId, rows[0].id);
      t.switchTo = { id: rows[0].id, name: rows[0].name };
      return `Switching the chat to "${rows[0].name}" once this reply is shown. Tell the user.`;
    },
  },
  {
    name: 'loadRules',
    description:
      'Load your rules for an area the conversation moved into: insights (the news inside the current project). ' +
      'Follow what it returns.',
    inputSchema: obj({ area: { type: 'string', enum: AREAS } }, ['area']),
    evidence: false,
    run: async (t, a) => {
      const area = String(a.area) as Area;
      if (!AREAS.includes(area))
        throw new Error(`area is one of ${AREAS.join(', ')}`);
      if (area === 'insights' && !t.tools.projectId)
        return 'No project is open in this chat, so there is no news to read. Offer to switch to one (listProjects, switchProject).';
      return rulesFor(area, 'the project named in your other rules');
    },
  },
  {
    name: 'setProjectGoal',
    description:
      'Save the research goal of the CURRENT project: one to three sentences on what the user wants to learn or decide from ' +
      "this news (replaces the old goal). Only with the user's words or their clear yes to your wording.",
    inputSchema: obj(
      { goal: { type: 'string', description: 'the research goal' } },
      ['goal'],
    ),
    evidence: false,
    run: async (t, a) => {
      const goal = String(a.goal ?? '')
        .trim()
        .slice(0, 1000);
      if (!goal) throw new Error('goal is empty');
      if (!t.tools.projectId)
        throw new Error('no project is selected: switch to one first');
      await t.tools.pool.query(
        'UPDATE project SET description = $1, updated_at = now() WHERE id = $2',
        [goal, t.tools.projectId],
      );
      return 'Goal saved.';
    },
  },
];

/** Runs one capability for the model: budget, trace and errors as text the model can read. */
export async function callCapability(
  t: TurnCtx,
  caps: Capability[],
  name: string,
  args: unknown,
): Promise<{ text: string; isError: boolean }> {
  const a = (
    args && typeof args === 'object' && !Array.isArray(args) ? args : {}
  ) as Record<string, unknown>;
  const t0 = Date.now();
  const done = (c: CallTrace) => {
    t.trace.push(c);
    t.onCall?.(c);
  };
  const cap = caps.find((c) => c.name === name);
  if (!cap) {
    const error = `unknown tool "${name}"`;
    done({ tool: name, args: a, ms: 0, error });
    return { text: error, isError: true };
  }
  if (t.trace.length >= t.maxCalls) {
    const error = `tool budget of ${t.maxCalls} calls used: answer now from what you have, and say what you could not check`;
    done({ tool: name, args: a, ms: 0, error });
    return { text: error, isError: true };
  }
  try {
    const text = await cap.run(t, a);
    done({
      tool: name,
      args: a,
      ms: Date.now() - t0,
      chars: text.length,
      truncated: text.includes('…[result cut'),
      result: text,
    });
    return { text, isError: false };
  } catch (e) {
    const error = (e as Error).message;
    done({ tool: name, args: a, ms: Date.now() - t0, error });
    return { text: error, isError: true };
  }
}

/** True when the turn called a tool whose results are evidence. */
export const usedEvidence = (t: TurnCtx, caps: Capability[]) =>
  t.trace.some(
    (c) => !c.error && caps.find((x) => x.name === c.tool)?.evidence,
  );

/** The turn's capabilities as an MCP handler (what the CLI sees and calls). */
export const mcpHandler = (t: TurnCtx, caps: Capability[] = CAPABILITIES) => ({
  tools: caps.map(({ name, description, inputSchema }) => ({
    name,
    description,
    inputSchema,
  })),
  call: (name: string, args: unknown) => callCapability(t, caps, name, args),
});
