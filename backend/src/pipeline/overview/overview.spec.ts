/** Overview and backfill progress over real rows. SQL tests: need TEST_DATABASE_URL like stories.spec.ts. */
import { randomUUID } from 'node:crypto';
import { createTestDb, sqlDescribe } from '../test-db';
import { backfillProgress } from './backfill';
import { projectOverview, projectSummary } from './overview';

const vec = `[${Array.from({ length: 384 }, (_, i) => (i === 0 ? 1 : 0)).join(',')}]`;
const at = (s: string) => new Date(`2026-11-${s}:00Z`);

sqlDescribe('project overview (Postgres)', () => {
  let t: Awaited<ReturnType<typeof createTestDb>>;
  beforeAll(async () => {
    t = await createTestDb('ma_overview');
  }, 60_000);
  afterAll(() => t.close());

  async function story(p: string, mergedInto: string | null = null) {
    const { rows } = await t.pool.query<{ id: string }>(
      `INSERT INTO stories (project_id, centroid, centroid_updated_at, outlets, places, orgs, first_seen, last_seen, merged_into)
       VALUES ($1, $2, now(), '{}', '{}', '{}', now(), now(), $3) RETURNING id`,
      [p, vec, mergedInto],
    );
    return rows[0].id;
  }
  /** A headline at `ts` (null story = not attached yet); label: incident | commentary | null. */
  async function headline(
    p: string,
    storyId: string | null,
    ts: Date,
    label: 'incident' | 'commentary' | null,
    source = 'a.com',
  ) {
    const id = randomUUID();
    await t.pool.query(
      `INSERT INTO article (project_id, gkg_record_id, file_stamp, ts, source, url, title, countries, places, themes, orgs, story_id)
       VALUES ($1, $2, '20261101000000', $3, $4, 'http://x', $5, '{}', '{}', '{}', '{}', $6)`,
      [p, id, ts, source, `title ${id.slice(0, 4)}`, storyId],
    );
    if (label)
      await t.pool.query(
        `INSERT INTO article_label (project_id, gkg_record_id, label, reason, confidence, source, classifier)
         VALUES ($1, $2, $3, 'other', 0.9, 'model', 't')`,
        [p, id, label],
      );
  }

  it('is empty for a project without headlines', async () => {
    const p = await t.project();
    expect((await projectOverview(t.pool, p)).status).toBe('empty');
  });

  it('counts what the project holds, on the project’s own clock', async () => {
    const p = await t.project();
    // spike: 10 headlines on the 13th, then nothing (finished)
    const spike = await story(p);
    for (let i = 0; i < 10; i++)
      await headline(p, spike, at(`13T${10 + i}:00`), 'incident');
    // alive: one on the 15th, three on the 16th; a story merged into it adds one on the 16th
    const alive = await story(p);
    const folded = await story(p, alive);
    await headline(p, alive, at('15T09:00'), 'commentary', 'b.com');
    await headline(p, alive, at('16T09:00'), 'incident', 'c.co.uk');
    await headline(p, alive, at('16T09:30'), null);
    await headline(p, alive, at('16T10:00'), 'incident');
    await headline(p, folded, at('16T10:30'), 'commentary', 'b.com');
    // a headline not attached to any story yet still counts in the day bars
    await headline(p, null, at('16T11:00'), null);
    await t.pool.query(
      `INSERT INTO ingest_log (project_id, file_stamp, file_time, status) VALUES ($1, '20261117110000', $2, 'ok')`,
      [p, at('17T11:00')],
    );
    for (const slice of ['13T10:30', '16T09:30', '16T10:00'])
      await t.pool.query(
        `INSERT INTO burst_alert (project_id, slice_ts, kinds, detection_ids, facts) VALUES ($1, $2, '{spike}', '{}', '{}')`,
        [p, at(slice)],
      );

    const o = await projectOverview(
      t.pool,
      p,
      new Date('2026-12-30T00:00:00Z'),
    );
    expect(o.status).toBe('ready');
    // now = end of the newest file, not the real clock
    expect(o.asOf).toBe('2026-11-17T11:15:00.000Z');
    expect([o.firstDay, o.lastDay]).toEqual(['2026-11-13', '2026-11-17']);
    expect(await projectSummary(t.pool, p)).toEqual({
      firstDay: '2026-11-13',
      lastDay: '2026-11-16',
      headlines: 16,
      stories: 2,
      outlets: 3,
    });
    expect(
      o.waves.map((w) => [
        w.day,
        w.incident,
        w.commentary,
        w.unlabeled,
        w.alerts,
      ]),
    ).toEqual([
      ['2026-11-13', 10, 0, 0, 1],
      ['2026-11-14', 0, 0, 0, 0],
      ['2026-11-15', 0, 1, 0, 0],
      ['2026-11-16', 2, 1, 2, 2],
      ['2026-11-17', 0, 0, 0, 0],
    ]);
    expect(o.waves[4].partial).toBe(true);
    expect(o.waves[0].partial).toBe(false);
    expect(o.metrics).toMatchObject({
      alive: 1, // the 15th is inside 72 hours of the 17th; the spike story (13th) is not
      newToday: 0,
      alerts: 3,
      alertsAlive: 2,
      lifespanStories: 1,
    });
    expect(o.metrics.medianLifespanDays).toBe(0.4); // 10:00 to 19:00 = 9 hours
    expect(o.alive).toHaveLength(1);
    expect(o.alive[0]).toMatchObject({ id: alive, headlines: 5, outlets: 3 });
    expect(o.alive[0].spark).toEqual([1, 4, 0]);
    // the ranking calls it surging: all its headlines are in the recent half of the window
    expect(o.alive[0].age).toEqual({ kind: 'surging' });
    expect(o.lifecycle).toMatchObject({ shaped: 1, stories: 2 });
    expect(o.lifecycle.behaviours.find((b) => b.id === 'spike')?.stories).toBe(
      1,
    );
    expect(o.ranking).toBe('rebuilt');
  });

  it('marks a story whose first headline is under a day old as new', async () => {
    const p = await t.project();
    const s = await story(p);
    await headline(p, s, at('16T01:00'), 'incident');
    await headline(p, s, at('16T02:00'), 'incident');
    const o = await projectOverview(t.pool, p, at('16T03:00'));
    expect(o.metrics.newToday).toBe(1);
    expect(o.alive[0].age).toEqual({ kind: 'new' });
  });

  it('uses saved days for the daily top 10', async () => {
    const p = await t.project();
    const [a, b, c] = [await story(p), await story(p), await story(p)];
    for (const s of [a, b, c]) {
      await headline(p, s, at('13T10:00'), 'incident');
      await headline(p, s, at('14T10:00'), 'incident');
    }
    const save = (day: string, id: string, rank: number) =>
      t.pool.query(
        `INSERT INTO story_rank_day (project_id, day, scope, story_id, as_of, headlines, outlets, recent, previous,
                coherence, median_age_hours, velocity, incident, terms, score, rank, ranked, labels)
         VALUES ($1, $2, 'all', $3, now(), 2, 1, 1, 1, 1, 1, 0, true, '{}', 1, $4, 3,
                 '{"coverage":"WIDE","momentum":"SURGING","momentumMultiple":3,"focus":"TIGHT","freshness":"FRESH"}')`,
        [p, day, id, rank],
      );
    await save('2026-11-13', a, 1);
    await save('2026-11-13', b, 2);
    await save('2026-11-14', b, 1);
    await save('2026-11-14', c, 2);
    const o = await projectOverview(t.pool, p, at('14T12:00'));
    expect(o.ranking).toBe('saved');
    // day 2's top list is {b, c}: c is new, b is not
    expect(o.waves.map((w) => w.newInTop)).toEqual([null, 0.5]);
    expect(o.meanNewInTop).toBe(0.5);
    expect(o.alive.map((s) => s.id)).toEqual([b, c, a]); // ranking order; a is unranked on the last day, so last
  });
});

