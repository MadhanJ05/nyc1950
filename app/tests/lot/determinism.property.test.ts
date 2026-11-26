// Feature: nyc-map, Property 12: The Lot_Index build is deterministic
// Validates: Requirements 19.7
//
// Subject: `buildLotIndex` and `serializeLotIndex` (scripts/build-lot-index.ts), driven with small generated PLUTO
// records (at most 40). BBLs, streets, house numbers, years and positions come from small pools, so one input often
// holds duplicate Lot_Keys with equal and with differing years, the same BBL twice, ranges that overlap single
// addresses, and records dropped for each reason.
//
//   12a  any permutation of the records serializes to the same bytes as the original order.
//   12b  the serialized Lot_Index has sorted keys, ends with a newline, parses back to the built index, and holds
//        no timestamp-like field (only the six Lot_Entry fields).
//
// Offline and pure: no network, no model call, no file written.
//
// Seed: a fresh seed per run, printed with console.info and passed to fast-check. To replay a failure set
// PROPERTY_SEED=<the printed integer>. PROPERTY_QUICK=1 uses a fixed seed and fewer runs.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { buildLotIndex, serializeLotIndex, type PlutoRecord } from "../../scripts/build-lot-index";
import { parseLotIndex } from "../../src/lib/lot/loadLotIndex";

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
console.info(`Property 12 (determinism.property.test.ts): fast-check seed = ${SEED} (replay with PROPERTY_SEED=${SEED})`);

// ---------- generators ----------

/** A pool of 1 to 8 valid Manhattan BBLs `1\d{9}` per input, so that BBLs repeat across records. */
const bblPoolArb = fc.uniqueArray(
  fc.integer({ min: 0, max: 999_999_999 }).map((n) => `1${String(n).padStart(9, "0")}`),
  { minLength: 1, maxLength: 8 },
);

const STREETS = ["CATHERINE STREET", "WEST 63 STREET", "BROADWAY", "AMSTERDAM AVENUE", "EAST 4 STREET"];

const houseArb = fc.oneof(
  { weight: 5, arbitrary: fc.integer({ min: 1, max: 40 }).map(String) },
  // ranges: same parity within the span, wide ones, and parity mismatches (range_too_wide)
  {
    weight: 3,
    arbitrary: fc
      .tuple(fc.integer({ min: 1, max: 40 }), fc.integer({ min: 0, max: 6 }))
      .map(([a, d]) => `${a}-${a + 2 * d}`),
  },
  { weight: 1, arbitrary: fc.tuple(fc.integer({ min: 1, max: 40 }), fc.integer({ min: 41, max: 90 })).map(([a, d]) => `${a}-${a + d}`) },
  { weight: 1, arbitrary: fc.integer({ min: 1, max: 40 }).map((n) => `${n} 1/2`) },
  { weight: 1, arbitrary: fc.integer({ min: 1, max: 40 }).map((n) => `${n}A`) },
);

const addressArb = fc.oneof(
  { weight: 8, arbitrary: fc.tuple(houseArb, fc.constantFrom(...STREETS)).map(([h, s]) => `${h} ${s}`) },
  { weight: 1, arbitrary: fc.constantFrom("", "GARAGE BROADWAY", "12") },
);

const yearArb = fc.constantFrom("1900", "1910", "1925", "1931", "1950", "1962", "1987", "0", "");
const latArb = fc.constantFrom("40.71", "40.7712", "40.8", "40.71", "");
const lonArb = fc.constantFrom("-73.99", "-73.9871", "-73.95", "");

const recordsArb: fc.Arbitrary<PlutoRecord[]> = bblPoolArb.chain((pool) =>
  fc.array(
    fc.record({
      // sometimes in Socrata's `1004780007.00000000` form
      bbl: fc.tuple(fc.constantFrom(...pool), fc.boolean()).map(([b, s]) => (s ? `${b}.00000000` : b)),
      address: addressArb,
      yearbuilt: yearArb,
      latitude: latArb,
      longitude: lonArb,
    }),
    { maxLength: 40 },
  ),
);

/** The records plus a permutation of them (fc.shuffledSubarray of full length is a uniform permutation). */
const recordsAndPermutationArb = recordsArb.chain((records) =>
  fc
    .shuffledSubarray(
      records.map((_, i) => i),
      { minLength: records.length, maxLength: records.length },
    )
    .map((order) => ({ records, permuted: order.map((i) => records[i]) })),
);

// ---------- properties ----------

describe("Property 12: The Lot_Index build is deterministic", () => {
  it("12a: any record order serializes to byte-identical output", () => {
    fc.assert(
      fc.property(recordsAndPermutationArb, ({ records, permuted }) => {
        const a = serializeLotIndex(buildLotIndex(records).index);
        const b = serializeLotIndex(buildLotIndex(permuted).index);
        expect(Buffer.from(b, "utf8").equals(Buffer.from(a, "utf8"))).toBe(true);
        // The reversed order as a second, adversarial ordering.
        const c = serializeLotIndex(buildLotIndex([...records].reverse()).index);
        expect(c).toBe(a);
      }),
      { numRuns: RUNS, seed: SEED },
    );
  });

  it("12b: the output has sorted keys, no timestamp and parses back to the built index", () => {
    fc.assert(
      fc.property(recordsArb, (records) => {
        const { index } = buildLotIndex(records);
        const text = serializeLotIndex(index);
        expect(text.endsWith("\n")).toBe(true);
        const raw = JSON.parse(text) as Record<string, unknown>;
        const parsed = parseLotIndex(raw);
        expect(parsed).toEqual(index);
        const keys = Object.keys(raw);
        expect(keys).toEqual([...keys].sort((x, y) => (x < y ? -1 : x > y ? 1 : 0)));
        for (const k of keys) {
          expect(Array.isArray(raw[k]) && (raw[k] as unknown[]).length).toBe(6);
          expect(Object.keys(parsed[k]).sort()).toEqual(["approximate", "bbl", "conflict", "lat", "lon", "year"]);
        }
        expect(text).not.toMatch(/time|date|generated/i);
      }),
      { numRuns: RUNS, seed: SEED },
    );
  });
});
