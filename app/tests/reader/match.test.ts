import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  applyApartmentRule,
  unitSplit,
  buildAliasIndex,
  carryForward,
  findLineMatches,
  houseEqual,
  streetMatch,
  EMPTY_ALIASES,
  type PageSlot,
} from "../../src/lib/reader/match";
import type { InterpretContext, PageScan, ScanEntry } from "../../src/lib/reader/types";

const entry = (line: number, over: Partial<ScanEntry> = {}): ScanEntry => ({
  line,
  house_number: "",
  unit: "",
  street: "",
  confidence: "high",
  ...over,
});
const scanned = (image_index: number, entries: ScanEntry[]): PageSlot => ({
  state: "scanned",
  file: `p${image_index}.jpg`,
  image_index,
  scan: { v: 1, entries } as PageScan,
});
const failed = (image_index: number, state: "fetch_failed" | "scan_failed" = "scan_failed"): PageSlot => ({
  state,
  file: `p${image_index}.jpg`,
  image_index,
});
const req = (house_number: string, street: string, city: "manhattan" | "boston" = "manhattan") => ({
  house_number,
  street,
  city,
});
const find = (slots: PageSlot[], house: string, street: string) =>
  findLineMatches("31-1", carryForward(slots), req(house, street));

describe("streetMatch", () => {
  it("W 61st St matches W 61 St, in both directions", () => {
    expect(streetMatch("W 61st St", "W 61 St", "manhattan")).toBe(true);
    expect(streetMatch("W 61 St", "W 61st St", "manhattan")).toBe(true);
  });
  it("accepts a missing street type on either side and rejects other cores or directions", () => {
    expect(streetMatch("Pine", "Pine St", "boston")).toBe(true);
    expect(streetMatch("Pine St", "Pine Ave", "boston")).toBe(false);
    expect(streetMatch("Pine St", "Oak St", "boston")).toBe(false);
    expect(streetMatch("W 61 St", "E 61 St", "manhattan")).toBe(false);
  });
  it("never matches an empty or unreadable street", () => {
    expect(streetMatch("", "", "manhattan")).toBe(false);
    expect(streetMatch("", "Pine St", "manhattan")).toBe(false);
    expect(streetMatch("--", "--", "manhattan")).toBe(false);
  });
  it("uses the Alias_Table of the city only, both ways round, and ignores vanished entries", () => {
    const aliases = buildAliasIndex({
      cities: {
        manhattan: [{ old: "6th Ave", new: "Avenue of the Americas", source: "x" }],
        boston: [{ old: "Colon St", vanished: true, source: "x" }],
      },
    });
    expect(streetMatch("6th Ave", "Avenue of the Americas", "manhattan", aliases)).toBe(true);
    expect(streetMatch("Avenue of the Americas", "6 Avenue", "manhattan", aliases)).toBe(true);
    expect(streetMatch("6th Ave", "Avenue of the Americas", "boston", aliases)).toBe(false);
    expect(streetMatch("6th Ave", "Avenue of the Americas", "manhattan")).toBe(false);
    expect(streetMatch("Colon St", "Colon St", "boston", aliases)).toBe(true);
    expect(streetMatch("Colon St", "Pine St", "boston", aliases)).toBe(false);
  });
  it("loads the committed data/ref/aliases.json", () => {
    const file = path.resolve(import.meta.dirname, "..", "..", "..", "data", "ref", "aliases.json");
    const aliases = buildAliasIndex(JSON.parse(readFileSync(file, "utf8")));
    expect(streetMatch("4th Ave", "Park Ave S", "manhattan", aliases)).toBe(true);
    expect(streetMatch("Central Park West", "8th Ave", "manhattan", aliases)).toBe(true);
    expect(aliases.boston).toEqual([]);
  });
  it("buildAliasIndex names the city and old name of a bad entry", () => {
    expect(() => buildAliasIndex({ cities: { boston: [{ old: "", new: "X St" }] } })).toThrow(/boston/);
    expect(() => buildAliasIndex({ cities: { boston: [{ old: "Colon St", source: "x" }] } })).toThrow(/Colon St/);
  });
});

