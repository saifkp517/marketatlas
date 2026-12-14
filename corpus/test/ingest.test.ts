import { test } from 'node:test';
import assert from 'node:assert/strict';
import { expire, ingestFile } from '../src/ingest.ts';
import { ingestOne } from '../src/run.ts';
import { MemoryLimitError, PROFILES } from '../src/memory.ts';
import { ctxWith, fakePool, gkgLine, linesOf, MB } from './helpers.ts';

const STAMP = '20261210120000';
const count = (calls: { sql: string }[], needle: string) =>
  calls.filter((c) => c.sql.includes(needle)).length;
const open =
  (n: number, extra: Parameters<typeof gkgLine>[1] = {}) =>
  async () =>
    linesOf(Array.from({ length: n }, (_, i) => gkgLine(i, extra)));
const HOT = { rss: 400 * MB, heapUsed: 0 };
const COOL = { rss: 100 * MB, heapUsed: 0 };

void test('ingestFile writes in batches of the current ingest size and logs the file', async () => {
  const { pool, calls } = fakePool();
  const ctx = ctxWith(undefined, { ...PROFILES.low, ingest: 100 });
  const c = await ingestFile(pool, STAMP, open(250), ctx);
  assert.equal(c!.rowsRead, 250);
  assert.equal(c!.english, 250);
  assert.equal(count(calls, 'INSERT INTO corpus_title'), 3); // 100 + 100 + 50
  assert.equal(count(calls, 'INSERT INTO corpus_ingest_log'), 1);
});

void test('ingestFile drops translated rows and short titles', async () => {
  const { pool, calls } = fakePool();
  const lines = [
    gkgLine(1, { translated: true }),
    gkgLine(2, { title: 'Too short' }),
    gkgLine(3),
  ];
  const c = await ingestFile(
    pool,
    STAMP,
    async () => linesOf(lines),
    ctxWith(),
  );
  assert.equal(c!.rowsRead, 3);
  assert.equal(c!.english, 2); // the translated row is not English; the short one is
  assert.equal(count(calls, 'INSERT INTO corpus_title'), 1);
});

void test('ingestFile returns null when the file is not published', async () => {
  const { pool, calls } = fakePool();
  assert.equal(
    await ingestFile(pool, STAMP, async () => null, ctxWith()),
    null,
  );
  assert.equal(calls.length, 0);
});

void test('memory over the ceiling: flush early, halve the batches, pause, carry on', async () => {
  const { pool, calls } = fakePool();
  // first check (at row 100) is hot, the re-check after the pause is cool, then cool for good
  const ctx = ctxWith([HOT, COOL], normalWith(1000));
  const c = await ingestFile(pool, STAMP, open(250), ctx);
  assert.equal(c!.rowsRead, 250);
  assert.equal(ctx.sizing.cur.ingest, 500, 'batches halved');
  assert.equal(ctx.sizing.shrinks, 1);
  // 99 rows were pending at the check (row 100 is parsed after it) -> flushed early, rest at the end
  assert.equal(count(calls, 'INSERT INTO corpus_title'), 2);
  assert.equal(count(calls, 'INSERT INTO corpus_ingest_log'), 1);
  assert.ok(ctx.logs.some((l) => /memory: rss 400 MB/.test(l)));
});

void test('memory still over after the pause: stops, file is NOT marked ingested', async () => {
  const { pool, calls } = fakePool();
  const ctx = ctxWith([HOT], normalWith(1000));
  await assert.rejects(
    ingestFile(pool, STAMP, open(250), ctx),
    MemoryLimitError,
  );
  assert.equal(count(calls, 'INSERT INTO corpus_ingest_log'), 0);
  assert.equal(
    count(calls, 'INSERT INTO corpus_title'),
    1,
    'what was read so far was flushed first',
  );
  assert.equal(ctx.sizing.cur.ingest, 500);
});

