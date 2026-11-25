// The interpretation pass of the Manhattan and Boston format fix (Requirements 5.1, 5.12 to 5.17;
// Properties 42 to 44; design section 19). Offline, no model call.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  applyApartmentRule,
  carryForward,
  findLineMatches,
  interpretPages,
  unitSplit,
  type PageSlot,
} from "../../src/lib/reader/match";
import type { PageScan, ScanEntry } from "../../src/lib/reader/types";

const e = (line: number, house_number: string, unit = "", street = "", confidence: "high" | "low" = "high"): ScanEntry => ({
  line,
  house_number,
  unit,
  street,
  confidence,
});
const page = (image_index: number, entries: ScanEntry[]): PageSlot => ({
  state: "scanned",
  file: `p${image_index}.jpg`,
  image_index,
  scan: { v: 1, entries } as PageScan,
});

describe("interpretPages on the live smoke-test output (74 E 7th St, ED 31-533 sheet 7)", () => {
  // What the live Haiku scan returned: every house_number empty, unit holding the whole cell, street empty.
  const raw = [
    e(1, "", "74 1F"),
    e(3, "", "74 2F"),
    e(4, "", "74 3F"),
    e(6, "", "74 4F"),
    e(7, "", "74 4B"),
    e(9, "", "74 1B"),
    e(11, "", "74 2B"),
    e(12, "", "74 4D"),
    e(13, "", "74 1A"),
    e(14, "", "74 2D"),
    e(15, "", "76 2"),
    e(18, "", "76 1"),
    e(20, "", "76 22"),
    e(22, "", "76 21"),
    e(29, "", "76 24"),
  ];
  const [p] = interpretPages([page(7, raw)]);

  it("gives house 74 on lines 1-14 and 76 on lines 15-30, units kept", () => {
    expect(p.lines.slice(0, 14).map((l) => l.house)).toEqual(Array(14).fill("74"));
    expect(p.lines.slice(14).map((l) => l.house)).toEqual(Array(16).fill("76"));
    expect(p.entries.map((x) => [x.line, x.house_number, x.unit]).slice(0, 3)).toEqual([
      [1, "74", "1F"],
      [3, "74", "2F"],
      [4, "74", "3F"],
    ]);
    expect(p.entries.find((x) => x.line === 20)).toMatchObject({ house_number: "76", unit: "22" });
  });

  it("does not modify the cached Page_Scan", () => {
    const before = JSON.stringify(raw);
    interpretPages([page(7, raw)]);
    expect(JSON.stringify(raw)).toBe(before);
  });

  it("the lookup finds 74 East 7 Street on lines 1-14 once the street is read", () => {
    const withStreet = raw.map((x) => ({ ...x, street: "East 7 Street" }));
    const m = findLineMatches("31-533", carryForward([page(7, withStreet)]), {
      house_number: "74",
      street: "E 7th St",
      city: "manhattan",
    });
    expect(m).toHaveLength(1);
    expect(m[0].match_strength).toBe("exact");
    expect(m[0].segments).toEqual([{ file: "p7.jpg", image_index: 7, first_line: 1, last_line: 14 }]);
  });

  it("with the street still empty (the live failure) it is street_unconfirmed, not a miss", () => {
    const m = findLineMatches("31-533", carryForward([page(7, raw)]), { house_number: "74", street: "E 7th St", city: "manhattan" });
    expect(m).toHaveLength(1);
    expect(m[0].match_strength).toBe("street_unconfirmed");
  });
});

