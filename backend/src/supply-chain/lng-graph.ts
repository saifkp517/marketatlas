/**
 * Static LNG supply-chain graph: the source of truth for which physical places
 * depend on which. Hand-maintained reference data, not computed.
 *
 *   gas field --feedgas--> liquefaction plant --corridor (via chokepoints)--> regas terminal
 *
 * Coordinates are approximate (good to a few km), for map pins and GDELT
 * proximity, not navigation.
 */

export type NodeKind = 'gas_field' | 'liquefaction' | 'chokepoint' | 'regas';

export interface LngNode {
  kind: NodeKind;
  name: string;
  country: string;
  lat: number;
  lon: number;
  /** Chokepoints only: one of the five major ones a disruption alert should watch. */
  major?: boolean;
  /** Regas only: the domestic grid or hub the terminal feeds. */
  grid?: string;
  /** Regas only: who burns the gas downstream. */
  sectors?: string[];
  note?: string;
}

const INDIA_WEST_GRID = 'HVJ Pipeline (GAIL) and Gujarat State Grid';
const INDIA_WEST_SECTORS = [
  'fertilizer (urea)',
  'city gas',
  'refineries',
  'ceramics and glass',
];
const INDIA_SOUTH_SECTORS = [
  'industrial manufacturing',
  'petrochemicals',
  'power',
];
const CHINA_GRID =
  'PipeChina: West-East Gas Pipeline and coastal provincial grids';
const CHINA_SECTORS = ['coastal manufacturing', 'urban heating', 'peak power'];
const JAPAN_SECTORS = ['gas-fired power (JERA)', 'city gas'];
const KOREA_GRID = 'KOGAS National Ring Main Pipeline';
const KOREA_SECTORS = [
  'power (KEPCO)',
  'semiconductors',
  'steel',
  'shipbuilding',
];
const NWE_GRID = 'TTF hub and German/Belgian/Dutch high-pressure grids';
const NWE_SECTORS = ['chemicals and industry', 'residential heating', 'power'];
const UK_GRID = 'UK National Transmission System (NBP hub)';
const UK_SECTORS = ['gas-fired power (CCGT)', 'residential heating'];
const ITALY_GRID = 'Snam Rete Gas national grid (PSV hub)';
const ITALY_SECTORS = [
  'northern Italian manufacturing',
  'power',
  'residential heating',
];

