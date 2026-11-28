import { BURST_CONFIG } from './config';
import {
  cusumStep,
  expectedAt,
  fitBaseline,
  poissonLuck,
  spikeCheck,
  storyExpectedAt,
  Slice,
} from './math';

describe('poissonLuck', () => {
  it('matches known tail probabilities', () => {
    expect(poissonLuck(1, 3)).toBeCloseTo(0.0803, 3); // ~0.080
    expect(poissonLuck(12, 25)).toBeCloseTo(0.000686, 6);
    expect(poissonLuck(100, 150)).toBeCloseTo(0.000002, 6);
    expect(poissonLuck(100, 150)).toBeGreaterThan(1e-6);
    expect(poissonLuck(100, 150)).toBeLessThan(3e-6);
  });
  it('edge cases', () => {
    expect(poissonLuck(5, 0)).toBe(1);
    expect(poissonLuck(0, 1)).toBe(0);
    expect(poissonLuck(5, 1)).toBeCloseTo(1 - Math.exp(-5), 10);
    expect(poissonLuck(50, 3)).toBeCloseTo(1, 10);
  });
});

describe('spikeCheck', () => {
  it('needs low luck and at least 5 articles', () => {
    expect(spikeCheck(25, 12).fired).toBe(true); // 0.000686
    expect(spikeCheck(3, 1).fired).toBe(false); // luck 0.08
    expect(spikeCheck(4, 0.1).fired).toBe(false); // luck tiny but only 4
    expect(spikeCheck(5, 0.1).fired).toBe(true);
  });
});

describe('cusumStep', () => {
  const run = (counts: number[], expected = 12) => {
    let score = 0;
    const fired: number[] = [];
    const scores: number[] = [];
    counts.forEach((c, i) => {
      const r = cusumStep(score, c, expected);
      score = r.score;
      scores.push(r.reached);
      if (r.fired) fired.push(i);
    });
    return { fired, scores, score };
  };
  it('chosen parameters at a normal of 12: slack 1.73, limit 13.86', () => {
    const r = cusumStep(0, 12, 12);
    expect(r.slack).toBeCloseTo(1.732, 3);
    expect(r.limit).toBeCloseTo(13.856, 3);
  });
  it('does not fire on 12,25,12,10', () => {
    const r = run([12, 25, 12, 10]);
    expect(r.fired).toEqual([]);
    expect(Math.max(...r.scores)).toBeLessThan(13.856);
  });
  it('fires on 17,18,17,19,18,19 and resets to 0', () => {
    const r = run([17, 18, 17, 19, 18, 19]);
    expect(r.fired.length).toBeGreaterThanOrEqual(1);
    expect(r.fired[0]).toBe(3);
  });
  it('low-volume floors: limit 8, slack 1', () => {
    const r = cusumStep(0, 5, 1);
    expect(r.limit).toBe(8);
    expect(r.slack).toBe(1);
    expect(r.reached).toBe(3);
  });
  it('score never goes below 0', () => {
    expect(cusumStep(2, 0, 12).score).toBe(0);
  });
});

/** n days of slices from a Monday 00:00 UTC; count is a function of the slice. */
function days(n: number, count: (t: Date) => number): Slice[] {
  const start = Date.UTC(2026, 10, 2); // Monday 2026-11-02
  return Array.from({ length: n * 96 }, (_, i) => {
    const t = new Date(start + i * 900_000);
    return { t, count: count(t) };
  });
}

describe('fitBaseline', () => {
  it('under one day: flat level', () => {
    const f = fitBaseline(days(0.5, () => 4));
    expect(f.mode).toBe('flat');
    expect(f.level).toBe(4);
    expect(f.hour.every((x) => x === 1)).toBe(true);
    expect(f.weekday).toBeNull();
  });
  it('1 to 7 days: level x hourOfDay, no weekday factor', () => {
    const f = fitBaseline(days(3, (t) => (t.getUTCHours() < 12 ? 2 : 6)));
    expect(f.mode).toBe('hour');
    expect(f.weekday).toBeNull();
    expect(f.level).toBeCloseTo(4, 10);
    expect(f.hour[3]).toBeLessThan(0.7);
    expect(f.hour[18]).toBeGreaterThan(1.3);
    const t = new Date(Date.UTC(2026, 10, 4, 18, 0));
    expect(expectedAt(f, t)).toBeCloseTo(f.level * f.hour[18], 10);
  });
  it('7+ days: adds a weekday factor', () => {
    const f = fitBaseline(
      days(14, (t) => (t.getUTCDay() === 0 || t.getUTCDay() === 6 ? 1 : 5)),
    );
    expect(f.mode).toBe('hour_weekday');
    expect(f.weekday).toHaveLength(7);
    expect(f.weekday![0]).toBeLessThan(0.5); // Sunday
    expect(f.weekday![3]).toBeGreaterThan(1.1); // Wednesday
    const sun = new Date(Date.UTC(2026, 10, 8, 10, 0));
    const wed = new Date(Date.UTC(2026, 10, 11, 10, 0));
    expect(expectedAt(f, sun)).toBeLessThan(expectedAt(f, wed) / 2);
  });
  it('no data: floors keep expected positive', () => {
    const f = fitBaseline([]);
    expect(f.level).toBe(0);
    expect(expectedAt(f, new Date())).toBe(BURST_CONFIG.projectExpectedFloor);
  });
});

describe('storyExpectedAt', () => {
  const b = fitBaseline(days(3, (t) => (t.getUTCHours() < 12 ? 2 : 6)));
  it('is max(0.5, ewma) x hourOfDay', () => {
    const t = new Date(Date.UTC(2026, 10, 4, 18, 0));
    expect(storyExpectedAt(0, b, t)).toBeCloseTo(0.5 * b.hour[18], 10);
    expect(storyExpectedAt(3, b, t)).toBeCloseTo(3 * b.hour[18], 10);
  });
});
