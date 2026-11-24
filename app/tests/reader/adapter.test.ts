import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  AdapterError,
  adaptHousehold,
  adaptScan,
  parseReadingForEval,
  parseReadingValueForEval,
  type EvalReading,
} from "../../scripts/reader-eval/adapter";
import { parseReading } from "../../src/lib/reader/read";
import { parseScan } from "../../src/lib/reader/scan";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "../../..");
const BASELINES = path.join(REPO, "tests/baselines");

const readBytes = (p: string): Buffer => readFileSync(p);
const readJson = (p: string): any => JSON.parse(readFileSync(p, "utf8"));

const SCAN_FILES = ["pages_sonnet_strip.json", "pages_haiku_strip.json"];
const HOUSEHOLD_FILES = ["households_sonnet.json", "households_haiku.json"];

// Sheet id -> ED, from the hand-made answer key (read only).
const KEY: Record<string, { ed: string }> = readJson(path.join(REPO, "tests/fixtures/house_numbers_key.json"));
const edOf = (sheet: string): string => KEY[sheet]?.ed ?? "?";

const PERSON_FIELDS = [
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
];

describe("adaptScan on the recorded prototype scans", () => {
  for (const file of SCAN_FILES) {
    const recs = readJson(path.join(BASELINES, file));
    it(`${file}: all 29 sheets convert, keep every entry and pass the runtime parser`, () => {
      const sheets = Object.keys(recs);
      expect(sheets).toHaveLength(29);
      let entries = 0;
      for (const sheet of sheets) {
        const scan = adaptScan(recs[sheet], { ed: edOf(sheet), page: sheet });
        expect(scan.v).toBe(1);
        // The recordings are clean, so the runtime rules (lines 1..30, sorted, 5 fields) drop nothing.
        expect(scan.entries).toEqual(recs[sheet].entries);
        // Passing the runtime parser means parsing it again changes nothing.
        expect(parseScan(JSON.stringify(scan))).toEqual(scan);
        entries += scan.entries.length;
      }
      expect(entries).toBe(398);
    });
  }

  it("drops cost and timing fields and does not change values", () => {
    const rec = {
      cost: 1,
      in: 2,
      out: 3,
      secs: 4,
      stop: "end_turn",
      entries: [{ line: 3, house_number: " 12A ", unit: "", street: "W 61st St", confidence: "low" }],
    };
    expect(adaptScan(rec, { ed: "1-1", page: "x" })).toEqual({ v: 1, entries: rec.entries });
  });

  it("accepts a scan with zero entries", () => {
    expect(adaptScan({ entries: [] }, { ed: "1-1", page: "x" })).toEqual({ v: 1, entries: [] });
  });

  it("fails naming the ED and the page when an entry field has the wrong type", () => {
    const bad = { entries: [{ line: 1, house_number: 12, unit: "", street: "Barry", confidence: "high" }] };
    let err: unknown;
    try {
      adaptScan(bad, { ed: "103-4373", page: "il_01" });
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(AdapterError);
    const e = err as AdapterError;
    expect(e.ed).toBe("103-4373");
    expect(e.page).toBe("il_01");
    expect(e.message).toContain("103-4373");
    expect(e.message).toContain("il_01");
  });

  it("fails when `entries` is missing or the recording is not an object", () => {
    expect(() => adaptScan({ cost: 1 }, { ed: "A", page: "p" })).toThrow(/ED A page p/);
    expect(() => adaptScan(null, { ed: "A", page: "p" })).toThrow(AdapterError);
    expect(() => adaptScan([], { ed: "A", page: "p" })).toThrow(AdapterError);
  });
});

describe("adaptHousehold on the recorded prototype households", () => {
  for (const file of HOUSEHOLD_FILES) {
    const recs = readJson(path.join(BASELINES, file));
    it(`${file}: defaults, age string and unchanged shared fields on all 3 sheets`, () => {
      expect(Object.keys(recs).sort()).toEqual(["il_01", "mi_01", "mi_04"]);
      let persons = 0;
      for (const sheet of Object.keys(recs)) {
        const reading = adaptHousehold(recs[sheet], { ed: edOf(sheet), page: sheet });
        expect(reading.persons).toHaveLength(recs[sheet].persons.length);
        reading.persons.forEach((p, i) => {
          const src = recs[sheet].persons[i];
          expect(Object.keys(p).sort()).toEqual([...PERSON_FIELDS].sort());
          expect(p.legibility).toBe("unknown");
          expect(p.surname_from_ditto).toBe(false);
          expect(p.age_as_written).toBe(String(src.age));
          for (const f of ["line", "surname", "given_name", "relationship", "sex", "birthplace", "occupation", "industry"]) {
            expect((p as any)[f]).toBe(src[f]);
          }
          persons++;
        });
      }
      expect(persons).toBe(83);
    });

    it(`${file}: a recorded age of -1 becomes "-1", as the prototype scored it`, () => {
      const all = Object.keys(recs).flatMap((s) =>
        adaptHousehold(recs[s], { ed: edOf(s), page: s }).persons.filter((p) => p.age_as_written === "-1"),
      );
      expect(all).toHaveLength(2);
    });
  }

  it("round trip: removing the defaults and turning age_as_written back into age gives the recording", () => {
    for (const file of HOUSEHOLD_FILES) {
      const recs = readJson(path.join(BASELINES, file));
      for (const sheet of Object.keys(recs)) {
        const reading = adaptHousehold(recs[sheet], { ed: edOf(sheet), page: sheet });
        const back = reading.persons.map((p) => {
          const { legibility: _l, surname_from_ditto: _d, age_as_written, ...rest } = p;
          return { ...rest, age: Number(age_as_written) };
        });
        expect(back).toEqual(recs[sheet].persons);
      }
    }
  });

  it("gives an empty age_as_written for a null or absent age", () => {
    const base = { line: 1, surname: "A", given_name: "B", relationship: "", sex: "", birthplace: "", occupation: "", industry: "" };
    const r = adaptHousehold({ persons: [{ ...base, age: null }, { ...base, line: 2 }] }, { ed: "1", page: "p" });
    expect(r.persons.map((p) => p.age_as_written)).toEqual(["", ""]);
  });

  it("passes a runtime-shape person through unchanged", () => {
    const person = {
      line: 4,
      surname: "Smith",
      given_name: "Ann",
      surname_from_ditto: true,
      relationship: "wife",
      sex: "F",
      age_as_written: "3 mos",
      birthplace: "Ohio",
      occupation: "",
      industry: "",
      legibility: "unclear",
    };
    expect(adaptHousehold({ persons: [person] }, { ed: "1", page: "p" }).persons[0]).toEqual(person);
  });

  it("fails naming the ED and the page for a missing shared field or a wrong type", () => {
    const recs = readJson(path.join(BASELINES, "households_sonnet.json"));
    const missing = structuredClone(recs.il_01);
    delete missing.persons[3].birthplace;
    expect(() => adaptHousehold(missing, { ed: "103-4373", page: "il_01" })).toThrow(
      /ED 103-4373 page il_01.*line 4.*birthplace/,
    );

    const wrongAge = structuredClone(recs.mi_01);
    wrongAge.persons[0].age = "34";
    let err: unknown;
    try {
      adaptHousehold(wrongAge, { ed: "85-254", page: "mi_01" });
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(AdapterError);
    expect((err as AdapterError).ed).toBe("85-254");
    expect((err as AdapterError).page).toBe("mi_01");

    expect(() => adaptHousehold({ persons: [{ line: 1.5 }] }, { ed: "E", page: "P" })).toThrow(/ED E page P/);
    expect(() => adaptHousehold({}, { ed: "E", page: "P" })).toThrow(/ED E page P/);
  });
});

describe("parseReadingForEval", () => {
  const adapted = (sheet: string, file = "households_sonnet.json"): EvalReading =>
    adaptHousehold(readJson(path.join(BASELINES, file))[sheet], { ed: edOf(sheet), page: sheet });

  it("accepts adapted readings with legibility unknown, which the runtime parser rejects", () => {
    const reading = adapted("il_01");
    const text = JSON.stringify(reading);
    expect(parseReading(text)).toBeNull();
    const parsed = parseReadingForEval(text);
    expect(parsed).not.toBeNull();
    expect(parsed!.persons).toHaveLength(reading.persons.length);
    expect(parsed!.persons.every((p) => p.legibility === "unknown")).toBe(true);
    // Recorded values are not changed.
    expect(parsed!.persons.map((p) => [p.surname, p.given_name, p.age_as_written])).toEqual(
      reading.persons.map((p) => [p.surname, p.given_name, p.age_as_written]),
    );
  });

  it("never raises unknown, even for an empty given name, and still applies ditto surnames", () => {
    const r = parseReadingForEval(
      JSON.stringify({
        persons: [
          { line: 1, surname: "Kowalski", given_name: "", surname_from_ditto: false, relationship: "", sex: "", age_as_written: "", birthplace: "", occupation: "", industry: "", legibility: "unknown" },
          { line: 2, surname: "", given_name: "Anna", surname_from_ditto: true, relationship: "", sex: "", age_as_written: "", birthplace: "", occupation: "", industry: "", legibility: "unknown" },
          { line: 3, surname: "", given_name: "Zed", surname_from_ditto: false, relationship: "", sex: "", age_as_written: "", birthplace: "", occupation: "", industry: "", legibility: "clear" },
        ],
      }),
    )!;
    expect(r.persons.map((p) => p.legibility)).toEqual(["unknown", "unknown", "illegible"]);
    expect(r.persons[1].surname).toBe("Kowalski");
  });

  it("returns null in the runtime's structural-failure cases and for max_tokens", () => {
    expect(parseReadingForEval("not json")).toBeNull();
    expect(parseReadingForEval(null)).toBeNull();
    expect(parseReadingForEval(JSON.stringify({ persons: [] }), "max_tokens")).toBeNull();
    expect(parseReadingForEval(JSON.stringify({ persons: "x" }))).toBeNull();
    expect(parseReadingValueForEval({ persons: [{ line: "1" }] })).toBeNull();
    expect(parseReadingForEval(JSON.stringify({ persons: [] }))).toEqual({ v: 1, persons: [] });
  });

  it("keeps a runtime-shape reading unchanged apart from sorting", () => {
    const reading = adapted("mi_04", "households_haiku.json");
    const withClear: EvalReading = {
      v: 1,
      persons: [...reading.persons].reverse().map((p) => ({ ...p, legibility: "clear" as const })),
    };
    const parsed = parseReadingForEval(JSON.stringify(withClear))!;
    expect(parsed.persons.map((p) => p.line)).toEqual([...parsed.persons.map((p) => p.line)].sort((a, b) => a - b));
    expect(parsed.persons.every((p) => p.legibility === "clear")).toBe(true);
  });
});

describe("recordings and answer keys are only read", () => {
  it("their bytes are identical before and after adapting everything", () => {
    const files = [...SCAN_FILES, ...HOUSEHOLD_FILES].map((f) => path.join(BASELINES, f));
    const hash = (p: string): string => createHash("sha256").update(readBytes(p)).digest("hex");
    const before = files.map(hash);
    for (const f of SCAN_FILES) {
      const recs = readJson(path.join(BASELINES, f));
      for (const s of Object.keys(recs)) adaptScan(recs[s], { ed: edOf(s), page: s });
    }
    for (const f of HOUSEHOLD_FILES) {
      const recs = readJson(path.join(BASELINES, f));
      for (const s of Object.keys(recs)) adaptHousehold(recs[s], { ed: edOf(s), page: s });
    }
    expect(files.map(hash)).toEqual(before);
  });
});

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = path.join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx|js|jsx|mjs|cjs|json)$/.test(name)) out.push(p);
  }
  return out;
}

describe("isolation (Req 14.17)", () => {
  it("no file under app/src imports or mentions scripts/reader-eval", () => {
    const srcDir = path.resolve(HERE, "../../src");
    const files = walk(srcDir);
    expect(files.length).toBeGreaterThan(20); // the scan is not vacuous
    expect(files.some((f) => f.includes(`${path.sep}lib${path.sep}reader${path.sep}`))).toBe(true);
    const offenders = files.filter((f) => /reader-eval/.test(readFileSync(f, "utf8")));
    expect(offenders).toEqual([]);
  });
});
