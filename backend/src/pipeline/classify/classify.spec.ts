/** Port of source/tests/test_classify.py: hand-written GKG 2.1 rows. */
import * as C from './classify';
import { resolve } from 'node:path';

// The yaml files in backend/config are test data only; real configs live per project.
const CONFIG_DIR = resolve(__dirname, '../../../config');

const rules = C.loadRules(CONFIG_DIR);

function gkgRow(
  o: Partial<
    Record<
      | 'rid'
      | 'date'
      | 'source'
      | 'url'
      | 'themes'
      | 'locations'
      | 'orgs'
      | 'tone'
      | 'amounts'
      | 'translation'
      | 'title',
      string
    >
  > = {},
) {
  const cols = Array(27).fill('');
  cols[0] = o.rid ?? '20260413120000-1';
  cols[1] = o.date ?? '20260413120000';
  cols[2] = '1';
  cols[3] = o.source ?? 'example.com';
  cols[4] = o.url ?? 'https://example.com/news/story';
  cols[8] = o.themes ?? '';
  cols[10] = o.locations ?? '';
  cols[14] = o.orgs ?? '';
  cols[15] = o.tone ?? '-3.5,1,4.5,5.5,20,0,300';
  cols[24] = o.amounts ?? '';
  cols[25] = o.translation ?? '';
  cols[26] = o.title ? `<PAGE_TITLE>${o.title}</PAGE_TITLE>` : '';
  return cols.join('\t');
}

const loc = (
  typ: number,
  name: string,
  cc: string,
  adm1: string,
  lat: number,
  lon: number,
  fid = '-1',
  off = 10,
) => `${typ}#${name}#${cc}#${adm1}##${lat}#${lon}#${fid}#${off}`;

const BANDAR_ABBAS = loc(
  4,
  'Bandar Abbas, Hormozgan, Iran',
  'IR',
  'IR11',
  27.1832,
  56.2666,
  '-3055205',
);
const IRAN_COUNTRY = loc(1, 'Iran', 'IR', 'IR', 32, 53, 'IR');
const YEMEN_COUNTRY = loc(1, 'Yemen', 'YM', 'YM', 15.5, 47.5, 'YM');
const MARIB = loc(
  4,
  'Marib, Marib, Yemen',
  'YM',
  'YM14',
  15.4629,
  45.3253,
  '-1',
);
const HURGHADA = loc(
  4,
  'Hurghada, Al Bahr al Ahmar, Egypt',
  'EG',
  'EG26',
  27.2574,
  33.8129,
  '-290994',
);
const MUMBAI = loc(
  4,
  'Nhava Sheva, Maharashtra, India',
  'IN',
  'IN16',
  18.95,
  72.95,
  '-1',
);
const ARABIAN_SEA_PT = loc(
  4,
  'Some Island, India',
  'IN',
  'IN00',
  15.0,
  65.0,
  '-1',
);
const CAIRO = loc(
  4,
  'Cairo, Al Qahirah, Egypt',
  'EG',
  'EG11',
  30.05,
  31.25,
  '-290692',
);
const DUBAI = loc(
  4,
  'Dubai, Dubayy, United Arab Emirates',
  'AE',
  'AE03',
  25.2522,
  55.28,
  '-782831',
);
const HORMUZ_TITLE = 'Shipping through the Strait of Hormuz resumes';

const rec = (o: Parameters<typeof gkgRow>[0]) => C.parseLine(gkgRow(o))!;
const zonesOf = (o: Parameters<typeof gkgRow>[0]) =>
  C.matchZones(rec(o), rules);
const bucketsOf = (o: Parameters<typeof gkgRow>[0]) =>
  C.matchBuckets(rec(o), rules);
const rowsOf = (o: Parameters<typeof gkgRow>[0]) =>
  C.classifyLine(gkgRow(o), rules);
const set = <T>(xs: Iterable<T>) => new Set(xs);

