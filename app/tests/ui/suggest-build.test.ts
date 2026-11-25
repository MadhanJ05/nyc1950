// Suggestion_Builder on the committed inputs, in memory. Writes nothing to disk (the builder's `run()` is not called).
// Validates: Requirements 3.13, 28.2 (plus 3.11 and 3.12 for the size limit and the committed index).
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { DEFAULT_PATHS, MAX_GZIP_BYTES, buildSuggestIndex, loadInputs, type BuildResult } from "../../scripts/suggest-build";

const OUTCOMES = ["current", "typo", "vanished", "undecided", "exists_today", "not_in_outlines"];

let first: BuildResult;
let westEndStreets: string[];

beforeAll(() => {
  const loaded = loadInputs();
  westEndStreets = loaded.westEnd;
  first = buildSuggestIndex(loaded.inputs, loaded.westEnd);
});

describe("Suggestion_Builder on the committed inputs", () => {
  it("does not offer Amsterdan Ave as a Suggestion street (Req 3.13)", () => {
    const manhattan = first.index.cities.manhattan.streets;
    for (const [city, c] of Object.entries(first.index.cities)) {
      expect(c.streets.some((e) => e[0] === "Amsterdan Ave"), `${city} has a street named Amsterdan Ave`).toBe(false);
    }
    // The misspelling resolves to the real street, which carries it as "also" text, and nothing is flagged Vanished for it.
    const amsterdam = manhattan.filter((e) => e[0] === "Amsterdam Ave");
    expect(amsterdam.length).toBeGreaterThan(0);
    expect(amsterdam.every((e) => e[2] === 0)).toBe(true);
    expect(amsterdam.some((e) => e[3].includes("Amsterdan Ave"))).toBe(true);
    expect(first.report.cities.manhattan.vanished).not.toContain("Amsterdan Ave");
    expect(first.report.cities.manhattan.typo_names.map((t) => t.name)).not.toContain("Amsterdan Ave");
  });

  it("reports every West End street name with an outcome (Req 3.13, 28.2)", () => {
    const file = JSON.parse(readFileSync(DEFAULT_PATHS.westEnd, "utf8")) as { streets: { name: string; kind: string }[] };
    const expected = file.streets.filter((s) => s.kind === "street").map((s) => s.name);
    expect(expected.length).toBeGreaterThan(0);
    expect(westEndStreets).toEqual(expected);
    expect(first.report.west_end.map((w) => w.name)).toEqual(expected);
    for (const w of first.report.west_end) expect(OUTCOMES, `outcome of ${w.name}`).toContain(w.outcome);
  });

  it("flags every West End street reported as vanished in the index", () => {
    const flagged = new Set(first.index.cities.boston.streets.filter((e) => e[2] === 1).map((e) => e[0].toLowerCase()));
    for (const w of first.report.west_end.filter((x) => x.outcome === "vanished")) {
      expect(w.names.some((n) => flagged.has(n.toLowerCase())), `${w.name} is flagged Vanished`).toBe(true);
    }
  });

  it("is deterministic: two builds from freshly read inputs are byte-identical (Req 3.12)", () => {
    const again = loadInputs();
    const second = buildSuggestIndex(again.inputs, again.westEnd);
    expect(second.json).toBe(first.json);
    expect(second.sha8).toBe(first.sha8);
    expect(second.report).toEqual(first.report);
  });

  it("stays within the 250 KB gzip limit (Req 3.11)", () => {
    expect(MAX_GZIP_BYTES).toBe(250 * 1024);
    expect(first.gzipBytes).toBeGreaterThan(0);
    expect(first.gzipBytes).toBeLessThanOrEqual(MAX_GZIP_BYTES);
  });

  it("matches the committed index and pointer, so a stale index fails the build", () => {
    const dir = DEFAULT_PATHS.suggestDir;
    const expectedFile = `index.${first.sha8}.json`;
    expect(first.report.index.file).toBe(expectedFile);

    const pointer = JSON.parse(readFileSync(path.join(dir, "current.json"), "utf8")) as { file: string };
    expect(pointer, "current.json is stale: run `npm --prefix app run suggest:build`").toEqual({ file: expectedFile });

    const indexPath = path.join(dir, expectedFile);
    expect(existsSync(indexPath), `${expectedFile} is missing: run \`npm --prefix app run suggest:build\``).toBe(true);
    expect(readFileSync(indexPath, "utf8")).toBe(first.json);

    expect(readdirSync(dir).filter((f) => /^index\..+\.json$/.test(f))).toEqual([expectedFile]);
  });
});
