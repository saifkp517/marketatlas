import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig } from '../src/config.ts';
import {
  chooseProfile,
  defaultMaxRssBytes,
  FLOORS,
  halve,
  isOomError,
  MemoryGuard,
  MemoryLimitError,
  PROFILES,
  relieve,
  resolveMemory,
  Sizing,
} from '../src/memory.ts';
import type { Probe } from '../src/memory.ts';

const MB = 1024 * 1024;
const probe = (o: Partial<Record<keyof Probe, number>> = {}): Probe => ({
  totalBytes: 8192 * MB,
  availableBytes: 6000 * MB,
  heapLimitBytes: 4096 * MB,
  rssBytes: 60 * MB,
  ...Object.fromEntries(Object.entries(o).map(([k, v]) => [k, v! * MB])),
});

const mem = (env: Record<string, string> = {}) => loadConfig(env).memory;

// ------------------------------------------------------------ profile selection

void test('auto: a roomy host gets the normal profile', () => {
  assert.equal(chooseProfile('auto', probe()).profile, 'normal');
});

void test('auto: the 512 MB VPS gets the low profile', () => {
  const r = chooseProfile(
    'auto',
    probe({ totalBytes: 512, availableBytes: 180, heapLimitBytes: 250 }),
  );
  assert.equal(r.profile, 'low');
  assert.match(r.reason, /total RAM 512 MB/);
});

void test('auto: low when only one of the three is small', () => {
  assert.equal(
    chooseProfile('auto', probe({ totalBytes: 1000 })).profile,
    'low',
  );
  assert.equal(
    chooseProfile('auto', probe({ availableBytes: 300 })).profile,
    'low',
  );
  assert.equal(
    chooseProfile('auto', probe({ heapLimitBytes: 192 })).profile,
    'low',
  ); // --max-old-space-size=192
  assert.equal(
    chooseProfile(
      'auto',
      probe({ totalBytes: 2048, availableBytes: 1000, heapLimitBytes: 512 }),
    ).profile,
    'normal',
  );
});

void test('resolveMemory reports the old-space ceiling as the heap limit', () => {
  assert.equal(
    resolveMemory(mem(), probe({ heapLimitBytes: 384 })).heapLimitBytes,
    192 * MB,
  );
});

void test('explicit CORPUS_MEMORY beats the probe', () => {
  assert.equal(
    chooseProfile('normal', probe({ totalBytes: 512 })).profile,
    'normal',
  );
  assert.equal(chooseProfile('low', probe()).profile, 'low');
});

void test('resolveMemory: profile sizes, explicit batch env wins per field', () => {
  const small = probe({
    totalBytes: 512,
    availableBytes: 200,
    heapLimitBytes: 250,
  });
  assert.deepEqual(resolveMemory(mem(), small).sizes, PROFILES.low);
  assert.deepEqual(resolveMemory(mem(), probe()).sizes, PROFILES.normal);
  const r = resolveMemory(
    mem({ CORPUS_INGEST_BATCH: '77', CORPUS_EMBED_IN_FLIGHT: '3' }),
    small,
  );
  assert.deepEqual(r.sizes, { ...PROFILES.low, ingest: 77, inFlight: 3 });
});

void test('profiles: low is smaller than normal everywhere', () => {
  for (const k of ['ingest', 'expire', 'embed', 'inFlight'] as const)
    assert.ok(PROFILES.low[k] <= PROFILES.normal[k], k);
  assert.equal(PROFILES.normal.ingest, 1000); // the app's own values
  assert.equal(PROFILES.normal.expire, 5000);
  assert.equal(PROFILES.normal.embed, 1000);
  assert.equal(PROFILES.normal.inFlight, 2);
});

void test('rss limit: explicit MB wins; derived stays under 75% of RAM and what is free', () => {
  assert.equal(
    resolveMemory(mem({ CORPUS_MAX_RSS_MB: '300' }), probe()).maxRssBytes,
    300 * MB,
  );
  const vps = probe({ totalBytes: 512, availableBytes: 200, rssBytes: 50 });
  const d = defaultMaxRssBytes(vps);
  assert.ok(d <= 0.75 * 512 * MB, 'under 75% of total');
  assert.equal(d, Math.floor(50 * MB + 200 * MB * 0.85)); // 220 MB: free memory is the tighter bound
  // never below 128 MB, even on a nearly full host
  assert.equal(
    defaultMaxRssBytes(
      probe({ totalBytes: 512, availableBytes: 10, rssBytes: 30 }),
    ),
    128 * MB,
  );
  // roomy host: 75% of RAM
  assert.equal(
    defaultMaxRssBytes(probe({ availableBytes: 8000 })),
    Math.floor(8192 * MB * 0.75),
  );
});

// ------------------------------------------------------------ batch shrinking

void test('halve: every size halves, none under its floor', () => {
  assert.deepEqual(halve(PROFILES.normal), {
    ingest: 500,
    expire: 2500,
    embed: 500,
    inFlight: 1,
  });
  assert.deepEqual(halve({ ingest: 60, expire: 300, embed: 30, inFlight: 1 }), {
    ingest: 50,
    expire: 250,
    embed: 25,
    inFlight: 1,
  });
});

