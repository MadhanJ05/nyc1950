// Feature: nyc-map, Property 13: Lot_Index round trip
// Validates: Requirements 19.8
//
// Subjects: `buildLotIndex` (scripts/build-lot-index.ts, the pure core of the Lot_Index_Builder) and `lotMatch`
// (src/lib/lot/lotIndex.ts), driven with generated PLUTO-style records (at most 40): addresses such as
// `74 EAST 7 STREET`, `200 WEST 63 STREET`, `1 PARK AVENUE`, `22 1/2 CATHERINE STREET`, `15A AVENUE A` and ranges
// `10-14 ...` (also written high to low), valid BBLs `1\d{9}` (some with Socrata's `.00000000`), years and positions.
// A small pool of streets and numbers makes records share Lot_Keys, so duplicates and overlapping ranges occur.
//
//   13a  for every generated record and every house number it gives (each number of an expanded range), looking up
//        that house number and the record's street with `lotMatch` returns exactly the Lot_Entry stored under its
//        Lot_Key, whichever record won that key.
//   13b  every Lot_Key in the built index comes from at least one generated (record, house) pair, and its Lot_Entry
//        carries the BBL, year and position of one of the records that gave that key.
//
// Offline and pure: no network, no model call; the server-only loader is not imported.
//
// Seed: a fresh seed per run, printed with console.info and passed to fast-check. To replay a failure set
// PROPERTY_SEED=<the printed integer>. PROPERTY_QUICK=1 uses a fixed seed and fewer runs.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { buildLotIndex, MAX_RANGE_SPAN, type PlutoRecord } from "../../scripts/build-lot-index";
import { lotKey, lotMatch, type LotKey } from "../../src/lib/lot/lotIndex";
import { EMPTY_ALIASES } from "../../src/lib/reader/match";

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
console.info(`Property 13 (roundTrip.property.test.ts): fast-check seed = ${SEED} (replay with PROPERTY_SEED=${SEED})`);

// ---------- generators ----------

/** Streets as PLUTO writes them. */
const STREETS = [
  "EAST 7 STREET",
  "EAST 6 STREET",
  "WEST 63 STREET",
  "WEST 64 STREET",
  "EAST 106 STREET",
  "PARK AVENUE",
  "AVENUE A",
  "BROADWAY",
  "CATHERINE STREET",
  "WEST END AVENUE",
] as const;

/** A house part as PLUTO writes it, with the house numbers (Lot_Key house parts) it should give. */
interface House {
  text: string;
  houses: string[];
}

const plainArb: fc.Arbitrary<House> = fc.integer({ min: 1, max: 60 }).map((n) => ({ text: String(n), houses: [String(n)] }));

const halfArb: fc.Arbitrary<House> = fc
  .integer({ min: 1, max: 60 })
  .map((n) => ({ text: `${n} 1/2`, houses: [`${n} 1/2`] }));

const letterArb: fc.Arbitrary<House> = fc
  .tuple(fc.integer({ min: 1, max: 60 }), fc.constantFrom("A", "B"), fc.boolean())
  .map(([n, l, dash]) => {
    const t = dash ? `${n}-${l}` : `${n}${l}`;
    return { text: t, houses: [t] };
  });

/** `<a>-<b>` with a and b of one parity, at most MAX_RANGE_SPAN apart, written either way round. */
const rangeArb: fc.Arbitrary<House> = fc
  .tuple(fc.integer({ min: 1, max: 60 }), fc.integer({ min: 1, max: MAX_RANGE_SPAN / 2 }), fc.boolean())
  .map(([lo, steps, reversed]) => {
    const hi = lo + 2 * steps;
    const houses: string[] = [];
    for (let n = lo; n <= hi; n += 2) houses.push(String(n));
    return { text: reversed ? `${hi}-${lo}` : `${lo}-${hi}`, houses };
  });

const houseArb = fc.oneof(
  { weight: 5, arbitrary: plainArb },
  { weight: 1, arbitrary: halfArb },
  { weight: 1, arbitrary: letterArb },
  { weight: 3, arbitrary: rangeArb },
);

interface Generated {
  record: PlutoRecord;
  street: string;
  houses: string[];
  bbl: string;
  year: number;
  lat: number;
  lon: number;
}

const recordArb: fc.Arbitrary<Generated> = fc
  .record({
    house: houseArb,
    street: fc.constantFrom(...STREETS),
    bblDigits: fc.integer({ min: 0, max: 999_999_999 }),
    socrata: fc.boolean(),
    year: fc.integer({ min: 1800, max: 2024 }),
    latStep: fc.integer({ min: 0, max: 99_999 }),
    lonStep: fc.integer({ min: 0, max: 99_999 }),
  })
  .map(({ house, street, bblDigits, socrata, year, latStep, lonStep }) => {
    const bbl = `1${String(bblDigits).padStart(9, "0")}`;
    const latText = (40.7 + latStep / 1e6).toFixed(6);
    const lonText = (-74.0 + lonStep / 1e6).toFixed(6);
    return {
      record: {
        bbl: socrata ? `${bbl}.00000000` : bbl,
        address: `${house.text} ${street}`,
        yearbuilt: String(year),
        latitude: latText,
        longitude: lonText,
      },
      street,
      houses: house.houses,
      bbl,
      year,
      lat: Number(latText),
      lon: Number(lonText),
    };
  });

/** Between 1 and 40 records. */
const recordsArb = fc.array(recordArb, { minLength: 1, maxLength: 40 });

// ---------- property ----------

describe("Property 13: Lot_Index round trip", () => {
  it("every Lot_Key's PLUTO house number and street look up its Lot_Entry", () => {
    fc.assert(
      fc.property(recordsArb, (gen) => {
        const { index } = buildLotIndex(gen.map((g) => g.record));

        // Every (record, house) pair the test expects, grouped by its Lot_Key.
        const sources = new Map<LotKey, Generated[]>();
        for (const g of gen) {
          for (const h of g.houses) {
            const key = lotKey(h, g.street);
            expect(key).not.toBeNull();
            const list = sources.get(key as LotKey);
            if (list) list.push(g);
            else sources.set(key as LotKey, [g]);

            // 13a: the lookup of this house number and street returns the entry stored under its key.
            const hit = lotMatch(index, h, g.street, EMPTY_ALIASES);
            expect(hit).not.toBeNull();
            expect(hit).toBe(index[key as LotKey]);
          }
        }

        // 13b: no Lot_Key without a source; its entry comes from one of the records that gave the key.
        expect(new Set(Object.keys(index))).toEqual(new Set(sources.keys()));
        for (const [key, entry] of Object.entries(index)) {
          const from = sources.get(key) as Generated[];
          const winner = from.find(
            (g) => g.bbl === entry.bbl && g.year === entry.year && g.lat === entry.lat && g.lon === entry.lon,
          );
          expect(winner, `Lot_Key ${key}`).toBeDefined();
        }
      }),
      { numRuns: RUNS, seed: SEED },
    );
  });
});
