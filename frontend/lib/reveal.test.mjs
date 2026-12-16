import assert from "node:assert/strict";
import { test } from "node:test";
import { createReveal, settle, wordEnd } from "./reveal.ts";

test("words and marks are never cut in half", () => {
  assert.equal(wordEnd("one two [12]", 6, false), 3);
  assert.equal(wordEnd("one two [12]", 99, false), 7);
  assert.equal(wordEnd("one two [12]", 99, true), 12);
});

test("partly shown markdown is made whole", () => {
  assert.equal(settle("- **Bank of"), "- **Bank of**");
  assert.equal(settle("- **Bank:** said\n-"), "- **Bank:** said");
  assert.equal(settle("plain"), "plain");
});

test("a reply that lands at once is spread out, and ends complete", async () => {
  const text = "word ".repeat(100).trim();
  const seen = [];
  const r = createReveal((t) => seen.push(t));
  r.set(text);
  const t0 = Date.now();
  await r.finish(text);
  const ms = Date.now() - t0;
  assert.ok(ms > 700 && ms < 3500, `${ms} ms`);
  assert.ok(seen.length > 15, `${seen.length} steps`);
  assert.equal(seen.at(-1), text);
  assert.ok(Math.max(...seen.map((s, i) => s.length - (seen[i - 1]?.length ?? 0))) < 60);
});

test("a rewritten reply starts over; an empty one finishes", async () => {
  const seen = [];
  const r = createReveal((t) => seen.push(t), { instant: true });
  r.set("first try here");
  await new Promise((d) => setTimeout(d, 60));
  r.set("");
  assert.equal(seen.at(-1), "");
  await r.finish("second");
  assert.equal(seen.at(-1), "second");
  await createReveal(() => {}).finish("");
});
