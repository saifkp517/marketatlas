import { cached } from './cache';

const pool = (fp: { n: string; t: Date }) => ({ query: jest.fn().mockResolvedValue({ rows: [fp] }) });

describe('cached', () => {
  it('reuses a result while the fingerprint is unchanged and the entry is fresh', async () => {
    const q = pool({ n: '5', t: new Date(1) });
    const fn = jest.fn().mockResolvedValue('a');
    let now = 1000;
    expect(await cached(q as never, 'p1', 'k', fn, () => now)).toBe('a');
    now += 1000;
    expect(await cached(q as never, 'p1', 'k', fn, () => now)).toBe('a');
    expect(fn).toHaveBeenCalledTimes(1);
  });
  it('recomputes when headlines changed or the entry is stale', async () => {
    const fn = jest.fn().mockResolvedValueOnce('a').mockResolvedValueOnce('b').mockResolvedValueOnce('c');
    let now = 0;
    expect(await cached(pool({ n: '1', t: new Date(1) }) as never, 'p2', 'k', fn, () => now)).toBe('a');
    expect(await cached(pool({ n: '2', t: new Date(2) }) as never, 'p2', 'k', fn, () => now)).toBe('b');
    now += 61_000;
    expect(await cached(pool({ n: '2', t: new Date(2) }) as never, 'p2', 'k', fn, () => now)).toBe('c');
  });
  it('shares one computation between concurrent requests', async () => {
    const q = pool({ n: '1', t: new Date(1) });
    const fn = jest.fn(() => new Promise<string>((res) => setTimeout(() => res('x'), 10)));
    const [a, b] = await Promise.all([cached(q as never, 'p3', 'k', fn), cached(q as never, 'p3', 'k', fn)]);
    expect([a, b]).toEqual(['x', 'x']);
    expect(fn).toHaveBeenCalledTimes(1);
  });
});
