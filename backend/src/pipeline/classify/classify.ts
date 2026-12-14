/**
 * Pure parsing + classification for GDELT GKG 2.1 rows. Port of source/classify.py.
 *
 * No I/O except `loadRules()` reading the YAML configs. Everything else takes
 * strings / objects and returns plain data, so it is easy to unit-test.
 *
 * Pipeline for one raw TSV line:
 *   prefilter(line)          -> cheap regex gate
 *   parseLine(line)          -> record with the columns we need
 *   classify(record, rules)  -> list of output rows (record x zone x bucket)
 *
 * Regex note: Python's `\w` is Unicode-aware, JS's is ASCII-only even with /u,
 * so word boundaries use WORD = [\p{L}\p{N}_] to keep the Python behaviour.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { decode as htmlUnescape } from 'he';
import { parse as parseYaml } from 'yaml';
import { COUNTRY_NAMES, normName } from '../filters/countries';
import { resolveFilters } from '../filters/config';
import type { FilterSettings } from '../filters/config';

export const EARTH_R_KM = 6371.0088;
export const OTHER = 'other';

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

const WORD = '[\\p{L}\\p{N}_]';
const NB = `(?<!${WORD})`;
const NA = `(?!${WORD})`;
const TITLE_RE = /<PAGE_TITLE>([\s\S]*?)<\/PAGE_TITLE>/;

// Only syntax characters: the /u flag rejects needless escapes like `\-`.
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
const rad = (d: number) => (d * Math.PI) / 180;
const sortedUnique = (xs: Iterable<string>) => [...new Set(xs)].sort();

// ------------------------------------------------------------------------- types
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

export interface BucketMatch {
  matched_themes: string[];
  matched_orgs: string[];
  matched_keywords: string[];
}

export interface EventRow extends BucketMatch {
  gkg_record_id: string;
  ts: Date | null;
  source: string;
  url: string;
  title: string;
  translated: boolean;
  tone: number | null;
  zone: string;
  zone_group: string;
  zone_evidence: string;
  market_bucket: string;
  amounts: string;
  dedup_key: string;
}

// --------------------------------------------------------------------------- geo
export function haversineKm(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number,
): number {
  const p1 = rad(lat1),
    p2 = rad(lat2);
  const dp = p2 - p1,
    dl = rad(lon2 - lon1);
  const a =
    Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
  return 2 * EARTH_R_KM * Math.asin(Math.min(1, Math.sqrt(a)));
}

/** Distance from a point to a polyline (coords are [lon, lat]), in km, via a
 * local equirectangular projection centred on the point. */
export function pointToPolylineKm(
  lat: number,
  lon: number,
  coords: number[][],
): number {
  const kx = Math.cos(rad(lat)) * (Math.PI / 180) * EARTH_R_KM;
  const ky = (Math.PI / 180) * EARTH_R_KM;
  let best = Infinity;
  for (let i = 0; i + 1 < coords.length; i++) {
    const [lon1, lat1] = coords[i],
      [lon2, lat2] = coords[i + 1];
    const ax = (lon1 - lon) * kx,
      ay = (lat1 - lat) * ky;
    const bx = (lon2 - lon) * kx,
      by = (lat2 - lat) * ky;
    const dx = bx - ax,
      dy = by - ay;
    const seg2 = dx * dx + dy * dy;
    const t =
      seg2 === 0 ? 0 : Math.max(0, Math.min(1, -(ax * dx + ay * dy) / seg2));
    best = Math.min(best, Math.hypot(ax + t * dx, ay + t * dy));
  }
  return best;
}

/** Point in polygon, boundary included (shapely `covers`). Ring is [x, y] = [lon, lat]. */
export function polygonCovers(ring: number[][], x: number, y: number): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i],
      [xj, yj] = ring[j];
    // on the edge?
    const cross = (x - xi) * (yj - yi) - (y - yi) * (xj - xi);
    if (
      Math.abs(cross) < 1e-12 &&
      x >= Math.min(xi, xj) &&
      x <= Math.max(xi, xj) &&
      y >= Math.min(yi, yj) &&
      y <= Math.max(yi, yj)
    )
      return true;
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi)
      inside = !inside;
  }
  return inside;
}

