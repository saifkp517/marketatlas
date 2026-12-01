import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';

/** The sample's config: one zone, plus the shipping signal buckets from config/markets.yaml. */
export function sampleConfig() {
  const dir = process.env.SOURCE_CONFIG_DIR ?? join(__dirname, '../config');
  const markets = parse(
    readFileSync(join(dir, 'markets.yaml'), 'utf8'),
  ) as Record<string, unknown>;
  const base = parse(readFileSync(join(dir, 'zones.yaml'), 'utf8')) as Record<
    string,
    unknown
  >;
  const zones = {
    coord_location_types: base.coord_location_types,
    coord_exclude_places: base.coord_exclude_places,
    coord_exclude_adm1: base.coord_exclude_adm1,
    // GDELT uses FIPS country codes: IR Iran, AE/TC United Arab Emirates (as in config/zones.yaml),
    // MU Oman.
    prefilter_country_codes: ['IR', 'AE', 'TC', 'MU'],
    zone_groups: { hormuz: ['hormuz_core'] },
    zones: {
      hormuz_core: {
        circle: { lat: 26.57, lon: 56.25, radius_km: 150 },
        names: [
          'Strait of Hormuz',
          'Hormuz',
          'Bandar Abbas',
          'Fujairah',
          'Khor Fakkan',
          'Musandam',
        ],
        feature_ids: [],
      },
    },
  };
  return {
    zones,
    markets: { buckets: (markets as { buckets: object }).buckets },
  };
}
