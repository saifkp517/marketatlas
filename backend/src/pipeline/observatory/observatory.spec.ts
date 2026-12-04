import type { Window } from '../analytics/window';
import { HOUR_MS } from './config';
import type { Corpus, Headline } from './corpus';
import { evidenceOf, parseEvidence } from './evidence';
import {
  assignByDeltas,
  reconstructArrival,
  storyAt,
  type Merge,
} from './identity';
import {
  assignColors,
  buildObservatory,
  leadLagChecks,
  networkAt,
} from './landing';
import { buildProfile, noveltyOf } from './story';

const H = HOUR_MS;
const T0 = Date.UTC(2026, 10, 1);
const DIM = 8;

/** Deterministic pseudo-random numbers. */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

function unit(v: number[]): Float32Array {
  const n = Math.sqrt(v.reduce((a, x) => a + x * x, 0)) || 1;
  return Float32Array.from(v.map((x) => x / n));
}

const uuid = (i: number) =>
  `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;

/**
 * Eight stories over ten days, each a tight cloud around its own direction (two of them close to
 * each other), some near copies, one merge of story 1 into story 0, and an ingest gap on day 6.
 */
function corpus(): Corpus {
  const r = rng(7);
  const axes = Array.from({ length: 8 }, (_, k) => {
    const v = Array<number>(DIM).fill(0);
    v[k % DIM] = 1;
    if (k === 1) v[0] = 0.9; // story 1 is worded close to story 0
    return v;
  });
  const headlines: Headline[] = [];
  let n = 0;
  for (let s = 0; s < 8; s++) {
    const start = T0 + s * 26 * H;
    const count = 4 + ((s * 5) % 11);
    for (let i = 0; i < count; i++) {
      const ts = start + Math.floor(r() * 60) * 15 * 60_000;
      const emb = unit(axes[s].map((x) => x + (r() - 0.5) * 0.35));
      const id = `a${n++}`;
      headlines.push({
        id,
        ts,
        source: `pub${Math.floor(r() * 5)}.com`,
        title: `story ${s} headline ${i}`,
        url: `https://x/${id}`,
        copyOf: null,
        story: uuid(s),
        emb,
      });
    }
  }
  headlines.sort((a, b) => a.ts - b.ts || a.id.localeCompare(b.id));
  // a near copy of the first headline of each story
  for (let s = 0; s < 8; s++) {
    const orig = headlines.find((h) => h.story === uuid(s))!;
    headlines.push({
      ...orig,
      id: `${orig.id}c`,
      ts: orig.ts + 15 * 60_000,
      source: 'syndicator.com',
      copyOf: orig.id,
      emb: null,
    });
  }
  headlines.sort((a, b) => a.ts - b.ts || a.id.localeCompare(b.id));
  const merges = new Map<string, Merge>([
    [uuid(1), { into: uuid(0), at: T0 + 60 * H }],
  ]);
  const filesOk: number[] = [];
  const filesMissing: number[] = [];
  for (let t = T0; t < T0 + 10 * 24 * H; t += 15 * 60_000) {
    if (t >= T0 + 6 * 24 * H && t < T0 + 6 * 24 * H + 8 * H)
      filesMissing.push(t);
    else filesOk.push(t);
  }
  return {
    headlines,
    merges,
    reconstruction: [],
    filesOk,
    filesMissing,
    dim: DIM,
  };
}

/** Everything a viewer at time t could have known. */
function truncated(c: Corpus, t: number): Corpus {
  return {
    ...c,
    headlines: c.headlines.filter((h) => h.ts < t),
    merges: new Map([...c.merges].filter(([, m]) => m.at < t)),
    filesOk: c.filesOk.filter((x) => x < t),
    filesMissing: c.filesMissing.filter((x) => x < t),
  };
}

function windowTo(c: Corpus, to: number, from = c.headlines[0].ts): Window {
  return {
    range: 'all',
    asOf: new Date(to),
    first: new Date(c.headlines[0].ts),
    from: new Date(from),
    to: new Date(to),
    bucketMs: 6 * H,
    buckets: Math.ceil((to - from) / (6 * H)),
    prev: null,
  };
}

