/**
 * Sessions, messages and research jobs in SQL. Needs TEST_DATABASE_URL (see test-db.ts).
 */
import { Registry } from './citations';
import { createTestDb, sqlDescribe } from '../pipeline/test-db';
import {
  appendMessage,
  cancelJob,
  createJob,
  createSession,
  finishJob,
  getJob,
  getSession,
  listSessions,
  loadMessages,
  markDelivered,
  saveRegistry,
  startJob,
  undeliveredJobs,
} from './sessions';
import type { TurnResult } from './turn';

const turn = (text: string): TurnResult => ({
  text,
  rendered: text,
  check: { checked: true, ok: true, numbersOk: true, linksOk: true, problems: [], cited: [1] },
  sources: [],
  trace: [{ tool: 'searchHeadlines', args: {}, ms: 5 }],
  attempts: 1,
  model: 'm',
  usage: { input: 1 },
  costUsd: 0.02,
});

sqlDescribe('chat sessions (SQL)', () => {
  let db: Awaited<ReturnType<typeof createTestDb>>;
  let projectId: string;
  beforeAll(async () => {
    db = await createTestDb('chat');
    projectId = await db.project();
  });
  afterAll(() => db.close());

  it('stores messages in order and keeps the registry across loads', async () => {
    const s = await createSession(db.pool, { projectId });
    expect(await appendMessage(db.pool, s.id, { role: 'user', text: 'hi' })).toBe(1);
    expect(await appendMessage(db.pool, s.id, { role: 'assistant', text: 'A tanker was seized [1].', turn: turn('A tanker was seized [1].') })).toBe(2);
    const msgs = await loadMessages(db.pool, s.id);
    expect(msgs.map((m) => [m.seq, m.role, m.text])).toEqual([
      [1, 'user', 'hi'],
      [2, 'assistant', 'A tanker was seized [1].'],
    ]);
    expect(msgs[1].check).toMatchObject({ ok: true });

    const reg = new Registry();
    reg.markShown(JSON.stringify(reg.present([{ url: 'https://a', title: 'Tanker seized', story: '11111111-1111-4111-8111-111111111111' }])));
    await saveRegistry(db.pool, s.id, reg);
    const back = (await getSession(db.pool, s.id))!.registry;
    expect(back.sources[0]).toMatchObject({ n: 1, url: 'https://a', story: 'story-A' });
    expect([...back.shown]).toEqual([1]);
    expect(back.resolveArgs('story-A')).toBe('11111111-1111-4111-8111-111111111111');
    // the next headline continues the numbering
    expect((back.present({ url: 'https://b', title: 'b' }) as any).n).toBe(2);

    expect((await listSessions(db.pool, projectId)).map((x) => x.id)).toContain(s.id);
  });

  it('jobs move forward only; a cancel wins over a late finish', async () => {
    const s = await createSession(db.pool, { projectId });
    const a = await createJob(db.pool, { sessionId: s.id, question: 'tankers?', model: 'sonnet' });
    expect(a.status).toBe('queued');
    expect(await startJob(db.pool, a.id)).toBe(true);
    expect(await startJob(db.pool, a.id)).toBe(false);
    expect(await finishJob(db.pool, a.id, { turn: turn('report [1].') })).toBe(true);
    expect((await getJob(db.pool, a.id))!).toMatchObject({ status: 'done', text: 'report [1].', costUsd: 0.02 });

    const b = await createJob(db.pool, { sessionId: s.id, question: 'mines?', model: 'sonnet' });
    await startJob(db.pool, b.id);
    expect(await cancelJob(db.pool, b.id)).toBe(true);
    expect(await finishJob(db.pool, b.id, { turn: turn('late') })).toBe(false);
    expect((await getJob(db.pool, b.id))!.status).toBe('cancelled');
    expect(await cancelJob(db.pool, a.id)).toBe(false);

    const c = await createJob(db.pool, { sessionId: s.id, question: 'x', model: 'sonnet' });
    await cancelJob(db.pool, c.id);
    expect(await startJob(db.pool, c.id)).toBe(false);

    expect((await undeliveredJobs(db.pool, s.id)).map((j) => j.id)).toEqual([a.id]);
    await markDelivered(db.pool, [a.id]);
    expect(await undeliveredJobs(db.pool, s.id)).toEqual([]);
  });
});
