import {
  behaviourOf,
  churn,
  classifyShape,
  dailyCurve,
  lifecycle,
  median,
} from './shapes';

const DAY = 86_400_000;
const T0 = Date.parse('2026-11-13T10:00:00Z');
/** n headlines on day d (counted from T0's day). */
const on = (d: number, n: number) =>
  Array.from({ length: n }, (_, i) => T0 + d * DAY + i * 60_000);

describe('classifyShape', () => {
  it.each([
    [[9, 1], 'one-day spike'],
    [[1, 0, 0, 9], 'one-day spike'],
    [[2, 3, 6, 4], 'slow build'],
    [[1, 6, 1, 0, 0, 4], 'revival'],
    [[5, 4, 3, 2], 'spike then tail'],
    [[6, 5], 'short burst'],
    [[5, 5], 'short burst'],
  ])('%j is a %s', (counts, shape) => {
    expect(classifyShape(counts)).toBe(shape);
  });

  it('folds slow builds, revivals and tails into one long tail', () => {
    expect(
      ['slow build', 'revival', 'spike then tail'].map((s) =>
        behaviourOf(s as never),
      ),
    ).toEqual(['tail', 'tail', 'tail']);
    expect(behaviourOf('one-day spike')).toBe('spike');
    expect(behaviourOf('short burst')).toBe('burst');
  });
});

describe('dailyCurve', () => {
  it('counts headlines per UTC day since the first, zero-filled', () => {
    expect(dailyCurve([...on(0, 2), ...on(3, 1)])).toEqual([2, 0, 0, 1]);
  });
});

describe('lifecycle', () => {
  const stories = [
    [...on(0, 10), ...on(1, 1)], // spike
    [...on(0, 11)], // spike
    [...on(0, 6), ...on(1, 5)], // burst
    [...on(0, 4), ...on(1, 6), ...on(2, 3), ...on(3, 2)], // tail
    on(0, 9), // too small: no shape
  ];
  const r = lifecycle(stories);

  it('shapes only stories with 10+ headlines', () => {
    expect(r.shaped).toBe(4);
    expect(r.behaviours.map((b) => [b.id, b.stories])).toEqual([
      ['spike', 2],
      ['burst', 1],
      ['tail', 1],
    ]);
  });

  it('averages each day as a share of the story peak, days 0 to 5', () => {
    const spike = r.behaviours[0].curve;
    expect(spike).toHaveLength(6);
    expect(spike[0]).toBeCloseTo((10 / 10 + 1) / 2); // peak day is the first for both
    expect(spike[1]).toBeCloseTo((1 / 10 + 0) / 2);
    expect(r.behaviours[2].curve.map((v) => +v.toFixed(2))).toEqual([
      0.67, 1, 0.5, 0.33, 0, 0,
    ]);
  });

  it('gives a flat zero curve to a behaviour with no stories', () => {
    expect(lifecycle([on(0, 12)]).behaviours[2]).toMatchObject({
      stories: 0,
      curve: [0, 0, 0, 0, 0, 0],
    });
  });
});

describe('churn', () => {
  const s = (...ids: string[]) => new Set(ids);
  it('is the share of each day’s top list that was not in the day before', () => {
    expect(churn([s('a', 'b'), s('b', 'c'), s('b', 'c'), s('x', 'y')])).toEqual(
      [null, 0.5, 0, 1],
    );
  });
  it('is null for the first day and for days nothing was ranked', () => {
    expect(churn([null, s('a'), null, s('a')])).toEqual([
      null,
      null,
      null,
      null,
    ]);
  });
});

describe('median', () => {
  it('handles odd, even and empty lists', () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 2, 3])).toBe(2.5);
    expect(median([])).toBeNull();
  });
});