describe("houseEqual", () => {
  it("reads ½ as 1/2", () => {
    expect(houseEqual("12½", "12 1/2")).toBe(true);
    expect(houseEqual("12 1/2", "12")).toBe(false);
  });
  it("treats a letter suffix on one side only as unequal, and compares suffixes case-insensitively", () => {
    expect(houseEqual("12A", "12")).toBe(false);
    expect(houseEqual("12", "12A")).toBe(false);
    expect(houseEqual("12A", "12a")).toBe(true);
    expect(houseEqual("12A", "12B")).toBe(false);
  });
  it("ignores spaces and punctuation, and never matches a number without digits", () => {
    expect(houseEqual(" 1 2 ", "12")).toBe(true);
    expect(houseEqual("", "")).toBe(false);
    expect(houseEqual("A", "A")).toBe(false);
  });
});

describe("applyApartmentRule (unit-aware and carry-aware, requirements 5.15 to 5.17, 5.19, 5.20)", () => {
  // [description, house_number, unit, carried house, becomes an apartment]
  const table: [string, string, string, string, boolean][] = [
    ["2 with no unit after 688", "2", "", "688", true],
    [" 7 (padded) with no unit after 120", " 7 ", "", "120", true],
    ["bare 17 after 1395 (known limit, design 19.5)", "17", "", "1395", true],
    ["17 over 1st after 1395 (Boston line 29)", "17", "1st", "1395", false],
    ["76 over 22 after 688", "76", "22", "688", false],
    ["76 after 74", "76", "", "74", false],
    ["76 with nothing carried", "76", "", "", false],
    ["5 after 7", "5", "", "7", false],
    ["12 after 12", "12", "", "12", false],
    ["74 after 5 (fewer digits carried)", "74", "", "5", false],
    ["7 after carried 12A (counts 2 digits)", "7", "", "12A", true],
    ["12 after carried 12A (counts 2 digits)", "12", "", "12A", false],
    ["7 after carried 12 1/2 (counts 2 digits)", "7", "", "12 1/2", true],
    ["12 after carried 12 1/2 (counts 2 digits)", "12", "", "12 1/2", false],
    ["2 over a unit after 688", "2", "B", "688", false],
    ["2 over a whitespace-only unit after 688", "2", "  ", "688", true],
  ];
  it.each(table)("%s", (_label, house_number, unit, carried, apartment) => {
    const e = entry(4, { house_number, unit, street: "Pine St", confidence: "low" });
    const r = applyApartmentRule(e, carried);
    if (apartment) {
      expect(r).toEqual({ ...e, house_number: "", unit: house_number.trim() });
    } else {
      expect(r).toBe(e);
    }
  });
  it.each(["A", "7", "76", "688", "1st", "Apt 3"])("never empties the house number of an entry whose unit is %j", (unit) => {
    for (const house_number of ["2", "17", "76"]) {
      const e = entry(1, { house_number, unit });
      expect(applyApartmentRule(e, "1648")).toBe(e);
    }
  });
  it("leaves 3+ digits, letters, fractions and blanks unchanged, whatever is carried", () => {
    for (const h of ["123", "7A", "1/2", "7½", ""]) {
      const e = entry(1, { house_number: h });
      expect(applyApartmentRule(e, "1648")).toBe(e);
    }
  });
  it("does not modify its input", () => {
    const e = entry(1, { house_number: "2" });
    const before = JSON.stringify(e);
    applyApartmentRule(e, "688");
    expect(JSON.stringify(e)).toBe(before);
  });
});

describe("unitSplit (requirements 5.12 to 5.14)", () => {
  it.each([
    ["74 1F", "74", "1F"],
    ["74 2F", "74", "2F"],
    ["76 22", "76", "22"],
    ["1393 1st", "1393", "1st"],
    ["1417 Apt 101", "1417", "Apt 101"],
    ["  1417   Apt 101 ", "1417", "Apt 101"],
    ["12345 B", "12345", "B"],
  ])("splits unit %j into house %j and unit %j", (unit, house, rest) => {
    const e = entry(3, { unit, street: "East 7 Street", confidence: "low" });
    expect(unitSplit(e)).toEqual({ ...e, house_number: house, unit: rest });
  });
  it.each(["2 Fl", "7", "123456 Fl", "74", "74-1F", "74 (1F)", "74 1/2", "", "Rear 74", "3Fl"])(
    "does not split unit %j",
    (unit) => {
      const e = entry(3, { unit });
      expect(unitSplit(e)).toBe(e);
    },
  );
  it("does nothing when a house number is already written", () => {
    const e = entry(3, { house_number: "74", unit: "76 1F" });
    expect(unitSplit(e)).toBe(e);
    const blank = entry(3, { house_number: "  ", unit: "74 1F" });
    expect(unitSplit(blank).house_number).toBe("74");
  });
  it("is idempotent and does not modify its input", () => {
    const e = entry(3, { unit: "1393 1st" });
    const before = JSON.stringify(e);
    const once = unitSplit(e);
    expect(JSON.stringify(e)).toBe(before);
    expect(unitSplit(once)).toBe(once);
  });
});

