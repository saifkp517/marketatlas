/** Alert history view: range parsing (pure), then the read query against Postgres (needs TEST_DATABASE_URL). */
import { createTestDb, sqlDescribe } from '../test-db';
import { alertDays, dayRange, withHeadlines } from './alert-days';

describe('dayRange', () => {
  it('takes one day, a range, or nothing', () => {
    expect(dayRange({ day: '2026-11-20' })).toEqual({
      from: '2026-11-20',
      to: '2026-11-20',
    });
    expect(dayRange({ from: '2026-11-18', to: '2026-11-20' })).toEqual({
      from: '2026-11-18',
      to: '2026-11-20',
    });
    expect(dayRange({ from: '2026-11-18' })).toEqual({
      from: '2026-11-18',
      to: undefined,
    });
    expect(dayRange({})).toEqual({ from: undefined, to: undefined });
  });

  it('refuses a malformed day, a day that does not exist and a backwards range', () => {
    expect(dayRange({ day: '20/11/2026' })).toBeNull();
    expect(dayRange({ day: '2026-13-40' })).toBeNull();
    expect(dayRange({ from: '2026-11-21', to: '2026-11-20' })).toBeNull();
  });
});

describe('withHeadlines', () => {
  it('adds the story headline, none for a project-wide entry', () => {
    const entry = {
      id: null,
      sliceTs: '2026-11-20T10:00:00.000Z',
      outcome: 'suppressed' as const,
      reason: 'not_incident',
      kinds: ['spike'],
      detections: [],
    };
    const [a, b] = withHeadlines(
      [
        { ...entry, storyId: 's1' },
        { ...entry, storyId: null },
      ],
      new Map([
        [
          's1',
          {
            id: 's1',
            title: 'headline s1',
            url: 'https://x.test/s1',
            source: 'x.test',
            firstSeen: '2026-11-20T00:00:00.000Z',
          },
        ],
      ]),
    );
    expect(a.headline).toEqual({
      title: 'headline s1',
      url: 'https://x.test/s1',
      source: 'x.test',
    });
    expect(b.headline).toBeNull();
  });
});

sqlDescribe('alertDays (Postgres)', () => {
  let db: Awaited<ReturnType<typeof createTestDb>>;
  beforeAll(async () => (db = await createTestDb('alert_days_view')));
  afterAll(() => db.close());

  it('returns the rows of the range oldest first', async () => {
    const p = await db.project();
    const entry = (outcome: string, reason: string | null) => ({
      id: null,
      sliceTs: '2026-11-20T12:00:00.000Z',
      storyId: null,
      outcome,
      reason,
      kinds: ['building'],
      detections: [],
    });
    for (const [d, alerts, fired] of [
      ['2026-11-19', [], 0],
      [
        '2026-11-20',
        [entry('suppressed', 'not_incident'), entry('fired', null)],
        1,
      ],
      ['2026-11-21', [], 0],
    ] as const)
      await db.pool.query(
        `INSERT INTO alert_day (project_id, day, as_of, alerts, fired, suppressed)
         VALUES ($1, $2, $2::date + interval '1 day' - interval '1 ms', $3::jsonb, $4, $5)`,
        [p, d, JSON.stringify(alerts), fired, alerts.length - fired],
      );

    const all = await alertDays(db.pool, p);
    expect(all.map((r) => r.day)).toEqual([
      '2026-11-19',
      '2026-11-20',
      '2026-11-21',
    ]);
    const one = await alertDays(db.pool, p, {
      from: '2026-11-20',
      to: '2026-11-20',
    });
    expect(one).toHaveLength(1);
    expect(one[0]).toMatchObject({
      day: '2026-11-20',
      fired: 1,
      suppressed: 1,
    });
    expect(one[0].alerts.map((a) => [a.outcome, a.reason])).toEqual([
      ['suppressed', 'not_incident'],
      ['fired', null],
    ]);
    expect(await alertDays(db.pool, p, { from: '2026-11-21' })).toHaveLength(1);
    expect(await alertDays(db.pool, await db.project())).toEqual([]);
  });
});
