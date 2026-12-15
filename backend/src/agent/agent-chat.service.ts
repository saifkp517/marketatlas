import { ChartSpec, HeadlineTable, searchTable } from './capabilities';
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
import { FetchService } from '../pipeline/fetch/fetch.service';
import { Kitchen } from './kitchen';
import {
  CHAT_KEEP_DAYS,
  deleteOldSessions,
  deleteSession,
  getChart,
  getJob,
  getSession,
  JobRow,
  listJobs,
  listSessions,
  loadMessages,
  recoverJobs,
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

/** The session or job does not exist, is in another workspace, or is not the user's. */
export class ChatNotFound extends Error {
  constructor(what: 'session' | 'job' | 'table') {
    super(
      {
        session: 'Chat session not found.',
        job: 'Research job not found.',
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
  charts: ChartSpec[];
  switchTo?: { id: string; name: string };
}

/** A job without its report (the report is fetched by itself: GET jobs/:jobId). */
export type JobSummary = Omit<JobRow, 'text' | 'rendered' | 'sources'>;

export const jobSummary = ({
  text,
  rendered,
  sources,
  ...rest
}: JobRow): JobSummary => rest;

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
  ...(t.switchTo ? { switchTo: t.switchTo } : {}),
});

/**
 * The conversational agent behind the chat endpoints. One citation registry set for the whole
 * process, and per workspace a kitchen (background research jobs) and a steward (the front
 * agent), created on first use. A session belongs to a workspace and looks at one of its
 * projects at a time (or none). It is reachable only through its own workspace and only by the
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
  private cleaner?: NodeJS.Timeout;
  private readonly rooms = new Map<
    string,
    { kitchen: Kitchen; steward: Steward }
  >();

  constructor(
    @Optional() @Inject(AGENT_CHAT_OPTIONS) private o: AgentChatOptions = {},
    @Optional() private fetcher?: FetchService,
  ) {
    this.pool = o.pool ?? appPool;
    this.regs = new SessionRegistries(this.pool);
  }

  /** Jobs a dead process left running can never finish: fail them. Then starts the chat cleanup. */
  async onModuleInit() {
    const n = await recoverJobs(this.pool);
    if (n)
      this.log.warn(
        `${n} research jobs from an earlier run were marked failed`,
      );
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

  /** Cancels every running job so none outlives the server. */
  async onModuleDestroy() {
    clearInterval(this.cleaner);
    await Promise.all(
      [...this.rooms.values()].map((r) => r.kitchen.shutdown()),
    );
  }

  /** The workspace's kitchen and steward, created the first time the workspace is used. */
  room(orgId: string) {
    let r = this.rooms.get(orgId);
    if (!r) {
      const kitchen = new Kitchen(this.pool, orgId, {
        onFinished: (j) => this.log.log(`${j.kind} job ${j.id} ${j.status}`),
        onCreated: (id) => {
          this.log.log(`watcher project ${id} created`);
          this.fetcher?.kick();
        },
      });
      const steward = new Steward(this.pool, orgId, this.regs, {
        runner: this.o.runner,
      });
      r = { kitchen, steward };
      this.rooms.set(orgId, r);
    }
    return r;
  }

  /** A new session, looking at `projectId` if given (a project of this workspace: the caller checks). */
  newSession(
    orgId: string,
    userId: string,
    projectId?: string | null,
  ): Promise<SessionRow> {
    return this.room(orgId).steward.newSession(userId, projectId);
  }

  /** The user's sessions in the workspace, or only those looking at `projectId`. */
  listSessions(
    orgId: string,
    userId: string,
    projectId?: string | null,
  ): Promise<SessionRow[]> {
    return listSessions(this.pool, {
      organizationId: orgId,
      projectId,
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
    const { steward, kitchen } = this.room(orgId);
    if (steward.isBusy(sessionId)) throw new SessionBusy();
    for (const j of await listJobs(this.pool, sessionId))
      if (j.status === 'queued' || j.status === 'running')
        await kitchen.cancel(sessionId, j.id);
    await deleteSession(this.pool, sessionId);
    this.regs.forget(sessionId);
  }

  async detail(
    orgId: string,
    userId: string,
    sessionId: string,
  ): Promise<{
    session: SessionRow;
    messages: StoredMessage[];
    jobs: JobSummary[];
  }> {
    const session = await this.session(orgId, userId, sessionId);
    const [messages, jobs] = await Promise.all([
      loadMessages(this.pool, sessionId),
      listJobs(this.pool, sessionId),
    ]);
    return { session, messages, jobs: jobs.map(jobSummary) };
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
      onChart?: (c: ChartSpec) => void;
    } = {},
  ): Promise<TurnSummary> {
    await this.session(orgId, userId, sessionId);
    return turnSummary(
      await this.room(orgId).steward.send(sessionId, message, opts),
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

  async jobs(
    orgId: string,
    userId: string,
    sessionId: string,
  ): Promise<JobSummary[]> {
    await this.session(orgId, userId, sessionId);
    return (await listJobs(this.pool, sessionId)).map(jobSummary);
  }

  /** One job with its report. */
  async job(
    orgId: string,
    userId: string,
    sessionId: string,
    jobId: string,
  ): Promise<JobRow> {
    await this.session(orgId, userId, sessionId);
    const j = await getJob(this.pool, jobId);
    if (!j || j.sessionId !== sessionId) throw new ChatNotFound('job');
    return j;
  }

  /** Cancels a queued or running job; cancelled is false when it had already ended. */
  async cancel(
    orgId: string,
    userId: string,
    sessionId: string,
    jobId: string,
  ) {
    await this.job(orgId, userId, sessionId, jobId);
    const cancelled = await this.room(orgId).kitchen.cancel(sessionId, jobId);
    return { cancelled, job: jobSummary((await getJob(this.pool, jobId))!) };
  }

  /** Waits for every background job of this process (tests). */
  async idle(): Promise<void> {
    await Promise.all([...this.rooms.values()].map((r) => r.kitchen.idle()));
  }
}