export const NODES = {
  // ── Upstream gas fields ──────────────────────────────────────────────
  north_field: {
    kind: 'gas_field',
    name: 'North Field',
    country: 'Qatar',
    lat: 26.5,
    lon: 51.8,
  },
  permian: {
    kind: 'gas_field',
    name: 'Permian Basin',
    country: 'USA',
    lat: 31.8,
    lon: -102.4,
  },
  haynesville: {
    kind: 'gas_field',
    name: 'Haynesville',
    country: 'USA',
    lat: 32.3,
    lon: -93.8,
  },
  eagle_ford: {
    kind: 'gas_field',
    name: 'Eagle Ford',
    country: 'USA',
    lat: 28.6,
    lon: -98.6,
  },
  gorgon_field: {
    kind: 'gas_field',
    name: 'Gorgon field',
    country: 'Australia',
    lat: -20.4,
    lon: 114.1,
  },
  jansz_io: {
    kind: 'gas_field',
    name: 'Jansz-Io',
    country: 'Australia',
    lat: -19.8,
    lon: 114.6,
  },
  wheatstone_field: {
    kind: 'gas_field',
    name: 'Wheatstone field',
    country: 'Australia',
    lat: -19.9,
    lon: 115.4,
  },
  browse: {
    kind: 'gas_field',
    name: 'Browse Basin',
    country: 'Australia',
    lat: -14.0,
    lon: 121.8,
  },
  surat_bowen: {
    kind: 'gas_field',
    name: 'Surat & Bowen Basins (coal seam gas)',
    country: 'Australia',
    lat: -26.6,
    lon: 149.2,
  },
  south_tambey: {
    kind: 'gas_field',
    name: 'South Tambey',
    country: 'Russia',
    lat: 71.1,
    lon: 72.0,
  },
  lunskoye: {
    kind: 'gas_field',
    name: 'Lunskoye',
    country: 'Russia',
    lat: 50.9,
    lon: 143.7,
  },
  piltun_astokhskoye: {
    kind: 'gas_field',
    name: 'Piltun-Astokhskoye',
    country: 'Russia',
    lat: 52.8,
    lon: 143.5,
  },
  central_luconia: {
    kind: 'gas_field',
    name: 'Central Luconia',
    country: 'Malaysia',
    lat: 4.8,
    lon: 112.5,
  },
  niger_delta: {
    kind: 'gas_field',
    name: 'Niger Delta',
    country: 'Nigeria',
    lat: 5.0,
    lon: 6.5,
  },

  // ── Liquefaction (export) plants ─────────────────────────────────────
  ras_laffan: {
    kind: 'liquefaction',
    name: 'Ras Laffan',
    country: 'Qatar',
    lat: 25.9,
    lon: 51.55,
  },
  das_island: {
    kind: 'liquefaction',
    name: 'Das Island',
    country: 'UAE',
    lat: 25.15,
    lon: 52.87,
  },
  qalhat: {
    kind: 'liquefaction',
    name: 'Qalhat (Oman LNG)',
    country: 'Oman',
    lat: 22.67,
    lon: 59.38,
    note: 'Outside Hormuz',
  },
  sabine_pass: {
    kind: 'liquefaction',
    name: 'Sabine Pass',
    country: 'USA',
    lat: 29.75,
    lon: -93.87,
  },
  corpus_christi: {
    kind: 'liquefaction',
    name: 'Corpus Christi',
    country: 'USA',
    lat: 27.88,
    lon: -97.27,
  },
  freeport: {
    kind: 'liquefaction',
    name: 'Freeport',
    country: 'USA',
    lat: 28.94,
    lon: -95.31,
  },
  cameron: {
    kind: 'liquefaction',
    name: 'Cameron',
    country: 'USA',
    lat: 30.03,
    lon: -93.33,
  },
  plaquemines: {
    kind: 'liquefaction',
    name: 'Plaquemines',
    country: 'USA',
    lat: 29.45,
    lon: -89.65,
  },
  gorgon_lng: {
    kind: 'liquefaction',
    name: 'Gorgon (Barrow Island)',
    country: 'Australia',
    lat: -20.8,
    lon: 115.4,
  },
  wheatstone_lng: {
    kind: 'liquefaction',
    name: 'Wheatstone (Onslow)',
    country: 'Australia',
    lat: -21.7,
    lon: 115.05,
  },
  nws_karratha: {
    kind: 'liquefaction',
    name: 'North West Shelf (Karratha)',
    country: 'Australia',
    lat: -20.59,
    lon: 116.78,
  },
  qclng: {
    kind: 'liquefaction',
    name: 'QCLNG (Curtis Island, Gladstone)',
    country: 'Australia',
    lat: -23.78,
    lon: 151.22,
  },
  aplng: {
    kind: 'liquefaction',
    name: 'APLNG (Curtis Island, Gladstone)',
    country: 'Australia',
    lat: -23.75,
    lon: 151.2,
  },
  glng: {
    kind: 'liquefaction',
    name: 'GLNG (Curtis Island, Gladstone)',
    country: 'Australia',
    lat: -23.8,
    lon: 151.24,
  },
  yamal_lng: {
    kind: 'liquefaction',
    name: 'Yamal LNG (Sabetta)',
    country: 'Russia',
    lat: 71.27,
    lon: 72.07,
  },
  sakhalin_2: {
    kind: 'liquefaction',
    name: 'Sakhalin-2 (Prigorodnoye)',
    country: 'Russia',
    lat: 46.62,
    lon: 142.9,
  },
  bintulu: {
    kind: 'liquefaction',
    name: 'Bintulu (Malaysia LNG)',
    country: 'Malaysia',
    lat: 3.27,
    lon: 113.07,
  },
  tangguh: {
    kind: 'liquefaction',
    name: 'Tangguh',
    country: 'Indonesia',
    lat: -2.43,
    lon: 133.13,
  },
  bontang: {
    kind: 'liquefaction',
    name: 'Bontang',
    country: 'Indonesia',
    lat: 0.1,
    lon: 117.48,
  },
  bonny: {
    kind: 'liquefaction',
    name: 'Bonny Island (NLNG)',
    country: 'Nigeria',
    lat: 4.42,
    lon: 7.17,
  },

  // ── Maritime chokepoints and passages ────────────────────────────────
  hormuz: {
    kind: 'chokepoint',
    name: 'Strait of Hormuz',
    country: 'Iran/Oman',
    lat: 26.57,
    lon: 56.25,
    major: true,
  },
  bab_el_mandeb: {
    kind: 'chokepoint',
    name: 'Bab el-Mandeb',
    country: 'Yemen/Djibouti',
    lat: 12.58,
    lon: 43.33,
    major: true,
  },
  suez: {
    kind: 'chokepoint',
    name: 'Suez Canal',
    country: 'Egypt',
    lat: 30.58,
    lon: 32.27,
    major: true,
  },
  malacca: {
    kind: 'chokepoint',
    name: 'Strait of Malacca',
    country: 'Malaysia/Indonesia/Singapore',
    lat: 2.5,
    lon: 101.4,
    major: true,
  },
  panama: {
    kind: 'chokepoint',
    name: 'Panama Canal',
    country: 'Panama',
    lat: 9.08,
    lon: -79.68,
    major: true,
  },
  sunda: {
    kind: 'chokepoint',
    name: 'Sunda Strait',
    country: 'Indonesia',
    lat: -6.0,
    lon: 105.75,
  },
  lombok: {
    kind: 'chokepoint',
    name: 'Lombok Strait',
    country: 'Indonesia',
    lat: -8.77,
    lon: 115.73,
  },
  makassar: {
    kind: 'chokepoint',
    name: 'Makassar Strait',
    country: 'Indonesia',
    lat: -2.0,
    lon: 118.0,
  },
  cape_good_hope: {
    kind: 'chokepoint',
    name: 'Cape of Good Hope',
    country: 'South Africa',
    lat: -34.36,
    lon: 18.47,
  },
  cape_horn: {
    kind: 'chokepoint',
    name: 'Cape Horn / Strait of Magellan',
    country: 'Chile/Argentina',
    lat: -55.98,
    lon: -67.27,
  },
  northern_sea_route: {
    kind: 'chokepoint',
    name: 'Northern Sea Route (Vilkitsky Strait)',
    country: 'Russia',
    lat: 77.9,
    lon: 104.0,
  },
  bering_strait: {
    kind: 'chokepoint',
    name: 'Bering Strait',
    country: 'Russia/USA',
    lat: 65.75,
    lon: -168.9,
  },

  // ── Regasification (import) terminals ────────────────────────────────
  dahej: {
    kind: 'regas',
    name: 'Dahej',
    country: 'India',
    lat: 21.7,
    lon: 72.53,
    grid: INDIA_WEST_GRID,
    sectors: INDIA_WEST_SECTORS,
  },
  hazira: {
    kind: 'regas',
    name: 'Hazira',
    country: 'India',
    lat: 21.09,
    lon: 72.64,
    grid: INDIA_WEST_GRID,
    sectors: INDIA_WEST_SECTORS,
  },
  dabhol: {
    kind: 'regas',
    name: 'Dabhol',
    country: 'India',
    lat: 17.55,
    lon: 73.16,
    grid: 'Dabhol-Bengaluru Pipeline',
    sectors: INDIA_SOUTH_SECTORS,
  },
  kochi: {
    kind: 'regas',
    name: 'Kochi',
    country: 'India',
    lat: 9.99,
    lon: 76.23,
    grid: 'Kochi-Mangaluru Pipeline',
    sectors: INDIA_SOUTH_SECTORS,
  },
  port_qasim: {
    kind: 'regas',
    name: 'Port Qasim',
    country: 'Pakistan',
    lat: 24.77,
    lon: 67.33,
  },
  moheshkhali: {
    kind: 'regas',
    name: 'Moheshkhali FSRU',
    country: 'Bangladesh',
    lat: 21.55,
    lon: 91.85,
  },
  al_zour: {
    kind: 'regas',
    name: 'Al-Zour',
    country: 'Kuwait',
    lat: 28.72,
    lon: 48.38,
  },
  dapeng: {
    kind: 'regas',
    name: 'Guangdong Dapeng (Shenzhen)',
    country: 'China',
    lat: 22.6,
    lon: 114.5,
    grid: CHINA_GRID,
    sectors: CHINA_SECTORS,
  },
  rudong: {
    kind: 'regas',
    name: 'Rudong (Jiangsu)',
    country: 'China',
    lat: 32.56,
    lon: 121.06,
    grid: CHINA_GRID,
    sectors: CHINA_SECTORS,
  },
  tianjin: {
    kind: 'regas',
    name: 'Tianjin',
    country: 'China',
    lat: 38.85,
    lon: 117.75,
    grid: CHINA_GRID,
    sectors: CHINA_SECTORS,
  },
  dalian: {
    kind: 'regas',
    name: 'Dalian',
    country: 'China',
    lat: 38.95,
    lon: 121.88,
    grid: CHINA_GRID,
    sectors: CHINA_SECTORS,
  },
  incheon: {
    kind: 'regas',
    name: 'Incheon',
    country: 'South Korea',
    lat: 37.4,
    lon: 126.6,
    grid: KOREA_GRID,
    sectors: KOREA_SECTORS,
  },
  pyeongtaek: {
    kind: 'regas',
    name: 'Pyeongtaek',
    country: 'South Korea',
    lat: 37.0,
    lon: 126.82,
    grid: KOREA_GRID,
    sectors: KOREA_SECTORS,
  },
  tongyeong: {
    kind: 'regas',
    name: 'Tongyeong',
    country: 'South Korea',
    lat: 34.82,
    lon: 128.48,
    grid: KOREA_GRID,
    sectors: KOREA_SECTORS,
  },
  futtsu: {
    kind: 'regas',
    name: 'Futtsu (Tokyo Bay)',
    country: 'Japan',
    lat: 35.3,
    lon: 139.8,
    grid: 'Tokyo Gas regional grid',
    sectors: JAPAN_SECTORS,
  },
  sodegaura: {
    kind: 'regas',
    name: 'Sodegaura (Tokyo Bay)',
    country: 'Japan',
    lat: 35.45,
    lon: 139.98,
    grid: 'Tokyo Gas regional grid',
    sectors: JAPAN_SECTORS,
  },
  himeji: {
    kind: 'regas',
    name: 'Himeji',
    country: 'Japan',
    lat: 34.77,
    lon: 134.65,
    grid: 'Osaka Gas regional grid',
    sectors: JAPAN_SECTORS,
  },
  chita: {
    kind: 'regas',
    name: 'Chita',
    country: 'Japan',
    lat: 34.98,
    lon: 136.85,
    grid: 'Toho Gas regional grid',
    sectors: JAPAN_SECTORS,
  },
  yung_an: {
    kind: 'regas',
    name: 'Yung-An',
    country: 'Taiwan',
    lat: 22.82,
    lon: 120.2,
  },
  gate: {
    kind: 'regas',
    name: 'Gate (Rotterdam)',
    country: 'Netherlands',
    lat: 51.97,
    lon: 4.04,
    grid: NWE_GRID,
    sectors: NWE_SECTORS,
  },
  zeebrugge: {
    kind: 'regas',
    name: 'Zeebrugge',
    country: 'Belgium',
    lat: 51.33,
    lon: 3.2,
    grid: NWE_GRID,
    sectors: NWE_SECTORS,
    note: 'Also a Yamal transshipment hub',
  },
  wilhelmshaven: {
    kind: 'regas',
    name: 'Wilhelmshaven',
    country: 'Germany',
    lat: 53.57,
    lon: 8.15,
    grid: NWE_GRID,
    sectors: NWE_SECTORS,
  },
  brunsbuttel: {
    kind: 'regas',
    name: 'Brunsbüttel',
    country: 'Germany',
    lat: 53.89,
    lon: 9.2,
    grid: NWE_GRID,
    sectors: NWE_SECTORS,
  },
  dunkirk: {
    kind: 'regas',
    name: 'Dunkirk',
    country: 'France',
    lat: 51.03,
    lon: 2.25,
  },
  montoir: {
    kind: 'regas',
    name: 'Montoir-de-Bretagne',
    country: 'France',
    lat: 47.3,
    lon: -2.15,
    note: 'Also a Yamal transshipment hub',
  },
  bilbao: {
    kind: 'regas',
    name: 'Bilbao',
    country: 'Spain',
    lat: 43.35,
    lon: -3.07,
  },
  sines: {
    kind: 'regas',
    name: 'Sines',
    country: 'Portugal',
    lat: 37.93,
    lon: -8.87,
  },
  swinoujscie: {
    kind: 'regas',
    name: 'Świnoujście',
    country: 'Poland',
    lat: 53.93,
    lon: 14.27,
  },
  isle_of_grain: {
    kind: 'regas',
    name: 'Isle of Grain',
    country: 'UK',
    lat: 51.45,
    lon: 0.72,
    grid: UK_GRID,
    sectors: UK_SECTORS,
  },
  south_hook: {
    kind: 'regas',
    name: 'South Hook (Milford Haven)',
    country: 'UK',
    lat: 51.7,
    lon: -5.1,
    grid: UK_GRID,
    sectors: UK_SECTORS,
  },
  dragon: {
    kind: 'regas',
    name: 'Dragon (Milford Haven)',
    country: 'UK',
    lat: 51.7,
    lon: -5.03,
    grid: UK_GRID,
    sectors: UK_SECTORS,
  },
  rovigo: {
    kind: 'regas',
    name: 'Adriatic LNG (Rovigo)',
    country: 'Italy',
    lat: 45.09,
    lon: 12.58,
    grid: ITALY_GRID,
    sectors: ITALY_SECTORS,
  },
  piombino: {
    kind: 'regas',
    name: 'Piombino',
    country: 'Italy',
    lat: 42.93,
    lon: 10.55,
    grid: ITALY_GRID,
    sectors: ITALY_SECTORS,
  },
  panigaglia: {
    kind: 'regas',
    name: 'Panigaglia',
    country: 'Italy',
    lat: 44.07,
    lon: 9.85,
    grid: ITALY_GRID,
    sectors: ITALY_SECTORS,
  },
  pecem: {
    kind: 'regas',
    name: 'Pecém',
    country: 'Brazil',
    lat: -3.54,
    lon: -38.81,
  },
  guanabara: {
    kind: 'regas',
    name: 'Guanabara Bay',
    country: 'Brazil',
    lat: -22.8,
    lon: -43.15,
  },
  escobar: {
    kind: 'regas',
    name: 'Escobar',
    country: 'Argentina',
    lat: -34.3,
    lon: -58.85,
  },
  quintero: {
    kind: 'regas',
    name: 'Quintero',
    country: 'Chile',
    lat: -32.78,
    lon: -71.52,
  },
  mejillones: {
    kind: 'regas',
    name: 'Mejillones',
    country: 'Chile',
    lat: -23.08,
    lon: -70.4,
  },
} as const satisfies Record<string, LngNode>;

