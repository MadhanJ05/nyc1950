import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { adaptHousehold, adaptScan, parseReadingValueForEval, type EvalReading } from "../../scripts/reader-eval/adapter";
import {
  HOUSEHOLD_FIELDS,
  atLeast,
  closeMatch,
  compareFractions,
  matchingChars,
  nunit,
  scoreHouseNumbers,
  scoreHouseholds,
  scoreLookupsPython,
  scoreLookupsRuntime,
  type HouseNumbersKey,
  type HouseholdsKey,
} from "../../scripts/reader-eval/score";
import type { PageScan } from "../../src/lib/reader/types";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "../../..");
const readJson = (rel: string): any => JSON.parse(readFileSync(path.join(REPO, rel), "utf8"));

// Read-only inputs: the answer keys, the recordings and the Python reference (written by task 12.1).
const KEY: HouseNumbersKey = readJson("tests/fixtures/house_numbers_key.json");
const HKEY: HouseholdsKey = readJson("tests/fixtures/households_key.json");
const REF = readJson("tests/baselines/reader_python_reference.json");

const SCAN_NAMES = ["sonnet_strip", "haiku_strip"] as const;
const HOUSEHOLD_NAMES = ["sonnet", "haiku"] as const;

function adaptedScans(name: (typeof SCAN_NAMES)[number]): Record<string, PageScan> {
  const rec = readJson(`tests/baselines/${REF.scans[name].file}`);
  return Object.fromEntries(
    Object.keys(KEY)
      .filter((t) => rec[t] !== undefined)
      .map((t) => [t, adaptScan(rec[t], { ed: KEY[t].ed, page: t })]),
  );
}

function adaptedReadings(name: (typeof HOUSEHOLD_NAMES)[number]): Record<string, EvalReading> {
  const rec = readJson(`tests/baselines/${REF.households[name].file}`);
  const out: Record<string, EvalReading> = {};
  for (const tag of Object.keys(HKEY)) {
    const reading = parseReadingValueForEval(adaptHousehold(rec[tag], { ed: "-", page: tag }));
    if (reading === null) throw new Error(`reading for ${tag} did not parse`);
    out[tag] = reading;
  }
  return out;
}

describe("house numbers: TS scorer equals the Python reference (apartment rule off)", () => {
  for (const name of SCAN_NAMES) {
    it(`${name}: counts and error count equal reader_python_reference.json`, () => {
      const ref = REF.scans[name];
      const scans = adaptedScans(name);
      expect(Object.keys(scans)).toHaveLength(ref.pages_in_recording);
      const { counts, errors } = scoreHouseNumbers(KEY, scans, { apartmentRule: false });
      expect(counts).toEqual(ref.counts);
      expect(errors).toHaveLength(ref.error_count);
    });
  }

  it("reproduces the expected figures: Sonnet 367/369 and Haiku 357/367 house numbers", () => {
    const sonnet = scoreHouseNumbers(KEY, adaptedScans("sonnet_strip"), { apartmentRule: false }).counts;
    const haiku = scoreHouseNumbers(KEY, adaptedScans("haiku_strip"), { apartmentRule: false }).counts;
    expect([sonnet.house_ok, sonnet.house_entries]).toEqual([367, 369]);
    expect([haiku.house_ok, haiku.house_entries]).toEqual([357, 367]);
  });

  it("the apartment rule never lowers the house-number numerator or denominator on the recordings", () => {
    for (const name of SCAN_NAMES) {
      const scans = adaptedScans(name);
      const off = scoreHouseNumbers(KEY, scans, { apartmentRule: false }).counts;
      const on = scoreHouseNumbers(KEY, scans, { apartmentRule: true }).counts;
      expect(on.house_entries).toBe(off.house_entries);
      expect(on.house_ok).toBeGreaterThanOrEqual(off.house_ok);
      expect(on.apt_only_noinvent).toBeGreaterThanOrEqual(off.apt_only_noinvent);
    }
  });
});

