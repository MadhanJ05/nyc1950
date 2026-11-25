// Feature: census-mcp, Property 5
// Property 5: Cached readings are allowlisted, suppression-filtered and unmodified.
// Validates: Requirements 7.3, 7.4, 7.5.
//
// For any stored reading/header JSON (with extra keys such as "race") and any SuppressionSet, get_cached_reading outputs
// only the PersonRecord fields and the three header fields, omits persons on suppressed lines, omits the header when it
// is suppressed, and every surviving value equals the stored one exactly (no trimming, casing or spelling change).
// The cache is a stub that returns the generated JSON; offline, no network. PROPERTY_QUICK=1 lowers the runs and fixes
// the seed; otherwise the seed is printed and PROPERTY_SEED replays it.
import fc from "fast-check";
import { beforeAll, describe, expect, it } from "vitest";
import { buildDeps } from "../../mcp/server";
import { getCachedReading, type McpDeps } from "../../mcp/tools";
import { headerSuppressionKey, suppressionKey } from "../../src/lib/reader/evidence";
import { FIXTURE_PAGE } from "../../src/lib/fixtures/paths";
import type { HouseholdReading, PageHeader } from "../../src/lib/reader/types";

const INPUT = { city: "manhattan", ed: FIXTURE_PAGE.ed, file: FIXTURE_PAGE.file };

const PERSON_KEYS = [
  "line",
  "surname",
  "given_name",
  "surname_from_ditto",
  "relationship",
  "sex",
  "age_as_written",
  "birthplace",
  "occupation",
  "industry",
  "legibility",
].sort();
const HEADER_KEYS = ["date_started", "sheet_number", "enumerator_name"].sort();
const EXTRA_KEYS = ["race", "Race", "color", "extra", "notes", "v2", "other"];

const QUICK = process.env.PROPERTY_QUICK === "1";
const SEED = ((): number => {
  const given = process.env.PROPERTY_SEED;
  if (given !== undefined) {
    const n = Number(given);
    if (Number.isInteger(n)) return n;
  }
  if (QUICK) return 20261124;
  return Math.floor(Math.random() * 2 ** 32) | 0;
})();
console.info(`Property 5 (getCachedReading.property.test.ts): fast-check seed = ${SEED} (replay with PROPERTY_SEED=${SEED})`);
const RUNS = QUICK ? 100 : 200;

let base: McpDeps;
beforeAll(async () => {
  base = await buildDeps({ READER_FIXTURES: "1" });
});

type Rec = Record<string, unknown>;

// Strings as the enumerator might have written them: padding, odd casing, accents, punctuation, empty.
const arbText = fc.oneof(
  fc.string({ maxLength: 12 }),
  fc.constantFrom("  Ameila ", "McDONALD", "o'brien", "Muñoz", "", "—", "Wm.", "Jos ", "LEE  ", "  "),
);
const arbExtras = fc.dictionary(fc.constantFrom(...EXTRA_KEYS), fc.oneof(arbText, fc.integer(), fc.boolean(), fc.constant(null)));

const arbPerson = fc
  .record({
    line: fc.integer({ min: 1, max: 30 }),
    surname: arbText,
    given_name: arbText,
    surname_from_ditto: fc.boolean(),
    relationship: arbText,
    sex: arbText,
    age_as_written: arbText,
    birthplace: arbText,
    occupation: arbText,
    industry: arbText,
    legibility: fc.constantFrom("clear", "unclear", "illegible"),
  })
  .chain((p) => arbExtras.map((x): Rec => ({ ...x, ...p })));

const arbHeader = fc
  .record({
    date_started: fc.option(arbText, { nil: null }),
    sheet_number: fc.option(arbText, { nil: null }),
    enumerator_name: fc.option(arbText, { nil: null }),
  })
  .chain((h) => arbExtras.map((x): Rec => ({ ...x, v: 1, ...h })));

interface Body {
  persons: Rec[];
  header: Rec | null;
}

describe("Property 5: get_cached_reading output is allowlisted, suppression-filtered and unmodified", () => {
  it("holds for any stored reading/header with extra keys and any suppression set", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(arbPerson, { maxLength: 12 }),
        arbHeader,
        fc.uniqueArray(fc.integer({ min: 1, max: 30 }), { maxLength: 30 }),
        fc.boolean(),
        async (persons, header, suppressedLines, headerSuppressed) => {
          const keys = suppressedLines.map((n) => suppressionKey(FIXTURE_PAGE.ed, FIXTURE_PAGE.file, n));
          if (headerSuppressed) keys.push(headerSuppressionKey(FIXTURE_PAGE.ed, FIXTURE_PAGE.file));
          const urls: string[] = [];
          const deps: McpDeps = {
            ...base,
            cache: {
              ...base.cache,
              getReading: async () => ({ v: 1, persons } as unknown as HouseholdReading),
              getHeader: async () => header as unknown as PageHeader,
            } as McpDeps["cache"],
            suppressions: async () => new Set(keys),
            fetch: async (url) => {
              urls.push(String(url));
              throw new Error("no network in this test");
            },
          };

          const r = await getCachedReading(deps, INPUT);
          expect("isError" in r).toBe(false);
          const out = JSON.parse(r.content[0].text) as Body;

          // Persons: only surviving lines, in stored order, each with exactly the allowlisted keys and stored values.
          const hidden = new Set(suppressedLines);
          const expected = persons.filter((p) => !hidden.has(p.line as number));
          expect(out.persons.length).toBe(expected.length);
          out.persons.forEach((p, i) => {
            expect(Object.keys(p).sort()).toEqual(PERSON_KEYS);
            expect(hidden.has(p.line as number)).toBe(false);
            for (const k of PERSON_KEYS) expect(p[k]).toStrictEqual(expected[i][k]);
          });

          // Header: absent when suppressed; otherwise exactly the three fields with the stored values.
          if (headerSuppressed) {
            expect(out.header).toBeNull();
          } else {
            expect(Object.keys(out.header!).sort()).toEqual(HEADER_KEYS);
            for (const k of HEADER_KEYS) expect(out.header![k]).toStrictEqual(header[k]);
          }

          // No key outside the allowlists anywhere in the output (no race).
          const allKeys = new Set<string>();
          for (const p of out.persons) Object.keys(p).forEach((k) => allKeys.add(k));
          if (out.header) Object.keys(out.header).forEach((k) => allKeys.add(k));
          for (const k of allKeys) expect([...PERSON_KEYS, ...HEADER_KEYS]).toContain(k);
          expect(Object.keys(out).sort()).toEqual(["header", "persons"]);
          expect(urls).toEqual([]);
        },
      ),
      { numRuns: RUNS, seed: SEED },
    );
  });
});
