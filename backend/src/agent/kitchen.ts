/**
 * The kitchen: research jobs the steward hands off, run in the background in this process by
 * the chef (a stronger model on runAgentTurn with the researcher prompt and a bigger tool
 * budget). The conversation never waits on a job; the steward is told when one ends (research
 * updates, steward.ts) and onFinished lets a script or stream announce it at once.
 *
 * Cancel marks the job cancelled first, then kills its CLI; a result that arrives after a cancel
 * is dropped (finishJob only writes a running job). Jobs left by a dead process are failed at
 * startup (recoverJobs).
 */
import type { Pool } from 'pg';
import { AgentCancelled, AgentRunner } from '../llm/claude-agent';
import type { Llm } from '../pipeline/agent/validate';
import { draftDomainIfMissing } from '../pipeline/labels/domain';
import {
  checkSpec,
  draftConfig,
  launchDraft,
  ProjectSpec,
  saveDraftProject,
  summarize,
  templateConfig,
} from './project-draft';
import type { CallTrace, KitchenHandle } from './capabilities';
import { chefSystem } from './prompt';
import {
  cancelJob,
  createJob,
  finishJob,
  finishProjectJob,
  getSession,
  getJob,
  JobRow,
  listJobs,
  SessionRegistries,
  startJob,
} from './sessions';
import { runAgentTurn, TurnResult } from './turn';

export const KITCHEN_CONFIG = {
  model: 'claude-sonnet-5-5',
  maxCalls: 30,
  /** Jobs queued or running at once per session. */
  maxActivePerSession: 2,
};

type Q = Pick<Pool, 'query'>;

export interface KitchenOptions {
  runner?: AgentRunner;
  model?: string;
  datasetInfo?: string;
  onFinished?: (job: JobRow) => void;
  onCall?: (jobId: string, c: CallTrace) => void;
  /** The model call that drafts project configs (tests). */
  llm?: Llm;
  /** After a project is launched (the app kicks its fetch loop here). */
  onLaunched?: (projectId: string) => void;
  /** Drafts a launched project's domain definition (labeling waits for one); default Haiku via the CLI. */
  draftDomain?: (projectId: string) => Promise<unknown>;
}

const secs = (from: string | null, to?: string | null) =>
  from ? Math.round(((to ? Date.parse(to) : Date.now()) - Date.parse(from)) / 1000) : 0;

export class Kitchen {
  private active = new Map<string, { sessionId: string; ctrl: AbortController; done: Promise<void> }>();

  constructor(
    private db: Q,
    /** The workspace: new projects are drafted here. */
    private orgId: string,
    private regs: SessionRegistries,
    private o: KitchenOptions = {},
  ) {}

  /** The steward's view of one session's jobs; research reads `projectId` (null: none selected). */
  handle(sessionId: string, projectId: string | null): KitchenHandle {
    return {
      start: (q) => this.start(sessionId, projectId, q).then((j) => `started research job ${j.id}: "${j.question}"`),
      status: () => this.status(sessionId),
      get: (id) => this.report(sessionId, id),
      cancel: (id) => this.cancel(sessionId, id).then((ok) => (ok ? `job ${id} cancelled` : `job ${id} had already ended`)),
      propose: (a) =>
        this.propose(sessionId, checkSpec(a)).then(
          (j) => `started drafting project "${(j.spec as any).name}" as job ${j.id}; the summary comes as a research update`,
        ),
      launch: (id) => this.launch(sessionId, id),
    };
  }

  /** A project job: the chef drafts the config in the background and saves an unlaunched draft. */
  propose(sessionId: string, spec: ProjectSpec): Promise<JobRow> {
    return this.enqueue(sessionId, {
      kind: 'project',
      question: `New project "${spec.name}": ${spec.region}; ${spec.topics}; ${spec.backfillDays} days of history`,
      spec: spec as unknown as Record<string, unknown>,
    });
  }

  /**
   * Launches a draft this conversation proposed. The gate: the draft's job must be done and its
   * summary delivered to the user in an EARLIER turn, so launching always takes a user message
   * after the user saw the draft. The steward is told to call this only on an explicit yes.
   */
  async launch(sessionId: string, projectId: string): Promise<string> {
    const job = (await listJobs(this.db, sessionId)).find(
      (j) => j.kind === 'project' && j.status === 'done' && j.result?.projectId === projectId,
    );
    if (!job) throw new Error(`project ${projectId} was not drafted in this conversation`);
    if (!job.deliveredAt)
      throw new Error('show the user the draft summary first, and launch only after they confirm in a later message');
    const s = await getSession(this.db, sessionId);
    await launchDraft(this.db, projectId, s?.createdBy ?? null);
    void (this.o.draftDomain ?? ((id) => draftDomainIfMissing(this.db, id)))(projectId).catch((e: Error) =>
      console.warn(`project ${projectId}: domain draft failed: ${e.message}`),
    );
    this.o.onLaunched?.(projectId);
    return `project ${projectId} launched: fetching ${(job.spec as any)?.backfillDays ?? '?'} days of history has started`;
  }