export type NodeId = keyof typeof NODES;

/**
 * Names a headline or GDELT location uses for a node: matched as whole words, case-insensitive,
 * against the title, V2Locations names and V2Organizations. Only the nodes GDELT filtering tracks
 * (liquefaction, chokepoints, regas) have them. Ambiguous place names ("Gate", "Chita", "Cameron")
 * only appear in a specific form ("Cameron LNG").
 */
export const NODE_ALIASES: Partial<Record<NodeId, string[]>> = {
  ras_laffan: ['Ras Laffan'],
  das_island: ['Das Island'],
  qalhat: ['Qalhat', 'Oman LNG'],
  sabine_pass: ['Sabine Pass'],
  corpus_christi: ['Corpus Christi LNG', 'Corpus Christi Liquefaction'],
  freeport: ['Freeport LNG'],
  cameron: ['Cameron LNG'],
  plaquemines: ['Plaquemines LNG'],
  gorgon_lng: ['Gorgon LNG', 'Barrow Island'],
  wheatstone_lng: ['Wheatstone LNG'],
  nws_karratha: ['North West Shelf', 'Karratha'],
  qclng: ['QCLNG', 'Queensland Curtis LNG', 'Curtis Island'],
  aplng: ['APLNG', 'Australia Pacific LNG', 'Curtis Island'],
  glng: ['GLNG', 'Gladstone LNG', 'Curtis Island'],
  yamal_lng: ['Yamal LNG', 'Sabetta'],
  sakhalin_2: ['Sakhalin-2', 'Prigorodnoye'],
  bintulu: ['Bintulu', 'Malaysia LNG'],
  tangguh: ['Tangguh'],
  bontang: ['Bontang', 'Badak LNG'],
  bonny: ['Bonny Island', 'Nigeria LNG', 'NLNG'],

  hormuz: ['Hormuz'],
  bab_el_mandeb: ['Bab el-Mandeb', 'Bab al-Mandab', 'Bab al-Mandeb'],
  suez: ['Suez Canal'],
  malacca: ['Strait of Malacca', 'Straits of Malacca', 'Malacca Strait'],
  panama: ['Panama Canal'],
  sunda: ['Sunda Strait'],
  lombok: ['Lombok Strait'],
  makassar: ['Makassar Strait'],
  cape_good_hope: ['Cape of Good Hope'],
  cape_horn: ['Cape Horn', 'Strait of Magellan', 'Magellan Strait'],
  northern_sea_route: ['Northern Sea Route'],
  bering_strait: ['Bering Strait'],

  dahej: ['Dahej'],
  hazira: ['Hazira'],
  dabhol: ['Dabhol'],
  kochi: ['Kochi LNG', 'Puthuvypeen'],
  port_qasim: ['Port Qasim'],
  moheshkhali: ['Moheshkhali', 'Maheshkhali'],
  al_zour: ['Al-Zour'],
  dapeng: ['Dapeng'],
  rudong: ['Rudong'],
  tianjin: ['Tianjin LNG'],
  dalian: ['Dalian LNG'],
  incheon: ['Incheon LNG'],
  pyeongtaek: ['Pyeongtaek LNG'],
  tongyeong: ['Tongyeong LNG'],
  futtsu: ['Futtsu'],
  sodegaura: ['Sodegaura'],
  himeji: ['Himeji LNG'],
  chita: ['Chita LNG'],
  yung_an: ['Yung-An', 'Yongan LNG'],
  gate: ['Gate terminal', 'Gate LNG'],
  zeebrugge: ['Zeebrugge'],
  wilhelmshaven: ['Wilhelmshaven'],
  brunsbuttel: ['Brunsbüttel', 'Brunsbuettel', 'Brunsbuttel'],
  dunkirk: ['Dunkirk LNG', 'Dunkerque LNG'],
  montoir: ['Montoir'],
  bilbao: ['Bilbao LNG', 'Bahia de Bizkaia Gas'],
  sines: ['Sines LNG', 'Sines terminal'],
  swinoujscie: ['Świnoujście', 'Swinoujscie'],
  isle_of_grain: ['Isle of Grain', 'Grain LNG'],
  south_hook: ['South Hook'],
  dragon: ['Dragon LNG'],
  rovigo: ['Adriatic LNG', 'Rovigo LNG'],
  piombino: ['Piombino'],
  panigaglia: ['Panigaglia'],
  pecem: ['Pecém', 'Pecem'],
  guanabara: ['Guanabara Bay', 'Baía de Guanabara'],
  escobar: ['Escobar LNG'],
  quintero: ['Quintero'],
  mejillones: ['Mejillones'],
};

