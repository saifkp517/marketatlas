/**
 * Pure parsing of GDELT GKG 2.1 rows: one raw TSV line in, the columns we need out. No I/O.
 */
import { decode as htmlUnescape } from 'he';

// GKG 2.1 column indexes we use
const C_SOURCE = 3,
  C_URL = 4;
const C_V2LOCATIONS = 10,
  C_TRANSLATION = 25,
  C_EXTRAS = 26;
const N_COLS = 27;

const TITLE_RE = /<PAGE_TITLE>([\s\S]*?)<\/PAGE_TITLE>/;

export interface GkgRecord {
  source: string;
  url: string;
  /** Distinct GDELT (FIPS) country codes of its geocoded places. */
  countries: string[];
  translated: boolean;
  title: string;
}

/** Python float(): strict, whitespace allowed; null instead of raising. */
function pyFloat(s: string): number | null {
  const t = s.trim();
  return /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(t) ? Number(t) : null;
}

/** The V2 locations field -> country codes, from the places that have coordinates. */
export function parseCountries(field: string): string[] {
  const out = new Set<string>();
  for (const blk of field.split(';')) {
    const p = blk.split('#');
    if (p.length < 8 || !/^\s*[+-]?\d+\s*$/.test(p[0])) continue;
    if (pyFloat(p[5]) === null || pyFloat(p[6]) === null) continue;
    if (p[2]) out.add(p[2]);
  }
  return [...out];
}

export function extractTitle(extras: string): string {
  if (!extras) return '';
  const m = TITLE_RE.exec(extras);
  return m ? htmlUnescape(m[1]).trim() : '';
}

export function parseLine(line: string): GkgRecord | null {
  const cols = line.replace(/[\r\n]+$/, '').split('\t');
  if (cols.length < N_COLS) return null;
  return {
    source: cols[C_SOURCE],
    url: cols[C_URL],
    countries: parseCountries(cols[C_V2LOCATIONS]),
    translated: cols[C_TRANSLATION].trim() !== '',
    title: extractTitle(cols[C_EXTRAS]),
  };
}

const isAlpha = (c: string) => /\p{L}/u.test(c);

/** True if the title is empty or at least `minShare` of its letters are Latin.
 * The English feed occasionally carries titles in other scripts. */
export function isLatinTitle(title: string, minShare = 0.5): boolean {
  const letters = Array.from(title).filter(isAlpha);
  if (!letters.length) return true;
  const latin = letters.filter((c) => /\p{Script=Latin}/u.test(c)).length;
  return latin / letters.length >= minShare;
}
