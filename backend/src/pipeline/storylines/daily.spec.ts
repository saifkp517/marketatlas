/** Storylines + daily summary against Postgres (needs TEST_DATABASE_URL, see test-db.ts). */
import { createTestDb, sqlDescribe } from '../test-db';
import { snapshotProject } from './daily';
import { runStorylines } from './storylines';

const vec = `[${Array.from({ length: 384 }, (_, i) => (i === 0 ? 1 : 0)).join(',')}]`;

sqlDescribe('storylines + daily summary (Postgres)', () => {
  let db: Awaited<ReturnType<typeof createTestDb>>;
  beforeAll(async () => (db = await createTestDb('storyline_day')));
  afterAll(() => db.close());

  async function story(
    p: string,
    at: Date,
    orgs: string[],
    label: string | null,
  ) {
    const { rows } = await db.pool.query<{ id: string }>(
      `INSERT INTO stories (project_id, centroid, centroid_updated_at, outlets, places, orgs, first_seen, last_seen)
       VALUES ($1, $2, $3, '{}', '{}', $4, $3, $3) RETURNING id`,
      [p, vec, at, orgs],
    );
    const id = rows[0].id;
    await db.pool.query(
      `INSERT INTO article (project_id, gkg_record_id, file_stamp, ts, source, url, title, countries, places, themes, orgs, story_id)
       VALUES ($1, $2, '20261101000000', $3, 'x.com', 'https://x.com/' || $2, 'headline ' || $2, '{}', '{}', '{}', $4, $5)`,
      [p, id, at, orgs, id],
    );
    if (label)
      await db.pool.query(
        `INSERT INTO article_label (project_id, gkg_record_id, label, reason, confidence, source, classifier, model_version)
         VALUES ($1, $2, $3, 'other', 0.9, 'model', 'test', 'm1')`,
        [p, id, label],
      );
    return id;
  }

  it('links incidents, attaches commentary without counting it, and never rewrites a day', async () => {
    const p = await db.project();
    const now = new Date('2026-11-20T03:30:00Z');
    const h = (n: number) => new Date(now.getTime() - n * 3_600_000);
    const a = await story(p, h(50), ['navy', 'tanker co'], 'incident');
    const b = await story(p, h(20), ['navy', 'tanker co', 'port'], 'incident');
    const c = await story(p, h(10), ['navy', 'tanker co'], 'commentary');
    await story(p, h(5), ['bank', 'fund'], 'incident');
    await story(p, h(6), ['bank', 'other'], 'incident');

    // unrelated filler so the shared names stay under the 20% rarity cap
    for (let i = 0; i < 20; i++)
      await story(p, h(30 + i), [`org${i}`, `org${i}b`], null);
    const s = await runStorylines(db.pool, p, now);
    expect(s).toMatchObject({ created: 1, joined: 2, commentary: 1 });
    const mem = await db.pool.query(
      `SELECT story_id FROM storyline_story WHERE removed_at IS NULL ORDER BY created_at`,
    );
    expect(mem.rows.map((r) => r.story_id).sort()).toEqual([a, b, c].sort());

    expect(await snapshotProject(db.pool, p, now)).toBe(1);
    const [row] = (
      await db.pool.query(`SELECT * FROM storyline_day WHERE project_id = $1`, [
        p,
      ])
    ).rows;
    expect(row.incident_ids.sort()).toEqual([a, b].sort());
    expect(row.n7).toBe(2);
    expect(row.trend).toBe('steady');
    expect(row.rule_version).toBe(1);
    expect(row.row_hash).toHaveLength(64);

    // same day again: nothing new, nothing changed; updates are refused
    expect(
      await snapshotProject(db.pool, p, new Date(now.getTime() + 3_600_000)),
    ).toBe(0);
    await expect(
      db.pool.query(`UPDATE storyline_day SET n7 = 99`),
    ).rejects.toThrow(/append-only/);

    // next day: a new incident shows as new, the old ones do not
    const d = await story(p, h(-10), ['navy', 'tanker co'], 'incident');
    const next = new Date(now.getTime() + 86_400_000);
    await runStorylines(db.pool, p, next);
    await snapshotProject(db.pool, p, next);
    const [row2] = (
      await db.pool.query(
        `SELECT * FROM storyline_day WHERE project_id = $1 ORDER BY day DESC LIMIT 1`,
        [p],
      )
    ).rows;
    expect(row2.new_incident_ids).toEqual([d]);
    expect(row2.n7).toBe(3);
  });
});