/**
 * Names that only count in a headline. GDELT geocodes "Red Sea" onto any Houthi story
 * (strikes on Riyadh, Saudi airports), so as a location it says nothing about shipping.
 */
export const NODE_TITLE_ALIASES: Partial<Record<NodeId, string[]>> = {
  bab_el_mandeb: ['Red Sea'],
};

/**
 * Companies that run a node, matched against V2Organizations. LNG-specific operators only:
 * broad companies (Shell, BP, Chevron, Petronas, Gazprom, Petrobras, Sempra, Uniper, Snam,
 * Vopak, Santos) would tie every earnings or Venezuela story to one terminal: on 2026-12-09
 * data every Chevron/Petronas hit was noise.
 */
export const NODE_OPERATORS: Partial<Record<NodeId, string[]>> = {
  ras_laffan: [
    'QatarEnergy',
    'Qatar Energy',
    'Qatargas',
    'RasGas',
    'Qatar Petroleum',
  ],
  das_island: ['ADNOC Gas'],
  qalhat: ['Oman LNG'],
  sabine_pass: ['Cheniere'],
  corpus_christi: ['Cheniere'],
  freeport: ['Freeport LNG'],
  cameron: ['Cameron LNG'],
  plaquemines: ['Venture Global'],
  nws_karratha: ['Woodside'],
  aplng: ['Origin Energy'],
  yamal_lng: ['Novatek'],
  sakhalin_2: ['Sakhalin Energy'],
  bontang: ['Badak'],
  bonny: ['Nigeria LNG', 'NLNG'],

  dahej: ['Petronet'],
  kochi: ['Petronet'],
  dabhol: ['Konkan LNG'],
  moheshkhali: ['Excelerate'],
  al_zour: ['KIPIC'],
  incheon: ['KOGAS', 'Korea Gas'],
  pyeongtaek: ['KOGAS', 'Korea Gas'],
  tongyeong: ['KOGAS', 'Korea Gas'],
  futtsu: ['JERA', 'Tokyo Gas'],
  sodegaura: ['JERA', 'Tokyo Gas'],
  himeji: ['Osaka Gas'],
  chita: ['JERA', 'Toho Gas'],
  gate: ['Gasunie'],
  zeebrugge: ['Fluxys'],
  wilhelmshaven: ['Deutsche Energy Terminal'],
  brunsbuttel: ['Deutsche Energy Terminal'],
  montoir: ['Elengy'],
  swinoujscie: ['Gaz-System'],
  rovigo: ['Adriatic LNG'],
  escobar: ['Enarsa'],
};

