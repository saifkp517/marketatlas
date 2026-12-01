/** Alert history: grouping of detector hits (pure) and the alert_day row (needs TEST_DATABASE_URL). */
import { createTestDb, sqlDescribe } from '../test-db';
import { alertEntries, writeAlertDay } from './history';

const hit = (o: Partial<Parameters<typeof alertEntries>[0][number]>) => ({
  id: 'd0',
  story_id: null,
  kind: 'building',
  slice_ts: new Date('2026-11-20T10:00:00Z'),
  outcome: 'fired',
  reason: null,
  alert_id: 'a0',
  storyline_id: null,
  ...o,
});

describe('alertEntries', () => {
  it('merges the hits of one scope and slice; a fired spike and a cooled-down building stay one fired entry', () => {
    const [e] = alertEntries([
      hit({ id: 'd1', kind: 'building', alert_id: 'a1' }),
      hit({
        id: 'd2',
        kind: 'spike',
        outcome: 'suppressed',
        reason: 'spike_cooldown',
        alert_id: null,
      }),
    ]);
    expect(e).toMatchObject({
      id: 'a1',
      outcome: 'fired',
      reason: null,
      kinds: ['building'],
    });
    expect(e.detections.map((d) => [d.id, d.outcome, d.reason])).toEqual([
      ['d1', 'fired', null],
      ['d2', 'suppressed', 'spike_cooldown'],
    ]);
  });

  it('keeps the reason of a suppressed entry, separates stories and slices, and marks undecided hits', () => {
    const out = alertEntries([
      hit({
        id: 'd1',
        story_id: 's1',
        kind: 'spike',
        outcome: 'suppressed',
        reason: 'not_incident',
        alert_id: null,
        storyline_id: 'l1',
      }),
      hit({ id: 'd2', story_id: 's2', outcome: null, alert_id: null }),
      hit({ id: 'd3', slice_ts: new Date('2026-11-20T09:00:00Z') }),
    ]);
    expect(out.map((e) => [e.storyId, e.outcome, e.reason])).toEqual([
      [null, 'fired', null], // 09:00 first
      ['s1', 'suppressed', 'not_incident'],
      ['s2', 'suppressed', 'undecided'],
    ]);
    expect(out[1]).toMatchObject({ storylineId: 'l1', kinds: ['spike'] });
  });
});

sqlDescribe('writeAlertDay (Postgres)', () => {
  let db: Awaited<ReturnType<typeof createTestDb>>;
  beforeAll(async () => (db = await createTestDb('alert_day')));
  afterAll(() => db.close());

  it('saves the 24 hours up to asOf once, fired and suppressed, and refuses any update', async () => {
    const p = await db.project();
    const ins = (
      slice: string,
      outcome: string | null,
      reason: string | null,
    ) =>
      db.pool.query(
        `INSERT INTO detections (project_id, kind, slice_ts, observed, expected, outcome, reason)
         VALUES ($1, 'building', $2, 9, 1, $3, $4)`,
        [p, slice, outcome, reason],
      );
    await ins('2026-11-19T23:45:00Z', 'fired', null); // yesterday: not in this day
    await ins('2026-11-20T00:00:00Z', 'fired', null);
    await ins('2026-11-20T10:15:00Z', 'suppressed', 'spike_cooldown');
    const asOf = new Date('2026-11-20T23:59:59.999Z');
    expect(await writeAlertDay(db.pool, p, asOf)).toBe(1);
    expect(await writeAlertDay(db.pool, p, asOf)).toBe(0); // insert once
    const { rows } = await db.pool.query(
      `SELECT day::text, fired, suppressed, alerts FROM alert_day WHERE project_id = $1`,
      [p],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      day: '2026-11-20',
      fired: 1,
      suppressed: 1,
    });
    expect(
      rows[0].alerts.map((a: { reason: string | null }) => a.reason),
    ).toEqual([null, 'spike_cooldown']);
    // a quiet day still gets its row
    expect(
      await writeAlertDay(db.pool, p, new Date('2026-11-21T23:59:59.999Z')),
    ).toBe(1);
    await expect(
      db.pool.query(`UPDATE alert_day SET fired = 9 WHERE project_id = $1`, [
        p,
      ]),
    ).rejects.toThrow(/append-only/);
  });
});
