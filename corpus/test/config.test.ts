import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ConfigError,
  intSetting,
  loadConfig,
  MAX_CORPUS_DAYS,
  SEARCH_DEFAULTS,
  searchSettings,
} from '../src/config.ts';

const bad = (env: Record<string, string>, re: RegExp) =>
  assert.throws(
    () => loadConfig(env),
    (e) => e instanceof ConfigError && re.test(e.message),
  );

void test('defaults match the app: 15 days, D 200, K 30, 500 candidates, no cosine floor', () => {
  const c = loadConfig({});
  assert.equal(c.days, 15);
  assert.deepEqual(c.search, {
    hammingMax: 200,
    k: 30,
    maxCandidates: 500,
    minCosine: null,
  });
  assert.equal(c.memory.mode, 'auto');
  assert.equal(c.memory.pauseMs, 2000);
  assert.equal(c.intervalMinutes, 15);
});

void test('empty strings count as unset', () => {
  const c = loadConfig({
    CORPUS_DAYS: '',
    SEARCH_K: ' ',
    OPENAI_API_KEY: '',
    CORPUS_MAX_RSS_MB: '',
  });
  assert.equal(c.days, 15);
  assert.equal(c.search.k, 30);
  assert.equal(c.openaiApiKey, undefined);
  assert.equal(c.memory.maxRssMb, undefined);
});

void test('CORPUS_DAYS: valid values', () => {
  assert.equal(loadConfig({ CORPUS_DAYS: '1' }).days, 1);
  assert.equal(loadConfig({ CORPUS_DAYS: ' 30 ' }).days, 30);
  assert.equal(
    loadConfig({ CORPUS_DAYS: String(MAX_CORPUS_DAYS) }).days,
    MAX_CORPUS_DAYS,
  );
});

void test('CORPUS_DAYS: bad values give a clear error naming the variable', () => {
  for (const v of [
    '0',
    '-3',
    '1.5',
    'abc',
    '15d',
    String(MAX_CORPUS_DAYS + 1),
    '1e2',
  ])
    bad({ CORPUS_DAYS: v }, /CORPUS_DAYS must be an integer/);
});

void test('search tuning from env', () => {
  const s = searchSettings({
    SEARCH_HAMMING_MAX: '160',
    SEARCH_K: '10',
    SEARCH_MAX_CANDIDATES: '2000',
    SEARCH_MIN_COSINE: '0.35',
  });
  assert.deepEqual(s, {
    hammingMax: 160,
    k: 10,
    maxCandidates: 2000,
    minCosine: 0.35,
  });
});

void test('SEARCH_HAMMING_MAX bounds are 0..512', () => {
  assert.equal(searchSettings({ SEARCH_HAMMING_MAX: '0' }).hammingMax, 0);
  assert.equal(searchSettings({ SEARCH_HAMMING_MAX: '512' }).hammingMax, 512);
  bad({ SEARCH_HAMMING_MAX: '513' }, /SEARCH_HAMMING_MAX/);
  bad({ SEARCH_HAMMING_MAX: '-1' }, /SEARCH_HAMMING_MAX/);
  bad({ SEARCH_HAMMING_MAX: '12.5' }, /SEARCH_HAMMING_MAX/);
});

void test('SEARCH_K, SEARCH_MAX_CANDIDATES bounds', () => {
  bad({ SEARCH_K: '0' }, /SEARCH_K/);
  bad({ SEARCH_K: '101' }, /SEARCH_K/);
  bad({ SEARCH_MAX_CANDIDATES: '0' }, /SEARCH_MAX_CANDIDATES/);
  bad({ SEARCH_MAX_CANDIDATES: '10001' }, /SEARCH_MAX_CANDIDATES/);
});

void test('SEARCH_MIN_COSINE: off by default, "off" allowed, range -1..1', () => {
  assert.equal(searchSettings({}).minCosine, null);
  assert.equal(searchSettings({ SEARCH_MIN_COSINE: 'off' }).minCosine, null);
  assert.equal(searchSettings({ SEARCH_MIN_COSINE: '0' }).minCosine, 0);
  assert.equal(searchSettings({ SEARCH_MIN_COSINE: '-0.5' }).minCosine, -0.5);
  bad({ SEARCH_MIN_COSINE: '1.2' }, /SEARCH_MIN_COSINE/);
  bad({ SEARCH_MIN_COSINE: 'high' }, /SEARCH_MIN_COSINE/);
});

void test('CLI flags override env, and errors name the flag', () => {
  const env = { SEARCH_K: '10', SEARCH_HAMMING_MAX: '150' };
  const s = searchSettings(env, { k: '5', minCosine: '0.4' });
  assert.equal(s.k, 5);
  assert.equal(s.hammingMax, 150);
  assert.equal(s.minCosine, 0.4);
  assert.throws(() => searchSettings(env, { hamming: '999' }), /--hamming/);
  assert.deepEqual(searchSettings({}), SEARCH_DEFAULTS);
});

void test('memory settings', () => {
  const m = loadConfig({
    CORPUS_MEMORY: 'LOW',
    CORPUS_MAX_RSS_MB: '300',
    CORPUS_INGEST_BATCH: '100',
    CORPUS_EXPIRE_BATCH: '500',
    CORPUS_EMBED_BATCH: '64',
    CORPUS_EMBED_IN_FLIGHT: '1',
    CORPUS_MEMORY_PAUSE_MS: '0',
  }).memory;
  assert.deepEqual(m, {
    mode: 'low',
    maxRssMb: 300,
    ingestBatch: 100,
    expireBatch: 500,
    embedBatch: 64,
    embedInFlight: 1,
    pauseMs: 0,
  });
  bad({ CORPUS_MEMORY: 'tiny' }, /CORPUS_MEMORY must be auto, low or normal/);
  bad({ CORPUS_MAX_RSS_MB: '10' }, /CORPUS_MAX_RSS_MB/);
  bad({ CORPUS_EMBED_BATCH: '5000' }, /CORPUS_EMBED_BATCH/);
  bad({ CORPUS_INGEST_BATCH: '0' }, /CORPUS_INGEST_BATCH/);
  bad({ CORPUS_EMBED_IN_FLIGHT: '20' }, /CORPUS_EMBED_IN_FLIGHT/);
  bad({ CORPUS_INTERVAL_MINUTES: '0' }, /CORPUS_INTERVAL_MINUTES/);
});

void test('intSetting returns the default when unset', () => {
  assert.equal(intSetting(undefined, 'X', 7, 1, 10), 7);
  assert.equal(intSetting(undefined, 'X', undefined, 1, 10), undefined);
});
