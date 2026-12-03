import type { Pool } from 'pg';

type Q = Pick<Pool, 'query'>;

interface Entry {
  fp: string;
  at: number;
  value: unknown;
}

const store = new Map<string, Entry>();
const inflight = new Map<string, Promise<unknown>>();
const MAX_ENTRIES = 400;
/** Labels and stories arrive asynchronously (they do not change the article fingerprint). */
export const TTL_MS = 60_000;

/** Changes whenever a headline is added or removed: cheap (one index range scan). */
export async function fingerprint(pool: Q, projectId: string): Promise<string> {
  const { rows } = await pool.query<{ n: string; t: Date | null }>(
    `SELECT count(*) AS n, max(created_at) AS t FROM article WHERE project_id = $1`,
    [projectId],
  );
  return `${rows[0].n}:${rows[0].t?.getTime() ?? 0}`;
}

/**
 * Memoises an analytics result per project, chart and parameters. An entry is reused while the
 * project's articles are unchanged and it is younger than TTL_MS; concurrent identical requests
 * share one computation.
 */
export async function cached<T>(
  pool: Q,
  projectId: string,
  key: string,
  compute: () => Promise<T>,
  now: () => number = Date.now,
): Promise<T> {
  const fp = await fingerprint(pool, projectId);
  const k = `${projectId}|${key}`;
  const hit = store.get(k);
  if (hit && hit.fp === fp && now() - hit.at < TTL_MS) return hit.value as T;
  const pending = inflight.get(`${k}|${fp}`);
  if (pending) return pending as Promise<T>;
  const p = compute()
    .then((value) => {
      if (store.size >= MAX_ENTRIES) store.delete(store.keys().next().value!);
      store.set(k, { fp, at: now(), value });
      return value;
    })
    .finally(() => inflight.delete(`${k}|${fp}`));
  inflight.set(`${k}|${fp}`, p);
  return p;
}
