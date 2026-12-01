/** Storyline history: the pure joins, then the read query against Postgres (needs TEST_DATABASE_URL). */
import { createTestDb, sqlDescribe } from '../test-db';
import {
  assembleDays,
  liveIds,
  mergedLines,
  storylineHistory,
  withHeadlines,
  type DayInput,
  type StoryHead,
} from './history';

const line = (id: string, mergedInto: string | null, at?: string) => ({
  id,
  title: `title ${id}`,
  mergedInto,
  mergedAt: at ? new Date(at) : null,
});

describe('merges', () => {
  // c -> b -> a, d -> a, e is live and alone
  const lines = [
    line('a', null),
    line('b', 'a', '2026-11-17T00:00:00Z'),
    line('c', 'b', '2026-11-16T00:00:00Z'),
    line('d', 'a', '2026-11-18T00:00:00Z'),
    line('e', null),
  ];

  it('follows merged_into to the live storyline', () => {
    const live = liveIds(lines);
    expect([...'abcde'].map((i) => live.get(i))).toEqual([
      'a',
      'a',
      'a',
      'a',
      'e',
    ]);
  });

  it('lists what was merged into a storyline, directly or through another, oldest merge first', () => {
    expect(mergedLines(lines, 'a').map((m) => [m.id, m.mergedInto])).toEqual([
      ['c', 'b'],
      ['b', 'a'],
      ['d', 'a'],
    ]);
    expect(mergedLines(lines, 'b').map((m) => m.id)).toEqual(['c']);
    expect(mergedLines(lines, 'e')).toEqual([]);
  });
});

const head = (id: string, firstSeen: string): StoryHead => ({
  id,
  title: `headline ${id}`,
  url: `https://x.test/${id}`,
  source: 'x.test',
  firstSeen,
});

const day = (d: string, o: Partial<DayInput> = {}): DayInput => ({
  day: d,
  asOf: new Date(`${d}T23:59:59.999Z`),
  n7: 1,
  n14: 1,
  n30: 1,
  baselineWeekly: 0.5,
  trend: 'steady',
  incidentIds: [],
  newIncidentIds: [],
  alertIds: [],
  ...o,
});

describe('assembleDays', () => {
  it('flags a trend change against the day before, never on the first day', () => {
    const out = assembleDays(
      [
        day('2026-11-20', { trend: 'new' }),
        day('2026-11-21', { trend: 'new' }),
        day('2026-11-22', { trend: 'escalating' }),
      ],
      new Map(),
      new Map(),
      new Map(),
    );
    expect(out.map((d) => d.trendChange)).toEqual([
      null,
      null,
      { from: 'new', to: 'escalating' },
    ]);
  });

  it('counts the saved ids, lists new incidents in the order they broke, and collapses ids merged since', () => {
    const heads = new Map([
      ['s1', head('s1', '2026-11-20T09:00:00Z')],
      ['s2', head('s2', '2026-11-20T07:00:00Z')],
      ['s3', head('s1', '2026-11-20T09:00:00Z')], // s3 was merged into s1 after the row was saved
    ]);
    const [d] = assembleDays(
      [
        day('2026-11-20', {
          incidentIds: ['s1', 's2', 's3', 's4'],
          newIncidentIds: ['s1', 's2', 's3', 's4'],
        }),
      ],
      new Map(),
      new Map(),
      heads,
    );
    expect(d).toMatchObject({ incidents: 4, added: 4 });
    expect(d.newIncidents.map((h) => h.id)).toEqual(['s2', 's1']); // s4 is unknown
  });

  it('attaches the summary and alerts of the same day only', () => {
    const summary = {
      text: 'x [1]',
      sources: [],
      numbersOk: true,
      linksOk: null,
      model: 'm',
    };
    const out = assembleDays(
      [day('2026-11-20'), day('2026-11-21')],
      new Map([['2026-11-21', summary]]),
      new Map([['2026-11-20', withHeadlines([], new Map())]]),
      new Map(),
    );
    expect(out.map((d) => d.summary)).toEqual([null, summary]);
    expect(out.map((d) => d.alerts)).toEqual([[], []]);
  });
});

describe('withHeadlines', () => {
  it('adds the story headline, none for a project-wide entry', () => {
    const entry = {
      id: null,
      sliceTs: '2026-11-20T10:00:00.000Z',
      storylineId: null,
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
      new Map([['s1', head('s1', '2026-11-20T00:00:00Z')]]),
    );
    expect(a.headline).toEqual({
      title: 'headline s1',
      url: 'https://x.test/s1',
      source: 'x.test',
    });
    expect(b.headline).toBeNull();
  });
});