describe("lookup pairs", () => {
  for (const name of SCAN_NAMES) {
    const ref = REF.scans[name];

    it(`${name}: the Python-rules port with the rule off equals the reference lookups exactly`, () => {
      const l = scoreLookupsPython(KEY, adaptedScans(name), { apartmentRule: false });
      expect({
        addresses: l.addresses,
        all_pages_found: l.all_pages_found,
        some_page_found: l.some_page_found,
        pair_recall: l.pair_recall,
        spurious_pairs: l.spurious_pairs,
        wrong_pages: l.wrong_pages,
      }).toEqual(ref.lookups);
    });

    it(`${name}: with the rule on, carryForward + findLineMatches find >= the Python pair count`, () => {
      const scans = adaptedScans(name);
      const py = scoreLookupsPython(KEY, scans, { apartmentRule: false });
      // The Python count |K & M| is recovered from the reference's recall and the key's |K|.
      const pythonFound = Math.round(ref.lookups.pair_recall * py.key_pairs);
      expect(pythonFound).toBe(py.found);
      expect(Math.round((pythonFound / py.key_pairs) * 1000) / 1000).toBe(ref.lookups.pair_recall);

      const runtime = scoreLookupsRuntime(KEY, scans);
      expect(runtime.key_pairs).toBe(py.key_pairs);
      expect(runtime.found).toBeGreaterThanOrEqual(pythonFound);
      // The Python port with the rule applied must not lose pairs either.
      const pyRule = scoreLookupsPython(KEY, scans, { apartmentRule: true });
      expect(pyRule.found).toBeGreaterThanOrEqual(pythonFound);
    });

    it(`${name}: asking for the key's street is stricter (a misread street is no match) and never finds more`, () => {
      const scans = adaptedScans(name);
      const carried = scoreLookupsRuntime(KEY, scans, { street: "carried" });
      const strict = scoreLookupsRuntime(KEY, scans, { street: "key" });
      expect(strict.found).toBeLessThanOrEqual(carried.found);
      expect(strict.found).toBeGreaterThan(0);
    });
  }
});

describe("households: TS scorer equals the Python reference", () => {
  for (const name of HOUSEHOLD_NAMES) {
    it(`${name}: fields, error count and missed persons equal reader_python_reference.json`, () => {
      const ref = REF.households[name];
      const s = scoreHouseholds(HKEY, adaptedReadings(name));
      const got = Object.fromEntries(HOUSEHOLD_FIELDS.map((f) => [f, [s.fields[f].correct, s.fields[f].scored]]));
      expect(got).toEqual(ref.fields);
      expect(s.errors).toHaveLength(ref.error_count);
      expect(s.missed_persons).toBe(ref.missed_persons);
    });
  }

  it("reproduces the expected Sonnet figures: surname close 67/70, given name close 72/75", () => {
    const s = scoreHouseholds(HKEY, adaptedReadings("sonnet"));
    expect(s.fields.surname_close).toEqual({ correct: 67, scored: 70 });
    expect(s.fields.given_close).toEqual({ correct: 72, scored: 75 });
  });
});

