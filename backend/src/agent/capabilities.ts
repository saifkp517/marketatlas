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
import { Registry } from './citations';
import { runTool, ToolCtx } from '../research/tools';
import { setSessionProject } from './sessions';

export interface CallTrace {
  tool: string;
  args: unknown;
  ms: number;
  error?: string;
  /** Characters of the result before any cut. */
  chars?: number;
  truncated?: boolean;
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
  /** Background research of the session (steward turns only). */
  kitchen?: KitchenHandle;
  /** Set by switchProject: the project the client should move the chat to. */
  switchTo?: { id: string; name: string };
  /** The workspace and session of a steward turn (project tools). tools.projectId is '' when the
   * session has no project yet. */
  workspace?: { orgId: string; sessionId: string };
}

/** What the steward's research tools reach: the session's jobs (agent/kitchen.ts). */
export interface KitchenHandle {
  start(question: string): Promise<string>;
  status(): Promise<string>;
  get(id: string): Promise<string>;
  cancel(id: string): Promise<string>;
  propose(spec: Record<string, unknown>): Promise<string>;
  launch(projectId: string): Promise<string>;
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
const NAME = (what: string) => ({ type: 'string', description: `${what} name from an earlier result, e.g. ${what === 'story' ? 'story-A' : 'line-A'}` });
const INT = (d: string) => ({ type: 'integer', description: d });
const obj = (properties: Record<string, unknown>, required: string[] = []) => ({
  type: 'object',
  properties,
  ...(required.length ? { required } : {}),
  additionalProperties: false,
});

/** A read tool of research/tools.ts, presented through the Registry. */
function readTool(name: string, description: string, inputSchema: Record<string, unknown>): Capability {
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
      outlet: { type: 'string', description: "substring of the outlet's domain" },
      label: { type: 'string', enum: ['incident', 'commentary'] },
      limit: INT('default 20, max 50'),
      offset: INT('for paging'),
    }),
  ),
  readTool(
    'getStory',
    'One story (automatic cluster of headlines about the same event): its headlines oldest first (copy:true marks near copies), ' +
      'outlets, places, orgs, first/last seen, its label, the storylines it is in, stories merged into it.',
    obj({ id: NAME('story'), limit: INT('headlines per page'), offset: INT('for paging') }, ['id']),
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
    obj({ from: DAY, to: DAY, contains: { type: 'string' }, limit: INT('page size'), offset: INT('for paging') }),
  ),
  readTool(
    'listEntities',
    'Places, organisations or outlets with how many stories and incident stories carry them. Names are raw GDELT strings (noisy). ' +
      'To find what an actor is linked to, search headlines with org=/place= and read them.',
    obj({ type: { type: 'string', enum: ['place', 'org', 'outlet'] }, contains: { type: 'string' }, limit: INT('max names') }, ['type']),
  ),
];

const kitchen = (t: TurnCtx) => {
  if (!t.kitchen) throw new Error('research is not available here');
  return t.kitchen;
};

/** The steward's tools for background research (the chef). Not evidence: a relayed report
 * cites [n] of the session registry, and a reply with [n] is checked anyway. */