sqlDescribe('storylineHistory (Postgres)', () => {
  let db: Awaited<ReturnType<typeof createTestDb>>;
  beforeAll(async () => (db = await createTestDb('storyline_history')));
  afterAll(() => db.close());

  const vec = `[${Array.from({ length: 384 }, (_, i) => (i === 0 ? 1 : 0)).join(',')}]`;

  async function story(
    p: string,
    at: string,
    title: string,
    mergedInto?: string,
  ) {
    const { rows } = await db.pool.query<{ id: string }>(
      `INSERT INTO stories (project_id, centroid, centroid_updated_at, outlets, places, orgs, first_seen, last_seen, merged_into)
       VALUES ($1, $2, $3, '{}', '{}', '{}', $3, $3, $4) RETURNING id`,
      [p, vec, at, mergedInto ?? null],
    );
    const id = rows[0].id;
    await db.pool.query(
      `INSERT INTO article (project_id, gkg_record_id, file_stamp, ts, source, url, title, countries, places, themes, orgs, story_id)
       VALUES ($1, $2, '20261101000000', $3, 'x.com', 'https://x.com/' || $2, $4, '{}', '{}', '{}', '{}', $2::uuid)`,
      [p, id, at, title],
    );
    return id;
  }

  const dayRow = (
    l: string,
    p: string,
    d: string,
    trend: string,
    ids: string[],
    added: string[],
    alerts: string[] = [],
  ) =>
    db.pool.query(
      `INSERT INTO storyline_day (storyline_id, day, project_id, as_of, incident_ids, new_incident_ids, n7, n14, n30,
                                  baseline_weekly, trend, rule_version, model_versions, alert_ids)
       VALUES ($1, $2, $3, $2::date + interval '1 day' - interval '1 ms', $4, $5, $6, $6, $6, 0.5, $7, 1, '{}', $8)`,
      [l, d, p, ids, added, ids.length, trend, alerts],
    );

  it('returns each saved day with new incident headlines, trend change, latest summary, alerts and merges', async () => {
    const p = await db.project();
    const mk = async (title: string, mergedInto?: string) =>
      (
        await db.pool.query<{ id: string }>(
          `INSERT INTO storyline (project_id, title, merged_into, merged_at) VALUES ($1, $2, $3, $4) RETURNING id`,
          [
            p,
            title,
            mergedInto ?? null,
            mergedInto ? '2026-11-21T23:59:59Z' : null,
          ],
        )
      ).rows[0].id;
    const main = await mk('Main');
    const old = await mk('Old', main);
    const a = await story(p, '2026-11-20T08:00:00Z', 'first headline');
    const b = await story(p, '2026-11-21T08:00:00Z', 'second headline');
    const c = await story(p, '2026-11-21T09:00:00Z', 'third headline');
    const cMerged = await story(p, '2026-11-21T10:00:00Z', 'merged copy', c);

    await dayRow(main, p, '2026-11-20', 'new', [a], [a]);
    await dayRow(main, p, '2026-11-21', 'escalating', [a, b, c], [b, cMerged]);
    await dayRow(old, p, '2026-11-20', 'steady', [a], [a]); // another storyline's row is not ours
    for (const [t, ok] of [
      ['older', false],
      ['newer', true],
    ] as const)
      await db.pool.query(
        `INSERT INTO storyline_summary (storyline_id, day, text, model, numbers_ok, incident_ids, sources, links_ok)
         VALUES ($1, '2026-11-21', $2, 'm', $3, '{}', '[{"n":1,"url":"https://x.com/u","title":"t","date":"2026-11-21"}]', $3)`,
        [main, `${t} summary [1]`, ok],
      );
    const entry = (
      storyId: string,
      storylineId: string | null,
      outcome: string,
      reason: string | null,
    ) => ({
      id: null,
      sliceTs: '2026-11-21T12:00:00.000Z',
      storyId,
      storylineId,
      outcome,
      reason,
      kinds: ['spike'],
      detections: [],
    });
    await db.pool.query(
      `INSERT INTO alert_day (project_id, day, as_of, alerts, fired, suppressed)
       VALUES ($1, '2026-11-21', '2026-11-21T23:59:59Z', $2::jsonb, 0, 3)`,
      [
        p,
        JSON.stringify([
          entry(b, main, 'suppressed', 'not_top_ranked'),
          entry(a, old, 'suppressed', 'spike_cooldown'), // written while Old was its own storyline
          entry(a, null, 'suppressed', 'unlabeled'), // in no storyline
        ]),
      ],
    );

    const h = await storylineHistory(db.pool, p, main);
    expect(h).toMatchObject({ title: 'Main', mergedInto: null });
    expect(h!.merged).toMatchObject([
      { id: old, title: 'Old', mergedInto: main },
    ]);
    expect(
      h!.days.map((d) => [d.day, d.trend, d.trendChange?.to ?? null, d.added]),
    ).toEqual([
      ['2026-11-20', 'new', null, 1],
      ['2026-11-21', 'escalating', 'escalating', 2],
    ]);
    const d2 = h!.days[1];
    // cMerged was merged into c: one entry, shown under c
    expect(d2.newIncidents.map((n) => [n.id, n.title])).toEqual([
      [b, 'second headline'],
      [c, 'third headline'],
    ]);
    expect(d2.summary).toMatchObject({
      text: 'newer summary [1]',
      numbersOk: true,
      linksOk: true,
    });
    expect(d2.summary!.sources[0].url).toBe('https://x.com/u');
    expect(h!.days[0].summary).toBeNull();
    expect(d2.alerts.map((e) => [e.reason, e.headline?.title])).toEqual([
      ['not_top_ranked', 'second headline'],
      ['spike_cooldown', 'first headline'],
    ]);

    expect(
      await storylineHistory(
        db.pool,
        p,
        '00000000-0000-0000-0000-000000000000',
      ),
    ).toBeNull();
    const other = await db.project();
    expect(await storylineHistory(db.pool, other, main)).toBeNull(); // not this project's
  });
});