describe("scorer rules", () => {
  const key: HouseNumbersKey = {
    p1: {
      ed: "1-1",
      idx: 1,
      entries: [
        { line: 1, street: "Barry", house: "1642", unit: "1 Fl" },
        { line: 2, street: "Barry", house: "", unit: "Base" },
        { line: 5, street: "Barry", house: "1644", unit: "2 Fl" },
      ],
    },
  };
  const e = (line: number, house_number: string, unit = "", confidence: "high" | "low" = "high") => ({
    line,
    house_number,
    unit,
    street: "Barry Ave",
    confidence,
  });

  it("counts missed key lines separately and keeps them out of the house denominator", () => {
    const scan: PageScan = { v: 1, entries: [e(1, "1642", "1 Fl")] };
    const { counts } = scoreHouseNumbers(key, { p1: scan }, { apartmentRule: false });
    expect(counts.entries).toBe(3);
    expect(counts.missed).toBe(2);
    expect(counts.house_entries).toBe(1);
    expect(counts.house_ok).toBe(1);
  });

  it("matches a scan entry one line away only when the key has no entry there", () => {
    // Key line 2 is read on line 3: line 1 is used and has a key entry, line 3 has none, so it matches.
    const scan: PageScan = { v: 1, entries: [e(1, "1642", "1 Fl"), e(3, "", "Base"), e(5, "1644", "2 Fl")] };
    const { counts } = scoreHouseNumbers(key, { p1: scan }, { apartmentRule: false });
    expect(counts.missed).toBe(0);
    expect(counts.extra).toBe(0);
    expect(counts.apt_only).toBe(1);
  });

  it("the apartment rule turns a 1-2 digit house number with no unit into a unit, so it is not an invented house", () => {
    const scan: PageScan = { v: 1, entries: [e(1, "1642", "1 Fl"), e(2, "2", ""), e(5, "1644", "2 Fl")] };
    const off = scoreHouseNumbers(key, { p1: scan }, { apartmentRule: false }).counts;
    const on = scoreHouseNumbers(key, { p1: scan }, { apartmentRule: true }).counts;
    expect(off.apt_only_noinvent).toBe(0);
    expect(on.apt_only_noinvent).toBe(1);
  });

  it("a key person with no reading counts wrong in every field; '?' fields are skipped for read persons", () => {
    const hkey: HouseholdsKey = {
      s: [
        { line: 1, surname: "?", given: "Doris", relationship: "head", age: 67, birthplace: "Illinois", occupation: "" },
        { line: 2, surname: "Benz", given: "Anna", relationship: "wife", age: "?", birthplace: "Ohio", occupation: "?" },
      ],
    };
    const reading: EvalReading = {
      v: 1,
      persons: [
        {
          line: 1,
          surname: "X",
          given_name: "Doris",
          surname_from_ditto: false,
          relationship: "Head",
          sex: "F",
          age_as_written: "67",
          birthplace: "Illinois",
          occupation: "",
          industry: "",
          legibility: "unknown",
        },
      ],
    };
    const s = scoreHouseholds(hkey, { s: reading });
    expect(s.missed_persons).toBe(1);
    // line 1 (read): surname skipped, given/relationship/age/birthplace right, occupation "" skipped.
    // line 2 (missing): every field scored once and wrong.
    expect(s.fields.surname_exact).toEqual({ correct: 0, scored: 1 });
    expect(s.fields.given_close).toEqual({ correct: 1, scored: 2 });
    expect(s.fields.age).toEqual({ correct: 1, scored: 2 });
    expect(s.fields.occupation).toEqual({ correct: 0, scored: 1 });
    expect(() => scoreHouseholds(hkey, {})).toThrow(/sheet s/);
  });

  it("matchingChars equals Python difflib on tie-breaking cases", () => {
    // Values from difflib.SequenceMatcher(None, a, b).ratio() * (len(a) + len(b)) / 2.
    const table: Array<[string, string, number]> = [
      ["abab", "baba", 3],
      ["hellrig", "hellrich", 6],
      ["schmidt", "smith", 4],
      ["wlodarczyk", "wlodarczak", 9],
      ["aabbaa", "abaaba", 4],
      ["xabcy", "yabcx", 3],
      ["mississippi", "missouri", 5],
      ["abcabcabc", "bcabcabca", 8],
      ["stephenson", "stevenson", 8],
      ["kowalski", "kowalsky", 7],
      ["ameila", "amelia", 5],
      ["", "", 0],
      ["abc", "", 0],
    ];
    for (const [a, b, m] of table) expect(matchingChars(a, b)).toBe(m);
  });

  it("closeMatch: equal letters, or > 3 letters and ratio at the exact threshold", () => {
    expect(closeMatch("O'Brien", "obrien")).toBe(true);
    expect(closeMatch("abc", "abd")).toBe(false); // 3 letters: only equality counts
    expect(closeMatch("kowalski", "kowalsky")).toBe(true); // 14/16 = 0.875
    expect(closeMatch("ameila", "amelia")).toBe(false); // 10/12 < 0.85
    // exactly 0.85 passes: 34/40
    expect(closeMatch("a".repeat(20), "a".repeat(17) + "b".repeat(3))).toBe(true);
  });

  it("nunit treats '1st Floor' and '1 Fl' alike", () => {
    expect(nunit("1st Floor")).toBe(nunit("1 Fl"));
    expect(nunit("Basement")).toBe(nunit("Base"));
  });

  it("fractions compare exactly by cross-multiplication", () => {
    expect(compareFractions({ correct: 367, scored: 369 }, { correct: 99, scored: 100 })).toBe(1);
    expect(atLeast({ correct: 99, scored: 100 }, { correct: 99, scored: 100 })).toBe(true);
    expect(atLeast({ correct: 98, scored: 100 }, { correct: 99, scored: 100 })).toBe(false);
    expect(() => compareFractions({ correct: 0, scored: 0 }, { correct: 1, scored: 2 })).toThrow(RangeError);
  });

  it("property: compareFractions agrees with BigInt cross-multiplication and is antisymmetric", () => {
    const frac = fc.record({ correct: fc.nat(1_000_000), scored: fc.integer({ min: 1, max: 1_000_000 }) });
    fc.assert(
      fc.property(frac, frac, (x, y) => {
        const l = BigInt(x.correct) * BigInt(y.scored);
        const r = BigInt(y.correct) * BigInt(x.scored);
        const want = l < r ? -1 : l > r ? 1 : 0;
        expect(compareFractions(x, y)).toBe(want);
        expect(compareFractions(y, x)).toBe(-want || 0);
      }),
    );
  });
});