void test('Sizing.shrink goes down to the floor, then reports no change', () => {
  const s = new Sizing(PROFILES.normal);
  let n = 0;
  while (s.shrink()) n++;
  assert.deepEqual(s.cur, FLOORS);
  assert.equal(s.shrinks, n);
  assert.ok(n >= 4 && n <= 12, `reached the floor in ${n} steps`);
  assert.equal(s.shrink(), false);
  assert.equal(s.shrinks, n);
});

void test('Sizing does not mutate the profile it started from', () => {
  const s = new Sizing(PROFILES.normal);
  s.shrink();
  assert.equal(PROFILES.normal.ingest, 1000);
});

// ------------------------------------------------------------ guard and relieve

const guardWith = (
  usages: { rss: number; heapUsed: number }[],
  opts: { pauseMs?: number } = {},
) => {
  let i = 0;
  const sleeps: number[] = [];
  const g = new MemoryGuard({
    maxRssBytes: 300 * MB,
    heapLimitBytes: 200 * MB, // 85% = 170 MB
    pauseMs: opts.pauseMs ?? 2000,
    sample: () => usages[Math.min(i++, usages.length - 1)],
    sleep: async (ms) => void sleeps.push(ms),
    gc: () => undefined,
  });
  return { g, sleeps };
};
const ok = { rss: 200 * MB, heapUsed: 100 * MB };

void test('guard.over: rss over the limit, heap over 85% of its ceiling, else null', () => {
  assert.equal(guardWith([ok]).g.over(), null);
  assert.match(
    guardWith([{ rss: 301 * MB, heapUsed: 10 * MB }]).g.over()!,
    /rss 301 MB > limit 300 MB/,
  );
  assert.match(
    guardWith([{ rss: 100 * MB, heapUsed: 171 * MB }]).g.over()!,
    /heap 171 MB/,
  );
  assert.equal(
    guardWith([{ rss: 300 * MB, heapUsed: 170 * MB }]).g.over(),
    null,
  ); // at the limit is fine
});

void test('relieve: nothing happens while memory is fine', async () => {
  const { g, sleeps } = guardWith([ok]);
  const s = new Sizing(PROFILES.normal);
  let flushed = 0;
  assert.equal(
    await relieve(
      g,
      s,
      async () => void flushed++,
      () => undefined,
    ),
    null,
  );
  assert.equal(flushed, 0);
  assert.equal(s.shrinks, 0);
  assert.deepEqual(sleeps, []);
});

void test('relieve: over -> flush, halve, pause; recovers when usage drops', async () => {
  const { g, sleeps } = guardWith([{ rss: 400 * MB, heapUsed: 0 }, ok]);
  const s = new Sizing(PROFILES.normal);
  const events: string[] = [];
  const why = await relieve(
    g,
    s,
    async () => void events.push('flush'),
    (m) => events.push(m),
  );
  assert.match(why!, /rss 400 MB/);
  assert.equal(events[0], 'flush', 'flushes before shrinking');
  assert.equal(s.cur.ingest, 500);
  assert.deepEqual(sleeps, [2000]);
  assert.match(events[1], /halved/);
});

void test('relieve: still over after the pause -> MemoryLimitError', async () => {
  const hot = { rss: 400 * MB, heapUsed: 0 };
  const { g } = guardWith([hot]);
  const s = new Sizing(PROFILES.normal);
  await assert.rejects(
    relieve(
      g,
      s,
      async () => undefined,
      () => undefined,
    ),
    (e) =>
      e instanceof MemoryLimitError &&
      /still over the memory limit/.test(e.message),
  );
  assert.equal(s.cur.ingest, 500, 'batches were still halved first');
});

void test('relieve at the floor says so and still pauses', async () => {
  const { g } = guardWith([{ rss: 400 * MB, heapUsed: 0 }, ok]);
  const s = new Sizing(FLOORS);
  const logs: string[] = [];
  await relieve(
    g,
    s,
    async () => undefined,
    (m) => logs.push(m),
  );
  assert.match(logs[0], /already at the floor/);
});

// ------------------------------------------------------------ allocation failures

void test('isOomError recognises allocation failures only', () => {
  const pgOom = Object.assign(new Error('out of memory'), { code: '53200' });
  const enomem = Object.assign(new Error('spawn failed'), { code: 'ENOMEM' });
  assert.ok(isOomError(pgOom));
  assert.ok(isOomError(enomem));
  assert.ok(isOomError(new RangeError('Invalid string length')));
  assert.ok(isOomError(new RangeError('Array buffer allocation failed')));
  assert.ok(
    isOomError(
      new Error('ERROR: out of memory DETAIL: Failed on request of size 8192'),
    ),
  );
  assert.ok(isOomError(new Error('Cannot allocate memory')));
  assert.ok(!isOomError(new RangeError('Maximum call stack size exceeded')));
  assert.ok(!isOomError(new Error('HTTP 500')));
  assert.ok(!isOomError('out of memory')); // not an Error
  assert.ok(!isOomError(null));
});