describe("carryForward", () => {
  it("carries house and street down a page and gives 30 lines", () => {
    const [p] = carryForward([
      scanned(1, [entry(2, { house_number: "120", street: "Pine St" }), entry(5, { unit: "3" })]),
    ]);
    expect(p.lines).toHaveLength(30);
    expect(p.lines[0]).toMatchObject({ house: "", street: "", written: false });
    expect(p.lines[1]).toMatchObject({ house: "120", street: "Pine St", written: true });
    expect(p.lines[4]).toMatchObject({ house: "120", street: "Pine St", written: false });
    expect(p.lines[29]).toMatchObject({ house: "120", street: "Pine St" });
  });
  it("treats an apartment-only entry as unwritten", () => {
    const [p] = carryForward([
      scanned(1, [entry(1, { house_number: "120", street: "Pine St" }), entry(2, { house_number: "4" })]),
    ]);
    expect(p.lines[1]).toMatchObject({ house: "120", written: false });
  });
  it("keeps the carried street when a new house has no street, and records the entry's confidence", () => {
    const [p] = carryForward([
      scanned(1, [
        entry(1, { house_number: "120", street: "Pine St" }),
        entry(3, { house_number: "122", confidence: "low" }),
      ]),
    ]);
    expect(p.lines[2]).toMatchObject({ house: "122", street: "Pine St", written: true, confidence: "low" });
    expect(p.lines[3].confidence).toBeNull();
  });
  it("carries across consecutive pages", () => {
    const pages = carryForward([
      scanned(1, [entry(30, { house_number: "120", street: "Pine St" })]),
      scanned(2, []),
    ]);
    expect(pages[1].lines[0]).toMatchObject({ house: "120", street: "Pine St", written: false });
  });
  it("resets after a failed slot", () => {
    const pages = carryForward([
      scanned(1, [entry(1, { house_number: "120", street: "Pine St" })]),
      failed(2),
      scanned(3, []),
    ]);
    expect(pages.map((p) => p.image_index)).toEqual([1, 3]);
    expect(pages[1].lines.every((l) => l.house === "" && l.street === "")).toBe(true);
  });
  it("resets after an image-index gap and does not depend on input order", () => {
    const pages = carryForward([
      scanned(5, []),
      scanned(1, [entry(1, { house_number: "120", street: "Pine St" })]),
    ]);
    expect(pages.map((p) => p.image_index)).toEqual([1, 5]);
    expect(pages[1].lines[0].house).toBe("");
  });
  it("keeps values exactly as read", () => {
    const [p] = carryForward([scanned(1, [entry(1, { house_number: " 120 ", street: " pine ST " })])]);
    expect(p.lines[0]).toMatchObject({ house: " 120 ", street: " pine ST " });
  });
});