describe("interpretPages on a Boston page (Blue Hill Ave)", () => {
  const raw = [
    e(19, "1393", "1st", "Blue Hill Ave"),
    e(20, "1393", "2nd"),
    e(23, "", "1395 1st"),
    e(27, "", "1395 2nd"),
    e(29, "17", "1st", "Hiawatha Rd"),
  ];
  const [p] = interpretPages([page(10, raw)]);
  it("splits '1395 1st' and keeps 1393 over 1st", () => {
    expect(p.entries.find((x) => x.line === 19)).toMatchObject({ house_number: "1393", unit: "1st" });
    expect(p.entries.find((x) => x.line === 23)).toMatchObject({ house_number: "1395", unit: "1st" });
  });
  it("17 over 1st after 1395 stays a house number and becomes the carried house (Req 5.16, design 19.5)", () => {
    expect(p.entries.find((x) => x.line === 29)).toMatchObject({ house_number: "17", unit: "1st" });
    expect(p.lines[28]).toMatchObject({ house: "17", written: true });
  });
  it("a bare 17 after 1395 is still an apartment (the known limit of design 19.5)", () => {
    const [q] = interpretPages([page(10, [e(23, "1395", "1st", "Blue Hill Ave"), e(29, "17", "", "Hiawatha Rd")])]);
    expect(q.entries.find((x) => x.line === 29)).toMatchObject({ house_number: "", unit: "17" });
    expect(q.lines[28].house).toBe("1395");
  });
});

describe("the Apartment_Rule decision depends on the carried house number (Req 5.15 to 5.17)", () => {
  it("'2' after '688' is an apartment and does not change the carried house", () => {
    const [p] = interpretPages([page(1, [e(1, "688"), e(2, "2"), e(3, "")])]);
    expect(p.entries[1]).toMatchObject({ house_number: "", unit: "2" });
    expect(p.lines[1].house).toBe("688");
    expect(p.lines[1].written).toBe(false);
    expect(p.lines[2].house).toBe("688");
  });
  it("'76' after '74' stays a house number and becomes the carried house", () => {
    const [p] = interpretPages([page(1, [e(1, "74"), e(2, "76")])]);
    expect(p.entries[1].house_number).toBe("76");
    expect(p.lines[1]).toMatchObject({ house: "76", written: true });
    expect(p.lines[29].house).toBe("76");
  });
  it("'5' after '7' and '76' with nothing carried stay house numbers", () => {
    expect(interpretPages([page(1, [e(1, "7"), e(2, "5")])])[0].entries[1].house_number).toBe("5");
    expect(interpretPages([page(1, [e(1, "76")])])[0].entries[0].house_number).toBe("76");
  });
  it("a kept 2-digit house then makes a later '2' an apartment only if it has fewer digits (7, then 76, then 2)", () => {
    const [p] = interpretPages([page(1, [e(1, "7"), e(2, "76"), e(3, "2")])]);
    expect(p.entries.map((x) => x.house_number)).toEqual(["7", "76", ""]);
    expect(p.entries[2].unit).toBe("2");
  });
  it("the carried house number crosses to the next consecutive page, and is reset at a gap or a failed page", () => {
    const next = page(2, [e(1, "3")]);
    const consecutive = interpretPages([page(1, [e(30, "1648")]), next]);
    expect(consecutive[1].entries[0]).toMatchObject({ house_number: "", unit: "3" });
    const gap = interpretPages([page(1, [e(30, "1648")]), page(3, [e(1, "3")])]);
    expect(gap[1].entries[0].house_number).toBe("3");
    const failed = interpretPages([
      page(1, [e(30, "1648")]),
      { state: "scan_failed", file: "p2.jpg", image_index: 2 },
      page(3, [e(1, "3")]),
    ]);
    expect(failed[1].entries[0].house_number).toBe("3");
  });
});

// ---------- properties ----------

const houseArb = fc.oneof(
  fc.constant(""),
  fc.stringMatching(/^[0-9]{1,5}$/),
  fc.stringMatching(/^[0-9]{1,4}[A-C]$/),
  fc.constant("1/2"),
);
const unitArb = fc.oneof(
  fc.constant(""),
  fc.stringMatching(/^[0-9]{1,5} [A-Za-z0-9]{1,4}$/),
  fc.stringMatching(/^[0-9]{1,5} (Apt|Fl|Rear) [0-9]{1,3}$/),
  fc.stringMatching(/^[A-Za-z0-9 ]{0,8}$/),
);
const entryArb = (line: number): fc.Arbitrary<ScanEntry> =>
  fc.record({
    line: fc.constant(line),
    house_number: houseArb,
    unit: unitArb,
    street: fc.constantFrom("", "Pine St", "E 7th St"),
    confidence: fc.constantFrom<"high" | "low">("high", "low"),
  });
