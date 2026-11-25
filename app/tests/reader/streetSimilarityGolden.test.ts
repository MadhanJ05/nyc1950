// Street_Similarity and Street_Snap against the committed golden table (requirement 22.11; design 19.8).
// The table comes from Python's difflib and from a plain Python implementation of the snap rule
// (pipeline/street_similarity_golden.py). Offline, no model call.
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { EMPTY_ALIASES } from "../../src/lib/reader/match";
import {
  buildKnownStreetSet,
  matchingChars,
  similarity,
  similarityRatio,
  snapStreet,
  snapStreetNaive,
} from "../../src/lib/reader/streets";

interface Pair {
  a: string;
  b: string;
  m: number;
  t: number;
  ratio: number;
}
interface SnapRow {
  effective: string;
  known: string[];
  expected: string;
}
const table = JSON.parse(
  readFileSync(path.resolve(__dirname, "../../../tests/fixtures/street_similarity_golden.json"), "utf8"),
) as { schema_version: number; pairs: Pair[]; snaps: SnapRow[] };

describe("golden table shape", () => {
  it("meets the minimum sizes of requirement 22.11", () => {
    expect(table.schema_version).toBe(1);
    expect(table.pairs.length).toBeGreaterThanOrEqual(100);
    expect(table.snaps.length).toBeGreaterThanOrEqual(20);
    expect(table.pairs.filter((p) => 200 * p.m < 88 * p.t).length).toBeGreaterThanOrEqual(10);
    expect(table.pairs.filter((p) => 200 * p.m >= 88 * p.t).length).toBeGreaterThanOrEqual(10);
    expect(table.pairs.some((p) => p.b.length >= 200)).toBe(true); // the autojunk rule is exercised
  });
});

describe("Street_Similarity equals difflib on every pair of the golden table", () => {
  it("gives the same m and t, and the same ratio within 1e-12", () => {
    for (const p of table.pairs) {
      const s = similarity(p.a, p.b);
      expect({ a: p.a, b: p.b, m: s.m, t: s.t }).toEqual({ a: p.a, b: p.b, m: p.m, t: p.t });
      expect(Math.abs(similarityRatio(s) - p.ratio)).toBeLessThanOrEqual(1e-12);
      expect(matchingChars(p.a, p.b)).toBe(p.m);
    }
  });
  it("Blue Quill Ave against Blue Hill Ave is 12 of 27 characters, 0.889", () => {
    expect(similarity("blue quill ave", "blue hill ave")).toEqual({ m: 12, t: 27 });
    expect(200 * 12 >= 88 * 27).toBe(true);
  });
});

describe("Street_Snap equals the expected result on every row of the golden table", () => {
  for (const [i, row] of table.snaps.entries()) {
    const known = buildKnownStreetSet("boston", [], row.known.map((name) => ({ name, in1950Only: false })));
    const reversed = buildKnownStreetSet("boston", [], [...row.known].reverse().map((name) => ({ name, in1950Only: false })));
    it(`row ${i}: ${JSON.stringify(row.effective)} -> ${JSON.stringify(row.expected)}`, () => {
      expect(snapStreet(row.effective, known, "boston", EMPTY_ALIASES)).toBe(row.expected);
      expect(snapStreetNaive(row.effective, known, "boston", EMPTY_ALIASES)).toBe(row.expected);
      expect(snapStreet(row.effective, reversed, "boston", EMPTY_ALIASES)).toBe(row.expected);
    });
  }
});
