/**
 * The kitchen: background jobs the steward hands off, run in this process. The one kind is
 * plan_watcher (agent/planner.ts): from the steward's brief, a watcher plan (name, search prompts)
 * and a plain-English message for the user. Jobs need no selected project. The conversation never
 * waits on a job; the steward is told when one ends (job updates, steward.ts) and onFinished lets
 * a script or stream announce it at once.
 *
 * Cancel marks the job cancelled first, then kills its CLI; a result that arrives after a cancel
 * is dropped (finishJob only writes a running job). Jobs left by a dead process are failed at
 * startup (recoverJobs).
 */
import type { Pool } from 'pg';
import { ClaudeCancelled } from '../llm/claude-cli';
import {
  createWatcherProject,
  deriveWatcher,
  PlanBucket,
  WatcherConfig,
} from '../projects/watcher';
import { searchCorpus } from '../storage/search';
import type { KitchenHandle } from './capabilities';
import {
  PlanProgress,
  planWatcher,
  PlanResult,
  PLANNER_CONFIG,
  WatcherPlan,
} from './planner';
import {
  cancelJob,
  createJob,
  finishJob,
  getJob,
  JobRow,
  listJobs,
  setProgress,
  startJob,
} from './sessions';

export const KITCHEN_CONFIG = {
  /** Jobs queued or running at once per session. */
  maxActivePerSession: 2,
  briefChars: 2_000,
};

type Q = Pick<Pool, 'query'>;

export interface KitchenOptions {
  /** Replaces the planner (tests). */
  plan?: (
    brief: string,
    signal: AbortSignal,
    onProgress: (p: PlanProgress) => void,
  ) => Promise<PlanResult>;
  onFinished?: (job: JobRow) => void;
  /** A watcher project was created (the service kicks the fetcher). */
  onCreated?: (projectId: string) => void;
  /** Replace the config derivation (tests). */
  derive?: (buckets: PlanBucket[]) => Promise<WatcherConfig>;
}

const secs = (from: string | null, to?: string | null) =>
  from
    ? Math.round(((to ? Date.parse(to) : Date.now()) - Date.parse(from)) / 1000)
    : 0;

/** The saved plan of a finished plan_watcher job, or null. */
export function planOf(job: JobRow): WatcherPlan | null {
  const p = job.result?.plan as WatcherPlan | undefined;
  return p && typeof p.name === 'string' && Array.isArray(p.prompts) ? p : null;
}

export class Kitchen {
  private active = new Map<
    string,
    { sessionId: string; ctrl: AbortController; done: Promise<void> }
  >();

  constructor(
    private db: Q,
    /** The workspace this kitchen serves. */
    private orgId: string,
    private o: KitchenOptions = {},
  ) {}

  /** The steward's view of one session's jobs. */
  handle(sessionId: string): KitchenHandle {
    return {
      start: (brief) =>
        this.start(sessionId, brief).then(
          (j) => `started planning job ${j.id}`,
        ),
      status: () => this.status(sessionId),
      get: (id) => this.report(sessionId, id),
      create: (id) => this.createWatcher(sessionId, id),
      cancel: (id) =>
        this.cancel(sessionId, id).then((ok) =>
          ok ? `job ${id} cancelled` : `job ${id} had already ended`,
        ),
    };
  }

  async start(sessionId: string, brief: string): Promise<JobRow> {
    const b = brief.trim().slice(0, KITCHEN_CONFIG.briefChars);
    if (b.length < 20)
      throw new Error(
        'the brief is empty or too short: say who the user is, what to watch, where and why',
      );
    const busy = [...this.active.values()].filter(
      (a) => a.sessionId === sessionId,
    ).length;
    if (busy >= KITCHEN_CONFIG.maxActivePerSession)
      throw new Error(
        `${busy} jobs are already running in this conversation; wait for one or cancel one`,
      );
    const job = await createJob(this.db, {
      sessionId,
      question: b,
      kind: 'plan_watcher',
      model: PLANNER_CONFIG.planModel,
    });
    const ctrl = new AbortController();
    const done = this.cook(job, ctrl.signal).finally(() =>
      this.active.delete(job.id),
    );
    this.active.set(job.id, { sessionId, ctrl, done });
    return job;
  }

  private async cook(job: JobRow, signal: AbortSignal): Promise<void> {
    if (!(await startJob(this.db, job.id))) return; // cancelled before it started
    let r: PlanResult | null = null;
    let error: string | null = null;
    try {
      // progress writes are best-effort and in order; a failed write never fails the job
      let chain = Promise.resolve();
      const onProgress = (p: PlanProgress) => {
        chain = chain.then(() =>
          setProgress(this.db, job.id, { ...p }).catch(() => undefined),
        );
      };
      r = this.o.plan
        ? await this.o.plan(job.question, signal, onProgress)
        : await planWatcher(job.question, { signal, onProgress });
      await chain;
      if (signal.aborted) return;
    } catch (e) {
      if (e instanceof ClaudeCancelled || signal.aborted) return;
      error = (e as Error).message;
    }
    const wrote = await finishJob(
      this.db,
      job.id,
      r
        ? {
            text: r.message,
            result: {
              plan: r.plan,
              found: r.found.map((f) => ({
                prompt: f.prompt,
                headlines: f.results.length,
                hashes: f.results.map((h) => h.hash),
              })),
              rewritten: r.rewritten,
              dropped: r.dropped,
            },
            usage: r.usage,
          }
        : { error: error ?? 'unknown error' },
    );
    if (!wrote) return; // cancelled meanwhile
    const row = await getJob(this.db, job.id);
    if (row) this.o.onFinished?.(row);
  }

