// Feature: nyc-map, Property 2: `also_on` entries start at a written house number
// Validates: Requirements 2.1, 2.3, 2.4
//
// Subject: `selectNearby` of src/lib/reader/nearby.ts, fed by the real `interpretPages` Carry_Forward of
// src/lib/reader/match.ts, and `ANSWER_TEXT.alsoOn` of src/lib/ui/messages.ts. For generated EDs of generated Pages
// (consecutive or gapped image indices, so that runs continue across page breaks), each Page holding Scan_Entries on
// some lines only, every `also_on` entry the reader produces begins at a line whose Scan_Entry wrote a house number on
// that line. The oracle is the generated input itself, not the `written` flag the code computes.
//
// Offline and pure: no store, no S3, no model call.
//
// Seed: a fresh seed per run, printed with console.info and passed to fast-check. To replay a failure set
// PROPERTY_SEED=<the printed integer>, e.g. `PROPERTY_SEED=123456789 npx vitest run tests/reader/alsoOn.property.test.ts`.
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { EMPTY_ALIASES, interpretPages, type PageSlot } from "../../src/lib/reader/match";
import { selectNearby, type EdPages } from "../../src/lib/reader/nearby";
import type { ScanEntry } from "../../src/lib/reader/types";
import { ALSO_ON_SHOWN, ANSWER_TEXT } from "../../src/lib/ui/messages";

const QUICK = process.env.PROPERTY_QUICK === "1";
const RUNS = QUICK ? 20 : 100;

function readSeed(): number {
  const given = process.env.PROPERTY_SEED;
  if (given !== undefined && given !== "") {
    const n = Number(given);
    if (!Number.isInteger(n)) throw new Error(`PROPERTY_SEED must be an integer, got "${given}"`);
    return n;
  }
  if (QUICK) return 20261124;
  return Math.floor(Math.random() * 2 ** 32) | 0;
}

const SEED = readSeed();
console.info(`Property 2 (alsoOn.property.test.ts): fast-check seed = ${SEED} (replay with PROPERTY_SEED=${SEED})`);

const STREET = "W 63rd St";
const OTHER = "Amsterdam Ave";
const REQ = { street: STREET, city: "manhattan" as const };

const entry = (line: number, house_number: string, street = ""): ScanEntry => ({ line, house_number, unit: "", street, confidence: "high" });
const scanned = (file: string, image_index: number, entries: ScanEntry[]): PageSlot => ({
  state: "scanned", file, image_index, scan: { v: 1, entries },
});

// ---------- generators ----------

// Three-digit house numbers only, so the Apartment_Rule never empties a written number and "written" in the input
// means "written" after interpretation. A small pool makes repeated runs of one number (the `also_on` case) common.
const houseArb = fc.constantFrom("118", "120", "120", "122", "124", "126", "121");
// An entry writes a house number, or only a street (the house is then carried forward), on the requested street or
// on another one.
const entryArb = (line: number) =>
  fc.record({
    house: fc.oneof({ weight: 3, arbitrary: houseArb }, { weight: 1, arbitrary: fc.constant("") }),
    street: fc.constantFrom(STREET, STREET, "", OTHER),
  }).map(({ house, street }) => entry(line, house, house === "" && street === "" ? STREET : street));

// One Page: Scan_Entries on a sparse subset of lines 1..30, so most lines take Carry_Forward. Lines 1 to 3 are often
// empty, so a run carries over the page break from the Page before.
const pageEntriesArb = fc
  .uniqueArray(fc.integer({ min: 1, max: 30 }), { minLength: 0, maxLength: 8 })
  .chain((lines) => fc.tuple(...[...lines].sort((a, b) => a - b).map(entryArb)))
  .map((es) => [...es]);

// One ED: 1 to 4 Pages; each image index follows the previous one by 1 (carry continues) or by 2 (carry resets).
const edArb = fc
  .array(fc.record({ step: fc.constantFrom(1, 1, 1, 2), entries: pageEntriesArb }), { minLength: 1, maxLength: 4 })
  .map((pages) => {
    let idx = 4;
    return pages.map((p) => {
      idx += p.step;
      return { image_index: idx, entries: p.entries };
    });
  });

const worldArb = fc.record({
  eds: fc.array(edArb, { minLength: 1, maxLength: 3 }),
  target: fc.constantFrom("119", "120", "121", "122", "123", "125", "120A"),
});

// ---------- property ----------

