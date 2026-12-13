/**
 * The steward: the front agent of a chat session (a fast model). A session belongs to the
 * workspace and looks at one project at a time (switchProject moves it; none at first). Each
 * user message is one turn:
 *   1. load the session's recent messages and the live citation registry of its project
 *   2. research updates: jobs that ended since the steward last spoke, and jobs still running,
 *      go before the message as system notes
 *   3. runAgentTurn with the steward prompt, the read tools (small budget) and the planning tools
 *      (planWatcher / planStatus / getPlan / cancelPlan, through the kitchen). With no project
 *      selected there is nothing to read: only the project and planning tools
 *   4. save the user message, the reply and the registry; mark the updates delivered
 * One turn per session at a time (a second message while one is running is refused); research
 * jobs run alongside in the kitchen and never block a turn.
 */
import type { SearchEvent } from '../llm/claude-agent';
import type { Pool } from 'pg';
import type { AgentRunner } from '../llm/claude-agent';
import {
  CallTrace,
  ChartSpec,
  CAPABILITIES,
  CHART_CAPABILITIES,
  PROJECT_CAPABILITIES,
  PLAN_CAPABILITIES,
} from './capabilities';
import { Kitchen } from './kitchen';
import { pickAreas, stewardPrompt } from './rules';
import {
  appendMessage,
  createSession,
  getSession,
  listJobs,
  loadMessages,
  markDelivered,
  JobRow,
  SessionRegistries,
  SessionRow,
  setTitle,
  undeliveredJobs,
} from './sessions';
import { AGENT_CONFIG, runAgentTurn, TurnResult } from './turn';

export const STEWARD_CONFIG = {
  model: 'claude-haiku-5-5',
  /** Tool calls per steward turn, research tools included: enough for a quick lookup, no more. */
  maxCalls: 6,
};

/** The dataset line when the session has no project. */
export const NO_PROJECT =
  'none: no project is selected in this chat, so there is no data to read. Offer to switch to one of the workspace (listProjects), or to set up a new one.';

/** Tools without a project: the workspace's projects and the jobs, no data reads. */
const NO_PROJECT_TOOLS = new Set([
  'loadRules',
  'listProjects',
  'switchProject',
  'planWatcher',
  'planStatus',
  'getPlan',
  'cancelPlan',
  'create_watcher',
]);

export class SessionBusy extends Error {
  constructor() {
    super('the previous message is still being answered');
  }
}

export interface StewardOptions {
  runner?: AgentRunner;
  model?: string;
  datasetInfo?: string;
}

export class Steward {
  private busy = new Set<string>();

  constructor(
    private db: Pick<Pool, 'query'>,
    private orgId: string,
    private regs: SessionRegistries,
    private kitchen: Kitchen,
    private o: StewardOptions = {},
  ) {}

  newSession(
    createdBy?: string | null,
    projectId?: string | null,
  ): Promise<SessionRow> {
    return createSession(this.db, {
      organizationId: this.orgId,
      projectId,
      createdBy,
    });
  }

  async send(
    sessionId: string,
    message: string,
    opts: {
      signal?: AbortSignal;
      onCall?: (c: CallTrace) => void;
      onText?: (delta: string | null) => void;
      onSearch?: (e: SearchEvent) => void;
      onChart?: (c: ChartSpec) => void;
    } = {},
  ): Promise<TurnResult> {
    if (this.busy.has(sessionId)) throw new SessionBusy();
    const t0 = Date.now();
    this.busy.add(sessionId);
    try {
      const s = await getSession(this.db, sessionId);
      if (!s) throw new Error(`no chat session ${sessionId}`);
      const projectId = s.projectId;
      const reg = projectId
        ? await this.regs.get(sessionId, projectId)
        : undefined;
      const history = (
        await loadMessages(this.db, sessionId, AGENT_CONFIG.historyMessages)
      ).map((m) => ({
        role: m.role,
        text: m.text,
      }));
      const ended = await undeliveredJobs(this.db, sessionId);
      const running = (await listJobs(this.db, sessionId)).filter(
        (j) => j.status === 'queued' || j.status === 'running',
      );
      const kind = (j: JobRow) =>
        j.kind === 'plan_watcher'
          ? 'Planning'
          : j.kind === 'project'
            ? 'Project draft'
            : 'Research';
      const notes = [
        ...ended.map((j) =>
          j.status !== 'done'
            ? `${kind(j)} job ${j.id} ${j.status.toUpperCase()}${j.error ? ` (${j.error})` : ''}.`
            : j.kind === 'plan_watcher'
              ? `Planning job ${j.id} is DONE. Call getPlan and show its message to the user as written.`
              : `${kind(j)} job ${j.id} is DONE (from before; nothing to show).`,
        ),
        ...running.map((j) => `${kind(j)} job ${j.id} is still ${j.status}.`),
      ];
      const areas = pickAreas(message, history, projectId);
      const all = [
        ...CHART_CAPABILITIES,
        ...CAPABILITIES,
        ...PLAN_CAPABILITIES,
        ...PROJECT_CAPABILITIES,
      ];

      const turn = await runAgentTurn(
        { pool: this.db, projectId: projectId ?? '' },
        message,
        {
          reg,
          history,
          notes,
          runner: this.o.runner,
          model: this.o.model ?? STEWARD_CONFIG.model,
          system: stewardPrompt(areas),
          maxCalls: STEWARD_CONFIG.maxCalls,
          capabilities: projectId
            ? all
            : all.filter((c) => NO_PROJECT_TOOLS.has(c.name)),
          kitchen: this.kitchen.handle(sessionId),
          workspace: { orgId: this.orgId, sessionId },
          datasetInfo: projectId ? this.o.datasetInfo : NO_PROJECT,
          signal: opts.signal,
          onCall: opts.onCall,
          onText: opts.onText,
          onSearch: opts.onSearch,
          onChart: opts.onChart,
          builtinTools: ['WebSearch'],
        },
      );

      await appendMessage(this.db, sessionId, { role: 'user', text: message });
      await appendMessage(this.db, sessionId, {
        role: 'assistant',
        text: turn.text,
        turn,
        latencyMs: Date.now() - t0,
        areas,
      });
      if (projectId) await this.regs.save(sessionId);
      await markDelivered(
        this.db,
        ended.map((j) => j.id),
      );
      if (!history.length)
        await setTitle(this.db, sessionId, message.slice(0, 80));
      return turn;
    } finally {
      this.busy.delete(sessionId);
    }
  }
}
