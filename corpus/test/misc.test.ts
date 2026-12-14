import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  dateToStamp,
  parseLastUpdate,
  recentStamps,
  stampToDate,
} from '../src/gdelt.ts';
import { extractTitle, isLatinTitle, parseLine } from '../src/gkg.ts';
import { splitStatements, listMigrations } from '../src/migrate.ts';
import {
  hash64,
  normalizeTitle,
  normalizeUrl,
  wordCount,
} from '../src/normalize.ts';
import { shorten } from '../src/records.ts';
import { gkgLine } from './helpers.ts';
import { readFile } from 'node:fs/promises';

void test('recentStamps: newest first, 96 per day', () => {
  const s = recentStamps('20261210120000', 24);
  assert.equal(s.length, 96);
  assert.equal(s[0], '20261210120000');
  assert.equal(s[1], '20261210114500');
  assert.equal(recentStamps('20261210120000', 7 * 24).length, 672);
  assert.equal(dateToStamp(stampToDate(s[95])), s[95]);
});

void test('parseLastUpdate finds the GKG stamp', () => {
  const t = `1 a http://data.gdeltproject.org/gdeltv2/20261210121500.export.CSV.zip
3 c http://data.gdeltproject.org/gdeltv2/20261210121500.gkg.csv.zip`;
  assert.equal(parseLastUpdate(t), '20261210121500');
  assert.equal(parseLastUpdate('nothing'), null);
});

void test('parseLine reads the GKG columns the corpus needs', () => {
  const r = parseLine(gkgLine(7))!;
  assert.equal(r.url, 'https://example.com/story/7');
  assert.equal(r.title, 'Tanker attack number 7 near the strait');
  assert.equal(r.translated, false);
  assert.equal(r.locations[0].cc, 'IR');
  assert.equal(r.locations[0].lat, 32);
  assert.equal(parseLine('too\tfew'), null);
  assert.equal(extractTitle('<PAGE_TITLE>A &amp; B</PAGE_TITLE>'), 'A & B');
});

void test('isLatinTitle', () => {
  assert.ok(isLatinTitle('Oil prices rise'));
  assert.ok(!isLatinTitle('Цены на нефть растут'));
});

void test('normalize and hash', () => {
  assert.equal(normalizeTitle('Oil Prices Rise - Reuters'), 'oil prices rise');
  assert.equal(
    normalizeUrl('HTTPS://Example.com/a/?utm_source=x#frag'),
    'https://example.com/a',
  );
  assert.equal(wordCount(' a b  c '), 3);
  assert.match(hash64('x'), /^-?\d+$/);
});

void test('shorten rescales the first 384 components to unit length', () => {
  const v = Array.from({ length: 512 }, (_, i) => (i < 384 ? 1 : 100));
  const s = shorten(v);
  assert.equal(s.length, 384);
  assert.ok(Math.abs(Math.hypot(...s) - 1) < 1e-9);
});

void test('migrations: ordered, extension first, the covering index is there', async () => {
  const files = await listMigrations();
  assert.equal(files.length, 8);
  assert.match(files[0], /extensions/);
  assert.deepEqual(files, [...files].sort());
  const scan = await readFile(
    new URL(
      `../migrations/${files.find((f) => f.includes('title_countries'))}`,
      import.meta.url,
    ),
    'utf8',
  );
  assert.match(scan, /INCLUDE \("title_hash", "emb_bits", "countries"\)/);
});

void test('splitStatements splits on the Drizzle marker and drops comment-only chunks', () => {
  const sql = `-- header\nCREATE TABLE a (x int);--> statement-breakpoint\n-- only a comment\n--> statement-breakpoint\nDROP TABLE a;`;
  assert.deepEqual(splitStatements(sql), [
    '-- header\nCREATE TABLE a (x int);',
    'DROP TABLE a;',
  ]);
});
