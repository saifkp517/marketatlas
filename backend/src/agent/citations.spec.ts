/**
 * The citation registry: what the model is shown of a tool result, and what it may cite.
 */
import { Registry } from './citations';

const S1 = '11111111-1111-4111-8111-111111111111';
const S2 = '22222222-2222-4222-8222-222222222222';

describe('Registry', () => {
  it('numbers headlines by URL, drops URLs and ids, names stories with letters', () => {
    const reg = new Registry();
    const out = reg.present([
      { url: 'https://a', title: 'Tanker seized', ts: '2026-11-24T08:15:00Z', story: S1, gkgRecordId: 'x' },
      { url: 'https://b', title: 'Mines reported', ts: '2026-11-16T12:00:00Z', story: S2 },
      { url: 'https://a', title: 'Tanker seized', ts: '2026-11-24T08:15:00Z', story: S1 },
    ]) as Record<string, unknown>[];
    expect(out.map((o) => o.n)).toEqual([1, 2, 1]);
    expect(out[0]).toEqual({ n: 1, title: 'Tanker seized', ts: '2026-11-24 08:15Z', story: 'story-A' });
    expect(out[1].story).toBe('story-B');
    expect(reg.sources).toHaveLength(2);
    expect(reg.sources[0]).toMatchObject({ n: 1, url: 'https://a', date: '2026-11-24', story: 'story-A', storyId: S1 });
    expect(reg.dates.has('2026-11-24')).toBe(true);
  });

  it('collects numbers the results state, and rounds decimals', () => {
    const reg = new Registry();
    reg.present({ count: 42, rate: 1.23456 });
    expect(reg.numbers.has('42')).toBe(true);
    expect(reg.numbers.has('1.23')).toBe(true);
  });

  it('names storylines line-A from id-like keys', () => {
    const reg = new Registry();
    expect(reg.present({ id: S1, storyline: S2 })).toEqual({ id: 'line-A', storyline: 'line-B' });
  });

  it('resolves names back to ids in tool arguments, and refuses unknown names', () => {
    const reg = new Registry();
    reg.present({ url: 'https://a', title: 't', story: S1 });
    expect(reg.resolveArgs({ id: 'story-A', nested: ['story-A'] })).toEqual({ id: S1, nested: [S1] });
    expect(() => reg.resolveArgs({ id: 'story-Z' })).toThrow(/unknown name story-Z/);
  });

  it('a headline timestamp beats the day its story began', () => {
    const reg = new Registry();
    reg.present({ url: 'https://a', title: 't', firstSeen: '2026-11-20T00:00:00Z' });
    reg.present({ url: 'https://a', title: 't', ts: '2026-11-21T09:00:00Z' });
    expect(reg.sources[0].date).toBe('2026-11-21');
  });

  it('marks only the headlines that appear in the text the model reads', () => {
    const reg = new Registry();
    reg.present([{ url: 'https://a', title: 'a' }, { url: 'https://b', title: 'b' }]);
    reg.markShown('[{"n":2,"title":"b"}]');
    expect([...reg.shown]).toEqual([2]);
  });
});

describe('Registry snapshot', () => {
  it('restores numbering, names and what was shown', () => {
    const reg = new Registry();
    reg.markShown(JSON.stringify(reg.present([
      { url: 'https://a', title: 'a', ts: '2026-11-24T08:15:00Z', story: S1, count: 7 },
      { url: 'https://b', title: 'b', storyline: S2 },
    ])));
    const back = Registry.restore(JSON.parse(JSON.stringify(reg.snapshot())));
    expect(back.sources).toEqual(reg.sources);
    expect([...back.shown]).toEqual([1, 2]);
    expect(back.numbers.has('7')).toBe(true);
    expect(back.resolveArgs('line-A')).toBe(S2);
    expect((back.present({ url: 'https://a', title: 'a' }) as any).n).toBe(1);
    expect((back.present({ url: 'https://c', title: 'c', story: S2 }) as any)).toMatchObject({ n: 3, story: 'story-B' });
    expect(Registry.restore(null).sources).toEqual([]);
  });
});
