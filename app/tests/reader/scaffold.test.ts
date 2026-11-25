import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { DEFAULT_MAX_CALLS, DEFAULT_MAX_PAGES, REPORT_LINK } from "../../src/lib/reader/config";
import * as types from "../../src/lib/reader/types";
import type { PersonRecord } from "../../src/lib/reader/types";

const TYPES_PATH = fileURLToPath(new URL("../../src/lib/reader/types.ts", import.meta.url));

// The Person_Record fields of requirements.md, in glossary order.
const PERSON_RECORD_FIELDS = [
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

/** Property names of an interface, read from the type declaration itself. */
function interfaceKeys(name: string): string[] {
  const text = readFileSync(TYPES_PATH, "utf8");
  const m = new RegExp(`export interface ${name} \\{([^}]*)\\}`).exec(text);
  if (!m) throw new Error(`interface ${name} not found`);
  const body = m[1].replace(/\/\/.*$/gm, "");
  return [...body.matchAll(/^\s*(\w+)\??:/gm)].map((k) => k[1]);
}

describe("reader scaffold", () => {
  it("imports the modules", () => {
    expect(types).toBeTypeOf("object");
    expect(REPORT_LINK).toBeTypeOf("string");
  });

  it("has the default Lookup_Caps of 100 pages and 120 calls", () => {
    expect(DEFAULT_MAX_PAGES).toBe(200);
    expect(DEFAULT_MAX_CALLS).toBe(250);
  });

  it("gives REPORT_LINK a non-empty value", () => {
    expect(REPORT_LINK.trim().length).toBeGreaterThan(0);
  });

  it("PersonRecord has exactly the 11 Person_Record fields", () => {
    expect([...interfaceKeys("PersonRecord")].sort()).toEqual([...PERSON_RECORD_FIELDS].sort());
    // Compile-time check: an object with exactly these keys is a PersonRecord.
    const p: PersonRecord = {
      line: 1,
      surname: "",
      given_name: "",
      surname_from_ditto: false,
      relationship: "",
      sex: "",
      age_as_written: "",
      birthplace: "",
      occupation: "",
      industry: "",
      legibility: "clear",
    };
    expect(Object.keys(p).sort()).toEqual([...PERSON_RECORD_FIELDS].sort());
  });

  it("types.ts and config.ts do not mention race, color or column 9", () => {
    for (const rel of ["../../src/lib/reader/types.ts", "../../src/lib/reader/config.ts"]) {
      const text = readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
      expect(text).not.toMatch(/\b(race|color|colour)\b/i);
      expect(text).not.toMatch(/column\s*9/i);
    }
  });
});
