// Street_Normalizer parity with the Python implementation, via the shared golden file.
// Requirements 2.1-2.6. A mismatch here fails the build.
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { DIRMAP, format, normalize, TYPES } from "../../src/lib/resolver/streetKey";

const goldenPath = path.resolve(import.meta.dirname, "..", "..", "..", "tests", "fixtures", "street_keys_golden.json");

interface Entry {
  in: string;
  key: [string, string, string] | null;
}
const GOLDEN = JSON.parse(readFileSync(goldenPath, "utf8")) as {
  schema_version: number;
  types: Record<string, string>;
  entries: Entry[];
};
const VALID = GOLDEN.entries.filter((e) => e.key !== null) as (Entry & { key: [string, string, string] })[];
const INVALID = GOLDEN.entries.filter((e) => e.key === null);
const label = (e: Entry) => JSON.stringify(e.in.slice(0, 30));

describe("Street_Normalizer parity with the golden file", () => {
  it("reads the golden file shape", () => {
    expect(GOLDEN.schema_version).toBe(1);
    expect(GOLDEN.entries.length).toBeGreaterThanOrEqual(40);
    expect(INVALID.length).toBeGreaterThanOrEqual(4);
    expect(INVALID.some((e) => e.in.length === 201)).toBe(true);
  });

  it("TYPES table equals the golden types", () => {
    expect({ ...TYPES }).toEqual(GOLDEN.types);
  });

  it.each(VALID.map((e) => [label(e), e] as const))("valid entry %s", (_l, e) => {
    const k = normalize(e.in);
    expect(k).not.toBeNull();
    expect([k!.dir, k!.core, k!.type]).toEqual(e.key);
  });

  it.each(INVALID.map((e) => [label(e), e] as const))("invalid entry %s", (_l, e) => {
    expect(normalize(e.in)).toBeNull();
  });

  it.each(VALID.map((e) => [label(e), e] as const))("round trip %s", (_l, e) => {
    const k = normalize(e.in)!;
    expect(normalize(format(k))).toEqual(k);
  });
});

describe("Street_Normalizer edge cases", () => {
  it("returns null for non-strings without throwing", () => {
    for (const bad of [null, undefined, 7, {}, ["Main St"]]) expect(normalize(bad)).toBeNull();
  });

  it("does not mistake Object.prototype names for types or directions", () => {
    expect(normalize("Main constructor")).toEqual({ dir: "", core: "main constructor", type: "" });
    expect(normalize("toString")).toEqual({ dir: "", core: "tostring", type: "" });
  });

  it("counts the 200-character limit in code points like Python", () => {
    expect(normalize("😀".repeat(200) + "a")).toBeNull();
    expect(normalize("a".repeat(200))).not.toBeNull();
    expect(normalize("a".repeat(201))).toBeNull();
  });

  it("reads Mt / Mt. / Mount as the same core word", () => {
    const k = { dir: "w", core: "mount morris park", type: "" };
    for (const n of ["Mt. Morris Park West", "Mt Morris Park W", "Mount Morris Park W"]) expect(normalize(n)).toEqual(k);
    expect(normalize("Mt. Eden Ave")).toEqual(normalize("Mount Eden Avenue"));
  });

  it("DIRMAP covers the 16 direction spellings", () => {
    expect(Object.keys(DIRMAP)).toHaveLength(16);
  });
});