  start(sessionId: string, projectId: string | null, question: string): Promise<JobRow> {
    if (!projectId) return Promise.reject(new Error('no project is selected: research reads one project, switch to it first'));
    if (!question.trim()) return Promise.reject(new Error('the research question is empty'));
    return this.enqueue(sessionId, { kind: 'research', projectId, question: question.trim() });
  }

  private async enqueue(
    sessionId: string,
    a: { kind: 'research' | 'project'; projectId?: string; question: string; spec?: Record<string, unknown> },
  ): Promise<JobRow> {
    const busy = [...this.active.values()].filter((a) => a.sessionId === sessionId).length;
    if (busy >= KITCHEN_CONFIG.maxActivePerSession)
      throw new Error(`${busy} research jobs are already running; wait for one or cancel one`);
    const job = await createJob(this.db, { sessionId, ...a, model: this.o.model ?? KITCHEN_CONFIG.model });
    const ctrl = new AbortController();
    const done = this.cook(job, ctrl.signal).finally(() => this.active.delete(job.id));
    this.active.set(job.id, { sessionId, ctrl, done });
    return job;
  }

  private async cook(job: JobRow, signal: AbortSignal): Promise<void> {
    if (!(await startJob(this.db, job.id))) return; // cancelled before it started
    if (job.kind === 'project') return this.cookProject(job, signal);
    let turn: TurnResult | null = null;
    let error: string | null = null;
    try {
      if (!job.projectId) throw new Error('the project of this research is gone');
      const reg = await this.regs.get(job.sessionId, job.projectId);
      turn = await runAgentTurn({ pool: this.db, projectId: job.projectId }, job.question, {
        reg,
        runner: this.o.runner,
        model: job.model,
        system: chefSystem,
        maxCalls: KITCHEN_CONFIG.maxCalls,
        datasetInfo: this.o.datasetInfo,
        signal,
        onCall: (c) => this.o.onCall?.(job.id, c),
      });
    } catch (e) {
      if (e instanceof AgentCancelled) return;
      error = (e as Error).message;
    }
    const wrote = await finishJob(this.db, job.id, turn ? { turn } : { error: error ?? 'unknown error' });
    if (!wrote) return; // cancelled while cooking
    if (turn) await this.regs.save(job.sessionId);
    const row = await getJob(this.db, job.id);
    if (row) this.o.onFinished?.(row);
  }

  private async cookProject(job: JobRow, signal: AbortSignal): Promise<void> {
    const spec = job.spec as unknown as ProjectSpec;
    let wrote: boolean;
    try {
      const example = templateConfig();
      const { config, usage } = await draftConfig(spec, example, { llm: this.o.llm, model: job.model, signal });
      if (signal.aborted) return;
      const s = await getSession(this.db, job.sessionId);
      const projectId = await saveDraftProject(this.db, {
        organizationId: this.orgId,
        createdBy: s?.createdBy ?? null,
        spec,
        config,
      });
      wrote = await finishProjectJob(this.db, job.id, { summary: summarize(projectId, spec, config), result: { projectId }, usage });
    } catch (e) {
      if (signal.aborted) return;
      wrote = await finishJob(this.db, job.id, { error: (e as Error).message });
    }
    if (!wrote) return;
    const row = await getJob(this.db, job.id);
    if (row) this.o.onFinished?.(row);
  }

  async cancel(sessionId: string, id: string): Promise<boolean> {
    const job = await getJob(this.db, id);
    if (!job || job.sessionId !== sessionId) throw new Error(`no research job ${id} in this conversation`);
    const ok = await cancelJob(this.db, id);
    this.active.get(id)?.ctrl.abort();
    return ok;
  }

  async status(sessionId: string): Promise<string> {
    const jobs = await listJobs(this.db, sessionId);
    if (!jobs.length) return 'no research jobs in this conversation';
    return jobs
      .map(
        (j) =>
          `${j.id} · ${j.kind} · ${j.status}` +
          (j.status === 'running' ? ` for ${secs(j.startedAt)}s` : j.finishedAt ? ` after ${secs(j.startedAt ?? j.createdAt, j.finishedAt)}s` : '') +
          ` · "${j.question}"` +
          (j.error ? ` · error: ${j.error}` : ''),
      )
      .join('\n');
  }

  async report(sessionId: string, id: string): Promise<string> {
    const j = await getJob(this.db, id);
    if (!j || j.sessionId !== sessionId) throw new Error(`no research job ${id} in this conversation`);
    if (j.status !== 'done') return `job ${id} is ${j.status}${j.error ? `: ${j.error}` : ''}; no report`;
    if (j.kind === 'project')
      return `${j.text}\n\nShow the user this summary and ask whether to launch it. Launch only after they say yes in their next message.`;
    const flagged = j.check && (j.check as any).ok === false ? ' (the citation check flagged it; say so)' : '';
    return `REPORT of job ${id} for "${j.question}"${flagged}. Relay it as written:\n\n${j.text}`;
  }

  /** Waits for every job of this process (tests, clean exit). */
  async idle(): Promise<void> {
    await Promise.all([...this.active.values()].map((a) => a.done));
  }

  /** Cancels every job of this process (exit). */
  async shutdown(): Promise<void> {
    for (const [id, a] of this.active) await this.cancel(a.sessionId, id).catch(() => undefined);
    await this.idle();
  }
}
