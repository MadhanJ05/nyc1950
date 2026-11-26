// Feature: nyc-map, Property 11: The Lot_Index build is total over its input
// Validates: Requirements 19.4, 19.6
//
// Subject: the pure core `buildLotIndex(records)` of scripts/build-lot-index.ts, driven with small generated sets of
// PLUTO records (at most 40) mixing usable addresses, house-number ranges (same parity within 40, too wide, mixed
// parity), `1/2` house numbers, addresses with no house number or no street, missing or zero years and missing or
// non-finite positions, over a small pool of BBLs and street spellings so that duplicate Lot_Keys are common.
//
//   11a  counts: written_records + the per-reason counts = input_count = the number of records; the per-reason counts
//        equal the reasons listed in `dropped`; every reason is one of Req 19.6.
//   11b  per record (records unique on BBL and address, so each `dropped` entry names exactly one record): a record is
//        either listed once in `dropped` with exactly one reason, or not listed and then holds at least one Lot_Key of
//        its own address whose Lot_Entry is its own (bbl, year, lat, lon). Every Lot_Entry comes from a written record.
//   11c  ranges (Req 19.4): a written record whose address is a same-parity range of at most 40 gets only Lot_Keys of
//        house numbers in that range of that parity, and every such Lot_Key is in the Lot_Index; a wider or mixed-parity
//        range never gives a Lot_Key and is dropped with a reason.
//
// Offline and pure: no network, no model call, no file written.
//
// Seed: a fresh seed per run, printed with console.info and passed to fast-check. To replay a failure set
// PROPERTY_SEED=<the printed integer>. PROPERTY_QUICK=1 uses a fixed seed and fewer runs.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  buildLotIndex,
  DROP_REASONS,
  MAX_RANGE_SPAN,
  parseAddress,
  type DropReason,
  type PlutoRecord,
} from "../../scripts/build-lot-index";
import { lotKey } from "@/lib/lot/lotIndex";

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
console.info(`Property 11 (totality.property.test.ts): fast-check seed = ${SEED} (replay with PROPERTY_SEED=${SEED})`);

// ---------- generators ----------

/** A small pool of valid BBLs `1\d{9}`, written bare or in Socrata's `.00000000` form. */
const bblArb = fc
  .tuple(fc.integer({ min: 0, max: 7 }), fc.boolean())
  .map(([n, socrata]) => `10047800${String(n).padStart(2, "0")}${socrata ? ".00000000" : ""}`);

/** Street spellings: some normalize to the same Street_Key, `---` gives none. */
const STREETS = ["EAST 7 STREET", "E 7 ST", "WEST 64 STREET", "BROADWAY", "CATHERINE STREET", "---"] as const;

const rangeHouse = fc
  .tuple(fc.integer({ min: 1, max: 120 }), fc.integer({ min: 0, max: 50 }), fc.boolean(), fc.boolean())
  .map(([a, span, flip, mixParity]) => {
    let b = a + span;
    if (!mixParity && span % 2 === 1) b += 1; // same parity unless asked otherwise
    return flip ? `${b}-${a}` : `${a}-${b}`;
  });

const houseArb = fc.oneof(
  { weight: 4, arbitrary: fc.integer({ min: 1, max: 24 }).map(String) },
  { weight: 1, arbitrary: fc.integer({ min: 1, max: 24 }).map((n) => `${n}A`) },
  { weight: 1, arbitrary: fc.integer({ min: 1, max: 24 }).map((n) => `${n} 1/2`) },
  { weight: 3, arbitrary: rangeHouse },
  { weight: 1, arbitrary: fc.constantFrom("PIER-16", "7|8") },
);

const addressArb: fc.Arbitrary<string | undefined> = fc.oneof(
  { weight: 16, arbitrary: fc.tuple(houseArb, fc.constantFrom(...STREETS)).map(([h, s]) => `${h} ${s}`) },
  { weight: 1, arbitrary: fc.constantFrom(...STREETS) }, // no house number
  { weight: 1, arbitrary: houseArb }, // no street
  { weight: 1, arbitrary: fc.constantFrom("", "   ", undefined) },
);

const yearArb: fc.Arbitrary<string | undefined> = fc.oneof(
  { weight: 6, arbitrary: fc.constantFrom("1897", "1900", "1925", "1950", "1951", "2009", "2012") },
  { weight: 1, arbitrary: fc.constantFrom("0", "", "abc", "19.5", undefined) },
);

const coordArb = (good: string): fc.Arbitrary<string | undefined> =>
  fc.oneof({ weight: 8, arbitrary: fc.constant(good) }, { weight: 1, arbitrary: fc.constantFrom("", "NaN", "x", undefined) });

const recordArb: fc.Arbitrary<PlutoRecord> = fc.record({
  bbl: bblArb,
  address: addressArb,
  yearbuilt: yearArb,
  latitude: coordArb("40.7271577"),
  longitude: coordArb("-73.9867156"),
  ownername: fc.constant("SOMEONE"),
});

const recordsArb = fc.array(recordArb, { maxLength: 40, size: "medium" });

/** Records unique on (BBL digits, address), so a `dropped` entry names exactly one record. */
const bblDigits = (r: PlutoRecord) => String(r.bbl).slice(0, 10);
const addr = (r: PlutoRecord) => (typeof r.address === "string" ? r.address : "");
const uniqueRecordsArb = fc.uniqueArray(recordArb, { maxLength: 40, size: "medium", selector: (r) => `${bblDigits(r)}#${addr(r)}` });