function phraseAlternation(names: string[]): string {
  return [...new Set(names)]
    .sort((a, b) => b.length - a.length)
    .map((n) =>
      n
        .trim()
        .split(/[\s-]+/u)
        .map(escapeRe)
        .join('[\\s\\-]+'),
    )
    .join('|');
}

export function namePattern(names: string[]): RegExp | null {
  const ns = names.filter(Boolean);
  if (!ns.length) return null;
  return new RegExp(`${NB}(?:${phraseAlternation(ns)})${NA}`, 'iu');
}

type BBox = [number, number, number, number]; // min_lat, max_lat, min_lon, max_lon

export class Zone {
  circle: [number, number, number] | null = null; // lat, lon, radius_km
  line: [number[][], number] | null = null; // coords lon/lat, radius_km
  polygon: number[][] | null = null; // [lon, lat] ring
  bbox: BBox | null = null;
  nameRe: RegExp | null = null;
  /** Like nameRe but without names that are only a country ("Iran", "UAE"): see filters/. */
  specificNameRe: RegExp | null = null;
  featureIds = new Set<string>();
  conditional = false;
  collisionAdm1 = new Set<string>();
  collisionLocRe: RegExp | null = null;
  collisionTitleRe: RegExp | null = null;

  constructor(
    public zoneId: string,
    public group: string,
  ) {}

  contains(lat: number, lon: number): boolean {
    if (this.bbox) {
      const [a, b, c, d] = this.bbox;
      if (!(a <= lat && lat <= b && c <= lon && lon <= d)) return false;
    }
    if (this.circle) {
      const [clat, clon, r] = this.circle;
      return haversineKm(lat, lon, clat, clon) <= r;
    }
    if (this.line)
      return pointToPolylineKm(lat, lon, this.line[0]) <= this.line[1];
    if (this.polygon) return polygonCovers(this.polygon, lon, lat);
    return false;
  }
}

/** Generous lat/lon bounding box used as a fast reject before exact tests. */
function bboxFor(z: Zone): BBox | null {
  if (z.circle) {
    const [lat, lon, r] = z.circle;
    const dlat = r / 111 + 0.1;
    const dlon =
      r / (111 * Math.max(0.1, Math.cos(rad(Math.abs(lat) + dlat)))) + 0.1;
    return [lat - dlat, lat + dlat, lon - dlon, lon + dlon];
  }
  if (z.line) {
    const [coords, r] = z.line;
    const lats = coords.map((c) => c[1]),
      lons = coords.map((c) => c[0]);
    const dlat = r / 111 + 0.1;
    const dlon =
      r / (111 * Math.cos(rad(Math.max(...lats.map(Math.abs)) + dlat))) + 0.1;
    return [
      Math.min(...lats) - dlat,
      Math.max(...lats) + dlat,
      Math.min(...lons) - dlon,
      Math.max(...lons) + dlon,
    ];
  }
  if (z.polygon) {
    const xs = z.polygon.map((p) => p[0]),
      ys = z.polygon.map((p) => p[1]);
    return [Math.min(...ys), Math.max(...ys), Math.min(...xs), Math.max(...xs)];
  }
  return null;
}

// ----------------------------------------------------------------------- markets
const normWs = (s: string) => s.replace(/[\s-]+/gu, ' ').trim();
const kwKey = (s: string) => normWs(s).toLowerCase().replaceAll('-', ' ');

/** fnmatch.fnmatchcase: shell glob, case-sensitive, whole string. */
const globCache = new Map<string, RegExp>();
export function fnmatchcase(name: string, pat: string): boolean {
  let re = globCache.get(pat);
  if (!re) {
    let src = '';
    for (let i = 0; i < pat.length; i++) {
      const c = pat[i];
      if (c === '*') src += '[\\s\\S]*';
      else if (c === '?') src += '[\\s\\S]';
      else if (c === '[') {
        const end = pat.indexOf(']', i + 2);
        if (end < 0) {
          src += '\\[';
          continue;
        }
        let body = pat.slice(i + 1, end);
        if (body.startsWith('!')) body = '^' + body.slice(1);
        src += `[${body.replace(/\\/g, '\\\\')}]`;
        i = end;
      } else src += escapeRe(c);
    }
    re = new RegExp(`^(?:${src})$`, 'u');
    globCache.set(pat, re);
  }
  return re.test(name);
}

