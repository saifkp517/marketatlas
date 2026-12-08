/**
 * The steward: the front agent of a chat session (a fast model). A session belongs to the
 * workspace and looks at one project at a time (switchProject moves it; none at first). Each
 * user message is one turn:
 *   1. load the session's recent messages and the live citation registry of its project
 *   2. research updates: jobs that ended since the steward last spoke, and jobs still running,
 *      go before the message as system notes
 *   3. runAgentTurn with the steward prompt, the read tools (small budget) and the research tools
 *      (startResearch / researchStatus / getResearch / cancelResearch, through the kitchen). With
 *      no project selected there is nothing to read: only the project and job tools
 *   4. save the user message, the reply and the registry; mark the updates delivered
 * One turn per session at a time (a second message while one is running is refused); research
 * jobs run alongside in the kitchen and never block a turn.
 */
import type { SearchEvent } from '../llm/claude-agent';
import type { Pool } from 'pg';
import type { AgentRunner } from '../llm/claude-agent';
import { CallTrace, CAPABILITIES, PROJECT_CAPABILITIES, RESEARCH_CAPABILITIES } from './capabilities';
import { Kitchen } from './kitchen';
import { stewardSystem, stewardToolsSystem } from './prompt';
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
  /** false: the intake steward (stewardSystem): conversation, web search and the new-project
   *  tools only (INTAKE_TOOLS), no data reads or research. true: the full steward. */
  tools: false,
};

/** The dataset line when the session has no project. */
export const NO_PROJECT =
  'none: no project is selected in this chat, so there is no data to read. Offer to set up a new project, or to switch to one of the workspace (listProjects).';

/** The intake steward's tools: draft a new project with the Sonnet drafter, show it, launch it. */
const INTAKE_TOOLS = new Set(['proposeProject', 'researchStatus', 'getResearch', 'launchProject']);

/** Tools without a project: the workspace's projects and the jobs, no data reads. */
const NO_PROJECT_TOOLS = new Set(['listProjects', 'switchProject', 'researchStatus', 'getResearch', 'cancelResearch', 'proposeProject', 'launchProject']);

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

  newSession(createdBy?: string | null, projectId?: string | null): Promise<SessionRow> {
    return createSession(this.db, { organizationId: this.orgId, projectId, createdBy });
  }

  async send(
    sessionId: string,
    message: string,
    opts: { signal?: AbortSignal; onCall?: (c: CallTrace) => void; onText?: (delta: string | null) => void; onSearch?: (e: SearchEvent) => void } = {},
  ): Promise<TurnResult> {
    if (this.busy.has(sessionId)) throw new SessionBusy();
    const t0 = Date.now();
    this.busy.add(sessionId);
    try {
      const s = await getSession(this.db, sessionId);
      if (!s) throw new Error(`no chat session ${sessionId}`);
      const projectId = s.projectId;
      const reg = projectId ? await this.regs.get(sessionId, projectId) : undefined;
      const history = (await loadMessages(this.db, sessionId, AGENT_CONFIG.historyMessages)).map((m) => ({
        role: m.role,
        text: m.text,
      }));
      const ended = await undeliveredJobs(this.db, sessionId);
      const running = (await listJobs(this.db, sessionId)).filter((j) => j.status === 'queued' || j.status === 'running');
      const names = await this.projectNames([...ended, ...running].map((j) => j.projectId));
      const on = (j: JobRow) => (j.projectId ? ` on project "${names.get(j.projectId) ?? j.projectId}"` : '');
      const notes = [
        ...ended.map((j) =>
          j.status !== 'done'
            ? `${j.kind === 'project' ? 'Project draft' : 'Research'} job ${j.id}${on(j)} FAILED: "${j.question}" (${j.error ?? 'no reason'}).`
            : j.kind === 'project'
              ? `Project draft job ${j.id} is DONE: "${j.question}". Call getResearch for its summary, show it, and ask whether to launch.`
              : `Research job ${j.id}${on(j)} is DONE: "${j.question}". Use getResearch to show it.`,
        ),
        ...running.map((j) => `${j.kind === 'project' ? 'Project draft' : 'Research'} job ${j.id}${on(j)} is still ${j.status}: "${j.question}".`),
      ];
      const all = [...CAPABILITIES, ...RESEARCH_CAPABILITIES, ...PROJECT_CAPABILITIES];

      const turn = await runAgentTurn({ pool: this.db, projectId: projectId ?? '' }, message, {
        reg,
        history,
        notes,
        runner: this.o.runner,
        model: this.o.model ?? STEWARD_CONFIG.model,
        system: STEWARD_CONFIG.tools ? stewardToolsSystem : stewardSystem,
        maxCalls: STEWARD_CONFIG.maxCalls,
        capabilities: !STEWARD_CONFIG.tools ? all.filter((c) => INTAKE_TOOLS.has(c.name)) : projectId ? all : all.filter((c) => NO_PROJECT_TOOLS.has(c.name)),
        kitchen: this.kitchen.handle(sessionId, projectId),
        workspace: { orgId: this.orgId, sessionId },
        datasetInfo: projectId ? this.o.datasetInfo : NO_PROJECT,
        signal: opts.signal,
        onCall: opts.onCall,
        onText: opts.onText,
        onSearch: opts.onSearch,
        builtinTools: ['WebSearch'],
      });

      await appendMessage(this.db, sessionId, { role: 'user', text: message });
      await appendMessage(this.db, sessionId, { role: 'assistant', text: turn.text, turn, latencyMs: Date.now() - t0 });
      if (projectId) await this.regs.save(sessionId);
      await markDelivered(this.db, ended.map((j) => j.id));
      if (!history.length) await setTitle(this.db, sessionId, message.slice(0, 80));
      return turn;
    } finally {
      this.busy.delete(sessionId);
    }
  }

  private async projectNames(ids: (string | null)[]): Promise<Map<string, string>> {
    const want = [...new Set(ids.filter((x): x is string => !!x))];
    if (!want.length) return new Map();
    const { rows } = await this.db.query(`SELECT id, name FROM project WHERE id = ANY($1::uuid[])`, [want]);
    return new Map(rows.map((r) => [r.id, r.name]));
  }
}
