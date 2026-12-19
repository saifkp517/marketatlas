// Run from backend/: npx tsc src/storage/cluster.spec.ts --outDir <tmp> --module commonjs --target es2022 --esModuleInterop --skipLibCheck && node --test <tmp>/cluster.spec.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assign, PendingTitle } from './cluster';

const unitv = (...xs: number[]) => {
  const n = Math.hypot(...xs);
  return xs.map((x) => x / n);
};
const at = (h: number) => new Date(Date.UTC(2026, 11, 10, h));
const t = (h: string, v: number[], hour = 0, near?: PendingTitle['near']) => ({
  h,
  title: `title ${h}`,
  at: at(hour),
  v,
  near,
});

test('close titles in one batch share a cluster, far ones do not', () => {
  const { touched, of } = assign([
    t('a', unitv(1, 0, 0)),
    t('b', unitv(1, 0.1, 0), 2),
    t('c', unitv(0, 0, 1), 1),
  ]);
  assert.equal(touched.size, 2);
  assert.equal(of.get('a'), of.get('b'));
  assert.notEqual(of.get('a'), of.get('c'));
  const c = touched.get(of.get('a')!)!;
  assert.equal(c.size, 2);
  assert.equal(c.title, 'title a');
  assert.deepEqual([c.firstSeen, c.lastSeen], [at(0), at(2)]);
  assert.ok(Math.abs(Math.hypot(...c.centroid) - 1) < 1e-9);
});

test('a title joins its nearest database cluster when similar enough', () => {
  const near = {
    id: '42',
    centroid: unitv(1, 0, 0),
    size: 3,
    title: 'old',
    firstSeen: at(0),
    lastSeen: at(1),
  };
  const { touched, of } = assign([
    t('a', unitv(1, 0.2, 0), 5, near),
    t('b', unitv(0, 1, 0), 5, near),
  ]);
  assert.equal(of.get('a'), '42');
  assert.notEqual(of.get('b'), '42');
  const c = touched.get('42')!;
  assert.equal(c.size, 4);
  assert.deepEqual(c.lastSeen, at(5));
  assert.deepEqual(near.centroid, unitv(1, 0, 0)); // input not mutated
});

test('threshold is respected', () => {
  const v1 = unitv(1, 0);
  const v2 = unitv(1, 1); // cos = 0.707
  assert.equal(assign([t('a', v1), t('b', v2)], 0.72).touched.size, 2);
  assert.equal(assign([t('a', v1), t('b', v2)], 0.7).touched.size, 1);
});
