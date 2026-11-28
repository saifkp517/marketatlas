/**
 * Story attach tests. The vector maths runs anywhere; the SQL tests need a Postgres with
 * pgvector and run only when TEST_DATABASE_URL is set (any database on that server: each run
 * creates and drops its own, applying every drizzle migration, so they also check the migrations).
 *
 *   TEST_DATABASE_URL=postgres://postgres@127.0.0.1:54329/postgres npx jest stories
 */
import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client, Pool } from 'pg';
import { attachArticle, attachPending } from './attach';
import { STORY_CONFIG, StoryConfig } from './config';
import type { Embedder } from './embedder';
import { runNightly } from './nightly';
import { rankStories } from './rank';
import {
  decayBlend,
  decayMerge,
  dot,
  EMBED_DIM,
  fromSql,
  normalize,
  toSql,
} from './vectors';

const H = 3_600_000;
const T0 = new Date('2026-11-20T00:00:00Z');
const at = (hours: number) => new Date(T0.getTime() + hours * H);

/** Unit vector in the plane of dims (2k, 2k+1) at `deg` degrees: cosine between two = cos(delta). */
function plane(k: number, deg: number): number[] {
  const v = new Array<number>(EMBED_DIM).fill(0);
  v[2 * k] = Math.cos((deg * Math.PI) / 180);
  v[2 * k + 1] = Math.sin((deg * Math.PI) / 180);
  return v;
}

// ------------------------------------------------------------------ pure maths
describe('time-decayed centroid', () => {
  const seed = { centroid: plane(0, 0), weight: 1, updatedAt: at(0) };

  it('weights follow the half-life', () => {
    const r = decayBlend(seed, plane(0, 90), at(24), 24);
    expect(r.weight).toBeCloseTo(1.5, 10); // 1 * 0.5 + 1
    expect(r.updatedAt).toEqual(at(24));
    // centroid = normalize(0.5 * e0 + 1 * e1)
    const want = normalize([0.5, 1, ...new Array(EMBED_DIM - 2).fill(0)]);
    expect(dot(r.centroid, want)).toBeCloseTo(1, 10);
  });

  it('an out-of-order article is down-weighted and does not move updatedAt back', () => {
    const s = { centroid: plane(0, 0), weight: 2, updatedAt: at(24) };
    const r = decayBlend(s, plane(0, 90), at(0), 24);
    expect(r.updatedAt).toEqual(at(24));
    expect(r.weight).toBeCloseTo(2.5, 10); // 2 + 0.5^1
    const want = normalize([2, 0.5, ...new Array(EMBED_DIM - 2).fill(0)]);
    expect(dot(r.centroid, want)).toBeCloseTo(1, 10);
  });

  it('a drifting story tracks its recent articles more than a plain mean would', () => {
    // Five early articles on one angle of an event, then three days later the coverage
    // has moved on to another angle (60 degrees away).
    let s = { centroid: plane(0, 0), weight: 1, updatedAt: at(0) };
    const sum = plane(0, 0);
    for (let i = 1; i < 5; i++) {
      s = decayBlend(s, plane(0, 0), at(i), 24);
      sum[0] += 1;
      sum[1] += 0;
    }
    const recent = plane(0, 60);
    for (const h of [72, 84, 96]) {
      s = decayBlend(s, recent, at(h), 24);
      recent.forEach((x, j) => (sum[j] += x));
    }
    const plain = normalize(sum);
    expect(dot(s.centroid, recent)).toBeGreaterThan(0.95);
    expect(dot(plain, recent)).toBeLessThan(0.85);
    expect(dot(s.centroid, recent)).toBeGreaterThan(dot(plain, recent));
  });

  it('merging weights each side by its decayed weight', () => {
    const a = { centroid: plane(0, 0), weight: 4, updatedAt: at(0) };
    const b = { centroid: plane(0, 90), weight: 1, updatedAt: at(24) };
    const m = decayMerge(a, b, 24);
    expect(m.weight).toBeCloseTo(3, 10); // 4*0.5 + 1
    expect(m.updatedAt).toEqual(at(24));
    expect(
      dot(m.centroid, normalize([2, 1, ...new Array(EMBED_DIM - 2).fill(0)])),
    ).toBeCloseTo(1, 10);
  });
});

