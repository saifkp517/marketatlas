import { resolve } from 'node:path';
import { loadRules } from '../classify/classify';
import { DROPPED_SAMPLE_CAP, extract } from './extract';

const rules = loadRules(resolve(__dirname, '../../../config')); // test data

const BANDAR_ABBAS =
  '4#Bandar Abbas, Hormozgan, Iran#IR#IR11##27.18#56.27#-3055107';
const FUJAIRAH =
  '4#Fujairah, Al Fujayrah, United Arab Emirates#AE#AE04##25.12#56.33#-782158';
const IRAN = '1#Iran#IR#IR##32#53#IR';
const PARIS = '4#Paris, France#FR#FR11##48.85#2.35#-1456928#10';

let n = 0;
function line(title: string, locations: string, themes = '', persons = '') {
  const c = Array(27).fill('');
  c[0] = `20261123120000-${++n}`;
  c[1] = '20261123120000';
  c[3] = 'example.com';
  c[4] = `https://example.com/${n}`;
  c[8] = themes;
  c[10] = locations;
  c[12] = persons;
  c[15] = '-3.5,1,3,4,20,0,300';
  c[26] = `<PAGE_TITLE>${title}</PAGE_TITLE>`;
  return c.join('\t');
}

describe('extract: new article fields', () => {
  it('stores V2 persons (names, once each) and the first V2Tone value', () => {
    const out = extract(
      line(
        'Iran vows to break US naval blockade',
        BANDAR_ABBAS,
        '',
        'Ali Khamenei,12;Donald Trump,40;Ali Khamenei,90',
      ),
      'p',
      '20261123120000',
      rules,
    );
    expect(out.articles).toHaveLength(1);
    expect(out.articles[0].persons).toEqual(['Ali Khamenei', 'Donald Trump']);
    expect(out.articles[0].tone).toBe(-3.5);
    expect(out.articles[0].themes).toBeDefined();
  });
});

describe('extract: dropped samples', () => {
  it('records stage 2-4 drops with title and url, and nothing for stage 1', () => {
    const text = [
      line('Bakery opens in Paris', PARIS), // stage 1: no zone
      line('AP News in Brief at 6:04 p.m. EST', BANDAR_ABBAS, 'MARITIME'), // roundup
      line('UAE to host Eid Al Etihad celebrations', FUJAIRAH), // topic
      line('Iran blockade fears lift oil prices', IRAN, 'ECON_OILPRICE'), // weak location? (repo zones)
      line('Iran vows to break US naval blockade', BANDAR_ABBAS), // kept
    ].join('\n');
    const out = extract(text, 'p', '20261123120000', rules);
    expect(out.dropped.location).toBe(1);
    const stages = out.droppedSamples.map((d) => d.stage);
    expect(stages).toEqual(expect.arrayContaining(['roundup', 'topic']));
    expect(stages).not.toContain('location');
    expect(out.droppedSamples.map((d) => d.title)).not.toContain(
      'Bakery opens in Paris',
    );
    const roundup = out.droppedSamples.find((d) => d.stage === 'roundup');
    expect(roundup?.title).toBe('AP News in Brief at 6:04 p.m. EST');
    expect(roundup?.url).toMatch(/^https:\/\/example\.com\//);
    expect(roundup?.gkgRecordId).toMatch(/^20261123120000-/);
    expect(out.articles).toHaveLength(1);
    // one sample per stage 2-4 drop
    const counted =
      out.dropped['weak-location'] + out.dropped.roundup + out.dropped.topic;
    expect(out.droppedSamples).toHaveLength(counted);
  });

  it('caps the samples per stage but keeps the counts exact', () => {
    const text = Array.from({ length: DROPPED_SAMPLE_CAP + 20 }, () =>
      line('AP News in Brief at 6:04 p.m. EST', BANDAR_ABBAS, 'MARITIME'),
    ).join('\n');
    const out = extract(text, 'p', '20261123120000', rules);
    expect(out.dropped.roundup).toBe(DROPPED_SAMPLE_CAP + 20);
    expect(out.droppedSamples).toHaveLength(DROPPED_SAMPLE_CAP);
  });
});
