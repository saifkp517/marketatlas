/**
 * GDELT V2Themes for the LNG supply chain, as fnmatch globs (`*` = anything).
 * Checked against real GKG files (2026-12-09): MANMADE_DISASTER, NATURAL_DISASTER, FIRE,
 * EXPLOSION, EXTREME_WEATHER and DROUGHT never occur bare, only as prefixes
 * (NATURAL_DISASTER_DROUGHT, MANMADE_DISASTER_GAS_EXPLOSION, DISASTER_FIRE), so they are globs.
 * WB port codes are matched as a whole word: a bare *PORTS* would also take WB_1804_AIRPORTS.
 */
import type { MetadataConfig } from '../pipeline/metadata/filter';

/** Group A: what the story is about (energy, gas, maritime). */
export const DOMAIN_THEMES = [
  'ENV_NATURALGAS',
  'ENV_OIL',
  'ECON_OILPRICE',
  'FUELPRICES',
  'WB_*NATURAL_GAS*',
  'WB_*OIL_AND_GAS*',
  'MARITIME',
  'MARITIME_INCIDENT*',
  'MARITIME_PIRACY',
  'WB_*MARITIME*',
  'WB_*_PORTS',
  'WB_*_PORTS_*',
  'WB_*WATERWAYS*',
];

/** Group B: what happened (conflict, outages, weather). */
export const DISRUPTION_THEMES = [
  'BLOCKADE',
  'SANCTIONS',
  'MILITARY',
  'TERROR',
  'ARMEDCONFLICT',
  'SEIZE',
  'STRIKE',
  'PROTEST',
  'POWER_OUTAGE',
  'MANMADE_DISASTER_*',
  'DISASTER_FIRE',
  'NATURAL_DISASTER_*',
  'CRISISLEX_C07_SAFETY',
];

/** Tier 1 override: title, URL or V2Organizations names LNG outright. */
export const LNG_KEYWORDS = [
  'LNG',
  'liquefied natural gas',
  'regasification',
  'liquefaction',
  'FSRU',
];

/** project_config.metadata for an LNG supply-chain project. */
export const LNG_METADATA_CONFIG: MetadataConfig = {
  domain_themes: DOMAIN_THEMES,
  disruption_themes: DISRUPTION_THEMES,
  keywords: LNG_KEYWORDS,
};