describe('parsing', () => {
  it('parses fields', () => {
    const r = rec({
      themes: 'MARITIME,10;ENV_OIL,20;MARITIME,50',
      orgs: 'opec,5;opec,9',
      locations: BANDAR_ABBAS,
      title: 'Oil &amp; tankers',
      translation: 'srclc:fas;eng:GT-FAS 1.0',
    });
    expect(r.gkg_record_id).toBe('20260413120000-1');
    expect(r.ts!.getUTCFullYear()).toBe(2026);
    expect(r.ts!.getUTCHours()).toBe(12);
    expect(r.themes).toEqual(set(['MARITIME', 'ENV_OIL']));
    expect(r.orgs).toEqual(['opec']);
    expect(r.tone).toBe(-3.5);
    expect(r.translated).toBe(true);
    expect(r.title).toBe('Oil & tankers');
    expect(r.locations[0].type).toBe(4);
    expect(r.locations[0].feature_id).toBe('-3055205');
  });
  it('short row is null', () => expect(C.parseLine('a\tb\tc')).toBeNull());
  it('url slug', () =>
    expect(C.urlSlug('https://x.com/world/iran-seizes_tanker.html?x=1')).toBe(
      'world iran seizes tanker',
    ));
  it('dedup key collapses reprints', () => {
    const a = C.dedupKey(
      'Iran seizes two container ships near Hormuz - Reuters',
    );
    const b = C.dedupKey(
      'Iran Seizes Two Container Ships Near Hormuz | The National',
    );
    const c = C.dedupKey('Iran seizes two container ships near Hormuz!');
    expect(a).toBe(b);
    expect(b).toBe(c);
    expect(C.dedupKey('', 'https://a/b')).not.toBe(
      C.dedupKey('', 'https://a/c'),
    );
  });
});

describe('geo', () => {
  it('haversine known distance', () => {
    const d = C.haversineKm(25.2048, 55.2708, 24.4539, 54.3773);
    expect(d).toBeGreaterThan(115);
    expect(d).toBeLessThan(135);
  });
  it('point to polyline', () => {
    const line = [
      [32.55, 29.95],
      [38.1, 24.1],
    ];
    expect(C.pointToPolylineKm(29.95, 32.55, line)).toBeLessThan(0.01);
    expect(C.pointToPolylineKm(29.95, 34.0, line)).toBeGreaterThan(50);
  });
  it('polygon covers, boundary included', () => {
    const sq = [
      [0, 0],
      [10, 0],
      [10, 10],
      [0, 10],
    ];
    expect(C.polygonCovers(sq, 5, 5)).toBe(true);
    expect(C.polygonCovers(sq, 10, 5)).toBe(true);
    expect(C.polygonCovers(sq, 11, 5)).toBe(false);
  });
});

describe('zones', () => {
  it('coordinate match city', () =>
    expect(
      zonesOf({ locations: BANDAR_ABBAS, title: 'Port news' }).get(
        'hormuz_core',
      ),
    ).toBe(false));
  it('country centroid ignored', () =>
    expect(
      zonesOf({
        locations: [IRAN_COUNTRY, YEMEN_COUNTRY].join(';'),
        title: 'Talks',
      }).size,
    ).toBe(0));
  it('inland city not matched', () =>
    expect(zonesOf({ locations: MARIB, title: 'Marib protest' }).size).toBe(0));
  it('title name match', () =>
    expect(
      zonesOf({ locations: IRAN_COUNTRY, title: HORMUZ_TITLE }).has(
        'hormuz_core',
      ),
    ).toBe(true));
  it('name variants', () =>
    expect(
      zonesOf({ title: 'Vessel attacked near Bab al Mandab' }).has(
        'bab_el_mandeb',
      ),
    ).toBe(true));
  it('pg_general name only', () => {
    expect(
      set(zonesOf({ title: 'Tensions rise in the Persian Gulf' }).keys()),
    ).toEqual(set(['pg_general']));
    expect(rules.zoneGroup.get('pg_general')).toBe('persian_gulf');
  });
});

