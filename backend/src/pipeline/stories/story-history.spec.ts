import type { Item } from './ranked';
import { buildDays, type DaySnapshot } from './story-history';

const D = (day: string, h = 12) =>
  Date.parse(`${day}T${String(h).padStart(2, '0')}:00:00Z`);
const item = (
  id: string,
  day: string,
  outlet: string,
  incident: boolean | null,
  copy = false,
): Item => ({
  id,
  originalId: id,
  copy,
  ts: D(day),
  outlet,
  source: `${outlet}.com`,
  title: `t-${id}`,
  url: `https://${outlet}.com/${id}`,
  incident,
  emb: null,
});
const term = { raw: 1, scaled: 1, norm: 0.5, weighted: 0.1 };
const snap = (day: string, rank: number): DaySnapshot => ({
  day,
  rank,
  ranked: 100,
  score: 1 - rank / 100,
  terms: { sources: term, size: term, velocity: term, coherence: term },
  labels: {
    coverage: 'WIDE',
    momentum: 'STEADY',
    momentumMultiple: null,
    focus: 'TIGHT',
    freshness: 'FRESH',
  },
  headlines: 4,
  outlets: 3,
});

describe('buildDays', () => {
  const items = [
    item('c', '2026-11-22', 'reuters', null),
    item('a', '2026-11-20', 'reuters', true),
    item('d', '2026-11-22', 'ap', true, true),
    item('b', '2026-11-20', 'bbc', false),
  ];
  const snaps = [
    snap('2026-11-20', 9),
    snap('2026-11-21', 7),
    snap('2026-11-22', 3),
  ];

  it('keeps each day snapshot as saved', () => {
    const days = buildDays(items, snaps);
    expect(days.map((d) => d.day)).toEqual([
      '2026-11-20',
      '2026-11-21',
      '2026-11-22',
    ]);
    expect(days.map((d) => d.rank)).toEqual([9, 7, 3]);
    expect(days[2].terms.sources).toEqual(term);
    expect(days[2].labels.focus).toBe('TIGHT');
  });
  it('lists the headlines that arrived each day, oldest first, empty days empty', () => {
    const days = buildDays(items, snaps);
    expect(days[0].newHeadlines.map((h) => h.title)).toEqual(['t-a', 't-b']);
    expect(days[1].newHeadlines).toEqual([]);
    expect(days[2].newHeadlines.map((h) => h.title)).toEqual(['t-c', 't-d']);
  });
  it('tags each headline incident, commentary or unlabeled, and marks copies', () => {
    const days = buildDays(items, snaps);
    expect(days[0].newHeadlines.map((h) => h.label)).toEqual([
      'incident',
      'commentary',
    ]);
    expect(days[2].newHeadlines.map((h) => [h.label, h.copy])).toEqual([
      [null, false],
      ['incident', true],
    ]);
  });
});
