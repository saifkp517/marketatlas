/**
 * The headlines behind a point of an Observatory chart: a story (as it stood at `to`, merges
 * followed only up to then), a time span, optionally one publisher. Bounded list + true total.
 */
import type { Pool } from 'pg';
import { corpusOf, type Corpus } from './corpus';
import { storyAt } from './identity';

type Q = Pick<Pool, 'query'>;

export const MAX_EVIDENCE = 40;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface EvidenceFilter {
  story?: string;
  from: number;
  to: number;
  source?: string;
  limit: number;
}

export interface Evidence {
  total: number;
  shown: number;
  rows: {
    title: string;
    url: string;
    source: string;
    ts: string;
    copy: boolean;
  }[];
}

export function parseEvidence(
  q: Record<string, string | undefined>,
): EvidenceFilter | null {
  const from = Date.parse(q.from ?? '');
  const to = Date.parse(q.to ?? '');
  if (isNaN(from) || isNaN(to) || from >= to) return null;
  if (q.story && !UUID.test(q.story)) return null;
  const n = Number(q.limit);
  return {
    story: q.story || undefined,
    from,
    to,
    source: q.source ? q.source.slice(0, 200) : undefined,
    limit: Number.isInteger(n) && n > 0 ? Math.min(n, MAX_EVIDENCE) : 15,
  };
}

/** Pure: newest first. */
export function evidenceOf(c: Corpus, f: EvidenceFilter): Evidence {
  const hits = c.headlines.filter(
    (h) =>
      h.ts >= f.from &&
      h.ts < f.to &&
      (!f.source || h.source === f.source) &&
      (!f.story || storyAt(c.merges, h.story, f.to) === f.story),
  );
  const rows = hits
    .slice()
    .reverse()
    .slice(0, f.limit)
    .map((h) => ({
      title: h.title,
      url: h.url,
      source: h.source,
      ts: new Date(h.ts).toISOString(),
      copy: h.copyOf !== null,
    }));
  return { total: hits.length, shown: rows.length, rows };
}

export async function evidence(
  pool: Q,
  projectId: string,
  f: EvidenceFilter,
): Promise<Evidence> {
  return evidenceOf(await corpusOf(pool, projectId), f);
}
