/** Dedup against Postgres (needs TEST_DATABASE_URL, see test-db.ts). */
import { createTestDb, sqlDescribe } from '../test-db';
import { attachPending } from './attach';
import { dedupPending } from './dedup';
import type { Embedder } from './embedder';

const unit = (i: number, j = -1, w = 0) => {
  const v: number[] = Array.from({ length: 384 }, (_, k) => (k === i ? 1 : 0));
  if (j >= 0) v[j] = w;
  const n = Math.hypot(...v);
  return `[${v.map((x) => x / n).join(',')}]`;
};
const noEmbed: Embedder = {
  embed: () => Promise.reject(new Error('should not embed')),
};

sqlDescribe('dedup (Postgres)', () => {
  let db: Awaited<ReturnType<typeof createTestDb>>;
  beforeAll(async () => (db = await createTestDb('dedup')));
  afterAll(() => db.close());

  const t0 = new Date('2026-11-20T00:00:00Z');
  const at = (h: number) => new Date(t0.getTime() + h * 3_600_000);
  async function put(p: string, id: string, h: number, vec: string) {
    await db.pool.query(
      `INSERT INTO article (project_id, gkg_record_id, file_stamp, ts, source, url, title, countries, places, themes, orgs, embedding)
       VALUES ($1, $2, '20261120000000', $3, $2 || '.com', 'https://x/' || $2, 'title ' || $2, '{}', '{}', '{}', '{}', $4::vector)`,
      [p, id, at(h), vec],
    );
  }

  it('links near copies to the earliest original within the window, and copies follow it into its story', async () => {
    const p = await db.project();
    await put(p, 'a', 0, unit(0));
    await put(p, 'b', 1, unit(0, 1, 0.2)); // cos ~0.98 to a: copy
    await put(p, 'c', 2, unit(0, 1, 0.2)); // copy of a too (never of b, a copy)
    await put(p, 'd', 3, unit(5)); // unrelated: original
    await put(p, 'e', 100, unit(0)); // same as a but outside 72h: original

    const s = await dedupPending(db.pool, noEmbed, p);
    expect(s).toEqual({ embedded: 0, originals: 3, copies: 2 });
    const { rows } = await db.pool.query(
      `SELECT gkg_record_id, duplicate_of FROM article WHERE project_id = $1 ORDER BY gkg_record_id`,
      [p],
    );
    expect(
      Object.fromEntries(rows.map((r) => [r.gkg_record_id, r.duplicate_of])),
    ).toEqual({
      a: null,
      b: 'a',
      c: 'a',
      d: null,
      e: null,
    });
    // idempotent
    expect(await dedupPending(db.pool, noEmbed, p)).toEqual({
      embedded: 0,
      originals: 0,
      copies: 0,
    });

    await attachPending(db.pool, noEmbed, p);
    const st = await db.pool.query(
      `SELECT a.gkg_record_id, a.story_id, s.article_count, s.dup_count
         FROM article a JOIN stories s ON s.id = a.story_id WHERE a.project_id = $1 ORDER BY 1`,
      [p],
    );
    const by = Object.fromEntries(st.rows.map((r) => [r.gkg_record_id, r]));
    expect(by.b.story_id).toBe(by.a.story_id);
    expect(by.c.story_id).toBe(by.a.story_id);
    expect(by.a.dup_count).toBe(2);
    expect(by.a.article_count).toBe(1);
  });
});
