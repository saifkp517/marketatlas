// node --test lib/observatory-frame.test.mjs   (Node 23+ strips the types of the imported .ts)
import assert from "node:assert/strict";
import { test } from "node:test";
import { buildModel, frameAt, HOUR, kaplanMeier, peakWindow, phaseAt } from "./observatory-frame.ts";

const T0 = Date.UTC(2026, 10, 1);
const MIN = 60_000;
const full = () => 1;

test("phase: emerging, growing, peaking, declining, inactive, unobserved", () => {
  const base = { inactiveHours: 72, minQuietCoverage: 0.75, coverage: full };
  const t = T0 + 100 * HOUR;
  assert.equal(phaseAt({ ...base, t, times: [t - 2 * HOUR] }), "emerging");
  // 1 headline 13-24h ago, 3 in the last 12h -> growing
  assert.equal(phaseAt({ ...base, t, times: [t - 40 * HOUR, t - 20 * HOUR, t - 3 * HOUR, t - 2 * HOUR, t - HOUR] }), "growing");
  // flat at its busiest -> peaking
  assert.equal(phaseAt({ ...base, t, times: [t - 30 * HOUR, t - 20 * HOUR, t - 18 * HOUR, t - 6 * HOUR, t - 5 * HOUR] }), "peaking");
  // busy long ago, one headline in each of the last two 12h windows -> declining
  const busy = Array.from({ length: 10 }, (_, i) => t - 60 * HOUR + i * HOUR);
  assert.equal(phaseAt({ ...base, t, times: [...busy, t - 15 * HOUR, t - 2 * HOUR] }), "declining");
  // quiet 72h with files ingested -> inactive; quiet during an ingest gap -> unobserved
  assert.equal(phaseAt({ ...base, t, times: [t - 80 * HOUR] }), "inactive");
  assert.equal(phaseAt({ ...base, t, times: [t - 80 * HOUR], coverage: () => 0.5 }), "unobserved");
  assert.equal(phaseAt({ ...base, t, times: [] }), null);
});

test("peak window is the busiest 12h and never looks past t", () => {
  const times = [0, 1, 2, 30, 31, 32, 33].map((h) => T0 + h * HOUR + MIN);
  assert.deepEqual(peakWindow(times, T0 + 40 * HOUR).n, 4);
  assert.deepEqual(peakWindow(times, T0 + 10 * HOUR).n, 3);
});

test("Kaplan–Meier with censoring", () => {
  // events at 1, 2; censored at 2 and 3; textbook: S(1)=3/4, S(2)=3/4*(1-1/3)=1/2
  const km = kaplanMeier([
    { d: 1, event: true },
    { d: 2, event: true },
    { d: 2, event: false },
    { d: 3, event: false },
  ]);
  assert.deepEqual(
    km.curve.map((p) => [p.t, Number(p.s.toFixed(6))]),
    [
      [0, 1],
      [1, 0.75],
      [2, 0.5],
    ],
  );
  assert.equal(km.median, 2);
  assert.deepEqual(km.censored, [2, 3]);
});

/** A small Observatory payload: story 1 merges into story 0 at hour 30. */
function payload() {
  const r = (() => {
    let s = 3;
    return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
  })();
  const hours = 120;
  const stories = Array.from({ length: 6 }, (_, k) => {
    const start = k * 18 * 60;
    const at = Array.from({ length: 5 + k * 2 }, () => start + Math.floor(r() * 50 * 60)).sort((a, b) => a - b);
    return {
      id: `s${k}`,
      title: `story ${k}`,
      url: "",
      source: "",
      color: k % 8,
      mergedInto: k === 1 ? 0 : null,
      mergedAt: k === 1 ? 30 * 60 : null,
      at,
      src: at.map((_, i) => i % 3),
      orig: at.map((_, i) => (i % 4 === 3 ? 0 : 1)),
      shape: at.filter((_, i) => i % 2 === 0).map((m, i) => [m + 1, 10 * i, 900 - i, i + 1]),
    };
  });
  const ok = Array(hours).fill(4);
  for (let h = 70; h < 78; h++) ok[h] = 0;
  const B = 6;
  return {
    status: "ready",
    meta: {},
    frame: { origin: new Date(T0).toISOString(), bucketHours: B, firstBucket: 0, frames: hours / B, asOf: new Date(T0 + hours * HOUR).toISOString() },
    coverage: { ok, missing: ok.map((x) => 4 - x), expected: Array(hours).fill(4), recorded: true },
    totals: Array(hours / B).fill(0),
    sources: ["a", "b", "c"],
    stories,
    network: { edgeMin: 0.7, topK: 3, maxNodes: 40, frames: [] },
    leadLag: { status: "insufficient", need: "", checks: [] },
    reconstruction: [],
    config: { inactiveHours: 72, attachCapHours: 96, minQuietCoverage: 0.75, colors: 8 },
  };
}

/** What a viewer at t could have been sent. */
function truncate(d, t) {
  const cut = (t - T0) / MIN;
  const hours = Math.ceil((t - T0) / HOUR);
  return {
    ...d,
    frame: { ...d.frame, asOf: new Date(t).toISOString() },
    coverage: { ...d.coverage, ok: d.coverage.ok.slice(0, hours), missing: d.coverage.missing.slice(0, hours), expected: d.coverage.expected.slice(0, hours) },
    stories: d.stories.map((s) => {
      const n = s.at.filter((m) => m < cut).length;
      const merged = s.mergedAt !== null && s.mergedAt * MIN + T0 <= t;
      return {
        ...s,
        at: s.at.slice(0, n),
        src: s.src.slice(0, n),
        orig: s.orig.slice(0, n),
        shape: s.shape.filter((x) => T0 + x[0] * MIN <= t),
        mergedInto: merged ? s.mergedInto : null,
        mergedAt: merged ? s.mergedAt : null,
      };
    }),
  };
}

const strip = (f) => f.states.map(({ members, ...s }) => ({ ...s, members: [...members].sort() })).sort((a, b) => a.i - b.i);

test("no future leakage: every frame equals the same frame computed without later data", () => {
  const d = payload();
  const m = buildModel(d);
  for (let k = 0; k < d.frame.frames; k++) {
    const t = m.frameEnd(k);
    const past = buildModel(truncate(d, t));
    assert.deepEqual(strip(frameAt(m, k)), strip(frameAt(past, k)), `frame ${k}`);
  }
});

test("merged stories stay visible and their headlines count toward the survivor from the merge on", () => {
  const d = payload();
  const m = buildModel(d);
  const before = frameAt(m, 4); // ends at hour 30: merge at 30h counts (<= t)
  const early = frameAt(m, 3);
  assert.equal(early.byIdx.get(1)?.phase !== "merged", true);
  assert.equal(before.states.find((s) => s.i === 1)?.phase, "merged");
  assert.ok(before.byIdx.get(0).members.includes(1));
});

test("an ingest gap reads as unobserved, not inactive", () => {
  const d = payload();
  const lone = { ...d.stories[2], id: "lone", title: "lone", mergedInto: null, mergedAt: null, at: [60, 120], src: [0, 1], orig: [1, 1], shape: [] };
  d.stories.push(lone);
  const i = d.stories.length - 1;
  const k = d.frame.frames - 1;
  assert.equal(frameAt(buildModel(d), k).byIdx.get(i).phase, "inactive");
  d.coverage.ok = d.coverage.ok.map((x, h) => (h >= 3 && h < 100 ? 0 : x));
  assert.equal(frameAt(buildModel(d), k).byIdx.get(i).phase, "unobserved");
});
