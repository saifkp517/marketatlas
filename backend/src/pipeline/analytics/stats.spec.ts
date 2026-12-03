import { chi2Homogeneity, chi2Survival, jsd, madSigma, median, proportionZ, shares, tvd } from './stats';
import { buildWindow } from './window';

describe('stats', () => {
  it('median and MAD', () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 2, 3])).toBe(2.5);
    expect(median([])).toBeNull();
    expect(madSigma([1, 2, 3, 4, 100])).toBeCloseTo(1.4826, 3);
  });
  it('distribution distances', () => {
    expect(tvd([0.5, 0.5], [0.5, 0.5])).toBe(0);
    expect(tvd([1, 0], [0, 1])).toBe(1);
    expect(jsd([1, 0], [0, 1])).toBeCloseTo(1, 9);
    expect(jsd([0.3, 0.7], [0.3, 0.7])).toBeCloseTo(0, 12);
    expect(shares([1, 3])).toEqual([0.25, 0.75]);
    expect(shares([0, 0])).toEqual([0, 0]);
  });
  it('chi-square survival matches known values', () => {
    expect(chi2Survival(3.841, 1)).toBeCloseTo(0.05, 3);
    expect(chi2Survival(9.488, 4)).toBeCloseTo(0.05, 3);
    expect(chi2Survival(0, 3)).toBe(1);
  });
  it('homogeneity test: same mix is not significant, a different mix is', () => {
    expect(chi2Homogeneity([50, 50], [50, 50])!.p).toBeGreaterThan(0.99);
    expect(chi2Homogeneity([90, 10], [10, 90])!.p).toBeLessThan(1e-10);
    expect(chi2Homogeneity([0, 0], [1, 2])).toBeNull();
  });
  it('proportion z is signed', () => {
    expect(proportionZ(60, 100, 30, 100)).toBeGreaterThan(3);
    expect(proportionZ(30, 100, 60, 100)).toBeLessThan(-3);
  });
});

describe('buildWindow', () => {
  const first = new Date('2026-11-13T19:00:00Z');
  const asOf = new Date('2026-12-03T09:45:00Z');
  it('aligns buckets to the epoch and keeps 30 or fewer', () => {
    for (const r of ['24h', '3d', '7d', '14d', '30d', 'all'] as const) {
      const w = buildWindow(r, first, asOf);
      expect(w.buckets).toBeLessThanOrEqual(31);
      expect(w.from.getTime() % w.bucketMs).toBe(0);
      expect(w.from.getTime() + w.buckets * w.bucketMs).toBeGreaterThanOrEqual(asOf.getTime());
    }
  });
  it('previous window has the same elapsed time and says how much of it has data', () => {
    const w = buildWindow('7d', first, asOf);
    expect(w.prev!.to.getTime()).toBe(w.from.getTime());
    expect(w.prev!.to.getTime() - w.prev!.from.getTime()).toBe(asOf.getTime() - w.from.getTime());
    expect(w.prev!.covered).toBe(1);
    const w30 = buildWindow('30d', first, asOf);
    expect(w30.prev!.covered).toBeLessThan(0.5);
    expect(buildWindow('all', first, asOf).prev).toBeNull();
  });
});