sqlDescribe('backfill progress (Postgres)', () => {
  let t: Awaited<ReturnType<typeof createTestDb>>;
  beforeAll(async () => {
    t = await createTestDb('ma_backfill');
  }, 60_000);
  afterAll(() => t.close());

  const stamp = (s: string) => s.replace(/[-:T]/g, '').slice(0, 14);

  it('is a draft until launched', async () => {
    const p = await t.project();
    expect((await backfillProgress(t.pool, p)).state).toBe('draft');
  });

  it('reads done files from ingest_log, newest first, with a pace-based time left', async () => {
    const p = await t.project();
    await t.pool.query(
      `UPDATE project SET launched_at = '2026-12-02T12:00:00Z', backfill_days = 2 WHERE id = $1`,
      [p],
    );
    const now = new Date('2026-12-03T00:00:00Z');
    // the worker did the newest 96 + 10 files of a 192-file window; 10 of them in the last 10 minutes
    const rows: [string, Date][] = [];
    for (let i = 0; i < 106; i++) {
      const ft = new Date(Date.parse('2026-12-02T12:00:00Z') - i * 900_000);
      rows.push([stamp(ft.toISOString()), ft]);
    }
    for (const [i, [s, ft]] of rows.entries())
      await t.pool.query(
        `INSERT INTO ingest_log (project_id, file_stamp, file_time, status, updated_at) VALUES ($1, $2, $3, 'ok', $4)`,
        [
          p,
          s,
          ft,
          new Date(now.getTime() - (i < 10 ? 60_000 * (i + 0.5) : 3_600_000)),
        ],
      );
    // an unfinished error does not count as done
    await t.pool.query(
      `INSERT INTO ingest_log (project_id, file_stamp, file_time, status, attempts) VALUES ($1, '20261130120000', '2026-11-30T12:00:00Z', 'error', 1)`,
      [p],
    );
    const b = await backfillProgress(t.pool, p, { now });
    expect(b).toMatchObject({
      state: 'running',
      filesDone: 106,
      filesTotal: 192,
    });
    expect(b.days.map((d) => [d.day, d.state])).toEqual([
      ['2026-11-30', 'pending'],
      ['2026-12-01', 'active'],
      ['2026-12-02', 'done'],
    ]);
    expect(b.daysDone).toBe(1);
    // 86 files left at 10 files per 10 minutes
    expect(b.etaSeconds).toBe(86 * 60);
    expect(b.lastSyncedAt).not.toBeNull();
  });

  it('is done when the window is filled, and paused when the user paused', async () => {
    const p = await t.project();
    await t.pool.query(
      `UPDATE project SET launched_at = '2026-12-02T01:00:00Z', backfill_days = 1 WHERE id = $1`,
      [p],
    );
    for (let i = 0; i < 96; i++) {
      const ft = new Date(Date.parse('2026-12-02T01:00:00Z') - i * 900_000);
      await t.pool.query(
        `INSERT INTO ingest_log (project_id, file_stamp, file_time, status) VALUES ($1, $2, $3, 'ok')`,
        [p, stamp(ft.toISOString()), ft],
      );
    }
    const done = await backfillProgress(t.pool, p, {
      now: new Date('2026-12-03T00:00:00Z'),
    });
    expect(done).toMatchObject({ state: 'done', etaSeconds: null });
    await t.pool.query(`UPDATE project SET fetch_paused = true WHERE id = $1`, [
      p,
    ]);
    expect((await backfillProgress(t.pool, p)).state).toBe('paused');
  });
});
