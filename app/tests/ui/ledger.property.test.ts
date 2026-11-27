// Feature: nyc-map, Property 3: The calm ledger fits its length caps
// Validates: Requirements 4.1, 4.2, 4.4
//
// Subject: `ledgerLines` of app/src/lib/ui/ledger.ts. For any Ledger state in the ranges below, the primary line is
// at most LEDGER_PRIMARY_MAX (40) characters and has the "District {ED} · sheet {k} of {n}" form for one ED ("District
// {ED} · {n} sheets" before the first sheet is finished, nyc-map task 8.4) or the
// "District {ED} · {i} of {m} districts" form for several; the detail line is null or at most LEDGER_DETAIL_MAX (48)
// characters, and neither line holds a Boundary_Text Side or the Place_Label.
//
// Ranges (realistic upper bounds, pushed to their extremes):
// - ED: the shapes found in data/page_index.json, "{2 digits}-{1 to 4 digits}" with an optional letter A to C, so at
//   most 8 characters (the longest real EDs, e.g. "31-1405A"), plus those real longest EDs themselves.
// - sheet k ≤ n ≤ 999; district i ≤ m ≤ 99; Lookup page total ≤ 9999 and page cap 1 to 9999; pages read ≤ the
//   capped total; failed ≤ the pages not read.
// - Duration_Estimate: null, or a measured pace of 0 to 120 s per page times the remaining pages (up to about 14
//   days, a 5-digit minute count). Longer figures are not bounded out by the cap: any part that would overflow is
//   left out of the detail line by design, so a larger total would only drop parts, not breach the cap.
//
// Offline and pure: no network, no model call.
//
// Seed: a fresh seed per run, printed with console.info and passed to fast-check. To replay a failure set
// PROPERTY_SEED=<the printed integer>, e.g. `PROPERTY_SEED=123456789 npx vitest run tests/ui/ledger.property.test.ts`.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { LEDGER_DETAIL_MAX, LEDGER_PRIMARY_MAX, ledgerLines, type Ledger } from "../../src/lib/ui/ledger";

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
console.info(`Property 3 (ledger.property.test.ts): fast-check seed = ${SEED} (replay with PROPERTY_SEED=${SEED})`);

const digits = (min: number, max: number) =>
  fc.array(fc.constantFrom(..."0123456789"), { minLength: min, maxLength: max }).map((d) => d.join(""));

const edArb = fc.oneof(
  fc.tuple(digits(2, 2), digits(1, 4), fc.constantFrom("", "A", "B", "C")).map(([c, n, s]) => `${c}-${n}${s}`),
  fc.constantFrom("31-1405A", "31-1405B", "31-2033A", "31-2033B", "15-1000"),
);

// Boundary_Text Sides as NARA writes them: a street, avenue, river or rail line, with letters so a side can never
// be mistaken for a bare count.
const sideArb = fc.oneof(
  fc.tuple(fc.constantFrom("E.", "W.", "N.", "S.", ""), fc.integer({ min: 1, max: 220 }), fc.constantFrom("St.", "Street", "th", "Ave.")).map(
    ([d, n, w]) => `${d} ${n}${w === "th" ? "th" : ` ${w}`}`.trim(),
  ),
  fc.constantFrom("Amsterdam Ave.", "West End Ave.", "Charles River", "Cambridge St.", "Hudson River", "N.Y.C. R.R.", "1st Ave.", "2nd Ave."),
);

const ledgerArb: fc.Arbitrary<Ledger> = fc
  .record({
    ed: edArb,
    total: fc.integer({ min: 0, max: 999 }),
    edCount: fc.oneof(fc.constant(1), fc.integer({ min: 1, max: 99 })),
    totalPages: fc.integer({ min: 0, max: 9999 }),
    pageCap: fc.integer({ min: 1, max: 9999 }),
    sides: fc.array(sideArb, { minLength: 0, maxLength: 6 }),
    placeLabel: fc.option(fc.constantFrom("West End, Boston", "San Juan Hill, Manhattan", "Lower East Side"), { nil: null }),
    pace: fc.option(fc.double({ min: 0, max: 120, noNaN: true }), { nil: null }),
    f: fc.tuple(fc.double({ min: 0, max: 1, noNaN: true }), fc.double({ min: 0, max: 1, noNaN: true }), fc.double({ min: 0, max: 1, noNaN: true }), fc.double({ min: 0, max: 1, noNaN: true })),
  })
  .map(({ ed, total, edCount, totalPages, pageCap, sides, placeLabel, pace, f }) => {
    const scanned = Math.min(total, Math.floor(f[0] * (total + 1)));
    const edIndex = Math.min(edCount, 1 + Math.floor(f[1] * edCount));
    const reachable = Math.min(totalPages, pageCap);
    const read = Math.min(reachable, Math.floor(f[2] * (reachable + 1)));
    const failed = Math.min(reachable - read, Math.floor(f[3] * (reachable - read + 1)));
    const etaSeconds = pace === null ? null : Math.max(0, pace * (reachable - read - failed));
    return { ed, scanned, total, sides, edIndex, edCount, placeLabel, read, totalPages, pageCap, failed, etaSeconds };
  });

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

describe("Property 3: The calm ledger fits its length caps", () => {
  it("primary ≤ 40 in the District form, detail ≤ 48, no Sides and no Place_Label", () => {
    fc.assert(
      fc.property(ledgerArb, (l) => {
        const { primary, detail } = ledgerLines(l);
        expect(primary.length).toBeLessThanOrEqual(LEDGER_PRIMARY_MAX);
        const form =
          l.edCount > 1
            ? new RegExp(`^District ${escape(l.ed)} \u00b7 ${l.edIndex} of ${l.edCount} districts$`)
            : l.scanned < 1
              ? // nyc-map task 8.4: before the first sheet is finished, the sheets are counted.
                new RegExp(`^District ${escape(l.ed)} \u00b7 ${l.total} ${l.total === 1 ? "sheet" : "sheets"}$`)
              : new RegExp(`^District ${escape(l.ed)} \u00b7 sheet ${l.scanned} of ${l.total}$`);
        expect(primary).toMatch(form);
        expect(detail).not.toBe("");
        if (detail !== null) expect(detail.length).toBeLessThanOrEqual(LEDGER_DETAIL_MAX);
        for (const side of l.sides) {
          expect(primary).not.toContain(side);
          if (detail !== null) expect(detail).not.toContain(side);
        }
        if (l.placeLabel !== null) {
          expect(primary).not.toContain(l.placeLabel);
          if (detail !== null) expect(detail).not.toContain(l.placeLabel);
        }
      }),
      { numRuns: RUNS, seed: SEED },
    );
  });
});
