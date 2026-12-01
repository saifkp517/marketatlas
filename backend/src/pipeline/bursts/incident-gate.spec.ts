/** Story alerts are for incident stories only (needs TEST_DATABASE_URL, see test-db.ts). */
import { createTestDb, sqlDescribe } from '../test-db';
import { dropNonIncidentStories, Group, incidentGate } from './alerts';

const vec = `[${Array.from({ length: 384 }, (_, i) => (i === 0 ? 1 : 0)).join(',')}]`;

sqlDescribe('incident gate on burst alerts (Postgres)', () => {
  let db: Awaited<ReturnType<typeof createTestDb>>;
  beforeAll(async () => (db = await createTestDb('incident_gate')));
  afterAll(() => db.close());

  async function story(
    p: string,
    id: string,
    label: 'incident' | 'commentary' | null,
  ) {
    const at = new Date('2026-11-20T00:00:00Z');
    const { rows } = await db.pool.query<{ id: string }>(
      `INSERT INTO stories (project_id, centroid, centroid_updated_at, outlets, places, orgs, first_seen, last_seen)
       VALUES ($1, $2, $3, '{}', '{}', '{}', $3, $3) RETURNING id`,
      [p, vec, at],
    );
    await db.pool.query(
      `INSERT INTO article (project_id, gkg_record_id, file_stamp, ts, source, url, title, countries, places, themes, orgs, story_id, deduped_at)
       VALUES ($1, $2, '20261120000000', $3, 'x.com', 'https://x/' || $2, 't', '{}', '{}', '{}', '{}', $4, now())`,
      [p, id, at, rows[0].id],
    );
    if (label)
      await db.pool.query(
        `INSERT INTO article_label (project_id, gkg_record_id, label, reason, confidence, source, classifier)
         VALUES ($1, $2, $3, 'other', 0.95, 'model', 'test')`,
        [p, id, label],
      );
    return rows[0].id;
  }

  it('keeps project groups and incident stories; drops commentary and unlabeled stories once labels are on', async () => {
    const p = await db.project();
    const inc = await story(p, 'i', 'incident');
    const com = await story(p, 'c', 'commentary');
    const none = await story(p, 'n', null);
    const t = new Date('2026-11-20T01:00:00Z');
    const groups: Group[] = [null, inc, com, none].map((storyId) => ({
      storyId,
      sliceTs: t,
    }));

    // no domain definition: labels are off, nothing changes
    expect(await dropNonIncidentStories(db.pool, p, groups)).toHaveLength(4);

    await db.pool.query(
      `INSERT INTO project_domain (project_id, version, domain, incident_def, commentary_def) VALUES ($1, 1, 'd', 'i', 'c')`,
      [p],
    );
    const kept = await dropNonIncidentStories(db.pool, p, groups);
    expect(kept.map((g) => g.storyId)).toEqual([null, inc]);
    // and the gate says why: commentary vs not labeled yet
    const gate = await incidentGate(db.pool, p, groups);
    expect(gate.dropped).toEqual(
      new Map([
        [com, 'not_incident'],
        [none, 'unlabeled'],
      ]),
    );
  });
});
