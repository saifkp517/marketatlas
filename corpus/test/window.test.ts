// Port of backend/src/storage/window.spec.ts, plus the corpus-size (maxDays) cases.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseWindow } from '../src/window.ts';

// Thursday 2026-12-10, 15:00 UTC
const NOW = new Date(Date.UTC(2026, 11, 10, 15));

const CASES: [string, number, string][] = [
  // question, days, topic
  ['tanker attacks in the last 3 days', 3, 'tanker attacks'],
  ['Tanker attacks PAST 5 DAYS', 5, 'Tanker attacks'],
  ['port strikes over the past 1 day', 1, 'port strikes'],
  ['oil prices in the last 36 hours', 2, 'oil prices'],
  ['oil prices last 24 hours', 1, 'oil prices'],
  ['oil prices last 1 hour', 1, 'oil prices'],
  ['Houthi drones in the last 2 weeks', 14, 'Houthi drones'],
  ['what happened in Hormuz today', 1, 'what happened in Hormuz'],
  ['Red Sea shipping yesterday', 2, 'Red Sea shipping'],
  ['Suez transits this week', 4, 'Suez transits'], // Thursday -> Mon..Thu
  ['Suez transits last week', 7, 'Suez transits'],
  ['Suez transits over the past week', 7, 'Suez transits'],
  ['LNG cargoes since Monday', 4, 'LNG cargoes'],
  ['LNG cargoes since thursday', 1, 'LNG cargoes'],
  ['LNG cargoes since Friday', 7, 'LNG cargoes'],
  ['sanctions since Dec 5', 6, 'sanctions'],
  ['sanctions since 5th December', 6, 'sanctions'],
  ['sanctions since 2026-12-08', 3, 'sanctions'],
  // no phrase -> 15
  ['tanker attacks near Fujairah', 15, 'tanker attacks near Fujairah'],
  // over 15 -> capped
  ['tanker attacks in the last 40 days', 15, 'tanker attacks'],
  ['sanctions since 2026-10-01', 15, 'sanctions'],
  // zero -> floor 1
  ['tanker attacks in the last 0 days', 1, 'tanker attacks'],
];

for (const [q, days, topic] of CASES)
  void test(q, () => {
    assert.deepEqual(parseWindow(q, NOW, 15), { ok: true, days, topic });
  });

// the default corpus size is still 15
void test('default maxDays is 15', () => {
  assert.deepEqual(parseWindow('tanker attacks', NOW), {
    ok: true,
    days: 15,
    topic: 'tanker attacks',
  });
});

for (const q of ['in the last 3 days', 'today', '  yesterday?  ', ''])
  void test(`empty topic: "${q}"`, () => {
    const w = parseWindow(q, NOW, 15);
    assert.equal(w.ok, false);
  });

// CORPUS_DAYS changes every clamp and the no-phrase default
const SIZED: [string, number, number, string][] = [
  // question, maxDays, days, topic
  ['tanker attacks near Fujairah', 7, 7, 'tanker attacks near Fujairah'],
  ['tanker attacks in the last 10 days', 7, 7, 'tanker attacks'],
  ['tanker attacks in the last 5 days', 7, 5, 'tanker attacks'],
  ['tanker attacks in the last 30 days', 30, 30, 'tanker attacks'],
  ['tanker attacks in the last 3 weeks', 30, 21, 'tanker attacks'],
  ['tanker attacks in the last 3 weeks', 14, 14, 'tanker attacks'],
  ['sanctions since 2026-10-01', 90, 71, 'sanctions'],
  ['sanctions since 2026-10-01', 30, 30, 'sanctions'],
  ['Suez transits last week', 3, 3, 'Suez transits'],
  ['what happened today', 1, 1, 'what happened'],
  ['oil prices in the last 100 hours', 3, 3, 'oil prices'],
];
for (const [q, max, days, topic] of SIZED)
  void test(`maxDays ${max}: ${q}`, () => {
    assert.deepEqual(parseWindow(q, NOW, max), { ok: true, days, topic });
  });