describe('identity', () => {
  const merges = new Map<string, Merge>([
    ['b', { into: 'a', at: 100 }],
    ['c', { into: 'b', at: 50 }],
  ]);
  it('follows a merge only once it has happened', () => {
    expect(storyAt(merges, 'b', 99)).toBe('b');
    expect(storyAt(merges, 'b', 100)).toBe('a');
    expect(storyAt(merges, 'c', 60)).toBe('b');
    expect(storyAt(merges, 'c', 200)).toBe('a');
    expect(storyAt(merges, 'a', 200)).toBe('a');
  });
  it('assigns an hour by size delta only when the count is unambiguous', () => {
    const cands = [
      { id: 'x', ts: 10 },
      { id: 'y', ts: 15 },
      { id: 'z', ts: 25 },
      { id: 'w', ts: 26 },
    ];
    const snaps = [
      { at: 0, n: 0 },
      { at: 20, n: 2 }, // x, y: exactly two arrived -> both
      { at: 30, n: 3 }, // z, w arrived but it grew by one -> unresolved
    ];
    expect(assignByDeltas(cands, snaps)).toEqual({
      ids: ['x', 'y'],
      unresolved: 1,
    });
  });
  it('recovers arrival stories from saved membership, then snapshot deltas', () => {
    const merges2 = new Map<string, Merge>([
      ['old', { into: 'keep', at: 1000 }],
    ]);
    const current = new Map([
      ['h1', 'keep'],
      ['h2', 'keep'],
      ['h3', 'keep'],
      ['h4', 'keep'],
    ]);
    const times = new Map([
      ['h1', 100],
      ['h2', 200],
      ['h3', 600],
      ['h4', 650],
    ]);
    const r = reconstructArrival(
      [
        {
          id: 'old',
          mergedAt: 1000,
          saved: ['h1', 'h2'],
          savedAt: 500,
          snapshots: [{ at: 700, n: 3 }],
        },
      ],
      merges2,
      current,
      times,
    );
    // h1, h2 saved; one more arrived between 500 and 700 but two candidates (h3, h4) -> unresolved
    expect([...r.arrival.keys()].sort()).toEqual(['h1', 'h2']);
    expect(r.merges[0]).toMatchObject({
      recovered: 2,
      expected: 3,
      exact: false,
    });
  });
});

describe('colours', () => {
  it('never repaint a story when later headlines arrive', () => {
    const c = corpus();
    const full = assignColors(c.headlines);
    for (const cut of [T0 + 30 * H, T0 + 90 * H, T0 + 170 * H]) {
      const part = assignColors(c.headlines.filter((h) => h.ts < cut));
      for (const [s, slot] of part) expect(full.get(s)).toBe(slot);
    }
  });
  it('give stories alive at the same time different slots while slots last', () => {
    const hs = ['a', 'b', 'c'].map((story, i) => ({ story, ts: i }));
    expect(new Set(assignColors(hs, 8).values()).size).toBe(3);
  });
});

describe('no future leakage', () => {
  const c = corpus();
  it('the landing at t is the same whether or not later data exists', () => {
    for (const t of [T0 + 50 * H, T0 + 61 * H, T0 + 150 * H, T0 + 9 * 24 * H]) {
      const w = windowTo(c, t);
      expect(buildObservatory(c, w)).toEqual(
        buildObservatory(truncated(c, t), w),
      );
    }
  });
  it('a network frame uses only headlines before its moment', () => {
    const byStory = (cc: Corpus) => {
      const m = new Map<string, { id: string; items: Headline[] }>();
      for (const h of cc.headlines) {
        const a = m.get(h.story);
        if (a) a.items.push(h);
        else m.set(h.story, { id: h.story, items: [h] });
      }
      return m;
    };
    const indexOf = new Map(Array.from({ length: 8 }, (_, i) => [uuid(i), i]));
    for (const t of [T0 + 30 * H, T0 + 61 * H, T0 + 120 * H]) {
      const a = networkAt(c, byStory(c), t, indexOf, DIM);
      const b = networkAt(
        truncated(c, t),
        byStory(truncated(c, t)),
        t,
        indexOf,
        DIM,
      );
      expect(a).toEqual(b);
    }
  });
  it('a story profile as of t ignores later headlines and later merges', () => {
    const t = T0 + 59 * H; // before story 1 merges into story 0
    const full = buildProfile(c, uuid(0), t, T0 + 10 * 24 * H);
    const part = buildProfile(truncated(c, t), uuid(0), t, t);
    expect(full).toEqual({
      ...(part as object),
      projectAsOf: (full as { projectAsOf: string }).projectAsOf,
    });
  });
});

