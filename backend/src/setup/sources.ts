/**
 * Outside lookups for the project setup agent. Every code the agent may put in a config comes
 * from here, never from the model's memory:
 *   - GKG theme codes:   GDELT's LOOKUP-GKGTHEMES.TXT (code + how often it appears)
 *   - country codes:     GDELT's LOOKUP-COUNTRIES.TXT (FIPS 10-4, what GKG locations carry)
 *   - places:            OpenStreetMap Nominatim (name -> lat/lon, country)
 *   - live news:         GDELT DOC 2.0 API, falling back to Google News RSS when GDELT throttles
 *
 * The two GDELT lists are downloaded once and kept on disk (SETUP_CACHE_DIR, default the OS temp
 * dir). A new data source goes in as another NewsSource; the agent only sees the tool names.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const UA = 'marketatlas-setup/0.1';
const CACHE = process.env.SETUP_CACHE_DIR ?? join(tmpdir(), 'marketatlas-setup');
const GUIDES = 'http://data.gdeltproject.org/api/v2/guides';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function get(url: string, timeoutMs = 20_000): Promise<string> {
  const r = await fetch(url, { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(timeoutMs) });
  if (!r.ok) throw new Error(`${new URL(url).host} answered ${r.status}`);
  return r.text();
}

async function cached(file: string, url: string): Promise<string> {
  const p = join(CACHE, file);
  if (existsSync(p)) return readFileSync(p, 'utf8');
  const text = await get(url, 60_000);
  mkdirSync(CACHE, { recursive: true });
  writeFileSync(p, text);
  return text;
}

// ---------------------------------------------------------------- themes

export interface Theme {
  code: string;
  count: number;
}
let themes: Theme[] | null = null;

export async function allThemes(): Promise<Theme[]> {
  if (themes) return themes;
  const text = await cached('gkg-themes.txt', `${GUIDES}/LOOKUP-GKGTHEMES.TXT`);
  themes = text
    .split('\n')
    .map((l) => l.trim().split('\t'))
    .filter((p) => p[0])
    .map(([code, n]) => ({ code, count: Number(n) || 0 }));
  return themes;
}

/** Theme codes containing every word (case-insensitive, `_` = space), most used first. */
export async function findThemes(words: string, limit = 25): Promise<Theme[]> {
  const parts = words.toUpperCase().split(/[\s_]+/).filter(Boolean);
  if (!parts.length) throw new Error('give a word to look for, e.g. "oil" or "piracy"');
  return (await allThemes())
    .filter((t) => parts.every((p) => t.code.includes(p)))
    .sort((a, b) => b.count - a.count)
    .slice(0, Math.min(limit, 60));
}

