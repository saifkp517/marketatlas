/**
 * Story snapshots (hourly, slice time) and the nightly retention cleanup. SQL tests: need
 * TEST_DATABASE_URL like stories.spec.ts.
 */
import { randomUUID } from 'node:crypto';
import { stampToDate } from '../fetch/gdelt';
import { cleanupRetention } from '../retention';
import { createTestDb, sqlDescribe } from '../test-db';
import { attachPending } from './attach';
import type { Embedder } from './embedder';
import { normalize } from './vectors';

/** Titles "t<k> ..." -> topic k; titles of one topic sit at cosine 0.8 (same story, not copies). */
const embedder: Embedder = {
  embed: (titles) =>
    Promise.resolve(
      titles.map((t) => {
        const [, k, i] = /^t(\d+) n(\d+)/.exec(t) as RegExpExecArray;
        const v = new Array<number>(384).fill(0);
        v[Number(k)] = 1;
        v[100 + Number(i)] = 0.5;
        return normalize(v);
      }),
    ),
};

// (slice stamp, topic) — 3 articles in hour 10, 2 in hour 11, then a quiet gap to 13:30
const NEWS: [string, number][] = [
  ['20261128100000', 0],
  ['20261128101500', 0],
  ['20261128104500', 0],
  ['20261128110000', 0],
  ['20261128111500', 0],
  ['20261128133000', 0],
];

