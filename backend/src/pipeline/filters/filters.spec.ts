import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { buildRules, loadRules } from '../classify/classify';
import type { MarketsConfig, Rules, ZonesConfig } from '../classify/classify';
import { extract } from '../fetch/extract';
import { resolveFilters, DEFAULT_FILTERS } from './config';
import { dropLine, noDrops } from './filters';
import type { Stage } from './config';

const CONFIG_DIR = resolve(__dirname, '../../../config'); // test data
const rules = loadRules(CONFIG_DIR);
const markets = parseYaml(
  readFileSync(resolve(CONFIG_DIR, 'markets.yaml'), 'utf8'),
  {
    version: '1.1',
  },
) as MarketsConfig;

// GDELT V2Locations blocks: type#name#cc#adm1#adm2#lat#lon#featureId
const BANDAR_ABBAS =
  '4#Bandar Abbas, Hormozgan, Iran#IR#IR11##27.18#56.27#-3055107';
const FUJAIRAH =
  '4#Fujairah, Al Fujayrah, United Arab Emirates#AE#AE04##25.12#56.33#-782158';
const GULF_OF_OMAN = '4#Gulf Of Oman, Oman (General)#MU#MU00##25#58#-788313';
const IRAN = '1#Iran#IR#IR##32#53#IR';
const UAE = '1#United Arab Emirates#AE#AE##24#54#AE';

let n = 0;
function line(title: string, locations: string, themes = '') {
  const c = Array(27).fill('');
  c[0] = `20261123120000-${++n}`;
  c[1] = '20261123120000';
  c[3] = 'example.com';
  c[4] = 'https://example.com/a';
  c[8] = themes;
  c[10] = locations;
  c[15] = '-2,1,3,4,20,0,300';
  c[26] = `<PAGE_TITLE>${title}</PAGE_TITLE>`;
  return c.join('\t');
}

/** Which stage drops this article ('kept' if none). */
function stageOf(
  r: Rules,
  title: string,
  locations: string,
  themes = '',
): Stage | 'kept' {
  const out = extract(line(title, locations, themes), 'p', '20261123120000', r);
  if (out.articles.length) return 'kept';
  const hit = (Object.keys(out.dropped) as Stage[]).filter(
    (s) => out.dropped[s],
  );
  expect(hit).toHaveLength(1);
  return hit[0];
}

// A project whose zone names are countries: stage 1 passes on "Iran" or "UAE" in the title.
const countryZones: ZonesConfig = {
  prefilter_country_codes: ['IR', 'AE'],
  zone_groups: { gulf: ['gulf'] },
  zones: {
    gulf: {
      circle: { lat: 26.55, lon: 56.3, radius_km: 150 },
      names: ['Iran', 'UAE', 'Strait of Hormuz'],
    },
  },
};
const countryRules = buildRules(countryZones, markets);

describe('relevance filter stages', () => {
  it('drops a digest title at stage 3', () => {
    expect(
      stageOf(
        rules,
        'AP News in Brief at 6:04 p.m. EST',
        BANDAR_ABBAS,
        'MARITIME',
      ),
    ).toBe('roundup');
  });

  it('drops "UAE to host Eid Al Etihad celebrations"', () => {
    const t = 'UAE to host Eid Al Etihad celebrations';
    // zone names include the country: the title alone is country-level
    expect(stageOf(countryRules, t, UAE)).toBe('weak-location');
    // the repo zones, with a Fujairah point in the zone: location is fine, topic is not
    expect(stageOf(rules, t, FUJAIRAH)).toBe('topic');
  });

  it('keeps the Gulf of Oman cargo-ship story', () => {
    expect(
      stageOf(
        rules,
        'US disables Palau-flagged cargo ship in Gulf of Oman',
        GULF_OF_OMAN,
        'MARITIME_INCIDENT;MILITARY',
      ),
    ).toBe('kept');
  });

  it('keeps the Iran blockade story', () => {
    expect(
      stageOf(rules, 'Iran vows to break US naval blockade', BANDAR_ABBAS),
    ).toBe('kept');
  });

  it('drops country + signal keyword with no zone point or place name at stage 2', () => {
    const t = 'Iran blockade fears lift oil prices';
    expect(stageOf(countryRules, t, IRAN, 'ECON_OILPRICE')).toBe(
      'weak-location',
    );
    // the same story with a point inside the zone is kept
    expect(
      stageOf(countryRules, t, `${IRAN};${BANDAR_ABBAS}`, 'ECON_OILPRICE'),
    ).toBe('kept');
    // ... and so is one that names a specific place from the zone's list
    expect(
      stageOf(
        countryRules,
        'Iran blockade of the Strait of Hormuz',
        IRAN,
        'MILITARY',
      ),
    ).toBe('kept');
  });

  it('counts an article that passes the prefilter but names no zone as stage 1', () => {
    expect(stageOf(rules, 'Iran blockade talk', IRAN, 'MILITARY')).toBe(
      'location',
    );
  });
});

