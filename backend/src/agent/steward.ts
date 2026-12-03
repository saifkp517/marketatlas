/**
 * The steward: the front agent of a chat session (a fast model). Each user message is one turn:
 *   1. load the session's recent messages and its live citation registry
 *   2. research updates: jobs that ended since the steward last spoke, and jobs still running,
 *      go before the message as system notes
 *   3. runAgentTurn with the steward prompt, the read tools (small budget) and the research tools
 *      (startResearch / researchStatus / getResearch / cancelResearch, through the kitchen)
 *   4. save the user message, the reply and the registry; mark the updates delivered
 * One turn per session at a time (a second message while one is running is refused); research
 * jobs run alongside in the kitchen and never block a turn.
 */
import type { Pool } from 'pg';
import type { AgentRunner } from '../llm/claude-agent';
import type { ToolCtx } from '../research/tools';
import { CallTrace, CAPABILITIES, PROJECT_CAPABILITIES, RESEARCH_CAPABILITIES } from './capabilities';
import { Kitchen } from './kitchen';
import { stewardSystem } from './prompt';
import {
  appendMessage,
  createSession,
  listJobs,
  loadMessages,
  markDelivered,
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
    private tools: ToolCtx,
    private regs: SessionRegistries,
    private kitchen: Kitchen,
    private o: StewardOptions = {},
  ) {}

  newSession(createdBy?: string | null): Promise<SessionRow> {
    return createSession(this.db, { projectId: this.tools.projectId, createdBy });
  }

  async send(
    sessionId: string,
    message: string,
    opts: { signal?: AbortSignal; onCall?: (c: CallTrace) => void } = {},
  ): Promise<TurnResult> {
    if (this.busy.has(sessionId)) throw new SessionBusy();
    this.busy.add(sessionId);
    try {
      const reg = await this.regs.get(sessionId);
      const history = (await loadMessages(this.db, sessionId, AGENT_CONFIG.historyMessages)).map((m) => ({
        role: m.role,
        text: m.text,
      }));
      const ended = await undeliveredJobs(this.db, sessionId);
      const running = (await listJobs(this.db, sessionId)).filter((j) => j.status === 'queued' || j.status === 'running');
      const notes = [
        ...ended.map((j) =>
          j.status !== 'done'
            ? `${j.kind === 'project' ? 'Project draft' : 'Research'} job ${j.id} FAILED: "${j.question}" (${j.error ?? 'no reason'}).`
            : j.kind === 'project'
              ? `Project draft job ${j.id} is DONE: "${j.question}". Call getResearch for its summary, show it, and ask whether to launch.`
              : `Research job ${j.id} is DONE: "${j.question}". Use getResearch to show it.`,
        ),
        ...running.map((j) => `Research job ${j.id} is still ${j.status}: "${j.question}".`),
      ];

      const turn = await runAgentTurn(this.tools, message, {
        reg,
        history,
        notes,
        runner: this.o.runner,
        model: this.o.model ?? STEWARD_CONFIG.model,
        system: stewardSystem,
        maxCalls: STEWARD_CONFIG.maxCalls,
        capabilities: [...CAPABILITIES, ...RESEARCH_CAPABILITIES, ...PROJECT_CAPABILITIES],
        kitchen: this.kitchen.handle(sessionId),
        datasetInfo: this.o.datasetInfo,
        signal: opts.signal,
        onCall: opts.onCall,
      });

      await appendMessage(this.db, sessionId, { role: 'user', text: message });
      await appendMessage(this.db, sessionId, { role: 'assistant', text: turn.text, turn });
      await this.regs.save(sessionId);
      await markDelivered(this.db, ended.map((j) => j.id));
      if (!history.length) await setTitle(this.db, sessionId, message.slice(0, 80));
      return turn;
    } finally {
      this.busy.delete(sessionId);
    }
  }
}