describe("findLineMatches", () => {
  it("finds the dwelling range of a house from its written line to the next written house", () => {
    const m = find(
      [
        scanned(1, [
          entry(1, { house_number: "100", street: "W 61 St" }),
          entry(2, { house_number: "102" }),
          entry(3, { unit: "2" }),
          entry(4, { unit: "3", confidence: "low" }),
          entry(5, { house_number: "104" }),
        ]),
      ],
      "102",
      "W 61st St",
    );
    expect(m).toEqual([
      {
        ed: "31-1",
        match_strength: "exact",
        low_confidence: true,
        house_number: "102",
        // Line 1 wrote the street; lines 2 to 4 only carry it, so nothing was written on the run's own lines.
        written_streets: [],
        street_basis: "carried",
        street_snapped_to: "",
        segments: [{ file: "p1.jpg", image_index: 1, first_line: 2, last_line: 4 }],
      },
    ]);
  });
  it("continues a run onto the next Page with one segment per Page", () => {
    const m = find(
      [
        scanned(1, [entry(29, { house_number: "120", street: "Pine St" })]),
        scanned(2, [entry(3, { house_number: "122" })]),
      ],
      "120",
      "Pine St",
    );
    expect(m).toHaveLength(1);
    expect(m[0].segments).toEqual([
      { file: "p1.jpg", image_index: 1, first_line: 29, last_line: 30 },
      { file: "p2.jpg", image_index: 2, first_line: 1, last_line: 2 },
    ]);
    expect(m[0].low_confidence).toBe(false);
  });
  it("gives 2 separate matches for an original sheet and its callback sheet", () => {
    const m = find(
      [
        scanned(1, [
          entry(3, { house_number: "120", street: "Pine St" }),
          entry(4, { house_number: "122", street: "Pine St" }),
        ]),
        scanned(2, [entry(1, { house_number: "130", street: "Pine St" })]),
        scanned(3, [entry(7, { house_number: "120", street: "Pine St" }), entry(8, { house_number: "124" })]),
      ],
      "120",
      "Pine St",
    );
    expect(m.map((x) => x.segments)).toEqual([
      [{ file: "p1.jpg", image_index: 1, first_line: 3, last_line: 3 }],
      [{ file: "p3.jpg", image_index: 3, first_line: 7, last_line: 7 }],
    ]);
  });
  it("orders matches by image index, whatever the slot order", () => {
    const slots = [
      scanned(4, [entry(2, { house_number: "120", street: "Pine St" })]),
      scanned(2, [entry(9, { house_number: "120", street: "Pine St" })]),
    ];
    expect(find(slots, "120", "Pine St").map((x) => x.segments[0].image_index)).toEqual([2, 4]);
  });
  it("does not continue a run across a failed slot, and the carried state is reset", () => {
    const m = find(
      [
        scanned(1, [entry(30, { house_number: "120", street: "Pine St" })]),
        failed(2),
        scanned(3, [entry(2, { house_number: "5A", street: "Pine St" })]),
      ],
      "120",
      "Pine St",
    );
    expect(m).toHaveLength(1);
    expect(m[0].segments).toEqual([{ file: "p1.jpg", image_index: 1, first_line: 30, last_line: 30 }]);
  });
  it("gives no match for a written street that does not match", () => {
    const m = find([scanned(1, [entry(1, { house_number: "120", street: "Oak St" })])], "120", "Pine St");
    expect(m).toEqual([]);
  });
  it("gives street_unconfirmed when the carried street is empty", () => {
    const m = find([scanned(1, [entry(1, { house_number: "120" })])], "120", "Pine St");
    expect(m).toHaveLength(1);
    expect(m[0]).toMatchObject({
      match_strength: "street_unconfirmed",
      written_streets: [],
      street_basis: "none",
      street_snapped_to: "",
    });
    expect(m[0].segments).toEqual([{ file: "p1.jpg", image_index: 1, first_line: 1, last_line: 30 }]);
  });
  it("splits runs of different strength", () => {
    const m = find(
      [scanned(1, [entry(1, { house_number: "120" }), entry(4, { street: "Pine St" })])],
      "120",
      "Pine St",
    );
    expect(m.map((x) => [x.match_strength, x.segments[0].first_line, x.segments[0].last_line])).toEqual([
      ["street_unconfirmed", 1, 3],
      ["exact", 4, 30],
    ]);
  });
  it("matches a 1/2 or lettered house exactly, not its neighbours", () => {
    const slots = [
      scanned(1, [
        entry(1, { house_number: "12", street: "Pine St" }),
        entry(2, { house_number: "12A" }),
        entry(3, { house_number: "12½" }),
      ]),
    ];
    // "12" has no carried house number, so it stays a house number; "12A" and "12½" are other houses.
    expect(find(slots, "12", "Pine St").map((x) => x.segments[0].first_line)).toEqual([1]);
    expect(find(slots, "12 1/2", "Pine St").map((x) => x.segments[0].first_line)).toEqual([3]);
    expect(find(slots, "12A", "Pine St").map((x) => x.segments[0].first_line)).toEqual([2]);
  });
  it("uses the injected Alias_Table", () => {
    const slots = [scanned(1, [entry(1, { house_number: "120", street: "6th Ave" })])];
    const aliases = buildAliasIndex({ cities: { manhattan: [{ old: "6th Ave", new: "Avenue of the Americas" }] } });
    const r = req("120", "Avenue of the Americas");
    expect(findLineMatches("e", carryForward(slots), r)).toEqual([]);
    expect(findLineMatches("e", carryForward(slots), r, aliases)).toHaveLength(1);
    expect(findLineMatches("e", carryForward(slots), r, EMPTY_ALIASES)).toEqual([]);
  });
  it("returns no match for an ED with no matching line, and for no pages", () => {
    expect(find([scanned(1, [entry(1, { house_number: "99", street: "Pine St" })])], "120", "Pine St")).toEqual([]);
    expect(find([], "120", "Pine St")).toEqual([]);
  });
});

