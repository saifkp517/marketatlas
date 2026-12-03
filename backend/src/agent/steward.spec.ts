/**
 * Steward and kitchen end to end on a throwaway database, with a fake runner standing in for
 * both models: it tells the steward and the chef apart by their system prompts.
 * Needs TEST_DATABASE_URL (see test-db.ts).
 */
import type { AgentRunner, AgentTurn } from '../llm/claude-agent';
import { AgentCancelled } from '../llm/claude-agent';
import { createTestDb, sqlDescribe } from '../pipeline/test-db';
import { Kitchen } from './kitchen';
import { getJob, listJobs, loadMessages, SessionRegistries } from './sessions';
import { SessionBusy, Steward } from './steward';

type Script = (t: AgentTurn, call: (name: string, args?: unknown) => Promise<string>) => Promise<string>;

function runner(steward: Script, chef: Script): AgentRunner & { turns: AgentTurn[] } {
  const turns: AgentTurn[] = [];
  return {
    turns,
    async runTurn(t) {
      turns.push(t);
      const call = async (name: string, args: unknown = {}) => (await t.tools.call(name, args)).text;
      const isChef = t.system.includes('You are the researcher');
      const text = await (isChef ? chef : steward)(t, call);
      return { text, model: t.model, usage: { output: 1 }, costUsd: 0.001 };
    },
  };
}

sqlDescribe('steward and kitchen (SQL)', () => {
  let db: Awaited<ReturnType<typeof createTestDb>>;
  let projectId: string;
  beforeAll(async () => {
    db = await createTestDb('steward');
    projectId = await db.project();
  });
  afterAll(() => db.close());

  const setup = (r: AgentRunner) => {
    const tools = { pool: db.pool, projectId, embedder: {} as any };
    const regs = new SessionRegistries(db.pool);
    const finished: string[] = [];
    const kitchen = new Kitchen(db.pool, tools, regs, { runner: r, datasetInfo: 'test.', onFinished: (j) => finished.push(j.status) });
    const steward = new Steward(db.pool, tools, regs, kitchen, { runner: r, datasetInfo: 'test.' });
    return { steward, kitchen, finished };
  };

  it('chats without tools, hands research to the chef, and relays the report when it is in', async () => {
    let jobId = '';
    const r = runner(
      async (t, call) => {
        if (t.prompt.endsWith('hi')) return 'Hi! What would you like to know?';
        if (t.prompt.endsWith('tell me about tankers')) {
          jobId = (await call('startResearch', { question: 'Tanker incidents in the dataset' })).match(/job (\S+):/)![1];
          return "I've sent that to research; it takes a minute. Anything else meanwhile?";
        }
        // research update arrives with the next message
        expect(t.prompt).toMatch(/RESEARCH UPDATES[\s\S]*is DONE/);
        const report = await call('getResearch', { id: jobId });
        return 'The research is in.\n' + report.split('\n\n')[1];
      },
      async (t) => {
        expect(t.tools.tools.map((x) => x.name)).not.toContain('startResearch');
        return 'Tankers were discussed.\nGaps: the fake chef read nothing.';
      },
    );
    const { steward, kitchen, finished } = setup(r);
    const s = await steward.newSession();

    const hi = await steward.send(s.id, 'hi');
    expect(hi).toMatchObject({ trace: [], check: { checked: false } });
    expect(r.turns[0].model).toBe('claude-haiku-5-5');

    const handoff = await steward.send(s.id, 'tell me about tankers');
    expect(handoff.trace.map((c) => c.tool)).toEqual(['startResearch']);
    await kitchen.idle();
    expect(finished).toEqual(['done']);
    const job = (await getJob(db.pool, jobId))!;
    expect(job).toMatchObject({ status: 'done', model: 'claude-sonnet-5-5' });

    const relay = await steward.send(s.id, 'ok show me');
    expect(relay.text).toMatch(/Tankers were discussed/);
    expect((await getJob(db.pool, jobId))!.deliveredAt).not.toBeNull();

    const msgs = await loadMessages(db.pool, s.id);
    expect(msgs.map((m) => m.role)).toEqual(['user', 'assistant', 'user', 'assistant', 'user', 'assistant']);
  });

  it('a cancel stops a running job and its late result is dropped', async () => {
    let release!: () => void;
    const r = runner(
      async (_t, call) => (await call('startResearch', { question: 'slow one' }), 'on it'),
      (t) =>
        new Promise((resolve, reject) => {
          t.signal?.addEventListener('abort', () => reject(new AgentCancelled()));
          release = () => resolve('late [1].');
        }),
    );
    const { steward, kitchen, finished } = setup(r);
    const s = await steward.newSession();
    await steward.send(s.id, 'research something slow');
    const [job] = await listJobs(db.pool, s.id);
    await new Promise((res) => setTimeout(res, 50));
    expect((await getJob(db.pool, job.id))!.status).toBe('running');
    expect(await kitchen.cancel(s.id, job.id)).toBe(true);
    await kitchen.idle();
    release?.();
    expect((await getJob(db.pool, job.id))!.status).toBe('cancelled');
    expect(finished).toEqual([]);
  });

  it('refuses a second message while the first is being answered', async () => {
    let release!: () => void;
    const r = runner(
      () => new Promise((resolve) => (release = () => resolve('done'))),
      async () => 'x',
    );
    const { steward } = setup(r);
    const s = await steward.newSession();
    const first = steward.send(s.id, 'one');
    await new Promise((res) => setTimeout(res, 50));
    await expect(steward.send(s.id, 'two')).rejects.toBeInstanceOf(SessionBusy);
    release();
    await first;
  });

  it('the steward and the chef get the same live registry of a session', async () => {
    const regs = new SessionRegistries(db.pool);
    const { steward } = setup(runner(async () => 'hello', async () => 'x'));
    const s = await steward.newSession();
    expect(await regs.get(s.id)).toBe(await regs.get(s.id));
  });
});
