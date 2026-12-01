/**
 * Burst detection end to end on Postgres + pgvector (same harness as stories.spec: runs only
 * when TEST_DATABASE_URL is set). Real migrations, real SQL, fake senders.
 *
 *   TEST_DATABASE_URL=postgres://postgres@127.0.0.1:54329/postgres npx jest bursts
 */
import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client, Pool } from 'pg';
import { dateToStamp } from '../fetch/gdelt';
import { EMBED_DIM, toSql } from '../stories/vectors';
import { deliverAlerts, Senders } from './alerts';
import { detectProject } from './detect';

const adminUrl = process.env.TEST_DATABASE_URL;
const sqlDescribe = adminUrl ? describe : describe.skip;
if (!adminUrl)
  console.warn('bursts.spec: TEST_DATABASE_URL not set, SQL tests skipped');

const SLICE = 900_000;
const NOW = new Date('2026-11-20T12:05:00Z');
const LIVE = new Date('2026-11-20T12:00:00Z'); // the newest slice
const DAYS = 3;
const at = (back: number) => new Date(LIVE.getTime() - back * SLICE);

sqlDescribe('bursts (Postgres)', () => {
  jest.setTimeout(60_000);
  const dbName = `ma_bursts_${process.pid}_${Date.now()}`;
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

  const centroid = () => {
    const v = new Array<number>(EMBED_DIM).fill(0);
    v[0] = 1;
    return toSql(v);
  };

  async function project(): Promise<string> {
    const id = randomUUID();
    await pool.query(
      `INSERT INTO project (id, organization_id, name) VALUES ($1, 'org1', 'Sample')`,
      [id],
    );
    return id;
  }

  async function story(
    p: string,
    o: { articles?: number; outlets?: string[] } = {},
  ): Promise<string> {
    const { rows } = await pool.query(
      `INSERT INTO stories (project_id, centroid, centroid_updated_at, article_count, outlets, places, orgs, first_seen, last_seen)
       VALUES ($1, $2::vector, $3, $4, $5::text[], '{}', '{}', $3, $3) RETURNING id`,
      [p, centroid(), LIVE, o.articles ?? 1, o.outlets ?? ['a.com']],
    );
    return rows[0].id;
  }

  async function slice(p: string, t: Date, status = 'ok') {
    await pool.query(
      `INSERT INTO ingest_log (project_id, file_stamp, file_time, status) VALUES ($1, $2, $3, $4)`,
      [p, dateToStamp(t), t, status],
    );
  }

  /** n articles in the slice at t, optionally in a story (one INSERT). */
  async function articles(
    p: string,
    t: Date,
    n: number,
    storyId: string | null = null,
    source = 'a.com',
  ) {
    if (n <= 0) return;
    await pool.query(
      `INSERT INTO article (project_id, gkg_record_id, file_stamp, ts, source, url, title, countries, places, themes, orgs, story_id)
       SELECT $1, gen_random_uuid()::text, $2, $3, (i % 7) || '.' || $5, 'http://x', 'title', '{}', '{}', '{}', '{}', $6
         FROM generate_series(1, $4::int) i`,
      [p, dateToStamp(t), t, n, source, storyId],
    );
  }

  /** DAYS days of steady slices (3 a slice) before LIVE, as the backfill leaves them. */
  async function backfilled(burstAtBack?: { back: number; n: number }) {
    const p = await project();
    const n = DAYS * 96;
    const times = Array.from({ length: n }, (_, i) => at(n - i));
    await pool.query(
      `INSERT INTO ingest_log (project_id, file_stamp, file_time, status)
       SELECT $1, s, t, 'ok' FROM unnest($2::text[], $3::timestamptz[]) AS v(s, t)`,
      [p, times.map(dateToStamp), times],
    );
    await pool.query(
      `INSERT INTO article (project_id, gkg_record_id, file_stamp, ts, source, url, title, countries, places, themes, orgs)
       SELECT $1, gen_random_uuid()::text, s, t, (i % 7) || '.a.com', 'http://x', 'title', '{}', '{}', '{}', '{}'
         FROM unnest($2::text[], $3::timestamptz[]) AS v(s, t), generate_series(1, 3) i`,
      [p, times.map(dateToStamp), times],
    );
    if (burstAtBack) await articles(p, at(burstAtBack.back), burstAtBack.n);
    return p;
  }

  const rows = (p: string, table = 'detections') =>
    pool
      .query(`SELECT * FROM ${table} WHERE project_id = $1 ORDER BY slice_ts`, [
        p,
      ])
      .then((r) => r.rows);

  function fakeSenders() {
    const sent: { url: string | null; msg: any }[] = [];
    const notices: { title: string; body: string }[] = [];
    const senders: Senders = {
      notify: async (a) => void notices.push(a),
      discord: async (url, msg) => {
        sent.push({ url, msg });
        return url ? 'sent' : 'skipped';
      },
    };
    return { senders, sent, notices };
  }

  it('backfill replay fits the baseline, warms scores and writes no detections or alerts, even over a huge burst', async () => {
    const p = await backfilled({ back: 100, n: 60 }); // a 63-article slice in the middle of history
    const r = await detectProject(pool, p, NOW);
    expect(r.stats).toMatchObject({
      mode: 'replay',
      slices: DAYS * 96,
      warmed: DAYS * 96,
    });
    expect(r.detections).toEqual([]);
    expect(await rows(p)).toEqual([]);
    const { senders, sent } = fakeSenders();
    expect(await deliverAlerts(pool, p, r.detections, senders, NOW)).toEqual(
      [],
    );
    expect(sent).toHaveLength(0);
    expect(await rows(p, 'burst_alert')).toEqual([]);

    const b = (
      await pool.query(
        `SELECT * FROM project_baselines WHERE project_id = $1`,
        [p],
      )
    ).rows[0];
    expect(b.mode).toBe('hour'); // 3 days: hour factors, no weekday yet
    expect(b.level).toBeGreaterThan(3);
    expect(b.level).toBeLessThan(3.25); // 3 plus the 60-article slice spread over 288
    expect(b.weekday_factors).toBeNull();
    expect(b.hour_factors).toHaveLength(24);
    expect(b.last_slice_ts.getTime()).toBe(at(1).getTime());
  });

  it('a quiet live slice after the replay detects nothing; a second pass is idle', async () => {
    const p = await backfilled();
    await detectProject(pool, p, NOW);
    await slice(p, LIVE);
    await articles(p, LIVE, 3);
    const r = await detectProject(pool, p, NOW);
    expect(r.stats).toMatchObject({ mode: 'live', slices: 1, warmed: 0 });
    expect(r.detections).toEqual([]);
    expect((await detectProject(pool, p, NOW)).stats.mode).toBe('idle');
  });

  it('a live burst writes spike + building, which merge into ONE alert; rerunning does not resend', async () => {
    const p = await backfilled();
    await detectProject(pool, p, NOW);
    await slice(p, LIVE);
    await articles(p, LIVE, 30);
    const r = await detectProject(pool, p, NOW);
    const kinds = r.detections
      .filter((d) => d.storyId === null)
      .map((d) => d.kind)
      .sort();
    expect(kinds).toEqual(['building', 'spike']);
    const spike = r.detections.find((d) => d.kind === 'spike')!;
    expect(spike.observed).toBe(3 * 3 + 30); // three quiet slices + the burst
    expect(spike.luckChance as number).toBeLessThan(0.005);
    const building = r.detections.find((d) => d.kind === 'building')!;
    expect(building.observed).toBe(30);
    expect(building.cusumScore as number).toBeGreaterThanOrEqual(8);
    expect(await rows(p)).toHaveLength(2);

    const { senders, sent, notices } = fakeSenders();
    const url = 'https://discord.com/api/webhooks/1/x';
    await pool.query(
      `UPDATE project SET discord_webhook_url = $2 WHERE id = $1`,
      [p, url],
    );
    const alerts = await deliverAlerts(pool, p, r.detections, senders, NOW);
    expect(alerts).toHaveLength(1);
    expect(alerts[0].facts.scope).toBe('project');
    expect(alerts[0].facts.spike).toBeDefined();
    expect(alerts[0].facts.building).toBeDefined();
    expect(alerts[0].facts.articleCount).toBe(39);
    expect(alerts[0].facts.outletCount).toBeGreaterThan(0);
    expect(alerts[0].facts.outlets.length).toBeLessThanOrEqual(3);
    expect(sent).toHaveLength(1);
    expect(sent[0].url).toBe(url);
    expect(notices).toHaveLength(1);
    expect((await rows(p, 'burst_alert'))[0].discord_status).toBe('sent');
    // the hits behind the alert say fired and point at it
    const fired = await pool.query(
      `SELECT outcome, reason, alert_id FROM detections WHERE project_id = $1`,
      [p],
    );
    expect(fired.rows).toHaveLength(2);
    for (const d of fired.rows)
      expect(d).toEqual({ outcome: 'fired', reason: null, alert_id: alerts[0].id });

    const again = await deliverAlerts(pool, p, r.detections, senders, NOW);
    expect(again).toEqual([]);
    expect(sent).toHaveLength(1);

    // the next 3 checks see the same burst in their 60-min window: no repeat spike alert,
    // but a building detection in the same cycle still goes out (without the spike part)
    const later = (n: number) => new Date(LIVE.getTime() + n * SLICE);
    const repeat = await deliverAlerts(
      pool,
      p,
      [{ ...spike, sliceTs: later(1) }],
      senders,
      NOW,
    );
    expect(repeat).toEqual([]);
    const withBuilding = await deliverAlerts(
      pool,
      p,
      [
        { ...spike, sliceTs: later(2) },
        { ...building, sliceTs: later(2) },
      ],
      senders,
      NOW,
    );
    expect(withBuilding).toHaveLength(1);
    expect(withBuilding[0].facts.spike).toBeUndefined();
    expect(withBuilding[0].facts.building).toBeDefined();
    // 4 slices after the alerted spike, the cooldown is over
    const fresh = await deliverAlerts(
      pool,
      p,
      [{ ...spike, sliceTs: later(4) }],
      senders,
      NOW,
    );
    expect(fresh).toHaveLength(1);
    expect(fresh[0].facts.spike).toBeDefined();
  });

  it('story-level alerts go only to the top 2 stories by rank; the rest are detections only', async () => {
    const p = await backfilled();
    await detectProject(pool, p, NOW);
    const big = await story(p, {
      articles: 60,
      outlets: ['a', 'b', 'c', 'd', 'e', 'f'],
    });
    const mid = await story(p, { articles: 30, outlets: ['a', 'b', 'c'] });
    const small = await story(p, { articles: 12, outlets: ['a'] });
    await slice(p, LIVE);
    for (const s of [big, mid, small]) await articles(p, LIVE, 12, s);
    const r = await detectProject(pool, p, NOW);
    const storyDets = new Set(
      r.detections.filter((d) => d.storyId).map((d) => d.storyId),
    );
    expect(storyDets).toEqual(new Set([big, mid, small])); // all three detected

    const { senders, sent } = fakeSenders();
    const alerts = await deliverAlerts(pool, p, r.detections, senders, NOW);
    const stories = alerts
      .filter((a) => a.facts.scope === 'story')
      .map((a) => a.facts.storyId);
    expect(new Set(stories)).toEqual(new Set([big, mid]));
    expect(alerts.some((a) => a.facts.scope === 'project')).toBe(true);
    expect(alerts).toHaveLength(3);
    expect(sent).toHaveLength(3);
    // the hits of the story outside the top 2 are kept as suppressed, with the reason
    const dropped = await pool.query(
      `SELECT DISTINCT outcome, reason FROM detections WHERE project_id = $1 AND story_id = $2`,
      [p, small],
    );
    expect(dropped.rows).toEqual([{ outcome: 'suppressed', reason: 'not_top_ranked' }]);
    const storyAlert = alerts.find((a) => a.facts.storyId === big)!;
    expect(storyAlert.facts.articleCount).toBe(60);
    expect(storyAlert.facts.outletCount).toBe(6);
    expect(storyAlert.facts.outlets).toHaveLength(3);
    expect(storyAlert.facts.firstSeen).toBeTruthy();
    // stories' EWMA moved with the slice
    const e = await pool.query(`SELECT slice_ewma FROM stories WHERE id = $1`, [
      big,
    ]);
    expect(e.rows[0].slice_ewma).toBeCloseTo(0.2 * 12, 10);
  });

  it('slices older than the alert age only warm the state (gap recovery never alerts)', async () => {
    const p = await backfilled();
    await detectProject(pool, p, NOW);
    const old = new Date(LIVE.getTime() + SLICE);
    await slice(p, old);
    await articles(p, old, 40);
    const much = new Date(old.getTime() + 3 * 3600_000); // processed 3 h after the slice
    const r = await detectProject(pool, p, much);
    expect(r.stats).toMatchObject({ mode: 'live', slices: 1, warmed: 1 });
    expect(r.detections).toEqual([]);
  });

  it('missing slices are gaps, not zeros', async () => {
    const p = await project();
    for (let back = 96 * 2; back >= 2; back--) {
      await slice(p, at(back), back % 10 === 0 ? 'missing' : 'ok');
      if (back % 10 !== 0) await articles(p, at(back), 3);
    }
    await detectProject(pool, p, NOW);
    const b = (
      await pool.query(
        `SELECT level FROM project_baselines WHERE project_id = $1`,
        [p],
      )
    ).rows[0];
    expect(b.level).toBeCloseTo(3, 10);
  });

  it('an idle project (no slices) does nothing', async () => {
    const p = await project();
    expect((await detectProject(pool, p, NOW)).stats.mode).toBe('idle');
    expect(
      (
        await pool.query(
          `SELECT 1 FROM project_baselines WHERE project_id = $1`,
          [p],
        )
      ).rows,
    ).toEqual([]);
  });
});
