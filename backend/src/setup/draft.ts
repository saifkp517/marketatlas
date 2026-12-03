/**
 * The project the setup agent is building, in plain terms (areas, topics), and how it becomes
 * the real config (zones.yaml / markets.yaml shape) that the classifier reads.
 *
 * The agent never writes zones/markets JSON itself: it fills this draft through the updateDraft
 * tool, and code builds and checks the config. Theme and country codes are checked against
 * GDELT's own lists (sources.ts); the result must pass buildRules, the same check launch runs.
 */
import { buildRules, MarketsConfig, ZonesConfig } from '../pipeline/classify/classify';
import { MAX_BACKFILL_DAYS } from '../pipeline/fetch/fetch.service';
import { allCountries, unknownThemes } from './sources';

export interface DraftArea {
  /** Short snake_case id, e.g. "gaza". */
  id: string;
  label: string;
  lat: number;
  lon: number;
  radiusKm: number;
  /** Names that mark an article as being about this area (title or GDELT location). */
  names: string[];
}

export interface DraftTopic {
  id: string;
  label: string;
  /** GKG theme codes or globs (`*`), each must exist in GDELT's theme list. */
  themes: string[];
  orgs: string[];
  keywords: string[];
}

export interface Draft {
  name: string;
  description: string;
  areas: DraftArea[];
  /** FIPS codes from GDELT's country list: articles placed in these countries are read further. */
  countries: string[];
  topics: DraftTopic[];
  /** Days of history to fill in at launch. */
  backfillDays: number;
  /** What the agent took as given without the user saying so. Shown in the summary. */
  assumptions: string[];
}

export const emptyDraft = (): Draft => ({
  name: '',
  description: '',
  areas: [],
  countries: [],
  topics: [],
  backfillDays: 7,
  assumptions: [],
});

const ID = /^[a-z][a-z0-9_]{1,40}$/;
const strs = (v: unknown) => (Array.isArray(v) ? v.map((x) => String(x).trim()).filter(Boolean) : []);

/** Apply an updateDraft call: each given field replaces the old one; others stay. */
export function applyUpdate(d: Draft, set: Record<string, unknown>): Draft {
  const out = { ...d };
  if (typeof set.name === 'string') out.name = set.name.trim();
  if (typeof set.description === 'string') out.description = set.description.trim();
  if (set.backfillDays !== undefined) out.backfillDays = Number(set.backfillDays);
  if (set.countries !== undefined) out.countries = strs(set.countries).map((c) => c.toUpperCase());
  if (set.assumptions !== undefined) out.assumptions = strs(set.assumptions);
  if (set.areas !== undefined) {
    if (!Array.isArray(set.areas)) throw new Error('areas must be a list');
    out.areas = (set.areas as Record<string, unknown>[]).map((a) => ({
      id: String(a.id ?? ''),
      label: String(a.label ?? a.id ?? ''),
      lat: Number(a.lat),
      lon: Number(a.lon),
      radiusKm: Number(a.radiusKm),
      names: strs(a.names),
    }));
  }
  if (set.topics !== undefined) {
    if (!Array.isArray(set.topics)) throw new Error('topics must be a list');
    out.topics = (set.topics as Record<string, unknown>[]).map((t) => ({
      id: String(t.id ?? ''),
      label: String(t.label ?? t.id ?? ''),
      themes: strs(t.themes),
      orgs: strs(t.orgs),
      keywords: strs(t.keywords),
    }));
  }
  return out;
}

export function toConfig(d: Draft): { zones: ZonesConfig; markets: MarketsConfig } {
  return {
    zones: {
      coord_location_types: [3, 4],
      prefilter_country_codes: d.countries,
      zone_groups: Object.fromEntries(d.areas.map((a) => [a.id, [a.id]])),
      zones: Object.fromEntries(
        d.areas.map((a) => [a.id, { circle: { lat: a.lat, lon: a.lon, radius_km: a.radiusKm }, names: a.names, feature_ids: [] }]),
      ),
    },
    markets: {
      buckets: Object.fromEntries(
        d.topics.map((t) => [t.id, { themes: t.themes, orgs: t.orgs, keywords: t.keywords }]),
      ),
    },
  };
}

