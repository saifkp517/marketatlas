import {
  AlertFacts,
  alertText,
  discordMessage,
  mergeDetections,
  selectAlertable,
} from './alerts';
import type { Detection } from './detect';

const T = new Date('2026-11-20T12:00:00Z');
const det = (o: Partial<Detection>): Detection => ({
  id: Math.random().toString(),
  projectId: 'p',
  storyId: null,
  kind: 'spike',
  sliceTs: T,
  observed: 25,
  expected: 12,
  luckChance: 0.0007,
  cusumScore: null,
  ...o,
});

describe('mergeDetections', () => {
  it('spike + building, same scope and cycle, are one alert', () => {
    const g = mergeDetections([
      det({ kind: 'spike' }),
      det({ kind: 'building', luckChance: null, cusumScore: 15 }),
    ]);
    expect(g).toHaveLength(1);
    expect(g[0].spike).toBeDefined();
    expect(g[0].building).toBeDefined();
  });
  it('different story or different slice stay apart', () => {
    const later = new Date(T.getTime() + 900_000);
    const g = mergeDetections([
      det({}),
      det({ storyId: 's1' }),
      det({ storyId: 's1', sliceTs: later }),
      det({ storyId: 's2', kind: 'building' }),
    ]);
    expect(g).toHaveLength(4);
  });
});

describe('selectAlertable', () => {
  it('project always, stories only when in the top set', () => {
    const groups = mergeDetections([
      det({}),
      det({ storyId: 'a' }),
      det({ storyId: 'b' }),
      det({ storyId: 'c' }),
    ]);
    const kept = selectAlertable(groups, new Set(['a', 'b']));
    expect(kept.map((g) => g.storyId)).toEqual([null, 'a', 'b']);
  });
});

describe('payload', () => {
  const facts: AlertFacts = {
    scope: 'story',
    projectId: 'p',
    projectName: 'Strait of Hormuz',
    storyId: 's',
    title: 'Tanker seized near Fujairah',
    articleCount: 14,
    outletCount: 6,
    outlets: ['a.com', 'b.com', 'c.com'],
    firstSeen: '2026-11-20T10:15:00.000Z',
    sliceTs: T.toISOString(),
    spike: { observed: 25, expected: 12, luckChance: 0.000686 },
    building: { observed: 17, expected: 12, cusumScore: 16.1 },
    link: 'http://localhost:3000/projects/p',
  };
  it('carries only facts: title, counts, outlets, observed vs expected, luck, cusum, first seen, link', () => {
    const m = discordMessage(facts);
    const e = m.embeds![0];
    expect(e.title).toContain('Tanker seized near Fujairah');
    expect(e.url).toBe(facts.link);
    const all = JSON.stringify(e);
    for (const s of [
      '14',
      '6 (a.com, b.com, c.com)',
      'observed 25',
      'expected 12',
      'chance by luck 0.00069',
      'score 16',
      '2026-11-20T10:15',
    ])
      expect(all).toContain(s);
    const text = alertText(facts);
    expect(text).toContain(facts.link);
    expect(text.toLowerCase()).not.toMatch(
      /predict|forecast|likely|will |expect(ed)? to (rise|grow)|escalat/,
    );
  });
});
