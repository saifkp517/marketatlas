/**
 * Parsing of one GDELT GKG 2.1 line into the fields the corpus keeps. Port of the parsing half
 * of backend pipeline/classify/classify.ts (the zone/bucket classifier is not needed here).
 */
import he from 'he';

const htmlUnescape = he.decode;

// GKG 2.1 column indexes we use
const C_ID = 0,
  C_DATE = 1,
  C_SOURCE = 3,
  C_URL = 4;
const C_V2THEMES = 8,
  C_V2LOCATIONS = 10,
  C_V2PERSONS = 12,
  C_V2ORGS = 14,
  C_V2TONE = 15;
const C_AMOUNTS = 24,
  C_TRANSLATION = 25,
  C_EXTRAS = 26;
const N_COLS = 27;

const TITLE_RE = /<PAGE_TITLE>([\s\S]*?)<\/PAGE_TITLE>/;

/** One place an article mentions, as GDELT geocoded it (V2Locations block). */
export interface Location {
  type: number;
  name: string;
  cc: string;
  adm1: string;
  lat: number | null;
  lon: number | null;
  feature_id: string;
}

export interface GkgRecord {
  gkg_record_id: string;
  ts: Date | null;
  source: string;
  url: string;
  themes: Set<string>;
  locations: Location[];
  orgs: string[];
  persons: string[];
  tone: number | null;
  amounts: string;
  translated: boolean;
  title: string;
}

/** A geocoded place as stored in corpus_article.locations; adm1 and fid on newer rows. */
export interface CorpusLocation {
  name: string;
  cc: string;
  type: number;
  lat: number;
  lon: number;
  adm1?: string;
  fid?: string;
}

const isAlpha = (c: string) => /\p{L}/u.test(c);

/** Python float(): strict, whitespace allowed; null instead of raising. */
function pyFloat(s: string): number | null {
  const t = s.trim();
  return /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(t) ? Number(t) : null;
}

export function parseLocations(field: string): Location[] {
  const out: Location[] = [];
  if (!field) return out;
  for (const blk of field.split(';')) {
    const p = blk.split('#');
    if (p.length < 8) continue;
    if (!/^\s*[+-]?\d+\s*$/.test(p[0])) continue;
    let lat = p[5] ? pyFloat(p[5]) : null;
    let lon = p[6] ? pyFloat(p[6]) : null;
    if ((p[5] && lat === null) || (p[6] && lon === null)) lat = lon = null;
    out.push({
      type: parseInt(p[0], 10),
      name: p[1],
      cc: p[2],
      adm1: p[3],
      lat,
      lon,
      feature_id: p[7],
    });
  }
  return out;
}

/** `NAME,offset;NAME,offset` -> unique names, order kept. */
export function parseOffsetList(field: string): string[] {
  const seen = new Set<string>(),
    out: string[] = [];
  if (!field) return out;
  for (const blk of field.split(';')) {
    if (!blk) continue;
    const i = blk.lastIndexOf(',');
    const name = i < 0 ? blk : blk.slice(0, i);
    if (name && !seen.has(name)) {
      seen.add(name);
      out.push(name);
    }
  }
  return out;
}

export function extractTitle(extras: string): string {
  if (!extras) return '';
  const m = TITLE_RE.exec(extras);
  return m ? htmlUnescape(m[1]).trim() : '';
}

export function parseTs(s: string): Date | null {
  const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(s ?? '');
  if (!m) return null;
  const [y, mo, d, h, mi, se] = m.slice(1).map(Number);
  const dt = new Date(Date.UTC(y, mo - 1, d, h, mi, se));
  // reject overflow like month 13 or Feb 30, as strptime does
  return dt.getUTCMonth() === mo - 1 &&
    dt.getUTCDate() === d &&
    h < 24 &&
    mi < 60 &&
    se < 62
    ? dt
    : null;
}

export function parseLine(line: string): GkgRecord | null {
  const cols = line.replace(/[\r\n]+$/, '').split('\t');
  if (cols.length < N_COLS) return null;
  const tone = cols[C_V2TONE] ? pyFloat(cols[C_V2TONE].split(',')[0]) : null;
  return {
    gkg_record_id: cols[C_ID],
    ts: parseTs(cols[C_DATE]),
    source: cols[C_SOURCE],
    url: cols[C_URL],
    themes: new Set(parseOffsetList(cols[C_V2THEMES])),
    locations: parseLocations(cols[C_V2LOCATIONS]),
    orgs: parseOffsetList(cols[C_V2ORGS]),
    persons: parseOffsetList(cols[C_V2PERSONS]),
    tone,
    amounts: cols[C_AMOUNTS],
    translated: cols[C_TRANSLATION].trim() !== '',
    title: extractTitle(cols[C_EXTRAS]),
  };
}

/** True if the title is empty or at least `minShare` of its letters are Latin.
 * The English feed occasionally carries titles in other scripts. */
export function isLatinTitle(title: string, minShare = 0.5): boolean {
  const letters = Array.from(title).filter(isAlpha);
  if (!letters.length) return true;
  const latin = letters.filter((c) => /\p{Script=Latin}/u.test(c)).length;
  return latin / letters.length >= minShare;
}
