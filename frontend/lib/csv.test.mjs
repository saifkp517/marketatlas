import assert from "node:assert/strict";
import { test } from "node:test";
import { slug, toCsv } from "./csv.ts";

test("quotes commas, quotes and newlines", () => {
  assert.equal(toCsv(["a", "b"], [['say "hi", now', "x\ny"]]), 'a,b\r\n"say ""hi"", now","x\ny"\r\n');
});

test("defuses formulas in text but leaves numbers alone", () => {
  assert.equal(toCsv(["t", "n"], [["=HYPERLINK(1)", -2]]), "t,n\r\n'=HYPERLINK(1),-2\r\n");
});

test("slug makes a safe file name", () => {
  assert.equal(slug("Tanker attacks / Oman?"), "tanker-attacks-oman");
  assert.equal(slug("???"), "headlines");
});