describe("Property 2: `also_on` entries start at a written house number (Req 2.1, 2.4)", () => {
  it("every also_on entry begins at a line whose house number was written on that line", () => {
    fc.assert(
      fc.property(worldArb, ({ eds, target }) => {
        const written = new Set<string>(); // "ed|file|line" of lines with a written house number, from the input
        const edPages: EdPages[] = eds.map((pages, i) => {
          const ed = `31-${100 + i}`;
          const slots = pages.map((p) => {
            const file = `${ed}_${String(p.image_index).padStart(4, "0")}.jpg`;
            for (const e of p.entries) if (e.house_number.trim() !== "") written.add(`${ed}|${file}|${e.line}`);
            return scanned(file, p.image_index, p.entries);
          });
          return { ed, pages: interpretPages(slots) };
        });
        const choices = selectNearby(edPages, { ...REQ, house_number: target }, EMPTY_ALIASES);
        for (const c of choices) {
          for (const a of c.also_on) {
            // Starts at a written number (Req 2.1); a carried-only run (no Scan_Entry with a number) never appears.
            expect(written.has(`${a.ed}|${a.file}|${a.first_line}`)).toBe(true);
            // The entry is a separate run of the same number, never the chosen run itself.
            expect(a.ed === c.ed && a.file === c.file && a.first_line === c.first_line).toBe(false);
            const page = edPages.find((e) => e.ed === a.ed)!.pages.find((p) => p.file === a.file)!;
            expect(page.image_index).toBe(a.image_index);
          }
        }
      }),
      { numRuns: RUNS, seed: SEED },
    );
  });
});

// ---------- examples ----------

describe("also_on examples (Req 2.1, 2.3, 2.4)", () => {
  it("a run carried over a page break adds no also_on entry; a written run of the same number does", () => {
    const ed = "31-1077";
    const slots: PageSlot[] = [
      // Image 10: 120 written on line 29; lines 29 and 30 are one run.
      scanned("p10.jpg", 10, [entry(1, "100", STREET), entry(29, "120", STREET)]),
      // Image 11: lines 1 and 2 carry 120 over the page break (a new run, nothing written there); 118 is written on
      // line 3; 120 is written again on line 10.
      scanned("p11.jpg", 11, [entry(3, "118"), entry(10, "120")]),
    ];
    const pages = interpretPages(slots);
    expect(pages[1]!.lines[0]).toMatchObject({ house: "120", written: false });
    const choices = selectNearby([{ ed, pages }], { ...REQ, house_number: "122" }, EMPTY_ALIASES);
    const c120 = choices.find((c) => c.house === "120")!;
    expect(c120).toMatchObject({ file: "p10.jpg", first_line: 29, last_line: 30 });
    expect(c120.also_on).toEqual([{ ed, file: "p11.jpg", image_index: 11, first_line: 10 }]);
    expect(c120.also_on.some((a) => a.file === "p11.jpg" && a.first_line === 1)).toBe(false);

    // Without the written run on line 10 the carried run is the only repeat, and also_on stays empty.
    const only = interpretPages([slots[0]!, scanned("p11.jpg", 11, [entry(3, "118")])]);
    const c2 = selectNearby([{ ed, pages: only }], { ...REQ, house_number: "122" }, EMPTY_ALIASES).find((c) => c.house === "120")!;
    expect(c2.also_on).toEqual([]);
  });

  it('no "also appears on" text remains anywhere in app/src (Req 2.3)', () => {
    const root = path.join(__dirname, "..", "..", "src");
    const hits: string[] = [];
    const walk = (dir: string): void => {
      for (const name of readdirSync(dir)) {
        const p = path.join(dir, name);
        if (statSync(p).isDirectory()) walk(p);
        else if (/also\s+appears\s+on/i.test(readFileSync(p, "utf8"))) hits.push(path.relative(root, p));
      }
    };
    walk(root);
    expect(hits).toEqual([]);
  });

  it("ANSWER_TEXT.alsoOn: one line per entry, at most 5, then \"and {k} more\" (Req 2.2)", () => {
    const mk = (n: number) => Array.from({ length: n }, (_, i) => ({ ed: `31-${i + 1}`, image_index: 10 + i, first_line: i + 2 }));
    expect(ALSO_ON_SHOWN).toBe(5);
    expect(ANSWER_TEXT.alsoOn([])).toEqual([]);
    expect(ANSWER_TEXT.alsoOn(mk(1))).toEqual(["Also written in district 31-1, image 10, line 2"]);
    expect(ANSWER_TEXT.alsoOn(mk(5))).toEqual([
      "Also written in district 31-1, image 10, line 2",
      "Also written in district 31-2, image 11, line 3",
      "Also written in district 31-3, image 12, line 4",
      "Also written in district 31-4, image 13, line 5",
      "Also written in district 31-5, image 14, line 6",
    ]);
    const eight = ANSWER_TEXT.alsoOn(mk(8));
    expect(eight).toHaveLength(6);
    expect(eight.slice(0, 5)).toEqual(ANSWER_TEXT.alsoOn(mk(5)));
    expect(eight[5]).toBe("and 3 more");
    for (const l of eight) expect(l).not.toMatch(/\d+\s+(other\s+)?lines?\b/);
  });
});