const scanArb = fc
  .uniqueArray(fc.integer({ min: 1, max: 30 }), { maxLength: 30 })
  .chain((lines) => fc.tuple(...lines.sort((a, b) => a - b).map(entryArb)))
  .map((entries): PageScan => ({ v: 1, entries }));

describe("properties of the interpretation (Properties 42 to 44)", () => {
  it("Property 42: unitSplit is idempotent and never changes line, street or confidence", () => {
    fc.assert(
      fc.property(entryArb(5), (x) => {
        const once = unitSplit(x);
        expect(unitSplit(once)).toEqual(once);
        expect([once.line, once.street, once.confidence]).toEqual([x.line, x.street, x.confidence]);
      }),
    );
  });
  it("Property 42: a split only ever happens for a 2 to 5 digit first number and an empty house number", () => {
    fc.assert(
      fc.property(entryArb(5), (x) => {
        const once = unitSplit(x);
        if (once !== x) {
          expect(x.house_number.trim()).toBe("");
          expect(once.house_number).toMatch(/^[0-9]{2,5}$/);
          expect(x.unit.trim().startsWith(once.house_number)).toBe(true);
          expect(`${once.house_number} ${once.unit}`.replace(/\s+/g, " ")).toBe(x.unit.trim().replace(/\s+/g, " "));
        }
      }),
    );
  });
  it("Property 43: interpretation is pure (input unchanged, same result twice) and covers 30 lines per scanned page", () => {
    fc.assert(
      fc.property(fc.array(scanArb, { minLength: 1, maxLength: 3 }), (scans) => {
        const slots = scans.map((s, i) => page(i + 1, s.entries));
        const before = JSON.stringify(slots);
        const a = interpretPages(slots);
        expect(JSON.stringify(slots)).toBe(before);
        expect(interpretPages(slots)).toEqual(a);
        for (const pg of a) expect(pg.lines).toHaveLength(30);
      }),
    );
  });
  it("Property 44: an apartment never changes the carried house; a kept house always becomes the carried house", () => {
    fc.assert(
      fc.property(scanArb, (scan) => {
        const [pg] = interpretPages([page(1, scan.entries)]);
        let carried = "";
        for (const l of pg.lines) {
          const entry = pg.entries.find((x) => x.line === l.line);
          if (entry !== undefined && entry.house_number.trim() !== "") carried = entry.house_number;
          expect(l.house).toBe(carried);
        }
      }),
    );
  });
  it("Property 44: a lone 1-2 digit house with no unit survives only when the carried house has the same or fewer digits", () => {
    fc.assert(
      fc.property(scanArb, (scan) => {
        const [pg] = interpretPages([page(1, scan.entries)]);
        let carried = "";
        for (const l of pg.lines) {
          const entry = pg.entries.find((x) => x.line === l.line);
          if (entry !== undefined && /^[0-9]{1,2}$/.test(entry.house_number) && entry.unit.trim() === "") {
            const digits = /^\D*([0-9]+)/.exec(carried)?.[1].length ?? 0;
            expect(digits).toBeLessThanOrEqual(entry.house_number.length);
          }
          if (entry !== undefined && entry.house_number.trim() !== "") carried = entry.house_number;
        }
      }),
    );
  });
  it("applyApartmentRule without a carried house never moves a number", () => {
    fc.assert(
      fc.property(entryArb(1), (x) => {
        expect(applyApartmentRule(x)).toBe(x);
      }),
    );
  });
});
