/** Dedup against Postgres (needs TEST_DATABASE_URL, see test-db.ts). */
import { createTestDb, sqlDescribe } from '../test-db';
import { attachPending } from './attach';
import { dedupPending, headlineNumbers, sameNumbers } from './dedup';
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

describe('sameNumbers', () => {
  it('reads digits and number words', () => {
    expect([
      ...headlineNumbers('Two tankers hit, 11 killed in third strike'),
    ]).toEqual(['2', '11', '3']);
  });
  it('different numbers are never copies', () => {
    expect(
      sameNumbers('Three oil tankers catch fire', 'Two oil tankers explode'),
    ).toBe(false);
    expect(
      sameNumbers(
        'Two oil tankers explode',
        'Iran says 2 oil tankers hit mines',
      ),
    ).toBe(true);
    expect(
      sameNumbers(
        'Bus crash kills 11 in UAE',
        'UAE: 11 people killed in bus crash',
      ),
    ).toBe(true);
  });
  it('a headline without numbers matches either way', () => {
    expect(sameNumbers('US disables ship', 'US disables 2 ships')).toBe(true);
  });
});

sqlDescribe('dedup (Postgres)', () => {
  let db: Awaited<ReturnType<typeof createTestDb>>;
  beforeAll(async () => (db = await createTestDb('dedup')));
  afterAll(() => db.close());

  const t0 = new Date('2026-11-20T00:00:00Z');
  const at = (h: number) => new Date(t0.getTime() + h * 3_600_000);
  async function put(
    p: string,
    id: string,
    h: number,
    vec: string,
    title = `title ${id}`,
  ) {
    await db.pool.query(
      `INSERT INTO article (project_id, gkg_record_id, file_stamp, ts, source, url, title, countries, places, themes, orgs, embedding)
       VALUES ($1, $2, '20261120000000', $3, $2 || '.com', 'https://x/' || $2, $5, '{}', '{}', '{}', '{}', $4::vector)`,
      [p, id, at(h), vec, title],
    );
  }

  it('never makes a copy of a headline stating different numbers', async () => {
    const p = await db.project();
    await put(
      p,
      'two',
      0,
      unit(0),
      'Two oil tankers explode after hitting mines',
    );
    await put(
      p,
      'three',
      1,
      unit(0, 1, 0.1),
      'Three oil tankers catch fire after hitting mines',
    );
    await put(
      p,
      'again',
      2,
      unit(0, 1, 0.1),
      'Iran says 2 oil tankers hit mines',
    );
    await dedupPending(db.pool, noEmbed, p);
    const { rows } = await db.pool.query(
      `SELECT gkg_record_id, duplicate_of FROM article WHERE project_id = $1`,
      [p],
    );
    expect(
      Object.fromEntries(rows.map((r) => [r.gkg_record_id, r.duplicate_of])),
    ).toEqual({
      two: null,
      three: null,
      again: 'two',
    });
  });

  it('story attach: other numbers are new information, and days later a separate story', async () => {
    const p = await db.project();
    await put(p, 'two', 0, unit(0), 'Two oil tankers hit mines in Hormuz');
    await put(
      p,
      'same',
      1,
      unit(0, 1, 0.1),
      'Iran says 2 oil tankers hit mines in Hormuz',
    );
    await put(
      p,
      'update',
      2,
      unit(0, 1, 0.1),
      'Three oil tankers hit mines in Hormuz',
    );
    await put(
      p,
      'repeat',
      40,
      unit(0, 1, 0.1),
      'Three oil tankers hit mines in Hormuz again',
    );
    await attachPending(db.pool, noEmbed, p); // no dedup run: attach alone decides
    const { rows } = await db.pool.query(
      `SELECT a.gkg_record_id, a.story_id, s.article_count, s.dup_count
         FROM article a JOIN stories s ON s.id = a.story_id WHERE a.project_id = $1`,
      [p],
    );
    const by = Object.fromEntries(rows.map((r) => [r.gkg_record_id, r]));
    // same numbers: a dup; other numbers the same day: joins as new information
    expect(by.same.story_id).toBe(by.two.story_id);
    expect(by.update.story_id).toBe(by.two.story_id);
    expect(by.two.dup_count).toBe(1);
    expect(by.two.article_count).toBe(2);
    // other numbers 40h after the story started: a separate story
    expect(by.repeat.story_id).not.toBe(by.two.story_id);
  });

  it('links near copies to the closest original within 24h, and copies follow it into its story', async () => {
    const p = await db.project();
    await put(p, 'a', 0, unit(0));
    await put(p, 'b', 1, unit(0, 1, 0.2)); // cos ~0.98 to a: copy
    await put(p, 'c', 2, unit(0, 1, 0.2)); // copy of a too (never of b, a copy)
    await put(p, 'd', 3, unit(5)); // unrelated: original
    await put(p, 'e', 30, unit(0)); // same as a but outside 24h: original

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
    // e is an original for dedup (outside 24h) but the story step's own copy check (cosine >=
    // dupThreshold inside a story, stories open 96h) still files it under a's story
    expect(by.e.story_id).toBe(by.a.story_id);
    expect(by.a.dup_count).toBe(3);
    expect(by.a.article_count).toBe(1);
  });
});
