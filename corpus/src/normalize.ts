/** Dedup keys for the corpus: normalized URL and title, hashed to a signed 64-bit integer. Pure. */
import { createHash } from 'node:crypto';

/** First 8 bytes of sha256 as a signed bigint, in decimal (what Postgres `bigint` takes). */
export function hash64(s: string): string {
  return createHash('sha256')
    .update(s, 'utf8')
    .digest()
    .readBigInt64BE(0)
    .toString();
}

/** Lowercase scheme and host, drop utm_* params, the #fragment and a trailing slash. */
export function normalizeUrl(raw: string): string {
  const s = raw.trim();
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    return s.replace(/#.*$/, '').replace(/\/+$/, '');
  }
  u.hash = ''; // URL already lowercases scheme and host
  for (const k of [...u.searchParams.keys()])
    if (k.toLowerCase().startsWith('utm_')) u.searchParams.delete(k);
  return u.toString().replace(/\/+$/, '');
}

const SUFFIX_RE = /\s+[-|]\s+[^-|]{1,80}$/u;

/** Lowercase, unify curly quotes and dashes, strip a trailing " - Publisher" / " | Publisher",
 *  collapse whitespace, trim. */
export function normalizeTitle(title: string): string {
  return title
    .toLowerCase()
    .replace(/[‘’‚‛′]/g, "'")
    .replace(/[“”„‟″]/g, '"')
    .replace(/[‐-―−]/g, '-')
    .replace(/\s+/gu, ' ')
    .trim()
    .replace(SUFFIX_RE, '')
    .trim();
}

export const wordCount = (s: string) =>
  s.trim().split(/\s+/u).filter(Boolean).length;
