import { Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import type { Pool } from 'pg';
import { pool as appPool } from '../db/client';
import type { AgentRunner } from '../llm/claude-agent';
import { Kitchen } from './kitchen';
import {
  getJob,
  getSession,
  JobRow,
  listJobs,
  listSessions,
  loadMessages,
  recoverJobs,
  SessionRegistries,
  SessionRow,
  StoredMessage,
} from './sessions';
import { Steward } from './steward';
import type { TurnResult } from './turn';

/** Injection token for the options below (tests build the service by hand instead). */
export const AGENT_CHAT_OPTIONS = 'AGENT_CHAT_OPTIONS';

export interface AgentChatOptions {
  /** Defaults to the app's pool. */
  pool?: Pool;
  /** Replaces the claude CLI (tests). */
  runner?: AgentRunner;
  datasetInfo?: string;
}

/** The session or job does not exist, is in another project, or is not the user's. */
export class ChatNotFound extends Error {
  constructor(what: 'session' | 'job') {
    super(what === 'session' ? 'Chat session not found.' : 'Research job not found.');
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
  switchTo?: { id: string; name: string };
}

/** A job without its report (the report is fetched by itself: GET jobs/:jobId). */
export type JobSummary = Omit<JobRow, 'text' | 'rendered' | 'sources'>;

export const jobSummary = ({ text, rendered, sources, ...rest }: JobRow): JobSummary => rest;

export const turnSummary = (t: TurnResult): TurnSummary => ({
  text: t.text,
  rendered: t.rendered,
  sources: t.sources,
  check: t.check,
  trace: t.trace.map((c) => ({ tool: c.tool, ms: c.ms, ...(c.error ? { error: c.error } : {}) })),
  attempts: t.attempts,
  model: t.model,
  costUsd: t.costUsd,
  ...(t.switchTo ? { switchTo: t.switchTo } : {}),
});

/**
 * The conversational agent behind the chat endpoints. One citation registry set for the whole
 * process, and per project a kitchen (background research jobs) and a steward (the front agent),
 * created on first use. A session is reachable only through its own project and only by the
 * user who created it: anything else is ChatNotFound, so a session id leaks nothing.
 *
 * Job-finished events are not pushed anywhere yet; clients poll GET jobs. The kitchen's
 * onFinished hook is where a stream would attach.
 */
@Injectable()
export class AgentChatService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger(AgentChatService.name);
  private readonly pool: Pool;
  private readonly regs: SessionRegistries;
  private readonly rooms = new Map<string, { kitchen: Kitchen; steward: Steward }>();

  constructor(@Optional() @Inject(AGENT_CHAT_OPTIONS) private o: AgentChatOptions = {}) {
    this.pool = o.pool ?? appPool;
    this.regs = new SessionRegistries(this.pool);
  }

  /** Jobs a dead process left running can never finish: fail them. */
  async onModuleInit() {
    const n = await recoverJobs(this.pool);
    if (n) this.log.warn(`${n} research jobs from an earlier run were marked failed`);
  }

  /** Cancels every running job so none outlives the server. */
  async onModuleDestroy() {
    await Promise.all([...this.rooms.values()].map((r) => r.kitchen.shutdown()));
  }

  /** The project's kitchen and steward, created the first time the project is used. */
  room(projectId: string) {
    let r = this.rooms.get(projectId);
    if (!r) {
      const tools = { pool: this.pool, projectId };
      const kitchen = new Kitchen(this.pool, tools, this.regs, {
        runner: this.o.runner,
        datasetInfo: this.o.datasetInfo,
        onFinished: (j) => this.log.log(`research job ${j.id} ${j.status}`),
      });
      const steward = new Steward(this.pool, tools, this.regs, kitchen, {
        runner: this.o.runner,
        datasetInfo: this.o.datasetInfo,
      });
      r = { kitchen, steward };
      this.rooms.set(projectId, r);
    }
    return r;
  }

  newSession(projectId: string, userId: string): Promise<SessionRow> {
    return this.room(projectId).steward.newSession(userId);
  }

  listSessions(projectId: string, userId: string): Promise<SessionRow[]> {
    return listSessions(this.pool, projectId, userId);
  }

  /** The session, if it is this project's and this user's. */
  async session(projectId: string, userId: string, sessionId: string): Promise<SessionRow> {
    const { registry, ...s } = (await getSession(this.pool, sessionId)) ?? ({} as any);
    if (!s.id || s.projectId !== projectId || s.createdBy !== userId) throw new ChatNotFound('session');
    return s as SessionRow;
  }

  async detail(
    projectId: string,
    userId: string,
    sessionId: string,
  ): Promise<{ session: SessionRow; messages: StoredMessage[]; jobs: JobSummary[] }> {
    const session = await this.session(projectId, userId, sessionId);
    const [messages, jobs] = await Promise.all([loadMessages(this.pool, sessionId), listJobs(this.pool, sessionId)]);
    return { session, messages, jobs: jobs.map(jobSummary) };
  }

  /** One turn. Throws SessionBusy (steward.ts) while the previous message is still answered. */
  async send(
    projectId: string,
    userId: string,
    sessionId: string,
    message: string,
    opts: { signal?: AbortSignal } = {},
  ): Promise<TurnSummary> {
    await this.session(projectId, userId, sessionId);
    return turnSummary(await this.room(projectId).steward.send(sessionId, message, opts));
  }

  async jobs(projectId: string, userId: string, sessionId: string): Promise<JobSummary[]> {
    await this.session(projectId, userId, sessionId);
    return (await listJobs(this.pool, sessionId)).map(jobSummary);
  }

  /** One job with its report. */
  async job(projectId: string, userId: string, sessionId: string, jobId: string): Promise<JobRow> {
    await this.session(projectId, userId, sessionId);
    const j = await getJob(this.pool, jobId);
    if (!j || j.sessionId !== sessionId) throw new ChatNotFound('job');
    return j;
  }

  /** Cancels a queued or running job; cancelled is false when it had already ended. */
  async cancel(projectId: string, userId: string, sessionId: string, jobId: string) {
    await this.job(projectId, userId, sessionId, jobId);
    const cancelled = await this.room(projectId).kitchen.cancel(sessionId, jobId);
    return { cancelled, job: jobSummary((await getJob(this.pool, jobId))!) };
  }

  /** Waits for every background job of this process (tests). */
  async idle(): Promise<void> {
    await Promise.all([...this.rooms.values()].map((r) => r.kitchen.idle()));
  }
}