void test('ingestOne: an allocation failure shrinks and retries the file once', async () => {
  let failed = false;
  const { pool, calls } = fakePool((sql) => {
    if (sql.includes('INSERT INTO corpus_title') && !failed) {
      failed = true;
      throw Object.assign(new Error('out of memory'), { code: '53200' });
    }
  });
  const ctx = ctxWith(undefined, normalWith(1000));
  const r = await ingestOne(pool, STAMP, open(150), ctx);
  assert.notEqual(r, 'skipped');
  assert.equal(ctx.sizing.cur.ingest, 500);
  assert.equal(count(calls, 'INSERT INTO corpus_ingest_log'), 1);
  assert.ok(ctx.logs.some((l) => /retrying once/.test(l)));
});

void test('ingestOne: a second allocation failure skips the file', async () => {
  const { pool, calls } = fakePool((sql) => {
    if (sql.includes('INSERT INTO corpus_title'))
      throw Object.assign(new Error('out of memory'), { code: '53200' });
  });
  const ctx = ctxWith(undefined, normalWith(1000));
  const r = await ingestOne(pool, STAMP, open(150), ctx);
  assert.equal(r, 'skipped');
  assert.equal(ctx.sizing.cur.ingest, 250); // shrunk twice
  assert.equal(count(calls, 'INSERT INTO corpus_ingest_log'), 0);
});

void test('ingestOne: other errors are not retried here', async () => {
  const { pool } = fakePool((sql) => {
    if (sql.includes('INSERT INTO corpus_title'))
      throw new Error('connection reset');
  });
  await assert.rejects(
    ingestOne(pool, STAMP, open(150), ctxWith()),
    /connection reset/,
  );
});

void test('ingestOne: a MemoryLimitError passes through for the run to stop', async () => {
  const { pool } = fakePool();
  await assert.rejects(
    ingestOne(pool, STAMP, open(250), ctxWith([HOT], normalWith(1000))),
    MemoryLimitError,
  );
});

// ------------------------------------------------------------ expiry

void test('expire uses CORPUS_DAYS for the cutoff and the current expire batch size', async () => {
  const { pool, calls } = fakePool();
  const ctx = ctxWith(undefined, { ...PROFILES.low, expire: 300 }, 7);
  const now = new Date('2026-12-10T12:00:00Z');
  await expire(pool, ctx, now);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].params![0], '2026-12-03T12:00:00.000Z'); // 7 days back
  assert.equal(calls[0].params![1], 300);
});

void test('expire loops while batches come back full', async () => {
  let n = 0;
  const { pool, calls } = fakePool(() => ({ rowCount: ++n <= 2 ? 250 : 10 }));
  const ctx = ctxWith(undefined, { ...PROFILES.low, expire: 250 });
  const r = await expire(pool, ctx);
  assert.equal(calls.length, 4); // articles: 250, 250, 10 -> stop; titles: 10 -> stop... = 3 + 1
  assert.equal(r.articles, 510);
});

void test('expire: Postgres out of memory shrinks the batch and retries once', async () => {
  let first = true;
  const { pool, calls } = fakePool((sql, p) => {
    if (first) {
      first = false;
      throw Object.assign(new Error('out of memory'), { code: '53200' });
    }
    return { rowCount: 3 };
  });
  const ctx = ctxWith(undefined, { ...PROFILES.low, expire: 1000 });
  const r = await expire(pool, ctx);
  assert.equal(calls[1].params![1], 500, 'the retry used the halved batch');
  assert.equal(r.articles, 3);
});

void test('expire: a second out of memory gives up on that step but not the run', async () => {
  const { pool } = fakePool((sql) => {
    if (sql.includes('DELETE FROM corpus_article'))
      throw Object.assign(new Error('out of memory'), { code: '53200' });
    return { rowCount: 0 };
  });
  const r = await expire(pool, ctxWith(undefined, normalWith(1000)));
  assert.equal(r.articles, 0);
  assert.equal(r.titles, 0);
});

function normalWith(ingest: number) {
  return { ...PROFILES.normal, ingest };
}