describe('roundup blocklist', () => {
  const dropped = (title: string) =>
    stageOf(rules, title, BANDAR_ABBAS, 'MARITIME') === 'roundup';

  it.each([
    'News in Brief: ships wait off Bandar Abbas',
    'Morning Briefing - Gulf shipping',
    'EVENING BRIEFING for Tuesday',
    'Hormuz live updates',
    'Live: tanker traffic in the Gulf',
    'What to know about the Gulf tensions',
    'Top stories from the region',
    'Gulf headlines',
    'Daily digest: Hormuz',
    'Week in review: shipping',
  ])('drops %s', (t) => expect(dropped(t)).toBe(true));

  it('does not match inside other words', () => {
    expect(dropped('Olive: a tanker is seized')).toBe(false);
    expect(dropped('Tanker seized at Bandar Abbas')).toBe(false);
  });
});

describe('settings', () => {
  it('a config with no filters gets the defaults', () => {
    expect(resolveFilters(undefined)).toEqual(DEFAULT_FILTERS);
    expect(rules.filters).toEqual(DEFAULT_FILTERS);
    expect(resolveFilters({})).toEqual(DEFAULT_FILTERS);
  });

  it('rejects wrongly typed settings', () => {
    expect(() => resolveFilters({ topic: { enabled: 'no' } })).toThrow(/topic/);
    expect(() => resolveFilters({ roundup: { phrases: 'live:' } })).toThrow(
      /roundup/,
    );
    expect(() => resolveFilters([])).toThrow(/object/);
  });

  const withFilters = (z: ZonesConfig, filters: unknown) =>
    buildRules(z, { ...markets, filters });

  it('each of stages 2-4 can be switched off', () => {
    const t = 'Iran blockade fears lift oil prices';
    const off2 = withFilters(countryZones, {
      weak_location: { enabled: false },
    });
    expect(stageOf(off2, t, IRAN, 'ECON_OILPRICE')).toBe('kept');

    const digest = 'Morning briefing: Hormuz';
    expect(stageOf(rules, digest, BANDAR_ABBAS, 'MARITIME')).toBe('roundup');
    const off3 = withFilters(countryZones, { roundup: { enabled: false } });
    expect(stageOf(off3, digest, BANDAR_ABBAS, 'MARITIME')).toBe('kept');

    const quiet = 'Hormuz festival opens';
    expect(stageOf(rules, quiet, BANDAR_ABBAS)).toBe('topic');
    const off4 = withFilters(countryZones, { topic: { enabled: false } });
    expect(stageOf(off4, quiet, BANDAR_ABBAS)).toBe('kept');
  });

  it('the blocklist and the country list can be changed per project', () => {
    const custom = withFilters(countryZones, {
      roundup: { phrases: ['festival'] },
    });
    expect(
      stageOf(custom, 'Hormuz festival opens', BANDAR_ABBAS, 'MARITIME'),
    ).toBe('roundup');
    expect(
      stageOf(custom, 'News in brief: Hormuz', BANDAR_ABBAS, 'MARITIME'),
    ).toBe('kept');

    // a project can name a non-country region as "just a region": it then needs a specific place
    const regional = buildRules(
      {
        ...countryZones,
        zones: {
          gulf: { ...countryZones.zones.gulf, names: ['Gaza Strip', 'Hormuz'] },
        },
      },
      {
        ...markets,
        filters: { weak_location: { extra_country_names: ['Gaza Strip'] } },
      },
    );
    expect(
      stageOf(regional, 'Gaza Strip blockade deepens', IRAN, 'MILITARY'),
    ).toBe('weak-location');
  });
});

describe('drop counts', () => {
  it('counts the first failing stage per article and formats the log line', () => {
    const text = [
      line('Tanker seized off Bandar Abbas', BANDAR_ABBAS, 'MARITIME'), // kept
      line('Morning briefing: Bandar Abbas', BANDAR_ABBAS, 'MARITIME'), // roundup
      line('Bandar Abbas fair opens', BANDAR_ABBAS), // topic
      line('Iran blockade talk', IRAN, 'MILITARY'), // not a zone for the repo config: location
    ].join('\n');
    const out = extract(text, 'p', '20261123120000', rules);
    expect(out.articles).toHaveLength(1);
    expect(out.dropped).toEqual({
      ...noDrops(),
      location: 1,
      roundup: 1,
      topic: 1,
    });
    expect(dropLine(1, out.dropped)).toBe(
      'kept 1, dropped: location 1, weak-location 0, roundup 1, topic 1',
    );

    const out2 = extract(
      line('Iran blockade fears', IRAN, 'MILITARY'),
      'p',
      '20261123120000',
      countryRules,
    );
    expect(dropLine(0, out2.dropped)).toBe(
      'kept 0, dropped: location 0, weak-location 1, roundup 0, topic 0',
    );
  });
});
