// Source hygiene of `src/lib/fixtures` (experience task 3.6, second and third assertions).
//
// The first assertion of 3.6 (computeGeometry returns Geometry_Source `detected` on each Fixture_Page_Image, Req 24.11)
// lives in `fixtureFiles.test.ts`, in "Fixture_Page_Images", and runs on the committed re-encoded files.
//
// This file greps the source text of the directory, comments included:
//   - no reference to an answer-key file (`*_key*.json`) or to `reader_baseline.json` (Req 24.8);
//   - no call of the platform's `fetch` (Req 24.1: Fixture_Mode makes no network request). The only match allowed is
//     the identifier `createFixtureFetch` in `fetch.ts`, which builds the file-backed fixture fetch.
// Reads no Answer_Key and no reader baseline: it reads only the .ts files of `src/lib/fixtures`.
// Validates: Requirements 24.1, 24.8.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const DIR = join(__dirname, "..", "..", "src", "lib", "fixtures");

function sources(): { file: string; text: string }[] {
  return readdirSync(DIR, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => {
      const file = join(e.parentPath, e.name);
      return { file: file.slice(DIR.length + 1), text: readFileSync(file, "utf8") };
    });
}

// A file name of an answer key (`house_numbers_key.json`, `households_key.json`, any `*_key*.json`) or of the reader
// baseline. Case-insensitive; the stem may carry letters, digits, dots, dashes and underscores.
const KEY_FILE = /[\w.-]*_key[\w.-]*\.json/gi;
const BASELINE_FILE = /reader_baseline(\.json)?/gi;

/** Every match of a forbidden file name in `text`. */
function forbiddenFileRefs(text: string): string[] {
  return [...(text.match(KEY_FILE) ?? []), ...(text.match(BASELINE_FILE) ?? [])];
}

// Any identifier that ends in "fetch" (any case) and is followed by an opening parenthesis: `fetch(`, `globalThis.fetch(`,
// `createFixtureFetch(`. The captured group is the whole identifier.
const FETCH_CALL = /([A-Za-z0-9_$]*fetch)\s*\(/gi;

/** The identifiers of every `...fetch(` in `text`. */
function fetchCalls(text: string): string[] {
  return [...text.matchAll(FETCH_CALL)].map((m) => m[1]!);
}

/** The allowed match: the factory of the fixture fetch, in `fetch.ts` only. */
const ALLOWED = { file: "fetch.ts", identifier: "createFixtureFetch" } as const;

describe("lib/fixtures source hygiene", () => {
  it("scans the real directory (not an empty list)", () => {
    const files = sources().map((s) => s.file).sort();
    expect(files).toEqual(expect.arrayContaining(["bind.ts", "fetch.ts", "mode.ts", "resolve.ts", "scenarios.ts", "serverMode.ts"]));
  });

  it("never references an answer-key file or reader_baseline.json, comments included", () => {
    const hits = sources().flatMap((s) => forbiddenFileRefs(s.text).map((h) => `${s.file}: ${h}`));
    expect(hits).toEqual([]);
  });

  it("has no `fetch(` apart from createFixtureFetch in fetch.ts", () => {
    const hits = sources().flatMap((s) =>
      fetchCalls(s.text)
        .filter((id) => !(s.file === ALLOWED.file && id === ALLOWED.identifier))
        .map((id) => `${s.file}: ${id}(`),
    );
    expect(hits).toEqual([]);
  });

  it("keeps the one allowed match real: fetch.ts defines createFixtureFetch", () => {
    const fetchTs = sources().find((s) => s.file === ALLOWED.file)!;
    expect(fetchCalls(fetchTs.text)).toContain(ALLOWED.identifier);
  });

  describe("the scanners themselves", () => {
    it("flag key and baseline file names in code and in comments", () => {
      expect(forbiddenFileRefs("// see tests/fixtures/house_numbers_key.json")).toEqual(["house_numbers_key.json"]);
      expect(forbiddenFileRefs('readFile("households_key.json")')).toEqual(["households_key.json"]);
      expect(forbiddenFileRefs("/* tests/baselines/reader_baseline.json */")).toEqual(["reader_baseline.json"]);
      expect(forbiddenFileRefs("reader_baseline")).toEqual(["reader_baseline"]);
    });

    it("leave unrelated text alone", () => {
      expect(forbiddenFileRefs("const STORE_KEY = Symbol.for('x'); // Answer_Key, pages_haiku_nyc_boston.json")).toEqual([]);
    });

    it("flag every spelling of a fetch call and name the one allowed identifier", () => {
      expect(fetchCalls("await fetch(url)")).toEqual(["fetch"]);
      expect(fetchCalls("globalThis.fetch (url)")).toEqual(["fetch"]);
      expect(fetchCalls("window.fetch(url); realFetch(url)")).toEqual(["fetch", "realFetch"]);
      expect(fetchCalls("export function createFixtureFetch(o) {}")).toEqual(["createFixtureFetch"]);
    });

    it("do not flag a bare mention or a property named fetch", () => {
      expect(fetchCalls("fetch: fixtureFetch, // the fetch of Fixture_Mode")).toEqual([]);
    });
  });
});
