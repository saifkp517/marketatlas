import type { Pool } from 'pg';
import type { RunCtx } from '../src/ctx.ts';
import { MemoryGuard, PROFILES, Sizing } from '../src/memory.ts';
import type { BatchSizes } from '../src/memory.ts';

export const MB = 1024 * 1024;

export interface Call {
  sql: string;
  params?: unknown[];
}

/** A pool that records queries; `handler` can answer or throw per query. */
export function fakePool(
  handler: (
    sql: string,
    params?: unknown[],
  ) => { rows?: unknown[]; rowCount?: number } | void = () => undefined,
) {
  const calls: Call[] = [];
  const query = async (sql: string, params?: unknown[]) => {
    calls.push({ sql, params });
    const r = handler(sql, params);
    return { rows: r?.rows ?? [], rowCount: r?.rowCount ?? 0 };
  };
  const pool = {
    query,
    connect: async () => ({ query, release: () => undefined }),
  } as unknown as Pool;
  return { pool, calls };
}

/** usage per memory check: the last entry repeats. */
export function ctxWith(
  usages: { rss: number; heapUsed: number }[] = [
    { rss: 100 * MB, heapUsed: 50 * MB },
  ],
  sizes: BatchSizes = PROFILES.normal,
  days = 15,
): RunCtx & { logs: string[]; sizing: Sizing } {
  let i = 0;
  const logs: string[] = [];
  return {
    days,
    sizing: new Sizing(sizes),
    guard: new MemoryGuard({
      maxRssBytes: 300 * MB,
      heapLimitBytes: 1000 * MB,
      pauseMs: 0,
      sample: () => usages[Math.min(i++, usages.length - 1)],
      gc: () => undefined,
    }),
    log: (m) => logs.push(m),
    logs,
  };
}

/** One GKG line with the columns the corpus reads. */
export function gkgLine(
  i: number,
  extra: { translated?: boolean; title?: string } = {},
) {
  const c = new Array<string>(27).fill('');
  c[0] = `2026121000000-${i}`;
  c[3] = 'example.com';
  c[4] = `https://example.com/story/${i}`;
  c[10] = '1#Iran#IR#IR#IR01#32#53#IR';
  c[25] = extra.translated ? 'srclc:fra' : '';
  c[26] = `<PAGE_TITLE>${extra.title ?? `Tanker attack number ${i} near the strait`}</PAGE_TITLE>`;
  return c.join('\t');
}

export async function* linesOf(xs: string[]) {
  for (const x of xs) yield x;
}
