/**
 * Stages 2-4 of the relevance filter (stage 1 is classify()). See ./config.ts for the overview.
 * Pure: no I/O. Used by the fetch path (fetch/extract.ts) and by scripts/filter-report.ts.
 */
import { matchBuckets } from '../classify/classify';
import type { GkgRecord, Rules, Zone } from '../classify/classify';
import type { Stage } from './config';

/**
 * Stage 2. True if some zone has evidence better than "the country":
 *   - a GDELT location point (a city/landmark, not a country centroid) inside the zone's circle/buffer,
 *   - a GDELT FeatureID listed for the zone, or
 *   - a specific place name from the zone's name list (a name that is not itself a country)
 *     in a location name or in the title.
 */
export function hasSpecificLocation(
  rec: Pick<GkgRecord, 'title' | 'locations'>,
  zones: Zone[],
  rules: Rules,
): boolean {
  const title = rec.title || '';
  for (const z of zones) {
    if (z.specificNameRe?.test(title)) return true;
    for (const loc of rec.locations) {
      if (z.featureIds.size && z.featureIds.has(loc.feature_id)) return true;
      if (z.specificNameRe?.test(loc.name)) return true;
      if (
        loc.type !== 1 && // a country centroid is a country, wherever it falls
        rules.coordTypes.has(loc.type) &&
        loc.lat !== null &&
        loc.lon !== null &&
        !rules.coordExclude.has(loc.name.split(',')[0].trim().toLowerCase()) &&
        !rules.coordExcludeAdm1.has(loc.adm1) &&
        z.contains(loc.lat, loc.lon)
      )
        return true;
    }
  }
  return false;
}

/** Stage 3. */
export const isRoundup = (title: string, rules: Rules): boolean =>
  rules.filters.roundup.enabled && !!rules.roundupRe?.test(title || '');

/** Stage 4. */
export const hasSignal = (rec: GkgRecord, rules: Rules): boolean =>
  matchBuckets(rec, rules).size > 0;

/**
 * Run stages 2-4 on a record that passed stage 1. `zoneIds` are the zones stage 1 kept it for.
 * Returns the first stage that drops it, or null if it is kept.
 */
export function failedStage(
  rec: GkgRecord,
  zoneIds: Iterable<string>,
  rules: Rules,
): Exclude<Stage, 'location'> | null {
  const ids = new Set(zoneIds);
  const f = rules.filters;
  if (
    f.weakLocation.enabled &&
    !hasSpecificLocation(
      rec,
      rules.zones.filter((z) => ids.has(z.zoneId)),
      rules,
    )
  )
    return 'weak-location';
  if (isRoundup(rec.title, rules)) return 'roundup';
  if (f.topic.enabled && !hasSignal(rec, rules)) return 'topic';
  return null;
}

export type DropCounts = Record<Stage, number>;
export const noDrops = (): DropCounts => ({
  location: 0,
  'weak-location': 0,
  roundup: 0,
  topic: 0,
});

/** `kept N, dropped: location X, weak-location Y, roundup Z, topic W` */
export const dropLine = (kept: number, d: DropCounts): string =>
  `kept ${kept}, dropped: location ${d.location}, weak-location ${d['weak-location']}, roundup ${d.roundup}, topic ${d.topic}`;