describe("Line_Match street fields (requirements 21.7, 21.8)", () => {
  const ctx: InterpretContext = { city: "manhattan", aliases: EMPTY_ALIASES, known: null };
  const findCtx = (slots: PageSlot[], house: string, street: string) =>
    findLineMatches("31-533", carryForward(slots, ctx), req(house, street), EMPTY_ALIASES);
  /** Lines 1 to 5 hold `74` with no street, line 6 is `74` on East 7 Street (sheet 7 of ED 31-533 in miniature). */
  const sheet7 = () => [scanned(1, [entry(1, { house_number: "74" }), entry(6, { house_number: "74", street: "East 7 Street" })])];

  it("an inherited street that is a Street_Match gives exact, with the inherited basis and the written street", () => {
    const m = findCtx(sheet7(), "74", "E 7 St");
    expect(m).toHaveLength(1);
    expect(m[0]).toMatchObject({
      match_strength: "exact",
      written_streets: ["East 7 Street"],
      street_basis: "inherited",
      street_snapped_to: "",
    });
    expect(m[0].segments).toEqual([{ file: "p1.jpg", image_index: 1, first_line: 1, last_line: 30 }]);
  });
  it("an inherited street that is not a Street_Match never gives exact", () => {
    expect(findCtx(sheet7(), "74", "West 10 Street")).toEqual([]);
  });
  it("without a context the same lines are street_unconfirmed and carry no street (basis none)", () => {
    const m = find(sheet7(), "74", "East 7 Street");
    expect(m.map((x) => [x.match_strength, x.street_basis, x.written_streets, x.segments[0].last_line])).toEqual([
      ["street_unconfirmed", "none", [], 5],
      ["exact", "carried", ["East 7 Street"], 30],
    ]);
  });
  it("is `written` only when every line of the run is written, and lists each distinct Written_Street once, in line order", () => {
    const all = (street: (n: number) => string) =>
      Array.from({ length: 30 }, (_, i) => entry(i + 1, { house_number: "120", street: street(i + 1) }));
    const same = find([scanned(1, all(() => "Pine St"))], "120", "Pine St");
    expect(same).toHaveLength(1);
    expect(same[0]).toMatchObject({ street_basis: "written", written_streets: ["Pine St"] });
    const two = find([scanned(1, all((n) => (n % 2 === 0 ? "Pine Street" : "Pine St")))], "120", "Pine St");
    expect(two[0]).toMatchObject({ street_basis: "written", written_streets: ["Pine St", "Pine Street"] });
    // Equality is exact: a case difference makes a second entry.
    const cased = find([scanned(1, all((n) => (n === 1 ? "pine st" : "Pine St")))], "120", "Pine St");
    expect(cased[0].written_streets).toEqual(["pine st", "Pine St"]);
  });
  it("is `carried` when a line only carries the street, and `inherited` wins over `carried`", () => {
    const m = find([scanned(1, [entry(1, { house_number: "120", street: "Pine St" })])], "120", "Pine St");
    expect(m[0]).toMatchObject({ street_basis: "carried", written_streets: ["Pine St"] });
    // Page 1 wrote Pine St for house 120; page 2 line 1 has no street and takes it from line 3 of its own page.
    const mixed = findCtx(
      [
        scanned(1, [entry(30, { house_number: "120", street: "Pine St" })]),
        scanned(2, [entry(1, { house_number: "120" }), entry(3, { house_number: "120", street: "Pine St" })]),
      ],
      "120",
      "Pine St",
    );
    expect(mixed).toHaveLength(1);
    expect(mixed[0]).toMatchObject({ street_basis: "inherited", written_streets: ["Pine St"] });
  });
});