export const RESEARCH_CAPABILITIES: Capability[] = [
  {
    name: 'startResearch',
    description:
      'Hand a research question to the researcher, who works in the background (often 30 seconds to a few minutes) ' +
      'while you keep talking with the user. Returns the job id. The question must stand on its own.',
    inputSchema: obj({ question: { type: 'string', description: 'self-contained research question' } }, ['question']),
    evidence: false,
    run: (t, a) => kitchen(t).start(String(a.question ?? '')),
  },
  {
    name: 'researchStatus',
    description: 'The research jobs of this conversation: id, question, status (queued, running, done, failed, cancelled), how long.',
    inputSchema: obj({}),
    evidence: false,
    run: (t) => kitchen(t).status(),
  },
  {
    name: 'getResearch',
    description: 'The report of a finished research job, with its [n] citations and Gaps line, to relay to the user as written.',
    inputSchema: obj({ id: { type: 'string', description: 'job id' } }, ['id']),
    evidence: false,
    run: (t, a) => kitchen(t).get(String(a.id ?? '')),
  },
  {
    name: 'cancelResearch',
    description: 'Stop a queued or running research job.',
    inputSchema: obj({ id: { type: 'string', description: 'job id' } }, ['id']),
    evidence: false,
    run: (t, a) => kitchen(t).cancel(String(a.id ?? '')),
  },
  {
    name: 'proposeProject',
    description:
      'Start drafting a NEW monitoring project (a news feed that keeps English headlines matching its topic buckets). In the background the ' +
      'researcher searches the web, writes the buckets with real example headlines, dry-runs them on the last day of news and saves an ' +
      'unlaunched draft; nothing is fetched. Its summary (volume per bucket, sample hits, similar existing projects) arrives as a research update. ' +
      'Ask the user first what to watch (topics) if unclear; region, example headlines and days of history are optional.',
    inputSchema: obj(
      {
        name: { type: 'string', description: 'short project name' },
        description: { type: 'string', description: 'the goal: what the user wants to learn from this news, one or two sentences' },
        topics: { type: 'string', description: 'what to watch: events, actors, markets, in the user\'s words plus context you know' },
        angles: { type: 'array', items: { type: 'string' }, description: 'the kinds of news the user picked, 2 to 5 (these become the buckets)' },
        exclude: { type: 'array', items: { type: 'string' }, description: 'close but unwanted news to leave out (optional)' },
        region: { type: 'string', description: 'where, if the user named a place (optional)' },
        examples: { type: 'array', items: { type: 'string' }, description: 'headlines the user gave as examples (optional)' },
        backfillDays: { type: 'integer', description: 'days of history to fetch on launch; default 15 (charts need 14)' },
      },
      ['name', 'topics'],
    ),
    evidence: false,
    run: (t, a) => kitchen(t).propose(a),
  },
  {
    name: 'launchProject',
    description:
      'Launch a drafted project: its buckets are saved and fetching starts. Only after the user saw the draft summary and said yes ' +
      'to launching it in a later message. Refused otherwise.',
    inputSchema: obj({ projectId: { type: 'string', description: 'the draft project id from its summary' } }, ['projectId']),
    evidence: false,
    run: (t, a) => kitchen(t).launch(String(a.projectId ?? '')),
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
    description: 'The projects of this workspace: id, name, status (draft, paused, collecting) and research goal. Marks the current one.',
    inputSchema: obj({}),
    evidence: false,
    run: async (t) => {
      const { rows } = await t.tools.pool.query(
        `SELECT p.id, p.name, p.description, p.launched_at, p.fetch_paused
           FROM project p
          WHERE p.archived_at IS NULL AND p.organization_id = $1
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
      'Move this chat to a project of the workspace (by id from listProjects). The user\'s next messages are about that ' +
      'project; your tools still read the current one (or none) in this turn, so do not answer about the new project now.',
    inputSchema: obj({ projectId: { type: 'string', description: 'project id from listProjects' } }, ['projectId']),
    evidence: false,
    run: async (t, a) => {
      const id = String(a.projectId ?? '');
      const w = workspace(t);
      const { rows } = await t.tools.pool.query(
        `SELECT id, name FROM project WHERE id::text = $1 AND archived_at IS NULL AND organization_id = $2`,
        [id, w.orgId],
      );
      if (!rows[0]) throw new Error('no such project in this workspace: call listProjects');
      await setSessionProject(t.tools.pool, w.sessionId, rows[0].id);
      t.switchTo = { id: rows[0].id, name: rows[0].name };
      return `Switching the chat to "${rows[0].name}" once this reply is shown. Tell the user.`;
    },
  },
  {
    name: 'loadRules',
    description:
      'Load your rules for an area the conversation moved into: creation (setting up a new project), insights (the news ' +
      'inside the current project), alerts (being alerted when something breaks). Follow what it returns.',
    inputSchema: obj({ area: { type: 'string', enum: AREAS } }, ['area']),
    evidence: false,
    run: async (t, a) => {
      const area = String(a.area) as Area;
      if (!AREAS.includes(area)) throw new Error(`area is one of ${AREAS.join(', ')}`);
      if (area === 'insights' && !t.tools.projectId)
        return 'No project is open in this chat, so there is no news to read. Offer to set up a new project or switch to one (listProjects, switchProject).';
      return rulesFor(area, 'the project named in your other rules');
    },
  },
  {
    name: 'setProjectGoal',
    description:
      'Save the research goal of the CURRENT project: one to three sentences on what the user wants to learn or decide from ' +
      'this news (replaces the old goal). Only with the user\'s words or their clear yes to your wording.',
    inputSchema: obj({ goal: { type: 'string', description: 'the research goal' } }, ['goal']),
    evidence: false,
    run: async (t, a) => {
      const goal = String(a.goal ?? '').trim().slice(0, 1000);
      if (!goal) throw new Error('goal is empty');
      if (!t.tools.projectId) throw new Error('no project is selected: switch to one first');
      await t.tools.pool.query('UPDATE project SET description = $1, updated_at = now() WHERE id = $2', [goal, t.tools.projectId]);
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
  const a = (args && typeof args === 'object' && !Array.isArray(args) ? args : {}) as Record<string, unknown>;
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
    done({ tool: name, args: a, ms: Date.now() - t0, chars: text.length, truncated: text.includes('…[result cut:') });
    return { text, isError: false };
  } catch (e) {
    const error = (e as Error).message;
    done({ tool: name, args: a, ms: Date.now() - t0, error });
    return { text: error, isError: true };
  }
}

/** True when the turn called a tool whose results are evidence. */
export const usedEvidence = (t: TurnCtx, caps: Capability[]) =>
  t.trace.some((c) => !c.error && caps.find((x) => x.name === c.tool)?.evidence);

/** The turn's capabilities as an MCP handler (what the CLI sees and calls). */
export const mcpHandler = (t: TurnCtx, caps: Capability[] = CAPABILITIES) => ({
  tools: caps.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })),
  call: (name: string, args: unknown) => callCapability(t, caps, name, args),
});
