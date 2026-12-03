import { ANOMALY, episodes, scoreSeries, seasonalFactors, type HourlyPoint } from './anomaly';

const HOUR = 3_600_000;
const START = Date.UTC(2026, 10, 2); // a Monday

/** A deterministic pseudo-random generator so the test never flakes. */
function rng(seed: number) {
  let s = seed;
  return () => ((s = (s * 1664525 + 1013904223) % 4294967296) / 4294967296);
}
function poisson(lambda: number, r: () => number) {
  const L = Math.exp(-lambda);
  let k = 0;
  let p = 1;
  do {
    k++;
    p *= r();
  } while (p > L);
  return k - 1;
}

function daily(days: number, seed = 1, spikeAt?: number, spikeAdd = 0): HourlyPoint[] {
  const r = rng(seed);
  const out: HourlyPoint[] = [];
  for (let i = 0; i < days * 24; i++) {
    const hod = i % 24;
    const lambda = 10 * (1 + 0.8 * Math.sin(((hod - 6) / 24) * 2 * Math.PI));
    out.push({
      t: START + i * HOUR,
      observed: poisson(lambda, r) + (spikeAt !== undefined && i >= spikeAt && i < spikeAt + 3 ? spikeAdd : 0),
    });
  }
  return out;
}

describe('seasonalFactors', () => {
  it('learns the hour-of-day shape and averages to 1', () => {
    const f = seasonalFactors(daily(10));
    expect(f.mode).toBe('hour');
    expect(f.hour.reduce((a, b) => a + b, 0) / 24).toBeCloseTo(1, 6);
    expect(f.hour[12]).toBeGreaterThan(1.3); // sin peak near hour 12
    expect(f.hour[0]).toBeLessThan(0.8);
  });
  it('is flat with under two complete days', () => {
    expect(seasonalFactors(daily(1)).mode).toBe('flat');
  });
  it('only uses weekday factors with 14+ complete days', () => {
    expect(seasonalFactors(daily(13)).weekday).toBeNull();
    expect(seasonalFactors(daily(15)).mode).toBe('hour_weekday');
  });
});

describe('scoreSeries', () => {
  it('flags an injected spike and calls the quiet days normal', () => {
    const spikeAt = 8 * 24 + 12;
    const scored = scoreSeries(daily(12, 7, spikeAt, 45));
    const hits = scored.filter((p) => p.flag === 'spike').map((p) => (p.t - START) / HOUR);
    expect(hits).toEqual(expect.arrayContaining([spikeAt, spikeAt + 1, spikeAt + 2]));
    // few false alarms on pure noise (3 sigma, ~290 hours scored)
    expect(hits.filter((h) => h < spikeAt - 2 || h > spikeAt + 5).length).toBeLessThanOrEqual(3);
    const eps = episodes(scored);
    const big = eps.sort((a, b) => b.peakZ - a.peakZ)[0];
    expect(big.start).toBe(START + spikeAt * HOUR);
    expect(big.strength).not.toBe('moderate');
  });
  it('has no expectation during the warm-up', () => {
    const scored = scoreSeries(daily(4));
    expect(scored[0].expected).toBeNull();
    expect(scored[ANOMALY.minLevelHours + 1].expected).not.toBeNull();
  });
  it('adapts to a sustained new level (a median, not a mean)', () => {
    const pts = daily(10, 3).map((p, i) => ({ ...p, observed: i >= 5 * 24 ? p.observed * 3 : p.observed }));
    const scored = scoreSeries(pts);
    // after 72h of the new level, nothing in the last day is flagged
    expect(scored.slice(-24).filter((p) => p.flag === 'spike').length).toBeLessThanOrEqual(2);
  });
});
