import { HeadlineTable, searchTable } from './capabilities';
import {
  Inject,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import type { SearchEvent } from '../llm/claude-agent';
import type { Pool } from 'pg';
import { pool as appPool } from '../db/client';
import type { AgentRunner } from '../llm/claude-agent';
import {
  CHAT_KEEP_DAYS,
  deleteOldSessions,
  deleteSession,
  getChart,
  getSession,
  listSessions,
  loadMessages,
  SessionRegistries,
  SessionRow,
  setChart,
  StoredMessage,
} from './sessions';
import { CORPUS, SessionBusy, Steward } from './steward';
import type { TurnResult } from './turn';

/** Injection token for the options below (tests build the service by hand instead). */
export const AGENT_CHAT_OPTIONS = 'AGENT_CHAT_OPTIONS';

export interface AgentChatOptions {
  /** Defaults to the app's pool. */
  pool?: Pool;
  /** Replaces the claude CLI (tests). */
  runner?: AgentRunner;
}

/** How often chats past CHAT_KEEP_DAYS are deleted. */
const CLEAN_EVERY_MS = 60 * 60 * 1000;

/** The session or table does not exist, is in another workspace, or is not the user's. */
export class ChatNotFound extends Error {
  constructor(what: 'session' | 'table') {
    super(
      {
        session: 'Chat session not found.',
        table: 'Those results were not found.',
      }[what],
    );
  }
}

/** What a client needs of a turn: the reply and its sources, not the raw tool arguments. */
export interface TurnSummary {
  text: string;
  rendered: string;
  sources: TurnResult['sources'];
  check: TurnResult['check'];
  /** One entry per tool call: name, time, and the error if it failed. */
  trace: { tool: string; ms: number; error?: string }[];
  attempts: number;
  model: string;
  costUsd: number;
  charts: HeadlineTable[];
}

export const turnSummary = (t: TurnResult): TurnSummary => ({
  text: t.text,
  rendered: t.rendered,
  sources: t.sources,
  check: t.check,
  trace: t.trace.map((c) => ({
    tool: c.tool,
    ms: c.ms,
    ...(c.error ? { error: c.error } : {}),
  })),
  attempts: t.attempts,
  model: t.model,
  costUsd: t.costUsd,
  charts: t.charts,
});

/**
 * The agent behind the chat endpoints. One citation registry set for the whole process, and per
 * workspace a steward (the agent), created on first use. A session is reachable only through its
 * own workspace and only by the user who created it: anything else is ChatNotFound, so a session
 * id leaks nothing.
 */
@Injectable()
export class AgentChatService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger(AgentChatService.name);
  private readonly pool: Pool;
  private readonly regs: SessionRegistries;
  private cleaner?: NodeJS.Timeout;
  private readonly stewards = new Map<string, Steward>();

  constructor(
    @Optional() @Inject(AGENT_CHAT_OPTIONS) private o: AgentChatOptions = {},
  ) {
    this.pool = o.pool ?? appPool;
    this.regs = new SessionRegistries(this.pool);
  }

  async onModuleInit() {
    await this.clean();
    this.cleaner = setInterval(() => void this.clean(), CLEAN_EVERY_MS);
  }

  private async clean() {
    try {
      const n = await deleteOldSessions(this.pool);
      if (n)
        this.log.log(`deleted ${n} chats older than ${CHAT_KEEP_DAYS} days`);
    } catch (e) {
      this.log.warn(`chat cleanup failed: ${(e as Error).message}`);
    }
  }

  onModuleDestroy() {
    clearInterval(this.cleaner);
  }

  /** The workspace's steward, created the first time the workspace is used. */
  private steward(orgId: string) {
    let s = this.stewards.get(orgId);
    if (!s) {
      s = new Steward(this.pool, orgId, this.regs, { runner: this.o.runner });
      this.stewards.set(orgId, s);
    }
    return s;
  }

  newSession(orgId: string, userId: string): Promise<SessionRow> {
    return this.steward(orgId).newSession(userId);
  }

  /** The user's sessions in the workspace. */
  listSessions(orgId: string, userId: string): Promise<SessionRow[]> {
    return listSessions(this.pool, {
      organizationId: orgId,
      createdBy: userId,
    });
  }

  /** The session, if it is this workspace's and this user's. */
  async session(
    orgId: string,
    userId: string,
    sessionId: string,
  ): Promise<SessionRow> {
    const { registries, ...s } =
      (await getSession(this.pool, sessionId)) ?? ({} as any);
    if (!s.id || s.organizationId !== orgId || s.createdBy !== userId)
      throw new ChatNotFound('session');
    return s as SessionRow;
  }

  /** Deletes the chat for good. Throws SessionBusy while a message in it is being answered. */
  async remove(orgId: string, userId: string, sessionId: string) {
    await this.session(orgId, userId, sessionId);
    if (this.steward(orgId).isBusy(sessionId)) throw new SessionBusy();
    await deleteSession(this.pool, sessionId);
    this.regs.forget(sessionId);
  }

  async detail(
    orgId: string,
    userId: string,
    sessionId: string,
  ): Promise<{ session: SessionRow; messages: StoredMessage[] }> {
    const session = await this.session(orgId, userId, sessionId);
    return { session, messages: await loadMessages(this.pool, sessionId) };
  }

  /** One turn. Throws SessionBusy (steward.ts) while the previous message is still answered. */
  async send(
    orgId: string,
    userId: string,
    sessionId: string,
    message: string,
    opts: {
      signal?: AbortSignal;
      onText?: (delta: string | null) => void;
      onSearch?: (e: SearchEvent) => void;
      onChart?: (c: HeadlineTable) => void;
    } = {},
  ): Promise<TurnSummary> {
    await this.session(orgId, userId, sessionId);
    return turnSummary(
      await this.steward(orgId).send(sessionId, message, opts),
    );
  }

  /**
   * Runs a result table's search again for `k` headlines and stores the new table in its place.
   * The reply keeps its text; a headline already numbered in the session keeps its [n].
   */
  async rerun(
    orgId: string,
    userId: string,
    sessionId: string,
    seq: number,
    index: number,
    k: number,
  ): Promise<HeadlineTable> {
    await this.session(orgId, userId, sessionId);
    const old = (await getChart(
      this.pool,
      sessionId,
      seq,
      index,
    )) as HeadlineTable | null;
    if (old?.panel !== 'headlines') throw new ChatNotFound('table');
    const reg = await this.regs.get(sessionId, CORPUS);
    const { table } = await searchTable(this.pool, orgId, reg, old.topic, {
      days: old.days,
      k,
    });
    if (!table.rows.length) throw new Error('nothing matched this time');
    await this.regs.save(sessionId);
    await setChart(this.pool, sessionId, seq, index, table);
    return table;
  }
}
