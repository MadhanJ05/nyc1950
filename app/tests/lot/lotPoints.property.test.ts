// Feature: nyc-map, Property 20: Lot_Points and the Display_Address round trip
// Validates: Requirements 19.12, 19.14
//
// Subject: `lotPoints` (src/lib/lot/lotPoints.ts), driven with generated Lot_Index maps whose keys are built with
// `lotKey` from PLUTO-style house and street pairs (`74 EAST 7 STREET`, `200 WEST 111 STREET`, `15A AVENUE A`,
// `22 1/2 ST NICHOLAS AVENUE`, ranges of house numbers), so they are the keys the Lot_Index_Builder writes. Lots
// share BBLs (a range gives several keys of one BBL; a few BBLs also hold a second street), positions vary per
// key so the mean is a real mean, and a small pool of numbers makes later lots overwrite earlier keys.
//
//   20a  every BBL with at least one Lot_Key forms exactly one Lot_Point, holding exactly that BBL's Lot_Keys,
//        with lat and lon the mean of those entries; points are sorted by BBL.
//   20b  for every single-number Lot_Point, `lotKey` of the house number and street of its Display_Address is one
//        of its Lot_Keys (Req 19.14).
//   20c  the Search_Address is "<lowest house number> <street>, Manhattan": the lowest number of the chosen
//        street (the street with the most keys, then the lexically lowest), and the Display_Address ends with
//        the same street; a range Display_Address starts with that number and an en dash.
//
// Offline and pure: no network, no model call; the server-only loader is not imported.
//
// Seed: a fresh seed per run, printed with console.info and passed to fast-check. To replay a failure set
// PROPERTY_SEED=<the printed integer>. PROPERTY_QUICK=1 uses a fixed seed and fewer runs.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { lotKey, type LotEntry, type LotKey } from "@/lib/lot/lotIndex";
import { lotPoints, RANGE_DASH, SEARCH_CITY } from "@/lib/lot/lotPoints";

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
console.info(`Property 20 (lotPoints.property.test.ts): fast-check seed = ${SEED} (replay with PROPERTY_SEED=${SEED})`);

// ---------- generators ----------

/** Streets as PLUTO writes them: ordinal cores (1, 2, 3, 11, 12, 23, 111) and non-ordinal names. */
const STREETS = [
  "EAST 7 STREET",
  "WEST 63 STREET",
  "WEST 111 STREET",
  "EAST 12 STREET",
  "EAST 1 STREET",
  "WEST 2 STREET",
  "EAST 3 STREET",
  "WEST 23 STREET",
  "AVENUE A",
  "ST NICHOLAS AVENUE",
  "BROADWAY",
  "WEST END AVENUE",
] as const;

/** House numbers of one lot as the Lot_Index writes them. A small pool so keys collide across lots. */
const singleArb: fc.Arbitrary<string[]> = fc.oneof(
  { weight: 4, arbitrary: fc.integer({ min: 1, max: 40 }).map((n) => [String(n)]) },
  { weight: 1, arbitrary: fc.integer({ min: 1, max: 40 }).map((n) => [`${n} 1/2`]) },
  { weight: 1, arbitrary: fc.tuple(fc.integer({ min: 1, max: 40 }), fc.constantFrom("A", "B")).map(([n, l]) => [`${n}${l}`]) },
);

const rangeArb: fc.Arbitrary<string[]> = fc
  .tuple(fc.integer({ min: 1, max: 40 }), fc.integer({ min: 1, max: 4 }))
  .map(([lo, steps]) => Array.from({ length: steps + 1 }, (_, i) => String(lo + 2 * i)));

const housesArb = fc.oneof({ weight: 3, arbitrary: singleArb }, { weight: 2, arbitrary: rangeArb });

interface Lot {
  bbl: string;
  /** One or two (street, houses) parts; the second models a BBL that holds two streets. */
  parts: { street: string; houses: string[] }[];
}

const partArb = fc.record({ street: fc.constantFrom(...STREETS), houses: housesArb });

const lotArb: fc.Arbitrary<Lot> = fc.record({
  // A small BBL pool, so separate lots also share a BBL.
  bbl: fc.integer({ min: 0, max: 30 }).map((n) => `10043${String(n).padStart(5, "0")}`),
  parts: fc.oneof({ weight: 5, arbitrary: partArb.map((p) => [p]) }, { weight: 1, arbitrary: fc.tuple(partArb, partArb) }),
});

