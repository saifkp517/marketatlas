import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatTable } from '../src/format.ts';
import { SEARCH_DEFAULTS } from '../src/config.ts';
import type { SearchResult } from '../src/search.ts';

const result = (over: Partial<SearchResult> = {}): SearchResult => ({
  question: 'tanker attacks last 3 days',
  topic: 'tanker attacks',
  days: 3,
  from: '',
  to: '',
  settings: SEARCH_DEFAULTS,
  timings_ms: { parse: 0, embed: 0, candidates: 0, rerank: 0 },
  candidates: 2,
  results: [
    {
      n: 1,
      hash: '1',
      title: 'Tanker hit by drone near the Strait of Hormuz, crew safe',
      source: 'reuters.com',
      url: 'https://reuters.com/a',
      published_at: '2026-12-10T14:15:00.000Z',
      copies: 3,
      hamming: 142,
      cosine: 0.8123,
    },
  ],
  ...over,
});

void test('formatTable: header line, one row per hit, optional url line', () => {
  const t = formatTable(result(), false);
  assert.match(
    t,
    /window: 3 days {3}candidates: 2 {3}\(hamming <= 200, k 30, min cosine off\)/,
  );
  assert.match(
    t,
    /1 {3}0\.8123 142 {2}12-10 14:15 3 {3}reuters\.com {11}Tanker hit by drone/,
  );
  assert.ok(!t.includes('https://'));
  assert.match(formatTable(result(), true), /https:\/\/reuters\.com\/a/);
});

void test('formatTable truncates the title to the terminal width', () => {
  const long = result();
  long.results[0].title = 'x'.repeat(300);
  for (const line of formatTable(long, false, 100).split('\n').slice(4, 5))
    assert.ok(line.length <= 100, line);
});

void test('formatTable explains an empty result', () => {
  assert.match(
    formatTable(result({ results: [], candidates: 0 }), false),
    /raise --hamming/,
  );
  assert.match(
    formatTable(result({ results: [], candidates: 5 }), false),
    /lower --min-cosine/,
  );
});