/** Everything wrong with the draft; empty = it can be created. */
export async function checkDraft(d: Draft): Promise<string[]> {
  const p: string[] = [];
  if (!d.name) p.push('name is missing');
  if (!d.areas.length) p.push('at least one area is needed');
  if (!d.topics.length) p.push('at least one topic is needed');
  if (!Number.isInteger(d.backfillDays) || d.backfillDays < 1 || d.backfillDays > MAX_BACKFILL_DAYS)
    p.push(`backfillDays must be a whole number from 1 to ${MAX_BACKFILL_DAYS}`);
  const seen = new Set<string>();
  for (const a of d.areas) {
    if (!ID.test(a.id)) p.push(`area id "${a.id}" must be snake_case`);
    if (seen.has(a.id)) p.push(`id "${a.id}" is used twice`);
    seen.add(a.id);
    if (!(Math.abs(a.lat) <= 90 && Math.abs(a.lon) <= 180)) p.push(`area ${a.id}: lat/lon out of range`);
    if (!(a.radiusKm >= 5 && a.radiusKm <= 2000)) p.push(`area ${a.id}: radiusKm must be 5-2000`);
    if (!a.names.length) p.push(`area ${a.id}: give at least one name`);
  }
  for (const t of d.topics) {
    if (!ID.test(t.id) || t.id === 'other') p.push(`topic id "${t.id}" must be snake_case and not "other"`);
    if (seen.has(t.id)) p.push(`id "${t.id}" is used twice`);
    seen.add(t.id);
    if (!t.themes.length && !t.orgs.length && !t.keywords.length)
      p.push(`topic ${t.id}: needs themes, orgs or keywords`);
  }
  const bad = await unknownThemes(d.topics.flatMap((t) => t.themes));
  if (bad.length) p.push(`not real GDELT theme codes: ${bad.join(', ')} (look them up with findThemes)`);
  const fips = new Set((await allCountries()).map((c) => c.fips));
  const badC = d.countries.filter((c) => !fips.has(c));
  if (badC.length) p.push(`not GDELT country codes: ${badC.join(', ')} (look them up with findCountries)`);
  if (!p.length) {
    try {
      const c = toConfig(d);
      buildRules(c.zones, c.markets);
    } catch (e) {
      p.push(`config rejected: ${(e as Error).message}`);
    }
  }
  return p;
}

/** Plain-language summary for approval, built by code from the draft (not written by the model). */
export async function summary(d: Draft): Promise<string> {
  const names = new Map((await allCountries()).map((c) => [c.fips, c.name]));
  const lines = [
    `Project: ${d.name}`,
    d.description && `What it watches: ${d.description}`,
    '',
    'Areas:',
    ...d.areas.map((a) => `  - ${a.label}: within ${a.radiusKm} km of ${a.lat}, ${a.lon}; matched by ${a.names.join(', ')}`),
    d.countries.length ? `Countries read: ${d.countries.map((c) => names.get(c) ?? c).join(', ')}` : '',
    '',
    'Topics:',
    ...d.topics.map((t) =>
      [
        `  - ${t.label}`,
        t.keywords.length ? `      words: ${t.keywords.join(', ')}` : '',
        t.orgs.length ? `      organisations: ${t.orgs.join(', ')}` : '',
        t.themes.length ? `      GDELT themes: ${t.themes.join(', ')}` : '',
      ]
        .filter(Boolean)
        .join('\n'),
    ),
    '',
    `History filled at start: ${d.backfillDays} days`,
    d.assumptions.length ? `\nAssumptions:\n${d.assumptions.map((a) => `  - ${a}`).join('\n')}` : '',
  ];
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}
