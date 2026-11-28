/**
 * Pure helpers for GDELT GKG files: file stamps, URLs, and unzipping.
 * No database or network here, so it is easy to test.
 */
import { inflateRawSync } from 'node:zlib';

export const GDELT_BASE = 'https://data.gdeltproject.org/gdeltv2';
export const LAST_UPDATE_URL = `${GDELT_BASE}/lastupdate.txt`;
const STEP_MS = 15 * 60 * 1000;

/** GDELT file stamp (YYYYMMDDHHMMSS, UTC) -> Date. */
export function stampToDate(stamp: string): Date {
  const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(stamp);
  if (!m) throw new Error(`bad file stamp: ${stamp}`);
  const [, y, mo, d, h, mi, s] = m.map(Number);
  return new Date(Date.UTC(y, mo - 1, d, h, mi, s));
}

export function dateToStamp(d: Date): string {
  return d.toISOString().replace(/[-:T]/g, '').slice(0, 14);
}

export function gkgUrl(stamp: string): string {
  return `${GDELT_BASE}/${stamp}.gkg.csv.zip`;
}

/** GDELT 2.0 Mentions table for one slice (http:// redirects here). */
export function mentionsUrl(stamp: string): string {
  return `${GDELT_BASE}/${stamp}.mentions.CSV.zip`;
}

/** GDELT 2.0 Events table for one slice (the "export" file). */
export function eventsUrl(stamp: string): string {
  return `${GDELT_BASE}/${stamp}.export.CSV.zip`;
}

/** Find the GKG file stamp in lastupdate.txt ("size md5 url" per line). */
export function parseLastUpdate(text: string): string | null {
  const m = /\/(\d{14})\.gkg\.csv\.zip\s*$/m.exec(text);
  return m ? m[1] : null;
}

/** Every 15-minute stamp from `latest` going back `hours`, newest first. */
export function recentStamps(latest: string, hours: number): string[] {
  const end = stampToDate(latest).getTime();
  const n = Math.floor((hours * 3600 * 1000) / STEP_MS);
  return Array.from({ length: n }, (_, i) =>
    dateToStamp(new Date(end - i * STEP_MS)),
  );
}

/** Unzip the first file of a zip. GDELT zips hold exactly one CSV. */
export function unzipFirst(zip: Buffer): Buffer {
  // End-of-central-directory record: last 22+ bytes, signature 0x06054b50.
  let eocd = -1;
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 65557); i--) {
    if (zip.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('not a zip file');
  const cd = zip.readUInt32LE(eocd + 16);
  if (zip.readUInt32LE(cd) !== 0x02014b50) throw new Error('bad zip directory');
  const method = zip.readUInt16LE(cd + 10);
  const compSize = zip.readUInt32LE(cd + 20);
  const local = zip.readUInt32LE(cd + 42);
  if (zip.readUInt32LE(local) !== 0x04034b50) throw new Error('bad zip entry');
  const start =
    local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
  const data = zip.subarray(start, start + compSize);
  if (method === 0) return Buffer.from(data);
  if (method === 8) return inflateRawSync(data);
  throw new Error(`unsupported zip method ${method}`);
}
