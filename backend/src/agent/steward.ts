/**
 * The steward: the agent of a chat session (a fast model). Each user message is one turn:
 *   1. load the session's recent messages and its citation registry
 *   2. runAgentTurn with the steward prompt and one tool, searchNews (the shared headline corpus)
 *   3. save the user message, the reply with its result tables, and the registry
 * One turn per session at a time (a second message while one is running is refused).
 */
import type { SearchEvent } from '../llm/claude-agent';
import type { Pool } from 'pg';
import type { AgentRunner } from '../llm/claude-agent';
import { CallTrace, ChartSpec, SEARCH_CAPABILITIES } from './capabilities';
import { stewardPrompt } from './rules';
import {
  appendMessage,
  createSession,
  getSession,
  loadMessages,
  SessionRegistries,
  SessionRow,
  setTitle,
} from './sessions';
import { AGENT_CONFIG, runAgentTurn, TurnResult } from './turn';

export const STEWARD_CONFIG = {
  model: 'claude-haiku-5-5',
  /** Searches per turn. */
  maxCalls: 4,
};

/** Key of the corpus's citation registry in a session (older sessions also hold project ones). */
export const CORPUS = 'corpus';

export class SessionBusy extends Error {
  constructor() {
    super('the previous message is still being answered');
  }
}

export interface StewardOptions {
  runner?: AgentRunner;
  model?: string;
}

export class Steward {
  private busy = new Set<string>();

  constructor(
    private db: Pick<Pool, 'query'>,
    private orgId: string,
    private regs: SessionRegistries,
    private o: StewardOptions = {},
  ) {}

  isBusy(sessionId: string) {
    return this.busy.has(sessionId);
  }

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
      const reg = await this.regs.get(sessionId, CORPUS);
      const history = (
        await loadMessages(this.db, sessionId, AGENT_CONFIG.historyMessages)
      ).map((m) => ({ role: m.role, text: m.text }));

      const turn = await runAgentTurn(
        { pool: this.db, projectId: '' },
        message,
        {
          reg,
          history,
          runner: this.o.runner,
          model: this.o.model ?? STEWARD_CONFIG.model,
          system: stewardPrompt,
          datasetInfo: '',
          maxCalls: STEWARD_CONFIG.maxCalls,
          capabilities: SEARCH_CAPABILITIES,
          workspace: { orgId: this.orgId, sessionId },
          signal: opts.signal,
          onCall: opts.onCall,
          onText: opts.onText,
          onSearch: opts.onSearch,
          onChart: opts.onChart,
        },
      );

      await appendMessage(this.db, sessionId, { role: 'user', text: message });
      await appendMessage(this.db, sessionId, {
        role: 'assistant',
        text: turn.text,
        turn,
        latencyMs: Date.now() - t0,
        areas: ['search'],
      });
      await this.regs.save(sessionId);
      if (!history.length)
        await setTitle(this.db, sessionId, message.slice(0, 80));
      return turn;
    } finally {
      this.busy.delete(sessionId);
    }
  }
}
