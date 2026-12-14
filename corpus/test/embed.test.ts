import { test } from 'node:test';
import assert from 'node:assert/strict';
import { embedPass, signBits, unit } from '../src/embed.ts';
import type { EmbedCall } from '../src/embed.ts';
import { PROFILES } from '../src/memory.ts';
import { ctxWith, fakePool, MB } from './helpers.ts';

const rowsOf = (n: number) =>
  Array.from({ length: n }, (_, i) => ({
    h: String(i + 1),
    title: `title ${i + 1}`,
  }));

/** A pool whose SELECT yields `batches` in turn, then nothing; UPDATE reports one row per vector. */
const embedPool = (batches: ReturnType<typeof rowsOf>[]) => {
  const queue = [...batches];
  return fakePool((sql, params) => {
    if (sql.includes('SELECT title_hash')) return { rows: queue.shift() ?? [] };
    if (sql.includes('UPDATE corpus_title'))
      return { rowCount: (params as unknown[]).length / 3 };
  });
};

const okCall: EmbedCall = async (titles) => ({
  vectors: titles.map(() => [1, 0, 0, 0]),
  tokens: titles.length * 5,
});

void test('unit and signBits', () => {
  const v = [3, 0, -4, 0];
  assert.equal(unit(v), true);
  assert.deepEqual(
    v.map((x) => +x.toFixed(2)),
    [0.6, 0, -0.8, 0],
  );
  assert.equal(signBits(v), '1000'.replace('1000', '1000').slice(0, 1) + '000'); // 0.6 > 0 only
  assert.equal(unit([1, 0]), false);
});

void test('embedPass: batches of sizing.embed, window from the days setting', async () => {
  const { pool, calls } = embedPool([rowsOf(5)]);
  const ctx = ctxWith(undefined, { ...PROFILES.low, embed: 2, inFlight: 3 }, 7);
  const sizes: number[] = [];
  const call: EmbedCall = async (t, r) => (sizes.push(t.length), okCall(t, r));
  const now = new Date('2026-12-10T00:00:00Z');
  const s = await embedPass(pool, call, ctx, undefined, now);
  assert.deepEqual(sizes, [2, 2, 1]);
  assert.equal(s.embedded, 5);
  assert.equal(s.failedBatches, 0);
  const select = calls.find((c) => c.sql.includes('SELECT title_hash'))!;
  assert.equal(
    (select.params![0] as Date).toISOString(),
    '2026-12-03T00:00:00.000Z',
  );
  assert.equal(select.params![3], 6); // embed 2 x in flight 3
});

void test('embedPass: an allocation failure halves the batch and retries it in pieces', async () => {
  const { pool } = embedPool([rowsOf(100)]);
  const ctx = ctxWith(undefined, { ...PROFILES.low, embed: 100, inFlight: 1 });
  const sizes: number[] = [];
  const call: EmbedCall = async (t, r) => {
    sizes.push(t.length);
    if (t.length > 50) throw new RangeError('Invalid string length');
    return okCall(t, r);
  };
  const s = await embedPass(pool, call, ctx);
  assert.deepEqual(sizes, [100, 50, 50]);
  assert.equal(s.oomRetries, 1);
  assert.equal(s.embedded, 100);
  assert.equal(s.failedBatches, 0);
  assert.equal(
    ctx.sizing.cur.embed,
    50,
    'floor of 25 not reached: 4 halves to the floor 25? no, floors apply',
  );
});

void test('embedPass: a second allocation failure skips the batch and the pass goes on', async () => {
  const { pool } = embedPool([rowsOf(4)]);
  const ctx = ctxWith(undefined, { ...PROFILES.low, embed: 100, inFlight: 1 });
  const call: EmbedCall = async () => {
    throw Object.assign(new Error('out of memory'), { code: 'ENOMEM' });
  };
  const s = await embedPass(pool, call, ctx);
  assert.equal(s.failedBatches, 1);
  assert.equal(s.embedded, 0);
  assert.equal(s.oomRetries, 1);
  assert.ok(ctx.logs.some((l) => /skipping 4 titles/.test(l)));
});

void test('embedPass: other errors fail the batch without a retry', async () => {
  const { pool } = embedPool([rowsOf(3)]);
  let calls = 0;
  const call: EmbedCall = async () => {
    calls++;
    throw new Error('HTTP 401: bad key');
  };
  const s = await embedPass(pool, call, ctxWith());
  assert.equal(calls, 1);
  assert.equal(s.failedBatches, 1);
  assert.equal(s.lastError, 'HTTP 401: bad key');
});

void test('embedPass: memory over the ceiling twice stops the pass with `stopped`', async () => {
  const { pool, calls } = embedPool([rowsOf(3)]);
  const ctx = ctxWith([{ rss: 400 * MB, heapUsed: 0 }], { ...PROFILES.normal });
  const s = await embedPass(pool, okCall, ctx);
  assert.match(s.stopped!, /still over the memory limit/);
  assert.equal(s.embedded, 0);
  assert.equal(calls.length, 0, 'it did not even fetch rows');
  assert.equal(ctx.sizing.cur.embed, 500);
});

void test('embedPass: hot once, cool after the pause -> keeps going with smaller batches', async () => {
  const { pool } = embedPool([rowsOf(3)]);
  const ctx = ctxWith(
    [
      { rss: 400 * MB, heapUsed: 0 },
      { rss: 100 * MB, heapUsed: 0 },
    ],
    { ...PROFILES.low, embed: 100, inFlight: 1 },
  );
  const s = await embedPass(pool, okCall, ctx);
  assert.equal(s.stopped, undefined);
  assert.equal(s.embedded, 3);
  assert.equal(ctx.sizing.cur.embed, 50);
});