const isAlpha = (c: string) => /\p{L}/u.test(c);
const isUpper = (c: string) => c !== c.toLowerCase() && c === c.toUpperCase();

export class Bucket {
  constructor(
    public name: string,
    public themes: string[],
    public themesExclude: string[],
    public themesNeedKeyword: string[],
    public orgExact: Set<string>, // short orgs: exact (lowercased) equality
    public orgRe: RegExp | null, // longer orgs: word-boundary search (global)
    public orgCanon: Map<string, string>,
    public kwRe: RegExp | null, // global
    public kwCanon: Map<string, string>,
    public strict: Map<string, RegExp | null>, // TOKEN -> context regex
  ) {}

  matchThemes(themes: Set<string>, haveKw: boolean): string[] {
    const out = new Set<string>();
    for (const t of themes) {
      if (
        this.themes.some((p) => fnmatchcase(t, p)) &&
        !this.themesExclude.some((p) => fnmatchcase(t, p))
      ) {
        out.add(t);
      } else if (
        haveKw &&
        this.themesNeedKeyword.some((p) => fnmatchcase(t, p))
      ) {
        out.add(t);
      }
    }
    return sortedUnique(out);
  }

  matchOrgs(orgs: string[]): string[] {
    const out = new Set<string>();
    for (const o of orgs) {
      const lo = o.toLowerCase();
      if (this.orgExact.has(lo)) out.add(this.orgCanon.get(lo)!);
      if (this.orgRe) {
        for (const m of o.matchAll(this.orgRe)) {
          out.add(this.orgCanon.get(normWs(m[0]).toLowerCase()) ?? m[0]);
        }
      }
    }
    return sortedUnique(out);
  }

  matchKeywords(title: string, slug: string): string[] {
    const text = `${title} \n ${slug}`;
    const out = new Set<string>();
    if (this.kwRe) {
      for (const m of text.matchAll(this.kwRe))
        out.add(this.kwCanon.get(kwKey(m[0])) ?? m[0].toLowerCase());
    }
    const letters = Array.from(title).filter(isAlpha);
    const shouting =
      letters.length > 0 &&
      letters.filter(isUpper).length / letters.length > 0.6;
    for (const [tok, ctxRe] of this.strict) {
      const tokSrc = `${NB}${escapeRe(tok)}${NA}`;
      if (!shouting && new RegExp(tokSrc, 'u').test(title)) out.add(tok);
      else if (ctxRe && new RegExp(tokSrc, 'iu').test(text) && ctxRe.test(text))
        out.add(tok);
    }
    return sortedUnique(out);
  }
}

function phraseRe(items: string[]): [RegExp | null, Map<string, string>] {
  const canon = new Map<string, string>();
  if (!items.length) return [null, canon];
  for (const it of [...new Set(items)].sort((a, b) => b.length - a.length))
    canon.set(kwKey(it), it);
  return [
    new RegExp(`${NB}(?:${phraseAlternation(items)})${NA}`, 'giu'),
    canon,
  ];
}

function orgRules(
  orgs: string[],
): [Set<string>, RegExp | null, Map<string, string>] {
  const exact = new Set<string>(),
    longer: string[] = [],
    canon = new Map<string, string>();
  for (const o of orgs) {
    const lo = o.toLowerCase();
    canon.set(normWs(lo), o);
    canon.set(lo, o);
    if (o.length <= 4) exact.add(lo);
    else longer.push(o);
  }
  const [rx, c2] = phraseRe(longer);
  for (const [k, v] of c2) if (!canon.has(k)) canon.set(k, v);
  return [exact, rx, canon];
}

