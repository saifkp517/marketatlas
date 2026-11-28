import { deflateRawSync } from 'node:zlib';
import { resolve } from 'node:path';
import { loadRules } from '../classify/classify';
import { extract } from './extract';
import {
  gkgUrl,
  parseLastUpdate,
  recentStamps,
  stampToDate,
  unzipFirst,
} from './gdelt';

const rules = loadRules(resolve(__dirname, '../../../config')); // test data

function row(title: string, locations: string, themes = '') {
  const c = Array(27).fill('');
  c[0] = `20261123120000-${title.length}`;
  c[1] = '20261123120000';
  c[3] = 'example.com';
  c[4] = 'https://example.com/a';
  c[8] = themes;
  c[10] = locations;
  c[15] = '-2,1,3,4,20,0,300';
  c[26] = `<PAGE_TITLE>${title}</PAGE_TITLE>`;
  return c.join('\t');
}

/** Tiny one-file zip, built by hand like GDELT's. */
function zipOf(name: string, data: Buffer): Buffer {
  const comp = deflateRawSync(data);
  const n = Buffer.from(name);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(8, 8);
  local.writeUInt32LE(comp.length, 18);
  local.writeUInt32LE(data.length, 22);
  local.writeUInt16LE(n.length, 26);
  const cd = Buffer.alloc(46);
  cd.writeUInt32LE(0x02014b50, 0);
  cd.writeUInt16LE(8, 10);
  cd.writeUInt32LE(comp.length, 20);
  cd.writeUInt32LE(data.length, 24);
  cd.writeUInt16LE(n.length, 28);
  cd.writeUInt32LE(0, 42);
  const cdStart = 30 + n.length + comp.length;
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(1, 8);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(46 + n.length, 12);
  eocd.writeUInt32LE(cdStart, 16);
  return Buffer.concat([local, n, comp, cd, n, eocd]);
}

describe('gdelt helpers', () => {
  it('reads the GKG stamp from lastupdate.txt', () => {
    const txt =
      '1 a http://data.gdeltproject.org/gdeltv2/20261123120000.export.CSV.zip\n' +
      '2 b http://data.gdeltproject.org/gdeltv2/20261123120000.gkg.csv.zip\n';
    expect(parseLastUpdate(txt)).toBe('20261123120000');
    expect(parseLastUpdate('nothing')).toBeNull();
  });

  it('lists 15-minute stamps back in time', () => {
    expect(recentStamps('20261123120000', 1)).toEqual([
      '20261123120000',
      '20261123114500',
      '20261123113000',
      '20261123111500',
    ]);
    expect(recentStamps('20261123000000', 0.5)[1]).toBe('20261122234500');
  });

  it('stamp <-> date and url', () => {
    expect(stampToDate('20261123120000').toISOString()).toBe(
      '2026-11-23T12:00:00.000Z',
    );
    expect(gkgUrl('20261123120000')).toMatch(/20261123120000\.gkg\.csv\.zip$/);
  });

  it('unzips a GDELT-style zip', () => {
    const data = Buffer.from('hello\tworld\n'.repeat(50));
    expect(unzipFirst(zipOf('x.csv', data)).equals(data)).toBe(true);
    expect(() => unzipFirst(Buffer.from('nope'))).toThrow();
  });
});

describe('extract', () => {
  const hormuz = '4#Strait of Hormuz, Iran#IR#IR11##26.5667#56.25#-3055205#10';
  const paris = '4#Paris, France#FR#FR11##48.85#2.35#-1456928#10';

  it('keeps zone articles with places and themes, drops the rest', () => {
    const text = [
      row('Tanker seized in the Strait of Hormuz', hormuz, 'MARITIME;TAX_X'),
      row('Bakery opens in Paris', paris),
      row('Tanker seized in the Strait of Hormuz', hormuz, 'MARITIME;TAX_X'),
      '',
    ].join('\n');
    const out = extract(text, 'proj-1', '20261123120000', rules);
    expect(out.lines).toBe(3); // the repeat row is kept once
    expect(out.articles).toHaveLength(1);
    const a = out.articles[0];
    expect(a.countries).toEqual(['IR']);
    expect(a.places).toEqual(['Strait of Hormuz, Iran']);
    expect(a.themes).toContain('MARITIME');
    expect(a.fileStamp).toBe('20261123120000');
    expect(a.projectId).toBe('proj-1');
    expect(a.tone).toBe(-2); // first value of V2Tone
    expect(a.persons).toEqual([]);
  });
});