/** Gas field(s) → liquefaction plant(s) over a named onshore or subsea line. */
export interface FeedgasLink {
  from: NodeId[];
  to: NodeId[];
  pipeline: string;
  note?: string;
}

export const FEEDGAS: FeedgasLink[] = [
  {
    from: ['north_field'],
    to: ['ras_laffan'],
    pipeline: 'Subsea wet-gas trunklines',
  },
  {
    from: ['permian', 'haynesville', 'eagle_ford'],
    to: ['sabine_pass', 'corpus_christi', 'freeport', 'cameron', 'plaquemines'],
    pipeline:
      'Gulf Coast interstate pipelines (Creole Trail, Gillis, Corpus Christi Pipeline)',
  },
  {
    from: ['gorgon_field', 'jansz_io'],
    to: ['gorgon_lng'],
    pipeline: 'Subsea offshore trunklines',
  },
  {
    from: ['wheatstone_field'],
    to: ['wheatstone_lng'],
    pipeline: 'Subsea offshore trunklines',
  },
  {
    from: ['browse'],
    to: ['nws_karratha'],
    pipeline: 'Subsea offshore trunklines',
    note: 'Planned backfill, not yet flowing',
  },
  {
    from: ['surat_bowen'],
    to: ['qclng', 'aplng', 'glng'],
    pipeline: 'Underground transmission lines to Curtis Island',
  },
  {
    from: ['south_tambey'],
    to: ['yamal_lng'],
    pipeline: 'Onshore Arctic gathering lines',
  },
  {
    from: ['lunskoye', 'piltun_astokhskoye'],
    to: ['sakhalin_2'],
    pipeline: 'Trans-Sakhalin pipeline',
  },
  {
    from: ['central_luconia'],
    to: ['bintulu'],
    pipeline: 'Subsea offshore trunklines',
  },
  {
    from: ['niger_delta'],
    to: ['bonny'],
    pipeline: 'Gas Transmission System (GTS)',
  },
];