// ------------------------------------------------------------------------- rules
export interface Rules {
  zones: Zone[];
  zoneGroup: Map<string, string>;
  buckets: Bucket[];
  coordTypes: Set<number>;
  prefilterRe: RegExp;
  coordExclude: Set<string>; // lowercased place names never used for coordinate matches
  coordExcludeAdm1: Set<string>; // ADM1 codes never used for coordinate matches
  allNameRe: RegExp | null;
  filters: FilterSettings; // stages 2-4 settings, defaults filled in
  roundupRe: RegExp | null; // stage 3: titles that match are digests
  countryNames: ReadonlySet<string>; // normalised, for stage 2
}

/** Shape of zones.yaml (also what a user's config will hold). */
export interface ZoneConfig {
  names?: string[] | null;
  circle?: { lat: number; lon: number; radius_km: number };
  line_buffer?: { coords: number[][]; radius_km: number };
  polygon?: number[][];
  feature_ids?: (string | number)[] | null;
  conditional?: boolean;
  collision?: {
    adm1_codes?: string[] | null;
    location_name_contains?: string[] | null;
    title_contains?: string[] | null;
  } | null;
}

export interface ZonesConfig {
  zone_groups: Record<string, string[]>;
  zones: Record<string, ZoneConfig>;
  prefilter_country_codes?: string[] | null;
  coord_location_types?: (number | string)[] | null;
  coord_exclude_places?: string[] | null;
  coord_exclude_adm1?: string[] | null;
}

/** Shape of markets.yaml. */
export interface BucketConfig {
  themes?: string[] | null;
  themes_exclude?: string[] | null;
  themes_need_keyword?: string[] | null;
  orgs?: string[] | null;
  keywords?: string[] | null;
  strict_keywords?: Record<string, string[] | null> | null;
}

export interface MarketsConfig {
  buckets: Record<string, BucketConfig>;
  /** Relevance filter stages; see pipeline/filters/config.ts. Missing = defaults. */
  filters?: unknown;
}

export function buildRules(
  zonesCfg: ZonesConfig,
  marketsCfg: MarketsConfig,
): Rules {
  const groupOf = new Map<string, string>();
  for (const [g, members] of Object.entries(zonesCfg.zone_groups)) {
    for (const z of members) groupOf.set(z, g);
  }

  const filters = resolveFilters(marketsCfg.filters);
  const countryNames = new Set([
    ...COUNTRY_NAMES,
    ...filters.weakLocation.extraCountryNames,
  ]);
  const zones: Zone[] = [],
    allNames: string[] = [];
  for (const [zid, z] of Object.entries(zonesCfg.zones)) {
    const group = groupOf.get(zid);
    if (!group) throw new Error(`zone ${zid} is not in any zone_group`);
    const zone = new Zone(zid, group);
    if (z.circle)
      zone.circle = [
        Number(z.circle.lat),
        Number(z.circle.lon),
        Number(z.circle.radius_km),
      ];
    if (z.line_buffer)
      zone.line = [z.line_buffer.coords, Number(z.line_buffer.radius_km)];
    if (z.polygon) zone.polygon = z.polygon;
    zone.bbox = bboxFor(zone);
    const names: string[] = z.names ?? [];
    allNames.push(...names);
    zone.nameRe = namePattern(names);
    zone.specificNameRe = namePattern(
      names.filter((n) => !countryNames.has(normName(n))),
    );
    zone.featureIds = new Set((z.feature_ids ?? []).map(String));
    zone.conditional = Boolean(z.conditional ?? false);
    const col = z.collision ?? {};
    zone.collisionAdm1 = new Set(col.adm1_codes ?? []);
    zone.collisionLocRe = namePattern(col.location_name_contains ?? []);
    zone.collisionTitleRe = namePattern(col.title_contains ?? []);
    zones.push(zone);
  }

  const buckets: Bucket[] = [];
  for (const [name, b] of Object.entries(marketsCfg.buckets)) {
    if (name === OTHER) throw new Error("bucket name 'other' is reserved");
    const [ex, orgRe, orgCanon] = orgRules(b.orgs ?? []);
    const [kwRe, kwCanon] = phraseRe(b.keywords ?? []);
    const strict = new Map<string, RegExp | null>();
    for (const [tok, ctx] of Object.entries(b.strict_keywords ?? {})) {
      strict.set(tok, namePattern(ctx ?? []));
    }
    buckets.push(
      new Bucket(
        name,
        b.themes ?? [],
        b.themes_exclude ?? [],
        b.themes_need_keyword ?? [],
        ex,
        orgRe,
        orgCanon,
        kwRe,
        kwCanon,
        strict,
      ),
    );
  }

  const ccs: string[] = zonesCfg.prefilter_country_codes ?? [];
  const nameAlt = namePattern(allNames);
  const pfParts: string[] = [];
  if (ccs.length) pfParts.push(`#(?:${ccs.map(escapeRe).join('|')})#`);
  if (nameAlt) pfParts.push(nameAlt.source);

  return {
    zones,
    zoneGroup: groupOf,
    buckets,
    coordTypes: new Set(
      (zonesCfg.coord_location_types ?? [3, 4]).map((t) =>
        parseInt(String(t), 10),
      ),
    ),
    prefilterRe: new RegExp(pfParts.join('|'), 'iu'),
    allNameRe: nameAlt,
    filters,
    countryNames,
    roundupRe: filters.roundup.phrases.length
      ? new RegExp(
          filters.roundup.phrases
            .map(
              (p) =>
                `${NB}(?:${phraseAlternation([p])})${/[\p{L}\p{N}_]$/u.test(p) ? NA : ''}`,
            )
            .join('|'),
          'iu',
        )
      : null,
    coordExclude: new Set(
      (zonesCfg.coord_exclude_places ?? []).map((n) => n.toLowerCase()),
    ),
    coordExcludeAdm1: new Set(zonesCfg.coord_exclude_adm1 ?? []),
  };
}

