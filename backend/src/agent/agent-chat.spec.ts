/**
 * The chat service and controller on a throwaway database, with a fake runner standing in for
 * the claude CLI. The controller runs with sign-in and the app's db stubbed (the user is
 * `mockUser`, always a member of every project), so what is tested is its own mapping: 400,
 * 404, 409, 503. Needs TEST_DATABASE_URL (see pipeline/test-db.ts).
 */
import { BadRequestException, ConflictException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import type { AgentRunner, AgentTurn } from '../llm/claude-agent';
import { AgentCancelled } from '../llm/claude-agent';
import { createTestDb, sqlDescribe } from '../pipeline/test-db';

let mockUser = 'u1';
jest.mock('drizzle-orm', () => ({ and: () => 0, eq: () => 0 }));
jest.mock('better-auth/node', () => ({ fromNodeHeaders: () => ({}) }));
jest.mock('../auth/auth', () => ({
  auth: { api: { getSession: async () => ({ user: { id: mockUser } }) } },
}));
// requireMember and requireProject both await db.select().from().where(): one row is enough.
jest.mock('../db/client', () => {
  const rows = () => [{ id: 'x', userId: mockUser, role: 'member' }];
  const chain: any = { from: () => chain, where: () => chain, then: (f: any) => Promise.resolve(rows()).then(f) };
  return { db: { select: () => chain }, pool: {}, schema: { project: {}, member: {} } };
});

import { AgentChatService, ChatNotFound } from './agent-chat.service';
import { getJob, listJobs, listSessions } from './sessions';
import { SessionBusy } from './steward';
import { ChatController } from '../projects/chat.controller';

type Script = (t: AgentTurn, call: (name: string, args?: unknown) => Promise<string>) => Promise<string>;

function runner(steward: Script, chef: Script): AgentRunner {
  return {
    async runTurn(t) {
      const call = async (name: string, args: unknown = {}) => (await t.tools.call(name, args)).text;
      const isChef = t.system.includes('You are the researcher');
      const text = await (isChef ? chef : steward)(t, call);
      return { text, model: t.model, usage: { output: 1 }, costUsd: 0.002 };
    },
  };
}

sqlDescribe('agent chat service and controller (SQL)', () => {
  let db: Awaited<ReturnType<typeof createTestDb>>;
  let projectA: string;
  let projectB: string;
  beforeAll(async () => {
    db = await createTestDb('agentchat');
    projectA = await db.project();
    projectB = await db.project();
    for (const u of ['u1', 'u2'])
      await db.pool.query(`INSERT INTO "user" (id, name, email) VALUES ($1, $1, $1 || '@x.test')`, [u]);
  });
  afterAll(() => db.close());
  beforeEach(() => {
    mockUser = 'u1';
    process.env.SUMMARIES = 'claude-cli';
  });

  const service = (r: AgentRunner) => new AgentChatService({ pool: db.pool, runner: r, datasetInfo: 'test.' });
  const hello = runner(async () => 'Hello there.', async () => 'x');
  const rejects = (p: Promise<unknown>, e: new (...a: any[]) => Error) => expect(p).rejects.toBeInstanceOf(e);

  it('answers a message with the reply, a trace summary and the cost, and saves the conversation', async () => {
    const svc = service(
      runner(
        async (t, call) => {
          await call('researchStatus');
          return 'Hello there.';
        },
        async () => 'x',
      ),
    );
    const s = await svc.newSession(projectA, 'u1');
    const turn = await svc.send(projectA, 'u1', s.id, 'hi');
    expect(turn).toMatchObject({ text: 'Hello there.', costUsd: 0.002, check: { checked: false }, sources: [] });
    expect(turn.trace[0]).toEqual({ tool: 'researchStatus', ms: expect.any(Number) });
    expect(turn.trace[0]).not.toHaveProperty('args');
    const d = await svc.detail(projectA, 'u1', s.id);
    expect(d.messages.map((m) => m.role)).toEqual(['user', 'assistant']);
    expect(d.session.title).toBe('hi');
    expect(d.session).not.toHaveProperty('registry');
  });

  it('a session is visible only in its project and only to the user who made it', async () => {
    const svc = service(hello);
    const s = await svc.newSession(projectA, 'u1');
    await svc.send(projectA, 'u1', s.id, 'hi');
    // another user, another project, an id that does not exist
    for (const [p, u, id] of [
      [projectA, 'u2', s.id],
      [projectB, 'u1', s.id],
      [projectA, 'u1', '00000000-0000-4000-8000-000000000000'],
    ] as const) {
      await rejects(svc.detail(p, u, id), ChatNotFound);
      await rejects(svc.send(p, u, id, 'hi'), ChatNotFound);
      await rejects(svc.jobs(p, u, id), ChatNotFound);
      await rejects(svc.job(p, u, id, '00000000-0000-4000-8000-000000000000'), ChatNotFound);
      await rejects(svc.cancel(p, u, id, '00000000-0000-4000-8000-000000000000'), ChatNotFound);
    }
    // a session without an owner (the terminal client's) is nobody's here
    const { rows } = await db.pool.query(
      `INSERT INTO chat_session (project_id) VALUES ($1) RETURNING id`,
      [projectA],
    );
    await rejects(svc.detail(projectA, 'u1', rows[0].id), ChatNotFound);
    // and the list shows only the user's own sessions of that project
    await svc.newSession(projectB, 'u1');
    await svc.newSession(projectA, 'u2');
    const mine = await svc.listSessions(projectA, 'u1');
    expect(mine.length).toBeGreaterThan(0);
    expect(mine.every((x) => x.projectId === projectA && x.createdBy === 'u1')).toBe(true);
    expect(mine.map((x) => x.id)).toContain(s.id);
  });

  it('keeps one kitchen and steward per project, created on first use', async () => {
    const svc = service(hello);
    const a = svc.room(projectA);
    expect(svc.room(projectA)).toBe(a);
    const b = svc.room(projectB);
    expect(b).not.toBe(a);
    expect(b.kitchen).not.toBe(a.kitchen);
    expect(b.steward).not.toBe(a.steward);
  });

  it('a job belongs to its session: another session of the same user cannot read or cancel it', async () => {
    const svc = service(
      runner(
        async (_t, call) => (await call('startResearch', { question: 'tankers' }), 'on it'),
        async () => 'Tankers were discussed.\nGaps: none.',
      ),
    );
    const s1 = await svc.newSession(projectA, 'u1');
    const s2 = await svc.newSession(projectA, 'u1');
    await svc.send(projectA, 'u1', s1.id, 'research tankers');
    await svc.idle();
    const [job] = await svc.jobs(projectA, 'u1', s1.id);
    expect(job).toMatchObject({ status: 'done', question: 'tankers' });
    expect(job).not.toHaveProperty('text');
    expect(await svc.job(projectA, 'u1', s1.id, job.id)).toMatchObject({ text: expect.stringContaining('Tankers') });
    await rejects(svc.job(projectA, 'u1', s2.id, job.id), ChatNotFound);
    await rejects(svc.cancel(projectA, 'u1', s2.id, job.id), ChatNotFound);
    // an ended job is not cancelled
    expect(await svc.cancel(projectA, 'u1', s1.id, job.id)).toMatchObject({ cancelled: false, job: { status: 'done' } });
    const d = await svc.detail(projectA, 'u1', s1.id);
    expect(d.jobs).toHaveLength(1);
    expect(d.jobs[0]).not.toHaveProperty('text');
  });

  it('cancels a running job and drops its late result', async () => {
    let release!: () => void;
    const svc = service(
      runner(
        async (_t, call) => (await call('startResearch', { question: 'slow one' }), 'on it'),
        (t) =>
          new Promise((resolve, reject) => {
            t.signal?.addEventListener('abort', () => reject(new AgentCancelled()));
            release = () => resolve('late [1].');
          }),
      ),
    );
    const s = await svc.newSession(projectA, 'u1');
    await svc.send(projectA, 'u1', s.id, 'research something slow');
    await new Promise((res) => setTimeout(res, 50));
    const [job] = await listJobs(db.pool, s.id);
    expect((await getJob(db.pool, job.id))!.status).toBe('running');
    expect(await svc.cancel(projectA, 'u1', s.id, job.id)).toMatchObject({ cancelled: true, job: { status: 'cancelled' } });
    await svc.idle();
    release?.();
    expect((await getJob(db.pool, job.id))!.status).toBe('cancelled');
  });

  it('refuses a second message while the first is being answered', async () => {
    let release!: () => void;
    const svc = service(
      runner(
        () => new Promise((resolve) => (release = () => resolve('done'))),
        async () => 'x',
      ),
    );
    const s = await svc.newSession(projectA, 'u1');
    const first = svc.send(projectA, 'u1', s.id, 'one');
    await new Promise((res) => setTimeout(res, 50));
    await rejects(svc.send(projectA, 'u1', s.id, 'two'), SessionBusy);
    release();
    await first;
  });

  it('shutdown cancels running jobs and recovery fails jobs a dead process left', async () => {
    const svc = service(
      runner(
        async (_t, call) => (await call('startResearch', { question: 'slow' }), 'on it'),
        (t) => new Promise((_res, reject) => t.signal?.addEventListener('abort', () => reject(new AgentCancelled()))),
      ),
    );
    const s = await svc.newSession(projectA, 'u1');
    await svc.send(projectA, 'u1', s.id, 'research something slow');
    await new Promise((res) => setTimeout(res, 50));
    await svc.onModuleDestroy();
    expect((await listJobs(db.pool, s.id))[0].status).toBe('cancelled');
    // a queued job nobody runs (as after a crash) is failed at startup
    await db.pool.query(`INSERT INTO research_job (session_id, question, model, status) VALUES ($1, 'orphan', 'm', 'running')`, [s.id]);
    await svc.onModuleInit();
    const orphan = (await listJobs(db.pool, s.id)).find((j) => j.question === 'orphan')!;
    expect(orphan).toMatchObject({ status: 'failed', error: expect.stringContaining('restarted') });
  });

  describe('controller', () => {
    const ctl = (svc: AgentChatService) => new ChatController(svc);
    const req = {} as any;
    const send = (c: ChatController, id: string, message: unknown) =>
      c.send(req, 'org1', projectA, id, { message } as any);

    it('maps an empty message to 400, the CLI being off to 503, a busy session to 409', async () => {
      let release!: () => void;
      const c = ctl(
        service(
          runner(
            () => new Promise((resolve) => (release = () => resolve('done'))),
            async () => 'x',
          ),
        ),
      );
      const s = await c.newSession(req, 'org1', projectA);
      await expect(send(c, s.id, '   ')).rejects.toBeInstanceOf(BadRequestException);
      await expect(send(c, s.id, undefined)).rejects.toBeInstanceOf(BadRequestException);
      await expect(send(c, s.id, 'x'.repeat(4001))).rejects.toBeInstanceOf(BadRequestException);
      process.env.SUMMARIES = '';
      await expect(send(c, s.id, 'hi')).rejects.toBeInstanceOf(ServiceUnavailableException);
      // reading and cancelling work without the CLI
      expect((await c.session(req, 'org1', projectA, s.id)).messages).toEqual([]);
      process.env.SUMMARIES = 'claude-cli';
      const first = send(c, s.id, 'one');
      await new Promise((res) => setTimeout(res, 50));
      await expect(send(c, s.id, 'two')).rejects.toBeInstanceOf(ConflictException);
      release();
      expect(await first).toMatchObject({ text: 'done' });
    });

    it("maps someone else's session and job to 404", async () => {
      const c = ctl(service(hello));
      const s = await c.newSession(req, 'org1', projectA);
      mockUser = 'u2';
      const none = '00000000-0000-4000-8000-000000000000';
      await expect(c.session(req, 'org1', projectA, s.id)).rejects.toBeInstanceOf(NotFoundException);
      await expect(send(c, s.id, 'hi')).rejects.toBeInstanceOf(NotFoundException);
      await expect(c.jobs(req, 'org1', projectA, s.id)).rejects.toBeInstanceOf(NotFoundException);
      await expect(c.job(req, 'org1', projectA, s.id, none)).rejects.toBeInstanceOf(NotFoundException);
      await expect(c.cancel(req, 'org1', projectA, s.id, none)).rejects.toBeInstanceOf(NotFoundException);
      expect(await c.sessions(req, 'org1', projectA)).toEqual(
        (await listSessions(db.pool, projectA, 'u2')),
      );
      mockUser = 'u1';
      expect(await c.jobs(req, 'org1', projectA, s.id)).toEqual([]);
      await expect(c.job(req, 'org1', projectA, s.id, none)).rejects.toBeInstanceOf(NotFoundException);
    });
  });
});