describe('buckets', () => {
  it('themes, orgs, keywords', () => {
    const b = bucketsOf({
      themes: 'ENV_OIL,1;MARITIME,2;WB_1913_SOIL_MANAGEMENT,3',
      orgs: 'Revolutionary Guard,4;Maersk,9',
      title: 'Brent jumps as IRGC seizes tanker; war risk premiums climb',
    });
    for (const k of ['risk', 'crude_refined', 'shipping_insurance'])
      expect(b.has(k)).toBe(true);
    expect(b.get('crude_refined')!.matched_themes).not.toContain(
      'WB_1913_SOIL_MANAGEMENT',
    );
    expect(b.get('crude_refined')!.matched_themes).toContain('ENV_OIL');
    expect(b.get('crude_refined')!.matched_keywords).toContain('Brent');
    expect(b.get('risk')!.matched_orgs).toContain('Revolutionary Guard');
    expect(b.get('shipping_insurance')!.matched_orgs).toContain('Maersk');
    expect(b.get('shipping_insurance')!.matched_keywords).toContain('war risk');
  });
  it('lng WB_507 needs keyword', () => {
    expect(
      bucketsOf({
        themes: 'WB_507_ENERGY_AND_EXTRACTIVES,1',
        title: 'Ministry reshuffle',
      }).has('lng_gas'),
    ).toBe(false);
    const m = bucketsOf({
      themes: 'WB_507_ENERGY_AND_EXTRACTIVES,1',
      title: 'Qatar LNG cargoes delayed',
    }).get('lng_gas')!;
    expect(m.matched_themes).toContain('WB_507_ENERGY_AND_EXTRACTIVES');
    expect(m.matched_keywords).toContain('LNG');
  });
  it('strict tokens', () => {
    expect(
      bucketsOf({ title: 'Interactive map of the region' }).has(
        'fertilizer_agri',
      ),
    ).toBe(false);
    expect(
      bucketsOf({ title: 'India DAP imports slow' }).get('fertilizer_agri')!
        .matched_keywords,
    ).toContain('DAP');
    expect(
      bucketsOf({ title: 'IRAN NAMES ONE NEW COMMANDER' }).has(
        'shipping_insurance',
      ),
    ).toBe(false);
    expect(
      bucketsOf({
        url: 'https://x.com/ais-signals-vessel-dark',
        title: 'Ships go dark',
      }).get('shipping_insurance')!.matched_keywords,
    ).toContain('AIS');
  });
  it('keyword from url slug', () =>
    expect(
      bucketsOf({
        url: 'https://x.com/2026/04/urea-prices-surge',
        title: '',
      }).get('fertilizer_agri')!.matched_keywords,
    ).toContain('urea'));
  it('generic crisislex is not risk', () => {
    expect(
      bucketsOf({
        themes: 'CRISISLEX_CRISISLEXREC,1;CRISISLEX_C07_SAFETY,2',
        title: 'Weather update',
      }).has('risk'),
    ).toBe(false);
    expect(
      bucketsOf({ themes: 'CRISISLEX_T03_DEAD,1', title: 'Update' }).has(
        'risk',
      ),
    ).toBe(true);
  });
  it('broad themes need keyword', () => {
    expect(
      bucketsOf({
        themes:
          'WB_507_ENERGY_AND_EXTRACTIVES,1;WB_435_AGRICULTURE_AND_FOOD_SECURITY,2;WB_337_INSURANCE,3',
        title: 'Ministry announces budget',
      }).size,
    ).toBe(0);
    const b = bucketsOf({
      themes: 'WB_507_ENERGY_AND_EXTRACTIVES,1;WB_337_INSURANCE,3',
      title: 'Refinery output and war risk insurance',
    });
    expect(b.get('crude_refined')!.matched_themes).toContain(
      'WB_507_ENERGY_AND_EXTRACTIVES',
    );
    expect(b.get('shipping_insurance')!.matched_themes).toContain(
      'WB_337_INSURANCE',
    );
  });
});

