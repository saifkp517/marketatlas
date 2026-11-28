/**
 * Relevance filter settings. An article is kept only if it passes every stage, in order:
 *
 *   1. location        the zone match in classify.ts (circle/buffer, place names, country prefilter)
 *   2. weak-location   country-level evidence alone is not enough: needs an in-zone GDELT point
 *                      or a specific place name from the zone's name list
 *   3. roundup         generic digest titles ("News in Brief", "Live updates", ...) are dropped
 *   4. topic           must match at least one of the project's signal buckets
 *
 * Defaults are all on. A project overrides any of it under `filters` in its markets config:
 *
 *   filters:
 *     weak_location: { enabled: true, extra_country_names: [Gaza Strip] }
 *     roundup:       { enabled: true, phrases: [news in brief, ...] }   # phrases replace the defaults
 *     topic:         { enabled: false }                                 # e.g. a broad "general news" project
 *
 * A config without `filters` (every project made before this existed) gets the defaults.
 * Stage 1 is the classifier itself and has no switch.
 */
import { normName } from './countries';

export const STAGES = [
  'location',
  'weak-location',
  'roundup',
  'topic',
] as const;
export type Stage = (typeof STAGES)[number];

export const DEFAULT_ROUNDUP_PHRASES: readonly string[] = [
  'news in brief',
  'morning briefing',
  'evening briefing',
  'live updates',
  'live:',
  'what to know',
  'top stories',
  'headlines',
  'daily digest',
  'week in review',
];

export interface FilterSettings {
  weakLocation: { enabled: boolean; extraCountryNames: string[] };
  roundup: { enabled: boolean; phrases: string[] };
  topic: { enabled: boolean };
}

export const DEFAULT_FILTERS: FilterSettings = {
  weakLocation: { enabled: true, extraCountryNames: [] },
  roundup: { enabled: true, phrases: [...DEFAULT_ROUNDUP_PHRASES] },
  topic: { enabled: true },
};

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

function bool(v: unknown, dflt: boolean, where: string): boolean {
  if (v === undefined || v === null) return dflt;
  if (typeof v !== 'boolean') throw new Error(`${where} must be true or false`);
  return v;
}

function strings(v: unknown, dflt: string[], where: string): string[] {
  if (v === undefined || v === null) return dflt;
  if (!Array.isArray(v) || v.some((x) => typeof x !== 'string'))
    throw new Error(`${where} must be a list of text`);
  return (v as string[]).map((s) => s.trim()).filter(Boolean);
}

function section(raw: Record<string, unknown>, key: string) {
  const v = raw[key];
  if (v === undefined || v === null) return {};
  if (!isObj(v)) throw new Error(`filters.${key} must be an object`);
  return v;
}

/** Fill the defaults in under whatever the project set. Throws on a wrongly typed value. */
export function resolveFilters(raw: unknown): FilterSettings {
  if (raw === undefined || raw === null)
    return structuredClone(DEFAULT_FILTERS);
  if (!isObj(raw)) throw new Error('filters must be an object');
  const w = section(raw, 'weak_location');
  const r = section(raw, 'roundup');
  const t = section(raw, 'topic');
  const d = DEFAULT_FILTERS;
  return {
    weakLocation: {
      enabled: bool(
        w.enabled,
        d.weakLocation.enabled,
        'filters.weak_location.enabled',
      ),
      extraCountryNames: strings(
        w.extra_country_names,
        [],
        'filters.weak_location.extra_country_names',
      ).map(normName),
    },
    roundup: {
      enabled: bool(r.enabled, d.roundup.enabled, 'filters.roundup.enabled'),
      phrases: strings(r.phrases, d.roundup.phrases, 'filters.roundup.phrases'),
    },
    topic: {
      enabled: bool(t.enabled, d.topic.enabled, 'filters.topic.enabled'),
    },
  };
}