/** One way across the sea. `via` lists the chokepoints in sailing order; empty means open ocean. */
export interface SeaRoute {
  via: NodeId[];
  /** Extra sailing days each way versus the primary route, [min, max]. */
  extraDays?: [number, number];
  /** When this route is used instead of the primary. */
  when?: string;
  /** Cargo is moved ship-to-ship at these terminals before the onward leg. */
  transshipAt?: NodeId[];
}

/** Directed trade corridor: every `from` plant can ship to every `to` terminal. */
export interface Corridor {
  id: string;
  name: string;
  from: NodeId[];
  to: NodeId[];
  primary: SeaRoute;
  bypasses: SeaRoute[];
  note?: string;
}

const GULF_EXPORT: NodeId[] = ['ras_laffan', 'das_island'];
const USGC: NodeId[] = [
  'sabine_pass',
  'corpus_christi',
  'freeport',
  'cameron',
  'plaquemines',
];
const SOUTH_ASIA: NodeId[] = [
  'dahej',
  'hazira',
  'dabhol',
  'kochi',
  'port_qasim',
  'moheshkhali',
];
const INDIA: NodeId[] = ['dahej', 'hazira', 'dabhol', 'kochi'];
const CHINA: NodeId[] = ['dapeng', 'rudong', 'tianjin', 'dalian'];
const NE_ASIA: NodeId[] = [
  ...CHINA,
  'incheon',
  'pyeongtaek',
  'tongyeong',
  'futtsu',
  'sodegaura',
  'himeji',
  'chita',
  'yung_an',
];
const EUROPE_FROM_GULF: NodeId[] = [
  'rovigo',
  'piombino',
  'panigaglia',
  'zeebrugge',
  'isle_of_grain',
  'gate',
  'swinoujscie',
];
const EUROPE_FROM_USGC: NodeId[] = [
  'gate',
  'zeebrugge',
  'wilhelmshaven',
  'brunsbuttel',
  'dunkirk',
  'montoir',
  'bilbao',
  'south_hook',
  'dragon',
];

