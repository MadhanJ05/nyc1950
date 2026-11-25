// Task 12.16 (experience Req 41.9, design 21.5): what the zero-choice rule retired must not come back into the app source.
import { readdirSync, readFileSync, statSync, existsSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const SRC = path.join(__dirname, "..", "..", "src");
const files = (dir: string): string[] =>
  readdirSync(dir).flatMap((n) => {
    const p = path.join(dir, n);
    return statSync(p).isDirectory() ? files(p) : /\.(ts|tsx|css)$/.test(n) ? [p] : [];
  });

const RETIRED: [string, RegExp][] = [
  ["needs_disambiguation", /needs_disambiguation/],
  ["not_found_candidates", /not_found_candidates/],
  ["Choose a district", /Choose a district/],
  ["Select one to see where it lay", /Select one to see where it lay/],
  ["matches too many", /matches too many/],
  ['the outcome literal "incomplete"', /["'`]incomplete["'`]/],
  ["a fixed 40, 100 or 120 page or call limit", /\b(?:40|100|120)\s+(?:pages|calls)\b|\bpage limit of (?:40|100)\b/],
  ["the Disambiguate or DistrictPicker components", /\b(?:Disambiguate|DistrictPicker)\b/],
];

describe("retired strings (Req 41.9)", () => {
  it.each(RETIRED)("app/src has no %s", (_name, re) => {
    const hits = files(SRC).filter((f) => re.test(readFileSync(f, "utf8"))).map((f) => path.relative(SRC, f));
    expect(hits).toEqual([]);
  });

  it("the picker, Disambiguate and their files are gone", () => {
    for (const f of ["lib/ui/picker.ts", "components/Disambiguate/Disambiguate.tsx", "components/DistrictPicker/DistrictPicker.tsx"]) {
      expect(existsSync(path.join(SRC, f)), f).toBe(false);
    }
  });
});