/** YAML 1.1 to match PyYAML's safe_load (e.g. `NO` -> false). */
export function loadRules(configDir: string): Rules {
  const read = <T>(f: string): T =>
    parseYaml(readFileSync(join(configDir, f), 'utf8'), {
      version: '1.1',
    }) as T;
  return buildRules(
    read<ZonesConfig>('zones.yaml'),
    read<MarketsConfig>('markets.yaml'),
  );
}

// ----------------------------------------------------------------------- parsing
/** Cheap gate on the raw line: a record can only get a zone through a location
 * in a listed country or a zone name, so anything else is dropped. */
export function prefilter(line: string, rules: Rules): boolean {
  return rules.prefilterRe.test(line);
}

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

/** Path part of the URL, with separators turned into spaces. */
export function urlSlug(url: string): string {
  let u = (url || '').replace(/^[a-z]+:\/\/[^/]+/i, '');
  u = u.replace(/[?#][\s\S]*$/, '');
  u = u.replace(/\.(s?html?|php|aspx?|cms)$/i, '');
  return u.replace(/[-_/+.%]+/g, ' ').trim();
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

// ------------------------------------------------------------------------- dedup
const SUFFIX_RE = /\s+(?:[-|–—:]|::)\s+[^-|–—]{2,60}$/u;

export function dedupKey(title: string, url = ''): string {
  let t = (title || '').trim();
  if (t) {
    t = t.replace(SUFFIX_RE, ''); // drop " - Reuters", " | The National"
    t = t.toLowerCase().replace(/[^\p{L}\p{N}_\s]/gu, ' ');
    t = t.replace(/\s+/gu, ' ').trim();
  }
  if (!t) t = (url || '').toLowerCase();
  return createHash('sha1').update(t, 'utf8').digest('hex');
}

// ---------------------------------------------------------------------- classify
/** Returns {zone_id: is_conditional}. A zone is conditional only if *all* of its
 * evidence is conditional (conditional zone, or name collision). If `evidence`
 * is given, it is filled with {zone_id: [why, ...]}. */
export function matchZones(
  rec: GkgRecord,
  rules: Rules,
  evidence?: Map<string, string[]>,
): Map<string, boolean> {
  const found = new Map<string, boolean>();
  const add = (zid: string, cond: boolean, why: string) => {
    found.set(zid, (found.get(zid) ?? true) && cond);
    if (evidence) {
      const lst = evidence.get(zid) ?? [];
      if (!lst.includes(why)) lst.push(why);
      evidence.set(zid, lst);
    }
  };

  const title = rec.title || '';
  for (const z of rules.zones) {
    const titleCollision = Boolean(z.collisionTitleRe?.test(title));
    for (const loc of rec.locations) {
      const locCollision =
        (z.collisionAdm1.size > 0 && z.collisionAdm1.has(loc.adm1)) ||
        Boolean(z.collisionLocRe?.test(loc.name));
      let how: string | null = null;
      if (z.featureIds.size && z.featureIds.has(loc.feature_id)) how = 'fid';
      else if (z.nameRe?.test(loc.name)) how = 'locname';
      else if (
        rules.coordTypes.has(loc.type) &&
        loc.lat !== null &&
        !rules.coordExclude.has(loc.name.split(',')[0].trim().toLowerCase()) &&
        !rules.coordExcludeAdm1.has(loc.adm1) &&
        loc.lon !== null &&
        z.contains(loc.lat, loc.lon)
      )
        how = 'coord';
      if (how)
        add(
          z.zoneId,
          z.conditional || locCollision || titleCollision,
          `${how}:${loc.name}`,
        );
    }
    if (z.nameRe && title && z.nameRe.test(title))
      add(z.zoneId, z.conditional || titleCollision, 'title');
  }
  return found;
}

export function matchBuckets(
  rec: GkgRecord,
  rules: Rules,
): Map<string, BucketMatch> {
  const title = rec.title || '';
  const slug = urlSlug(rec.url);
  const out = new Map<string, BucketMatch>();
  for (const b of rules.buckets) {
    const kws = b.matchKeywords(title, slug);
    const th = b.matchThemes(rec.themes, kws.length > 0);
    const orgs = b.matchOrgs(rec.orgs);
    if (kws.length || th.length || orgs.length) {
      out.set(b.name, {
        matched_themes: th,
        matched_orgs: orgs,
        matched_keywords: kws,
      });
    }
  }
  return out;
}

/** True if the title is empty or at least `minShare` of its letters are Latin.
 * The English feed occasionally carries titles in other scripts. */
export function isLatinTitle(title: string, minShare = 0.5): boolean {
  const letters = Array.from(title).filter(isAlpha);
  if (!letters.length) return true;
  const latin = letters.filter((c) => /\p{Script=Latin}/u.test(c)).length;
  return latin / letters.length >= minShare;
}

/** One output row per (zone, bucket). Empty list = record not kept.
 * English only: machine-translated records and non-Latin titles are rejected. */
export function classify(rec: GkgRecord, rules: Rules): EventRow[] {
  if (rec.translated || !isLatinTitle(rec.title)) return [];
  const ev = new Map<string, string[]>();
  const zones = matchZones(rec, rules, ev);
  if (!zones.size) return [];
  let buckets = matchBuckets(rec, rules);
  const hasMarket = buckets.size > 0;
  const keep = [...zones]
    .filter(([, cond]) => hasMarket || !cond)
    .map(([z]) => z);
  if (!keep.length) return [];
  if (!hasMarket)
    buckets = new Map([
      [OTHER, { matched_themes: [], matched_orgs: [], matched_keywords: [] }],
    ]);
  const dk = dedupKey(rec.title, rec.url);
  const rows: EventRow[] = [];
  for (const z of keep.sort()) {
    for (const [bname, m] of buckets) {
      rows.push({
        gkg_record_id: rec.gkg_record_id,
        ts: rec.ts,
        source: rec.source,
        url: rec.url,
        title: rec.title,
        translated: rec.translated,
        tone: rec.tone,
        zone: z,
        zone_group: rules.zoneGroup.get(z)!,
        zone_evidence: Array.from((ev.get(z) ?? []).join(' | '))
          .slice(0, 300)
          .join(''),
        market_bucket: bname,
        ...m,
        amounts: rec.amounts,
        dedup_key: dk,
      });
    }
  }
  return rows;
}

export function classifyLine(line: string, rules: Rules): EventRow[] {
  if (!prefilter(line, rules)) return [];
  const rec = parseLine(line);
  if (!rec || !rec.gkg_record_id) return [];
  return classify(rec, rules);
}