export const CORRIDORS: Corridor[] = [
  // ── Middle East ──────────────────────────────────────────────────────
  {
    id: 'gulf_south_asia',
    name: 'Persian Gulf → South Asia',
    from: GULF_EXPORT,
    to: SOUTH_ASIA,
    primary: { via: ['hormuz'] },
    bypasses: [],
  },
  {
    id: 'oman_south_asia',
    name: 'Oman → South Asia',
    from: ['qalhat'],
    to: SOUTH_ASIA,
    primary: { via: [] },
    bypasses: [],
    note: 'Qalhat sits outside Hormuz',
  },
  {
    id: 'qatar_kuwait',
    name: 'Qatar → Kuwait (intra-Gulf)',
    from: ['ras_laffan'],
    to: ['al_zour'],
    primary: { via: [] },
    bypasses: [],
    note: 'Stays inside the Persian Gulf',
  },
  {
    id: 'gulf_ne_asia',
    name: 'Persian Gulf → Northeast Asia',
    from: GULF_EXPORT,
    to: NE_ASIA,
    primary: { via: ['hormuz', 'malacca'] },
    bypasses: [
      {
        via: ['hormuz', 'sunda'],
        extraDays: [1.5, 3],
        when: 'Malacca closed or congested',
      },
      {
        via: ['hormuz', 'lombok'],
        extraDays: [1.5, 3],
        when: 'Malacca closed or congested',
      },
    ],
  },
  {
    id: 'gulf_europe',
    name: 'Persian Gulf → Europe',
    from: GULF_EXPORT,
    to: EUROPE_FROM_GULF,
    primary: { via: ['hormuz', 'bab_el_mandeb', 'suez'] },
    bypasses: [
      {
        via: ['hormuz', 'cape_good_hope'],
        extraDays: [10, 14],
        when: 'Red Sea unsafe',
      },
    ],
  },

  // ── US Gulf Coast ────────────────────────────────────────────────────
  {
    id: 'usgc_europe',
    name: 'US Gulf Coast → Europe',
    from: USGC,
    to: EUROPE_FROM_USGC,
    primary: { via: [] },
    bypasses: [],
    note: 'Largest transatlantic LNG route, open North Atlantic',
  },
  {
    id: 'usgc_ne_asia',
    name: 'US Gulf Coast → Northeast Asia',
    from: USGC,
    to: NE_ASIA,
    primary: { via: ['panama'] },
    bypasses: [
      {
        via: ['cape_good_hope', 'malacca'],
        extraDays: [11, 15],
        when: 'Panama congested or drought-restricted',
      },
      { via: ['cape_horn'], when: 'Panama congested or drought-restricted' },
    ],
  },
  {
    id: 'usgc_sa_east',
    name: 'US Gulf Coast → East Coast South America',
    from: USGC,
    to: ['pecem', 'guanabara', 'escobar'],
    primary: { via: [] },
    bypasses: [],
  },
  {
    id: 'usgc_sa_west',
    name: 'US Gulf Coast → West Coast South America',
    from: USGC,
    to: ['quintero', 'mejillones'],
    primary: { via: ['panama'] },
    bypasses: [],
  },

  // ── Asia-Pacific ─────────────────────────────────────────────────────
  {
    id: 'west_australia_ne_asia',
    name: 'Western Australia → Northeast Asia',
    from: ['gorgon_lng', 'wheatstone_lng', 'nws_karratha'],
    to: NE_ASIA,
    primary: { via: ['lombok', 'makassar'] },
    bypasses: [],
  },
  {
    id: 'east_australia_ne_asia',
    name: 'Eastern Australia (Gladstone) → Northeast Asia',
    from: ['qclng', 'aplng', 'glng'],
    to: NE_ASIA,
    primary: { via: [] },
    bypasses: [],
    note: 'Open Coral Sea and Western Pacific',
  },
  {
    id: 'sea_ne_asia',
    name: 'Malaysia & Indonesia → Northeast Asia',
    from: ['bintulu', 'tangguh', 'bontang'],
    to: NE_ASIA,
    primary: { via: [] },
    bypasses: [],
    note: 'South China Sea; Bontang sits on the Makassar Strait',
  },
  {
    id: 'sakhalin_ne_asia',
    name: 'Sakhalin-2 → Northeast Asia',
    from: ['sakhalin_2'],
    to: NE_ASIA,
    primary: { via: [] },
    bypasses: [],
    note: 'Sea of Japan / La Pérouse Strait, 1-3 days sailing',
  },

  // ── West Africa & Russian Arctic ─────────────────────────────────────
  {
    id: 'nigeria_europe',
    name: 'Nigeria → Southwest Europe',
    from: ['bonny'],
    to: ['bilbao', 'montoir', 'sines'],
    primary: { via: [] },
    bypasses: [],
  },
  {
    id: 'nigeria_india',
    name: 'Nigeria → India',
    from: ['bonny'],
    to: INDIA,
    primary: { via: ['cape_good_hope'] },
    bypasses: [],
  },
  {
    id: 'nigeria_china',
    name: 'Nigeria → China',
    from: ['bonny'],
    to: CHINA,
    primary: { via: ['cape_good_hope', 'malacca'] },
    bypasses: [],
  },
  {
    id: 'yamal_europe',
    name: 'Yamal → Europe',
    from: ['yamal_lng'],
    to: ['zeebrugge', 'montoir', 'gate', 'dunkirk'],
    primary: { via: [] },
    bypasses: [],
    note: 'Barents Sea, ice-class carriers',
  },
  {
    id: 'yamal_asia',
    name: 'Yamal → Northeast Asia',
    from: ['yamal_lng'],
    to: ['dapeng', 'rudong', 'futtsu', 'sodegaura'],
    primary: {
      via: ['cape_good_hope', 'malacca'],
      transshipAt: ['zeebrugge', 'montoir'],
      when: 'Winter (year-round)',
    },
    bypasses: [
      {
        via: ['northern_sea_route', 'bering_strait'],
        when: 'Summer ice-free window',
      },
    ],
  },
];