/** The Lot_Keys a record's address gives (empty when the address gives none). */
function keysOf(r: PlutoRecord): string[] {
  const p = parseAddress(addr(r));
  if (!p.ok) return [];
  return [...new Set(p.houses.map((h) => lotKey(h, p.street) as string))];
}

const num = (v: unknown) => Number(v);

// ---------- properties ----------

describe("Property 11: the Lot_Index build is total over its input", () => {
  it("11a: written records plus per-reason counts equal the input count", () => {
    fc.assert(
      fc.property(recordsArb, (records) => {
        const { report } = buildLotIndex(records);
        const sum = DROP_REASONS.reduce((s, k) => s + report.reasons[k], 0);
        expect(report.input_count).toBe(records.length);
        expect(report.written_records + sum).toBe(records.length);
        expect(report.dropped).toHaveLength(sum);
        expect(Object.keys(report.reasons).sort()).toEqual([...DROP_REASONS].sort());
        for (const k of DROP_REASONS) {
          expect(report.dropped.filter((d) => d.reason === k)).toHaveLength(report.reasons[k]);
        }
        for (const d of report.dropped) expect(DROP_REASONS).toContain(d.reason);
      }),
      { numRuns: RUNS, seed: SEED },
    );
  });

  it("11b: each record has a Lot_Key of its own or exactly one reason in the report", () => {
    fc.assert(
      fc.property(uniqueRecordsArb, (records) => {
        const { index, report } = buildLotIndex(records);
        let written = 0;
        const writtenBbls = new Set<string>();
        for (const r of records) {
          const listed = report.dropped.filter((d) => d.bbl === bblDigits(r) && d.address === addr(r));
          expect(listed.length).toBeLessThanOrEqual(1);
          if (listed.length === 1) {
            const reason: DropReason = listed[0].reason;
            const p = parseAddress(addr(r));
            if (reason === "no_house_number" || reason === "no_street_key") expect(p).toEqual({ ok: false, reason });
            if (reason === "duplicate_lower_priority") {
              // Its keys exist, but each is held by another record.
              expect(p.ok).toBe(true);
              for (const k of keysOf(r)) expect(index[k]).toBeDefined();
            }
            continue;
          }
          written += 1;
          writtenBbls.add(bblDigits(r));
          const own = keysOf(r).filter((k) => {
            const e = index[k];
            return (
              e !== undefined &&
              e.bbl === bblDigits(r) &&
              e.year === num(r.yearbuilt) &&
              e.lat === num(r.latitude) &&
              e.lon === num(r.longitude)
            );
          });
          expect(own.length).toBeGreaterThanOrEqual(1);
        }
        expect(written).toBe(report.written_records);
        for (const e of Object.values(index)) expect(writtenBbls.has(e.bbl)).toBe(true);
      }),
      { numRuns: RUNS, seed: SEED },
    );
  });

  it("11c: a same-parity range within 40 expands to every house number of that parity; others give no key", () => {
    fc.assert(
      fc.property(uniqueRecordsArb, (records) => {
        const { index, report } = buildLotIndex(records);
        for (const r of records) {
          const tokens = addr(r).trim().split(/\s+/);
          const m = /^(\d+)-(\d+)$/.exec(tokens[0] ?? "");
          if (!m) continue;
          const p = parseAddress(addr(r));
          if (!p.ok) continue; // no street key or too wide: checked below and in 11b
          const a = Number(m[1]);
          const b = Number(m[2]);
          expect(a % 2 === b % 2 && Math.abs(a - b) <= MAX_RANGE_SPAN).toBe(true);
          const listed = report.dropped.find((d) => d.bbl === bblDigits(r) && d.address === addr(r));
          const lo = Math.min(a, b);
          const hi = Math.max(a, b);
          const expected: string[] = [];
          for (let n = lo; n <= hi; n += 2) expected.push(lotKey(String(n), p.street) as string);
          expect(keysOf(r).sort()).toEqual([...new Set(expected)].sort());
          if (listed === undefined) for (const k of expected) expect(index[k]).toBeDefined();
        }
        // Wider or mixed-parity ranges: never a key from the record, always a reason.
        for (const r of records) {
          const m = /^(\d+)-(\d+)$/.exec(addr(r).trim().split(/\s+/)[0] ?? "");
          if (!m) continue;
          const a = Number(m[1]);
          const b = Number(m[2]);
          if (a % 2 === b % 2 && Math.abs(a - b) <= MAX_RANGE_SPAN) continue;
          expect(keysOf(r)).toEqual([]);
          const listed = report.dropped.filter((d) => d.bbl === bblDigits(r) && d.address === addr(r));
          expect(listed).toHaveLength(1);
          // range_too_wide comes after the earlier reasons of Req 19.6, so a usable record carries exactly it.
          const usable = (parseAddress(addr(r)) as { reason?: string }).reason === "range_too_wide";
          const yearOk = /^\d+$/.test(String(r.yearbuilt ?? "")) && num(r.yearbuilt) > 0;
          const posOk = Number.isFinite(Number(r.latitude ?? "")) && String(r.latitude ?? "").trim() !== "" &&
            Number.isFinite(Number(r.longitude ?? "")) && String(r.longitude ?? "").trim() !== "";
          if (usable && yearOk && posOk) expect(listed[0].reason).toBe("range_too_wide");
        }
      }),
      { numRuns: RUNS, seed: SEED },
    );
  });
});
