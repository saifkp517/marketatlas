import {
  endOfDay,
  parseCsv,
  parseNpyF32,
  parsePgArray,
  sliceRange,
} from './data';

describe('parseCsv', () => {
  it('reads quoted fields, escaped quotes and embedded newlines', () => {
    const rows = parseCsv(
      'id,title,places\r\n1,"He said ""go"",\nnow","{""A, B"",C}"\n2,plain,{}\n',
    );
    expect(rows).toEqual([
      { id: '1', title: 'He said "go",\nnow', places: '{"A, B",C}' },
      { id: '2', title: 'plain', places: '{}' },
    ]);
  });
});

describe('parsePgArray', () => {
  it('reads plain, quoted and escaped elements', () => {
    expect(parsePgArray('{}')).toEqual([]);
    expect(parsePgArray('{IR,AE}')).toEqual(['IR', 'AE']);
    expect(
      parsePgArray('{"Hormozgan, Hormozgan, Iran",Iran,"say \\"hi\\""}'),
    ).toEqual(['Hormozgan, Hormozgan, Iran', 'Iran', 'say "hi"']);
    expect(parsePgArray('{a,NULL,b}')).toEqual(['a', 'b']);
  });
});

describe('parseNpyF32', () => {
  it('reads a 2 x 3 float32 matrix', () => {
    const head = "{'descr': '<f4', 'fortran_order': False, 'shape': (2, 3), }";
    const pad = 64 - ((10 + head.length + 1) % 64);
    const header = Buffer.from(head + ' '.repeat(pad) + '\n', 'latin1');
    const lenBuf = Buffer.alloc(2);
    lenBuf.writeUInt16LE(header.length);
    const data = Buffer.alloc(24);
    [1, 2, 3, 4, 5, 6.5].forEach((x, i) => data.writeFloatLE(x, i * 4));
    const buf = Buffer.concat([
      Buffer.from('\x93NUMPY\x01\x00', 'latin1'),
      lenBuf,
      header,
      data,
    ]);
    expect(parseNpyF32(buf)).toEqual([
      [1, 2, 3],
      [4, 5, 6.5],
    ]);
    expect(() => parseNpyF32(Buffer.from('nope'))).toThrow();
  });
});

describe('slices', () => {
  it('walks 15-minute slices inclusive and finds the end of a UTC day', () => {
    const r = sliceRange(
      new Date('2026-11-13T19:07:00Z'),
      new Date('2026-11-13T19:31:00Z'),
    );
    expect(r.map((d) => d.toISOString())).toEqual([
      '2026-11-13T19:00:00.000Z',
      '2026-11-13T19:15:00.000Z',
      '2026-11-13T19:30:00.000Z',
    ]);
    expect(endOfDay(new Date('2026-11-13T19:07:00Z')).toISOString()).toBe(
      '2026-11-13T23:59:59.999Z',
    );
  });
});