describe('landing', () => {
  const c = corpus();
  const res = buildObservatory(c, windowTo(c, T0 + 10 * 24 * H));
  if (!('stories' in res)) throw new Error('expected a landing');
  it('counts every headline once per bucket', () => {
    expect(res.totals.reduce((a, b) => a + b, 0)).toBe(c.headlines.length);
  });
  it('marks the ingest gap as missing files, not silence', () => {
    const missing = res.coverage.missing.reduce((a, b) => a + b, 0);
    expect(missing).toBe(32);
  });
  it('records the merge at its own time', () => {
    const merged = res.stories.find((s) => s.id === uuid(1))!;
    expect(merged.mergedInto).toBe(
      res.stories.findIndex((s) => s.id === uuid(0)),
    );
  });
  it('withholds lead-lag with the reasons measured', () => {
    const ll = leadLagChecks(c, T0 + 10 * 24 * H);
    expect(ll.status).toBe('insufficient');
    expect(ll.checks.find((x) => x.label.startsWith('Groupings'))!.met).toBe(
      false,
    );
  });
});

describe('story profile', () => {
  const c = corpus();
  it('classifies novelty against earlier headlines only', () => {
    const e = (v: number[]) => unit(v);
    const hs = [
      { emb: e([1, 0]), copyOf: null },
      { emb: e([1, 0.05]), copyOf: null }, // ~1.0: near-duplicate
      { emb: e([1, 0.6]), copyOf: null }, // ~0.86: related
      { emb: e([0, 1]), copyOf: null }, // ~0.51 max: new
      { emb: null, copyOf: 'h0' },
    ].map((x, i) => ({
      id: `h${i}`,
      ts: i,
      source: 's',
      title: '',
      url: '',
      story: 's',
      ...x,
    })) as Headline[];
    const r = noveltyOf(hs);
    expect(r.novelty).toEqual(['new', 'near', 'related', 'new', 'copy']);
    expect(r.devs).toEqual([0, 3]);
    expect(r.dev[4]).toBe(0); // a copy belongs to its original's development
  });
  it('drift and coherence match a direct computation over the originals so far', () => {
    const asOf = T0 + 10 * 24 * H;
    const p = buildProfile(c, uuid(4), asOf, asOf);
    if (!p || !('drift' in p)) throw new Error('expected a profile');
    const origs = c.headlines.filter((h) => h.story === uuid(4) && h.emb);
    for (const d of p.drift) {
      const upto = origs.filter((h) => h.ts < Date.parse(d.t));
      expect(upto.length).toBe(d.originals);
      const sum = Array<number>(DIM).fill(0);
      for (const h of upto) h.emb!.forEach((x, i) => (sum[i] += x));
      const len = Math.sqrt(sum.reduce((a, x) => a + x * x, 0));
      const cos = sum.reduce((a, x, i) => a + (x / len) * origs[0].emb![i], 0);
      expect(d.drift).toBeCloseTo(1 - cos, 5);
      expect(d.coherence).toBeCloseTo(len / upto.length, 5);
    }
  });
  it('says not-yet before a story existed', () => {
    expect(buildProfile(c, uuid(5), T0, T0 + 10 * 24 * H)).toMatchObject({
      status: 'not-yet',
    });
  });
});

describe('evidence', () => {
  const c = corpus();
  it('validates its query', () => {
    expect(parseEvidence({ from: 'x', to: 'y' })).toBeNull();
    expect(
      parseEvidence({
        from: '2026-11-02T00:00:00Z',
        to: '2026-11-01T00:00:00Z',
      }),
    ).toBeNull();
    expect(
      parseEvidence({
        from: '2026-11-01T00:00:00Z',
        to: '2026-11-02T00:00:00Z',
        story: 'nope',
      }),
    ).toBeNull();
    expect(
      parseEvidence({
        from: '2026-11-01T00:00:00Z',
        to: '2026-11-02T00:00:00Z',
        limit: '999',
      })!.limit,
    ).toBe(40);
  });
  it('resolves story identity at the end of the span', () => {
    const merged = c.headlines.filter((h) => h.story === uuid(1));
    const span = { from: merged[0].ts, limit: 40 };
    const before = evidenceOf(c, { ...span, to: T0 + 59 * H, story: uuid(0) });
    const after = evidenceOf(c, {
      ...span,
      to: T0 + 10 * 24 * H,
      story: uuid(0),
    });
    expect(after.total).toBeGreaterThan(before.total);
    expect(after.rows.map((r) => r.ts)).toEqual(
      [...after.rows.map((r) => r.ts)].sort().reverse(),
    );
  });
});