sqlDescribe('story snapshots and retention (Postgres)', () => {
  let t: Awaited<ReturnType<typeof createTestDb>>;
  beforeAll(async () => {
    t = await createTestDb('ma_snap');
  }, 60_000);
  afterAll(() => t.close());

  let n = 0;
  async function add(p: string, stamp: string, k: number) {
    await t.pool.query(
      `INSERT INTO article (project_id, gkg_record_id, file_stamp, ts, source, url, title, countries, places, themes, orgs)
       VALUES ($1, $2, $3, $4, $5, 'http://x', $6, '{}', '{}', '{}', '{}')`,
      [
        p,
        randomUUID(),
        stamp,
        stampToDate(stamp),
        `o${n % 3}.com`,
        `t${k} n${n++}`,
      ],
    );
  }
  const history = async (p: string) =>
    (
      await t.pool.query(
        `SELECT taken_at, article_count, dup_count, outlet_count FROM story_snapshot
          WHERE project_id = $1 ORDER BY taken_at, article_count`,
        [p],
      )
    ).rows.map((r) => ({
      at: (r.taken_at as Date).toISOString().slice(0, 16),
      n: r.article_count,
      d: r.dup_count,
      o: r.outlet_count,
    }));

  it('a backfill replay writes a snapshot at each hour boundary of slice time', async () => {
    const p = await t.project();
    // newest first, like the backfill saves them, all attached in one go long after
    for (const [stamp, k] of [...NEWS].reverse()) await add(p, stamp, k);
    const stats = await attachPending(t.pool, embedder, p);
    expect(stats.snapshots).toBe(3);
    // 11:00 = state before the 11:00 slice (3 articles); 12:00 and 13:00 = same story with
    // the two 11:xx articles (the gap hour is written because a later article arrived)
    const h = await history(p);
    expect(h.map((r) => [r.at, r.n])).toEqual([
      ['2026-11-28T11:00', 3],
      ['2026-11-28T12:00', 5],
      ['2026-11-28T13:00', 5],
    ]);
    // no snapshot is stamped with the wall clock
    expect(h.every((r) => r.at.startsWith('2026-11-28T1'))).toBe(true);
    // idempotent: another pass adds nothing
    expect((await attachPending(t.pool, embedder, p)).snapshots).toBe(0);
    expect(await history(p)).toEqual(h);
  });

  it('live slice-by-slice attaching writes the same history as the replay', async () => {
    const replay = await t.project();
    for (const [stamp, k] of [...NEWS].reverse()) await add(replay, stamp, k);
    await attachPending(t.pool, embedder, replay);

    const live = await t.project();
    for (const [stamp, k] of NEWS) {
      await add(live, stamp, k);
      await attachPending(t.pool, embedder, live);
    }
    expect(await history(live)).toEqual(await history(replay));
    expect((await history(live)).length).toBe(3);
  });

  it('only active stories are snapshotted, and stories older than 72h at the boundary are not', async () => {
    const p = await t.project();
    await add(p, '20261120100000', 0); // story A, then silence
    await add(p, '20261128100000', 1); // story B, a new topic
    await add(p, '20261128110000', 1);
    await attachPending(t.pool, embedder, p);
    const rows = await t.pool.query(
      `SELECT taken_at, count(*)::int n FROM story_snapshot WHERE project_id = $1 GROUP BY 1 ORDER BY 1`,
      [p],
    );
    // story A is snapshotted at the boundaries until 72h after its last article, then not
    // any more (it would be dormant); at 11:00 on the 28th only story B is there
    const last = rows.rows[rows.rows.length - 1];
    expect((last.taken_at as Date).toISOString()).toBe(
      '2026-11-28T11:00:00.000Z',
    );
    expect(last.n).toBe(1);
    const a = await t.pool.query(
      `SELECT max(taken_at) AS m FROM story_snapshot s JOIN stories st ON st.id = s.story_id
        WHERE s.project_id = $1 AND st.first_seen < '2026-11-21'`,
      [p],
    );
    expect((a.rows[0].m as Date).getTime()).toBeLessThanOrEqual(
      Date.parse('2026-11-23T10:00:00Z'), // last_seen + 72h
    );
  });

  it('cleanup deletes snapshots and dropped samples older than 30 days (slice time), not newer ones', async () => {
    const p = await t.project();
    const now = new Date('2026-11-28T03:00:00Z');
    const story = (
      await t.pool.query<{ id: string }>(
        `INSERT INTO stories (project_id, centroid, centroid_updated_at, outlets, places, orgs, first_seen, last_seen)
         VALUES ($1, $2::vector, now(), '{}', '{}', '{}', now(), now()) RETURNING id`,
        [
          p,
          `[${new Array(384)
            .fill(0)
            .map((_, i) => (i === 0 ? 1 : 0))
            .join(',')}]`,
        ],
      )
    ).rows[0].id;
    const snap = (days: number) =>
      t.pool.query(
        `INSERT INTO story_snapshot (story_id, project_id, taken_at, article_count, dup_count, outlet_count, status, rank_score)
         VALUES ($1, $2, $3::timestamptz - make_interval(days => $4::int), 1, 0, 1, 'active', 1)`,
        [story, p, now, days],
      );
    await snap(31);
    await snap(29);
    const drop = (id: string, days: number) =>
      t.pool.query(
        `INSERT INTO dropped_article (project_id, gkg_record_id, title, url, stage, slice_ts)
         VALUES ($1, $2, 't', 'u', 'topic', $3::timestamptz - make_interval(days => $4::int))`,
        [p, id, now, days],
      );
    await drop('old', 31);
    await drop('new', 1);
    // an event nobody links to, a linked one, and a pending id past 72h
    await t.pool.query(
      `INSERT INTO gdelt_event (global_event_id, created_at) VALUES (9001, $1::timestamptz - interval '5 days'), (9002, $1::timestamptz - interval '5 days')`,
      [now],
    );
    await t.pool.query(
      `INSERT INTO article (project_id, gkg_record_id, file_stamp, source, url, title, countries, places, themes, orgs)
       VALUES ($1, 'a1', '20261128000000', 's', 'u', 't', '{}', '{}', '{}', '{}')`,
      [p],
    );
    await t.pool.query(
      `INSERT INTO article_event (project_id, article_id, global_event_id) VALUES ($1, 'a1', 9002)`,
      [p],
    );
    await t.pool.query(
      `INSERT INTO gdelt_event_pending (global_event_id, created_at) VALUES (9003, $1::timestamptz - interval '80 hours')`,
      [now],
    );

    const r = await cleanupRetention(t.pool, now);
    expect(r).toEqual({ snapshots: 1, dropped: 1, pending: 1, events: 1 });
    expect((await history(p)).length).toBe(1);
    const left = await t.pool.query(
      `SELECT gkg_record_id FROM dropped_article WHERE project_id = $1`,
      [p],
    );
    expect(left.rows).toEqual([{ gkg_record_id: 'new' }]);
    const ev = await t.pool.query(
      `SELECT global_event_id::int AS id FROM gdelt_event WHERE global_event_id IN (9001, 9002)`,
    );
    expect(ev.rows).toEqual([{ id: 9002 }]);
  });
});
