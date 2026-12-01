import {
  SAMPLER_CONFIG,
  clipNormalize,
  coherence,
  coverageLabel,
  focusLabel,
  freshnessLabel,
  momentumLabel,
  outletKey,
  percentile,
  scoreStories,
  velocity,
  type StoryMetrics,
} from './sampler';

describe('outletKey', () => {
  it('treats domains, www and plain names as one outlet', () => {
    const keys = [
      'reuters.com',
      'www.Reuters.com',
      'Reuters',
      'https://reuters.com/x',
    ];
    expect(new Set(keys.map(outletKey))).toEqual(new Set(['reuters']));
  });
  it('drops country-code suffixes', () => {
    expect(outletKey('presstv.co.uk')).toBe('presstv');
    expect(outletKey('aa.com.tr')).toBe('aa');
    expect(outletKey('en.apa.az')).toBe('apa');
    expect(outletKey('english.news.cn')).toBe('news');
  });
});

describe('percentile and clipNormalize', () => {
  it('interpolates between neighbours', () => {
    expect(percentile([0, 10], 50)).toBe(5);
    expect(percentile([1, 2, 3, 4, 5], 0)).toBe(1);
    expect(percentile([1, 2, 3, 4, 5], 100)).toBe(5);
  });
  it('clips outliers to the 5th-95th percentile, then scales to 0..1', () => {
    const v = Array.from({ length: 21 }, (_, i) => i); // 0..20
    v[20] = 1000;
    const n = clipNormalize(v, 5);
    expect(Math.min(...n)).toBe(0);
    expect(Math.max(...n)).toBe(1);
    expect(n[19]).toBe(1); // clipped to the cap with the outlier
    expect(n[10]).toBeCloseTo((10 - 1) / (19 - 1), 6);
  });
  it('uses 0.5 when every value is the same', () => {
    expect(clipNormalize([3, 3, 3], 5)).toEqual([0.5, 0.5, 0.5]);
  });
});

describe('velocity', () => {
  it('compares smoothed shares of each half', () => {
    // (9+1)/(100+5) over (1+1)/(100+5) = 5
    expect(velocity(9, 1, 100, 100, 5)).toBeCloseTo(Math.log(5), 9);
    expect(velocity(1, 9, 100, 100, 5)).toBeCloseTo(-Math.log(5), 9);
  });
  it('is 0 inside the dead zone', () => {
    expect(velocity(10, 9, 100, 100, 5)).toBe(0);
  });
  it('is a share, so a busier half alone does not make a story surge', () => {
    expect(velocity(20, 10, 200, 100, 5)).toBe(0);
  });
});

describe('coherence', () => {
  it('is 1 for one vector and for identical ones', () => {
    expect(coherence([[1, 0]], [1])).toBe(1);
    expect(
      coherence(
        [
          [1, 0],
          [2, 0],
        ],
        [1, 1],
      ),
    ).toBeCloseTo(1, 9);
  });
  it('is the weighted mean cosine to the weighted centroid', () => {
    // orthogonal unit vectors, weights 1 and 3: centroid (1,3)/sqrt(10)
    const c = coherence(
      [
        [1, 0],
        [0, 1],
      ],
      [1, 3],
    );
    const expected = (1 * (1 / Math.sqrt(10)) + 3 * (3 / Math.sqrt(10))) / 4;
    expect(c).toBeCloseTo(expected, 9);
  });
});

describe('labels', () => {
  it('coverage: wide needs the ratio and 3 outlets', () => {
    expect(coverageLabel(6, 10)).toBe('WIDE');
    expect(coverageLabel(6, 11)).toBe('CONCENTRATED');
    expect(coverageLabel(2, 2)).toBe('CONCENTRATED');
  });
  it('momentum cutoffs', () => {
    expect(momentumLabel(1.1)).toBe('SURGING');
    expect(momentumLabel(0.5)).toBe('RISING');
    expect(momentumLabel(0)).toBe('STEADY');
    expect(momentumLabel(-0.5)).toBe('FADING');
    expect(momentumLabel(-1.1)).toBe('FADING FAST');
  });
  it('focus and freshness cutoffs', () => {
    expect(focusLabel(0.85)).toBe('TIGHT');
    expect(focusLabel(0.7)).toBe('FOCUSED');
    expect(focusLabel(0.69)).toBe('BROAD');
    expect(freshnessLabel(23.9)).toBe('FRESH');
    expect(freshnessLabel(24)).toBe('RECENT');
    expect(freshnessLabel(72)).toBe('OLD');
  });
});

describe('scoreStories', () => {
  const m = (id: string, o: Partial<StoryMetrics>): StoryMetrics => ({
    id,
    outlets: 1,
    headlines: 1,
    recent: 0,
    previous: 0,
    coherence: 1,
    medianAgeHours: 10,
    ...o,
  });
  const stories = [
    m('a', {
      outlets: 20,
      headlines: 30,
      recent: 25,
      previous: 1,
      coherence: 0.8,
    }),
    m('b', {
      outlets: 5,
      headlines: 40,
      recent: 20,
      previous: 20,
      coherence: 0.9,
    }),
    m('c', {
      outlets: 2,
      headlines: 3,
      recent: 1,
      previous: 2,
      coherence: 0.6,
    }),
    m('d', {
      outlets: 8,
      headlines: 9,
      recent: 4,
      previous: 5,
      coherence: 0.75,
    }),
  ];

  it('ranks by the weighted sum of the normalized terms', () => {
    const out = scoreStories(stories);
    const w = SAMPLER_CONFIG.weights;
    for (const s of out) {
      const t = s.terms;
      expect(s.score).toBeCloseTo(
        w.sources * t.sources.norm +
          w.size * t.size.norm +
          w.velocity * t.velocity.norm +
          w.coherence * t.coherence.norm,
        9,
      );
    }
    expect(out.map((s) => s.rank)).toEqual([1, 2, 3, 4]);
    expect(out[0].id).toBe('a');
    expect(out[3].id).toBe('c');
  });
  it('shows raw and normalized values, and the label of each', () => {
    const a = scoreStories(stories).find((s) => s.id === 'a')!;
    expect(a.terms.sources.raw).toBe(20);
    expect(a.terms.sources.scaled).toBeCloseTo(Math.log(20), 9);
    expect(a.terms.sources.norm).toBeLessThanOrEqual(1);
    expect(a.labels.momentum).toBe('SURGING');
    expect(a.labels.momentumMultiple).toBeCloseTo(Math.exp(a.velocity), 9);
  });
  it('gives a single story 0.5 on every term', () => {
    const [only] = scoreStories([stories[0]]);
    expect(only.terms.size.norm).toBe(0.5);
    expect(only.score).toBeCloseTo(0.5, 9);
  });
  it('breaks ties by headlines, then id', () => {
    const out = scoreStories([m('y', {}), m('x', {})]);
    expect(out.map((s) => s.id)).toEqual(['x', 'y']);
  });
  it('is empty for no stories', () => {
    expect(scoreStories([])).toEqual([]);
  });
});