const posArb = fc.record({
  latStep: fc.integer({ min: 0, max: 99_999 }),
  lonStep: fc.integer({ min: 0, max: 99_999 }),
  year: fc.integer({ min: 1800, max: 2024 }),
});

/** A Lot_Index: each lot's keys, later lots overwriting earlier ones, each key with its own position. */
const indexArb: fc.Arbitrary<Record<LotKey, LotEntry>> = fc
  .array(fc.tuple(lotArb, fc.array(posArb, { minLength: 6, maxLength: 6 })), { minLength: 1, maxLength: 25 })
  .map((lots) => {
    const index: Record<LotKey, LotEntry> = {};
    for (const [lot, positions] of lots) {
      let i = 0;
      for (const part of lot.parts) {
        for (const h of part.houses) {
          const key = lotKey(h, part.street);
          if (key === null) throw new Error(`generator: no Lot_Key for ${h} ${part.street}`);
          const p = positions[i++ % positions.length];
          index[key] = {
            bbl: lot.bbl,
            year: p.year,
            approximate: false,
            conflict: false,
            lat: 40.7 + p.latStep / 1e6,
            lon: -74.0 + p.lonStep / 1e6,
          };
        }
      }
    }
    return index;
  });

// ---------- reference helpers (independent of lotPoints.ts) ----------

const leadingInt = (house: string): number => Number(/^\d+/.exec(house)?.[0] ?? NaN);

/** The chosen street of a BBL: the most Lot_Keys, then the lexically lowest; with its house numbers. */
function chosenStreet(keys: readonly LotKey[]): { street: string; houses: string[] } {
  const by = new Map<string, string[]>();
  for (const k of keys) {
    const bar = k.indexOf("|");
    const street = k.slice(bar + 1);
    by.set(street, [...(by.get(street) ?? []), k.slice(0, bar)]);
  }
  const [street, houses] = [...by].sort((a, b) => b[1].length - a[1].length || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))[0];
  return { street, houses };
}

// ---------- property ----------

describe("Property 20: Lot_Points and the Display_Address round trip", () => {
  it("one Lot_Point per BBL with the mean centroid; the Display_Address round-trips; Search_Address uses the lowest number", () => {
    fc.assert(
      fc.property(indexArb, (index) => {
        const points = lotPoints(index);

        // 20a: one point per BBL, its keys exactly that BBL's keys, centroid the mean, sorted by BBL.
        const byBbl = new Map<string, LotKey[]>();
        for (const [k, e] of Object.entries(index)) byBbl.set(e.bbl, [...(byBbl.get(e.bbl) ?? []), k]);
        expect(points.map((p) => p.bbl)).toEqual([...byBbl.keys()].sort());
        for (const p of points) {
          const keys = byBbl.get(p.bbl) as LotKey[];
          expect(new Set(p.keys)).toEqual(new Set(keys));
          expect(p.keys).toHaveLength(keys.length);
          const lat = keys.reduce((s, k) => s + index[k].lat, 0) / keys.length;
          const lon = keys.reduce((s, k) => s + index[k].lon, 0) / keys.length;
          expect(p.lat).toBeCloseTo(lat, 9);
          expect(p.lon).toBeCloseTo(lon, 9);

          // 20c: Search_Address is the lowest number of the chosen street, then the street, then the city.
          const chosen = chosenStreet(p.keys);
          const minInt = Math.min(...chosen.houses.map(leadingInt));
          expect(chosen.houses).toContain(p.lowest);
          expect(leadingInt(p.lowest)).toBe(minInt);
          const suffix = `, ${SEARCH_CITY}`;
          expect(p.searchAddress.startsWith(`${p.lowest} `)).toBe(true);
          expect(p.searchAddress.endsWith(suffix)).toBe(true);
          const street = p.searchAddress.slice(p.lowest.length + 1, -suffix.length);
          expect(street).not.toBe("");
          expect(p.address.endsWith(` ${street}`)).toBe(true);
          expect(p.isRange).toBe(chosen.houses.length > 1);
          if (p.isRange) expect(p.address.startsWith(`${p.lowest}${RANGE_DASH}`)).toBe(true);
          else {
            // 20b: the Display_Address of a single-number point gives one of its Lot_Keys.
            expect(p.address).toBe(`${p.lowest} ${street}`);
            const key = lotKey(p.lowest, street);
            expect(p.keys, `${p.address} -> ${key}`).toContain(key);
          }
        }
      }),
      { numRuns: RUNS, seed: SEED },
    );
  });
});