describe('classify', () => {
  it('rows are zone x bucket', () => {
    const rows = rowsOf({
      locations: BANDAR_ABBAS,
      themes: 'ENV_OIL,1;MILITARY,2',
      title: 'Tanker seized off Bandar Abbas',
    });
    const pairs = set(rows.map((r) => `${r.zone}/${r.market_bucket}`));
    expect(pairs.has('hormuz_core/risk')).toBe(true);
    expect(pairs.has('hormuz_core/crude_refined')).toBe(true);
    expect(
      rows
        .filter((r) => r.zone === 'hormuz_core')
        .every((r) => r.zone_group === 'hormuz'),
    ).toBe(true);
    expect(set(rows.map((r) => r.dedup_key)).size).toBe(1);
  });
  it('other bucket', () => {
    const rows = rowsOf({
      locations: BANDAR_ABBAS,
      title: 'Local football final',
    });
    expect(rows.length).toBeGreaterThan(0);
    expect(set(rows.map((r) => r.market_bucket))).toEqual(set(['other']));
  });
  it('arabian sea lane is conditional', () => {
    expect(
      rowsOf({ locations: ARABIAN_SEA_PT, title: 'Cyclone weakens' }),
    ).toEqual([]);
    expect(
      set(
        rowsOf({
          locations: ARABIAN_SEA_PT,
          title: 'Cyclone delays tanker loadings',
        }).map((r) => r.zone),
      ),
    ).toEqual(set(['arabian_sea_lane']));
    expect(rowsOf({ title: 'Arabian Sea fishing season opens' })).toEqual([]);
  });
  it('red sea collision', () => {
    expect(
      rowsOf({ locations: HURGHADA, title: 'Hurghada hotels fully booked' }),
    ).toEqual([]);
    expect(
      set(
        rowsOf({
          locations: HURGHADA,
          themes: 'MARITIME,1',
          title: 'Ship incident off Hurghada',
        }).map((r) => r.zone),
      ),
    ).toEqual(set(['red_sea']));
  });
  it('mumbai circle is unconditional', () => {
    const rows = rowsOf({ locations: MUMBAI, title: 'Monsoon rains' });
    expect(set(rows.map((r) => r.zone))).toEqual(set(['as_mumbai']));
    expect(set(rows.map((r) => r.market_bucket))).toEqual(set(['other']));
  });
  it('prefilter drops unrelated', () => {
    const line = gkgRow({
      locations: loc(4, 'Paris, France', 'FR', 'FR11', 48.85, 2.35),
      title: 'Brent crude falls',
    });
    expect(C.prefilter(line, rules)).toBe(false);
    expect(C.classifyLine(line, rules)).toEqual([]);
  });
  it('big city coords ignored', () => {
    expect(
      rowsOf({ locations: CAIRO, themes: 'KILL,1', title: 'Cairo traffic' }),
    ).toEqual([]);
    expect(rowsOf({ locations: DUBAI, title: 'Dubai mall opens' })).toEqual([]);
  });
  it('big city still counts with zone in title', () =>
    expect(
      set(
        rowsOf({
          locations: DUBAI,
          title: 'Dubai firms reroute cargo away from Strait of Hormuz',
        }).map((r) => r.zone),
      ),
    ).toEqual(set(['hormuz_core'])));
  it('cairo landmarks ignored', () => {
    const ministry = loc(
      4,
      'Wizarat Al Kharijiyah, Al Qahirah, Egypt',
      'EG',
      'EG11',
      30.06,
      31.23,
      '-1',
    );
    expect(
      rowsOf({
        locations: ministry,
        themes: 'KILL,1',
        title: 'Minister meets envoy',
      }),
    ).toEqual([]);
  });
});

describe('English only', () => {
  it('english record kept', () =>
    expect(
      rowsOf({ locations: IRAN_COUNTRY, title: HORMUZ_TITLE }).length,
    ).toBeGreaterThan(0));
  it('translated record rejected', () =>
    expect(
      rowsOf({
        locations: IRAN_COUNTRY,
        title: HORMUZ_TITLE,
        translation: 'srclc:fas;eng:GT-FAS 1.0',
      }),
    ).toEqual([]));
  it('non-latin title rejected', () =>
    expect(
      rowsOf({ locations: BANDAR_ABBAS, title: 'عبور کشتی ها از تنگه هرمز' }),
    ).toEqual([]));
  it('isLatinTitle', () => {
    expect(C.isLatinTitle('')).toBe(true);
    expect(C.isLatinTitle('Tehran – تهران talks resume')).toBe(true);
    expect(C.isLatinTitle('Café près de Hormuz')).toBe(true);
    expect(C.isLatinTitle('Иран закрыл Ормузский пролив')).toBe(false);
  });
});
