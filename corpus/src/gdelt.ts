/** GDELT GKG file stamps and URLs: the pieces of backend pipeline/fetch/gdelt.ts the corpus uses. */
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