  /**
   * create_watcher: the user said yes to a plan. Builds the zones/markets config from the plan's
   * search results (projects/watcher.ts) and creates a launched project with a 15-day backfill.
   * A job is set up once: the project id is saved on the job.
   */
  async createWatcher(sessionId: string, id: string): Promise<string> {
    const j = await getJob(this.db, id);
    if (!j || j.sessionId !== sessionId)
      throw new Error(`no job ${id} in this conversation`);
    const plan = j.status === 'done' ? planOf(j) : null;
    if (!plan) throw new Error(`job ${id} has no finished plan to set up`);
    const made = j.result?.created as
      { projectId: string; name: string } | undefined;
    if (made)
      return `ALREADY SET UP: this plan is already the project "${made.name}" (${made.projectId}). Nothing new was created.`;

    // each prompt's result titles; plans saved before hashes were stored are searched again
    const found = (j.result?.found ?? []) as {
      prompt: string;
      hashes?: string[];
    }[];
    const buckets: PlanBucket[] = [];
    for (const prompt of plan.prompts) {
      const saved = found.find((f) => f.prompt === prompt)?.hashes;
      const hashes = saved?.length
        ? saved
        : (
            await searchCorpus(prompt, {
              k: PLANNER_CONFIG.k,
              countries: plan.countries?.[prompt],
            })
          ).results.map((r) => r.hash);
      if (hashes.length)
        buckets.push({ prompt, hashes, countries: plan.countries?.[prompt] });
    }
    if (!buckets.length)
      throw new Error(
        "none of the plan's angles found any headlines to build from",
      );

    const cfg = await (
      this.o.derive ?? ((b) => deriveWatcher(b, { db: this.db }))
    )(buckets);
    const { rows } = await this.db.query<{ created_by: string | null }>(
      `SELECT created_by FROM chat_session WHERE id = $1`,
      [sessionId],
    );
    const p = await createWatcherProject({
      orgId: this.orgId,
      userId: rows[0]?.created_by ?? null,
      name: plan.name,
      description: j.question,
      config: cfg,
    });
    await this.db.query(
      `UPDATE research_job SET result = result || jsonb_build_object('created', $2::jsonb) WHERE id = $1`,
      [id, JSON.stringify({ projectId: p.id, name: p.name, scope: cfg.scope })],
    );
    this.o.onCreated?.(p.id);

    const topics = cfg.buckets.map((b) => b.prompt).join('; ');
    const where =
      cfg.scope.kind === 'global'
        ? 'news from anywhere in the world'
        : `news placed in ${cfg.scope.countries.join(', ')}`;
    return (
      `CREATED project "${p.name}" (${p.id}). It watches ${where}, sorted into ${cfg.buckets.length} topics: ${topics}. ` +
      `It is filling in the last 15 days of news now; that takes a while, and then it keeps up on its own. ` +
      `Tell the user this in plain words (no ids, no technical terms).`
    );
  }

  async cancel(sessionId: string, id: string): Promise<boolean> {
    const job = await getJob(this.db, id);
    if (!job || job.sessionId !== sessionId)
      throw new Error(`no job ${id} in this conversation`);
    const ok = await cancelJob(this.db, id);
    this.active.get(id)?.ctrl.abort();
    return ok;
  }

  async status(sessionId: string): Promise<string> {
    const jobs = await listJobs(this.db, sessionId);
    if (!jobs.length) return 'no jobs in this conversation';
    return jobs
      .map(
        (j) =>
          `${j.id} · ${j.kind} · ${j.status}` +
          (j.status === 'running'
            ? ` for ${secs(j.startedAt)}s`
            : j.finishedAt
              ? ` after ${secs(j.startedAt ?? j.createdAt, j.finishedAt)}s`
              : '') +
          (j.error ? ` · error: ${j.error}` : ''),
      )
      .join('\n');
  }

  async report(sessionId: string, id: string): Promise<string> {
    const j = await getJob(this.db, id);
    if (!j || j.sessionId !== sessionId)
      throw new Error(`no job ${id} in this conversation`);
    if (j.status !== 'done')
      return `job ${id} is ${j.status}${j.error ? `: ${j.error}` : ''}; nothing to show`;
    const plan = planOf(j);
    return (
      `MESSAGE of planning job ${id}. Show it to the user as written, then wait for their answer:\n\n${j.text}` +
      (plan
        ? `\n\n(PLAN, for you only: "${plan.name}", watching: ${plan.prompts.join('; ')})`
        : '')
    );
  }

  /** Waits for every job of this process (tests, clean exit). */
  async idle(): Promise<void> {
    await Promise.all([...this.active.values()].map((a) => a.done));
  }

  /** Cancels every job of this process (exit). */
  async shutdown(): Promise<void> {
    for (const [id, a] of this.active)
      await this.cancel(a.sessionId, id).catch(() => undefined);
    await this.idle();
  }
}