/** Same glob rule as the classifier: `*` matches anything. */
export function globRe(g: string): RegExp {
  return new RegExp('^' + g.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$');
}

/** Theme entries (codes or globs) that match no real GKG theme. */
export async function unknownThemes(entries: string[]): Promise<string[]> {
  const codes = (await allThemes()).map((t) => t.code);
  const set = new Set(codes);
  return entries.filter((e) => (e.includes('*') ? !codes.some((c) => globRe(e).test(c)) : !set.has(e)));
}

// ---------------------------------------------------------------- countries

export interface Country {
  fips: string;
  name: string;
}
let countries: Country[] | null = null;

export async function allCountries(): Promise<Country[]> {
  if (countries) return countries;
  const text = await cached('gdelt-countries.txt', `${GUIDES}/LOOKUP-COUNTRIES.TXT`);
  countries = text
    .split('\n')
    .map((l) => l.trim().split('\t'))
    .filter((p) => p[0] && p[1])
    .map(([fips, name]) => ({ fips, name }));
  return countries;
}

/** Countries whose GDELT name contains the text, or whose code is the text. */
export async function findCountries(name: string): Promise<Country[]> {
  const q = name.toLowerCase().trim();
  if (!q) throw new Error('give part of a country name');
  return (await allCountries()).filter((c) => c.name.toLowerCase().includes(q) || c.fips.toLowerCase() === q);
}

// ---------------------------------------------------------------- places

export interface Place {
  name: string;
  lat: number;
  lon: number;
  kind: string;
  country: string;
  /** Rough size of the place: half the diagonal of its bounding box, km. */
  sizeKm: number;
}

let lastNominatim = 0;
export async function findPlace(q: string): Promise<Place[]> {
  if (!q.trim()) throw new Error('give a place name');
  const wait = lastNominatim + 1100 - Date.now(); // Nominatim: at most one request a second
  if (wait > 0) await sleep(wait);
  lastNominatim = Date.now();
  const url =
    'https://nominatim.openstreetmap.org/search?format=json&limit=4&addressdetails=1&accept-language=en&q=' +
    encodeURIComponent(q);
  const rows = JSON.parse(await get(url)) as {
    lat: string;
    lon: string;
    display_name: string;
    addresstype: string;
    address?: { country?: string };
    boundingbox: string[];
  }[];
  return rows.map((r) => {
    const [s, n, w, e] = r.boundingbox.map(Number);
    const dy = (n - s) * 110.6;
    const dx = (e - w) * 111.3 * Math.cos(((n + s) / 2) * (Math.PI / 180));
    return {
      name: r.display_name,
      lat: Number(Number(r.lat).toFixed(3)),
      lon: Number(Number(r.lon).toFixed(3)),
      kind: r.addresstype,
      country: r.address?.country ?? '',
      sizeKm: Math.round(Math.hypot(dx, dy) / 2),
    };
  });
}

// ---------------------------------------------------------------- live news

export interface NewsHit {
  title: string;
  outlet: string;
  date: string;
  url: string;
}

/** One place to search current news. Add more sources here; the first that answers wins. */
export interface NewsSource {
  name: string;
  search(query: string, days: number): Promise<NewsHit[]>;
}

let lastGdelt = 0;
const gdeltDoc: NewsSource = {
  name: 'GDELT',
  async search(query, days) {
    const wait = lastGdelt + 5500 - Date.now(); // GDELT asks for one request every 5 s
    if (wait > 0) await sleep(wait);
    lastGdelt = Date.now();
    const url =
      'https://api.gdeltproject.org/api/v2/doc/doc?mode=artlist&format=json&maxrecords=25&sort=datedesc' +
      `&timespan=${days}d&query=` + encodeURIComponent(`${query} sourcelang:english`);
    const text = await get(url);
    if (!text.trim().startsWith('{')) throw new Error(text.trim().slice(0, 80) || 'empty answer');
    const j = JSON.parse(text) as { articles?: { title: string; domain: string; seendate: string; url: string }[] };
    return (j.articles ?? []).map((a) => ({
      title: a.title,
      outlet: a.domain,
      date: `${a.seendate.slice(0, 4)}-${a.seendate.slice(4, 6)}-${a.seendate.slice(6, 8)}`,
      url: a.url,
    }));
  },
};

const unxml = (s: string) =>
  s
    .replace(/<!\[CDATA\[|\]\]>/g, '')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');

const googleNews: NewsSource = {
  name: 'Google News',
  async search(query, days) {
    const url =
      'https://news.google.com/rss/search?hl=en-US&gl=US&ceid=US:en&q=' + encodeURIComponent(`${query} when:${days}d`);
    const xml = await get(url);
    return [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].slice(0, 25).map(([, it]) => {
      const tag = (t: string) => unxml(new RegExp(`<${t}[^>]*>([\\s\\S]*?)</${t}>`).exec(it)?.[1] ?? '');
      const outlet = tag('source');
      const title = tag('title');
      const suffix = ` - ${outlet}`;
      return {
        title: outlet && title.endsWith(suffix) ? title.slice(0, -suffix.length) : title,
        outlet,
        date: new Date(tag('pubDate')).toISOString().slice(0, 10),
        url: tag('link'),
      };
    });
  },
};

export const NEWS_SOURCES: NewsSource[] = [gdeltDoc, googleNews];

export async function searchNews(query: string, days = 7): Promise<{ source: string; hits: NewsHit[] }> {
  if (!query.trim()) throw new Error('give a search query');
  const d = Math.max(1, Math.min(30, Math.round(days)));
  const errors: string[] = [];
  for (const s of NEWS_SOURCES) {
    try {
      const hits = await s.search(query, d);
      if (hits.length) return { source: s.name, hits };
      errors.push(`${s.name}: no results`);
    } catch (e) {
      errors.push(`${s.name}: ${(e as Error).message}`);
    }
  }
  return { source: errors.join('; '), hits: [] };
}