// ----------------------------------------------------------------------- SQL
const adminUrl = process.env.TEST_DATABASE_URL;
const sqlDescribe = adminUrl ? describe : describe.skip;
if (!adminUrl)
  console.warn('stories.spec: TEST_DATABASE_URL not set, SQL tests skipped');

sqlDescribe('stories (Postgres + pgvector)', () => {
  const dbName = `ma_stories_${process.pid}_${Date.now()}`;
  let pool: Pool;

  beforeAll(async () => {
    const admin = new Client({ connectionString: adminUrl });
    await admin.connect();
    await admin.query(`CREATE DATABASE ${dbName}`);
    await admin.end();
    const u = new URL(adminUrl as string);
    u.pathname = `/${dbName}`;
    pool = new Pool({ connectionString: u.toString() });
    const dir = join(__dirname, '../../../drizzle');
    for (const d of readdirSync(dir).sort()) {
      const sql = readFileSync(join(dir, d, 'migration.sql'), 'utf8');
      for (const stmt of sql.split('--> statement-breakpoint'))
        if (stmt.trim()) await pool.query(stmt);
    }
    await pool.query(
      `INSERT INTO organization (id, name, slug, created_at) VALUES ('org1', 'Org', 'org', now())`,
    );
  }, 60_000);

  afterAll(async () => {
    await pool.end();
    const admin = new Client({ connectionString: adminUrl });
    await admin.connect();
    await admin.query(`DROP DATABASE IF EXISTS ${dbName}`);
    await admin.end();
  });

  async function project(): Promise<string> {
    const id = randomUUID();
    await pool.query(
      `INSERT INTO project (id, organization_id, name) VALUES ($1, 'org1', 'p')`,
      [id],
    );
    return id;
  }

  interface Fx {
    id?: string;
    source?: string;
    places?: string[];
    orgs?: string[];
    title?: string;
  }
  async function addArticle(projectId: string, ts: Date, f: Fx = {}) {
    const id = f.id ?? randomUUID();
    await pool.query(
      `INSERT INTO article (project_id, gkg_record_id, file_stamp, ts, source, url, title, countries, places, themes, orgs)
       VALUES ($1, $2, 'x', $3, $4, 'http://x', $5, '{}', $6, '{}', $7)`,
      [
        projectId,
        id,
        ts,
        f.source ?? 'a.com',
        f.title ?? id,
        f.places ?? [],
        f.orgs ?? [],
      ],
    );
    return id;
  }

  /** Insert + attach with a chosen vector, like the worker does after embedding. */
  async function put(
    projectId: string,
    vec: number[],
    ts: Date,
    f: Fx = {},
    cfg: StoryConfig = STORY_CONFIG,
  ) {
    const id = await addArticle(projectId, ts, f);
    await pool.query(
      `UPDATE article SET embedding = $3::vector WHERE project_id = $1 AND gkg_record_id = $2`,
      [projectId, id, toSql(vec)],
    );
    return attachArticle(
      pool,
      {
        projectId,
        gkgRecordId: id,
        ts,
        source: f.source ?? 'a.com',
        places: f.places ?? [],
        orgs: f.orgs ?? [],
        embedding: vec,
      },
      cfg,
    );
  }

  const stories = (projectId: string) =>
    pool
      .query(
        `SELECT * FROM stories WHERE project_id = $1 ORDER BY first_seen, id`,
        [projectId],
      )
      .then((r) => r.rows);

  it('attaches a close article and starts a new story for a far one', async () => {
    const p = await project();
    const a = await put(p, plane(0, 0), at(0), { source: 'a.com' });
    const b = await put(p, plane(0, 35), at(1), { source: 'b.com' }); // cos 0.82: same story, not a copy
    const c = await put(p, plane(1, 0), at(2), { source: 'c.com' }); // orthogonal
    expect(a.outcome).toBe('created');
    expect(b.outcome).toBe('attached');
    expect(b.storyId).toBe(a.storyId);
    expect(c.outcome).toBe('created');
    expect(c.storyId).not.toBe(a.storyId);
    const rows = await stories(p);
    expect(rows).toHaveLength(2);
    const s = rows.find((r) => r.id === a.storyId);
    expect(s.article_count).toBe(2);
    expect(s.outlets).toEqual(['a.com', 'b.com']);
    expect(s.last_seen).toEqual(at(1));
    // centroid is a unit vector between the two members
    const cen = fromSql(s.centroid);
    expect(dot(cen, cen)).toBeCloseTo(1, 5);
    expect(dot(cen, plane(0, 0))).toBeGreaterThan(0.9);
    expect(dot(cen, plane(0, 35))).toBeGreaterThan(0.9);
    // decay bookkeeping: weight = 1 * 0.5^(1h/24h) + 1, updated at the newer article
    expect(s.centroid_weight).toBeCloseTo(Math.pow(0.5, 1 / 24) + 1, 8);
    expect(s.centroid_updated_at).toEqual(at(1));
    const art = await pool.query(
      `SELECT story_id FROM article WHERE project_id = $1`,
      [p],
    );
    expect(art.rows.filter((r) => r.story_id === a.storyId)).toHaveLength(2);
  });

  it('a shared place or org lifts a borderline article over the threshold', async () => {
    const withPlace = await project();
    await put(withPlace, plane(0, 0), at(0), { places: ['Hormuz'] });
    // cos(44deg) = 0.719 (< 0.75) + 0.05 bonus = 0.769
    const hit = await put(withPlace, plane(0, 44), at(1), {
      places: ['Hormuz', 'Oman'],
    });
    expect(hit.outcome).toBe('attached');
    expect((await stories(withPlace))[0].places).toEqual(['Hormuz', 'Oman']);

    const without = await project();
    await put(without, plane(0, 0), at(0), { places: ['Hormuz'] });
    const miss = await put(without, plane(0, 44), at(1), { places: ['Cairo'] });
    expect(miss.outcome).toBe('created');

    const org = await project();
    await put(org, plane(0, 0), at(0), { orgs: ['OPEC'] });
    expect(
      (await put(org, plane(0, 44), at(1), { orgs: ['OPEC'] })).outcome,
    ).toBe('attached');
  });

  it('counts a near-identical article as a dup, not a new article', async () => {
    const p = await project();
    const a = await put(p, plane(0, 0), at(0), { source: 'a.com' });
    const before = (await stories(p))[0];
    const b = await put(p, plane(0, 5), at(1), { source: 'b.com' }); // cos 0.996
    expect(b).toEqual({ storyId: a.storyId, outcome: 'dup' });
    const after = (await stories(p))[0];
    expect(after.article_count).toBe(1);
    expect(after.dup_count).toBe(1);
    expect(after.centroid).toBe(before.centroid); // a copy does not move the centroid
    expect(after.centroid_weight).toBe(before.centroid_weight);
    expect(after.outlets).toEqual(['a.com', 'b.com']); // but the extra outlet still counts
    expect(after.last_seen).toEqual(at(1));
    const art = await pool.query(
      `SELECT story_id FROM article WHERE project_id = $1`,
      [p],
    );
    expect(art.rows.every((r) => r.story_id === a.storyId)).toBe(true);
  });

  it('only matches stories seen within 72 hours of the article', async () => {
    const inside = await project();
    const a = await put(inside, plane(0, 0), at(0));
    const b = await put(inside, plane(0, 30), at(71.9));
    expect(b.storyId).toBe(a.storyId);
    // last_seen moved to 71.9h, so the window slides with the story
    const c = await put(inside, plane(0, 60), at(71.9 + 71));
    expect(c.storyId).toBe(a.storyId);

    const outside = await project();
    const x = await put(outside, plane(0, 0), at(0));
    const y = await put(outside, plane(0, 30), at(72.1));
    expect(y.outcome).toBe('created');
    expect(y.storyId).not.toBe(x.storyId);
    expect(await stories(outside)).toHaveLength(2);

    // dormant stories are never candidates
    const dormant = await project();
    const d = await put(dormant, plane(0, 0), at(0));
    await pool.query(`UPDATE stories SET status = 'dormant' WHERE id = $1`, [
      d.storyId,
    ]);
    expect((await put(dormant, plane(0, 30), at(1))).storyId).not.toBe(
      d.storyId,
    );
  });

  it('keeps projects apart: the same headline in two projects is two stories', async () => {
    const A = await project();
    const B = await project();
    const v = plane(0, 0);
    const a = await put(A, v, at(0), { title: 'Tanker hit near Hormuz' });
    const b = await put(B, v, at(0), { title: 'Tanker hit near Hormuz' });
    expect(a.outcome).toBe('created');
    expect(b.outcome).toBe('created');
    expect(a.storyId).not.toBe(b.storyId);
    expect(await stories(A)).toHaveLength(1);
    expect(await stories(B)).toHaveLength(1);
    expect((await stories(A))[0].article_count).toBe(1);
    // and a follow-up in A joins A's story, never B's
    const c = await put(A, plane(0, 30), at(1));
    expect(c.storyId).toBe(a.storyId);
    expect((await stories(B))[0].article_count).toBe(1);
  });

  describe('nightly', () => {
    // The nightly job runs over every project, so start each test from an empty table.
    beforeEach(async () => {
      await pool.query('TRUNCATE article, stories CASCADE');
    });

    const loose: StoryConfig = {
      ...STORY_CONFIG,
      attachThreshold: 0.95,
      dupThreshold: 0.99,
    };

    it('merges close active stories in one project, keeps the bigger id, leaves others alone', async () => {
      const p = await project();
      const other = await project();
      // Under a strict attach threshold these end up as separate stories 25 degrees apart (cos 0.906).
      const big1 = await put(
        p,
        plane(0, 0),
        at(0),
        { source: 'a.com', places: ['X'] },
        loose,
      );
      await put(
        p,
        plane(0, 1),
        at(1),
        { source: 'b.com' },
        { ...loose, dupThreshold: 0.9999999 },
      );
      const small = await put(
        p,
        plane(0, 25),
        at(2),
        { source: 'c.com', orgs: ['Y'] },
        loose,
      );
      const far = await put(p, plane(1, 0), at(3), { source: 'd.com' }, loose);
      const twin = await put(
        other,
        plane(0, 25),
        at(2),
        { source: 'c.com' },
        loose,
      ); // other project
      await put(other, plane(0, 0), at(0), { source: 'a.com' }, loose);
      expect(await stories(p)).toHaveLength(3);
      expect(await stories(other)).toHaveLength(2);
      const keeperId = big1.storyId;
      expect(small.storyId).not.toBe(keeperId);

      // burst history on both sides: a shared slice (s1) and one only the absorbed story has (s2)
      const s1 = new Date('2026-11-20T10:00:00Z');
      const s2 = new Date('2026-11-20T10:15:00Z');
      const det = async (story: string, kind: string, ts: Date) =>
        (
          await pool.query<{ id: string }>(
            `INSERT INTO detections (project_id, story_id, kind, slice_ts, observed, expected)
             VALUES ($1, $2, $3, $4, 10, 1) RETURNING id`,
            [p, story, kind, ts],
          )
        ).rows[0].id;
      const alert = (story: string, kinds: string[], ids: string[], ts: Date) =>
        pool.query(
          `INSERT INTO burst_alert (project_id, story_id, slice_ts, kinds, detection_ids, facts)
           VALUES ($1, $2, $3, $4::text[], $5::uuid[], '{}'::jsonb)`,
          [p, story, ts, kinds, ids],
        );
      const dKeep = await det(keeperId, 'spike', s1);
      const dSmall1 = await det(small.storyId, 'building', s1);
      const dSmall2 = await det(small.storyId, 'spike', s2);
      await alert(keeperId, ['spike'], [dKeep], s1);
      await alert(small.storyId, ['building'], [dSmall1], s1);
      await alert(small.storyId, ['spike'], [dSmall2], s2);

      // hourly snapshots: both stories at hour 1 (they fold), only the absorbed one at hour 2
      const snap = (
        story: string,
        h: number,
        n: number,
        d: number,
        o: number,
      ) =>
        pool.query(
          `INSERT INTO story_snapshot (story_id, project_id, taken_at, article_count, dup_count, outlet_count, status, rank_score)
           VALUES ($1, $2, $3, $4, $5, $6, 'active', $7)`,
          [story, p, at(h), n, d, o, n],
        );
      await snap(keeperId, 1, 2, 1, 2);
      await snap(small.storyId, 1, 1, 0, 1);
      await snap(small.storyId, 2, 1, 0, 1);

      const res = await runNightly(pool, at(4));
      expect(res.merged).toBe(2); // one in p, one in other

      // the absorbed story's snapshots moved to the survivor (hour 1 folded into its row)
      const snaps = await pool.query(
        `SELECT story_id, taken_at, article_count, dup_count, outlet_count FROM story_snapshot
          WHERE project_id = $1 ORDER BY taken_at`,
        [p],
      );
      expect(snaps.rows).toEqual([
        {
          story_id: keeperId,
          taken_at: at(1),
          article_count: 3,
          dup_count: 1,
          outlet_count: 2,
        },
        {
          story_id: keeperId,
          taken_at: at(2),
          article_count: 1,
          dup_count: 0,
          outlet_count: 1,
        },
      ]);

      // the absorbed story's detections and alerts now belong to the survivor
      const dets = await pool.query(
        `SELECT story_id FROM detections WHERE project_id = $1`,
        [p],
      );
      expect(dets.rows.map((r) => r.story_id)).toEqual([
        keeperId,
        keeperId,
        keeperId,
      ]);
      const alerts = await pool.query(
        `SELECT story_id, slice_ts, kinds, detection_ids FROM burst_alert
          WHERE project_id = $1 ORDER BY slice_ts`,
        [p],
      );
      expect(alerts.rows).toHaveLength(2);
      expect(alerts.rows.every((r) => r.story_id === keeperId)).toBe(true);
      expect([...alerts.rows[0].kinds].sort()).toEqual(['building', 'spike']);
      expect([...alerts.rows[0].detection_ids].sort()).toEqual(
        [dKeep, dSmall1].sort(),
      );
      expect(alerts.rows[1].detection_ids).toEqual([dSmall2]);

      const rows = await stories(p);
      expect(rows.map((r) => r.id).sort()).toEqual(
        [keeperId, far.storyId].sort(),
      );
      const kept = rows.find((r) => r.id === keeperId);
      expect(kept.article_count).toBe(3);
      expect(kept.outlets).toEqual(['a.com', 'b.com', 'c.com']);
      expect(kept.places).toEqual(['X']);
      expect(kept.orgs).toEqual(['Y']);
      expect(kept.first_seen).toEqual(at(0));
      expect(kept.last_seen).toEqual(at(2));
      expect(kept.centroid_updated_at).toEqual(at(2));
      const cen = fromSql(kept.centroid);
      expect(dot(cen, cen)).toBeCloseTo(1, 5);
      // every article of the merged stories points at the survivor
      const art = await pool.query(
        `SELECT story_id, count(*)::int n FROM article WHERE project_id = $1 GROUP BY 1`,
        [p],
      );
      expect(
        Object.fromEntries(art.rows.map((r) => [r.story_id, r.n])),
      ).toEqual({
        [keeperId]: 3,
        [far.storyId]: 1,
      });
      // projects never merge into each other
      expect(await stories(other)).toHaveLength(1);
      expect((await stories(other))[0].article_count).toBe(2);
      expect(twin.storyId).toBeDefined();
    });

    it('marks stories dormant once last_seen is older than 72 hours', async () => {
      const p = await project();
      const old = await put(p, plane(0, 0), at(0));
      const fresh = await put(p, plane(1, 0), at(50));
      const res = await runNightly(pool, at(73));
      expect(res.dormant).toBe(1);
      const st = Object.fromEntries(
        (await stories(p)).map((r) => [r.id, r.status]),
      );
      expect(st[old.storyId]).toBe('dormant');
      expect(st[fresh.storyId]).toBe('active');
    });
  });

  it('ranks by outlets, articles and recency', async () => {
    const p = await project();
    const wide = await put(p, plane(0, 0), at(0), {
      source: 'a.com',
      title: 'wide story',
    });
    await put(p, plane(0, 35), at(1), { source: 'b.com' });
    await put(p, plane(0, 50), at(2), { source: 'c.com' });
    const lone = await put(p, plane(1, 0), at(2), {
      source: 'a.com',
      title: 'lone story',
    });
    const ranked = await rankStories(pool, p, { now: at(3) });
    expect(ranked.map((r) => r.id)).toEqual([wide.storyId, lone.storyId]);
    expect(ranked[0].outletCount).toBe(3);
    expect(ranked[0].articleCount).toBe(2); // the 50-degree article is a copy of the 35-degree one
    expect(ranked[0].dupCount).toBe(1);
    expect(ranked[0].headline).toBeTruthy();
    expect(ranked[0].score).toBeGreaterThan(ranked[1].score);
    const s = ranked[0];
    expect(s.score).toBeCloseTo(
      Math.log(1 + 3) + Math.log(1 + 2) + Math.exp(-1 / 24), // last_seen 1h before now
      6,
    );
    expect(
      await rankStories(pool, p, { now: at(3), status: 'dormant' }),
    ).toEqual([]);
  });

  describe('backfill', () => {
    /** Deterministic fake model: "tK nI" is topic K plus a small per-item offset. */
    class FakeEmbedder implements Embedder {
      calls: string[][] = [];
      async embed(titles: string[]) {
        this.calls.push(titles);
        return titles.map((t) => {
          const [, k, i] = /^t(\d+) n(\d+)/.exec(t) as RegExpExecArray;
          const v = new Array<number>(EMBED_DIM).fill(0);
          v[Number(k)] = 1;
          v[100 + Number(i)] = 0.5; // two items of one topic: cos 0.8 (same story, not a copy)
          return normalize(v);
        });
      }
    }

    it('embeds once per row in batches, goes oldest to newest, and is stable across runs', async () => {
      const p = await project();
      // 150 articles over 5 days, 5 topics, inserted newest-first like the fetch worker does.
      const n = 150;
      for (let j = n - 1; j >= 0; j--) {
        const k = j % 5;
        await addArticle(p, at(j * 0.8), {
          id: `r${j}`,
          title: `t${k} n${j % 3} #${j}`,
          source: `o${j % 4}.com`,
        });
      }
      const emb = new FakeEmbedder();
      const run1 = await attachPending(pool, emb, p);
      expect(run1.embedded).toBe(n);
      expect(emb.calls.map((c) => c.length)).toEqual([64, 64, 22]);
      // oldest to newest
      const seen = emb.calls.flat().map((t) => Number(t.split('#')[1]));
      expect(seen).toEqual([...seen].sort((a, b) => a - b));
      expect(run1.created + run1.attached + run1.dup).toBe(n);

      const before = await stories(p);
      expect(before.length).toBeGreaterThan(0);
      expect(
        before.reduce((s, r) => s + r.article_count + r.dup_count, 0),
      ).toBe(n);
      const unattached = await pool.query(
        `SELECT count(*)::int n FROM article WHERE project_id = $1 AND (story_id IS NULL OR embedding IS NULL)`,
        [p],
      );
      expect(unattached.rows[0].n).toBe(0);

      // second consecutive run: nothing to do, nothing changes, nothing re-embedded
      const emb2 = new FakeEmbedder();
      const run2 = await attachPending(pool, emb2, p);
      expect(run2).toEqual({
        embedded: 0,
        created: 0,
        attached: 0,
        dup: 0,
        snapshots: 0,
      });
      expect(emb2.calls).toHaveLength(0);
      const after = await stories(p);
      expect(after.map((r) => r.id)).toEqual(before.map((r) => r.id));
      expect(after.map((r) => r.article_count)).toEqual(
        before.map((r) => r.article_count),
      );

      // later articles join the existing stories (same ids); embeddings of old rows are kept
      await addArticle(p, at(n * 0.8 + 1), {
        id: 'late',
        title: 't0 n1 #late',
      });
      const run3 = await attachPending(pool, emb2, p);
      expect(run3.embedded).toBe(1);
      const ids3 = (await stories(p)).map((r) => r.id);
      for (const id of before.map((r) => r.id)) expect(ids3).toContain(id);
    }, 60_000); // 150 single-row transactions: slow on a laptop Postgres

    it('leaves articles unattached (no throw loss) when the embedder fails, and recovers', async () => {
      const p = await project();
      await addArticle(p, at(0), { id: 'e1', title: 't0 n0' });
      const failing: Embedder = {
        embed: () => Promise.reject(new Error('down')),
      };
      await expect(attachPending(pool, failing, p)).rejects.toThrow('down');
      expect(await stories(p)).toHaveLength(0);
      const ok = await attachPending(pool, new FakeEmbedder(), p);
      expect(ok.created).toBe(1);
    });
  });
});
