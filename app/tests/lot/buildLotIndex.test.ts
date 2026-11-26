// nyc-map task 2.3: the Lot_Index_Builder core on small synthetic PLUTO records.
// Requirements 19.3 (fields, approximate), 19.4 (ranges), 19.5 (duplicates), 19.6 (reasons), 19.7 (sorted, no
// timestamp), 19.9 (4 MB cap writes nothing). Properties 11 to 13 are tasks 2.4 to 2.6.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildLotIndex,
  isApproximateYear,
  parseAddress,
  run,
  serializeLotIndex,
  type PlutoRecord,
} from "../../scripts/build-lot-index";
import { lotKey } from "@/lib/lot/lotIndex";
import { parseLotIndex } from "@/lib/lot/loadLotIndex";
import { makeTmpDir } from "../ui/tmpDir";

let seq = 0;
const rec = (address: string | undefined, yearbuilt: string | undefined, over: Partial<PlutoRecord> = {}): PlutoRecord => ({
  bbl: `10000${String(++seq).padStart(5, "0")}.00000000`,
  address,
  yearbuilt,
  latitude: "40.7271577",
  longitude: "-73.9867156",
  zipcode: "10003",
  ownername: "SOMEONE",
  ...over,
});

describe("parseAddress", () => {
  it("keeps the house number as written, including a 1/2 token and a letter", () => {
    expect(parseAddress("22 1/2 CATHERINE STREET")).toMatchObject({ ok: true, houses: ["22 1/2"], street: "CATHERINE STREET" });
    expect(parseAddress("251/2 CATHERINE STREET")).toMatchObject({ ok: true, houses: ["251/2"] });
    expect(parseAddress("117A CHARLES STREET")).toMatchObject({ ok: true, houses: ["117A"] });
    expect(parseAddress("899 10 AVENUE")).toMatchObject({ ok: true, houses: ["899"], street: "10 AVENUE" });
  });

  it("expands a same-parity range of at most 40 (Req 19.4)", () => {
    expect(parseAddress("242-248 WEST 64 STREET")).toMatchObject({ ok: true, houses: ["242", "244", "246", "248"], range: true });
    expect(parseAddress("145-125 WHITE STREET")).toMatchObject({ ok: true, houses: ["125", "127", "129", "131", "133", "135", "137", "139", "141", "143", "145"] });
    expect(parseAddress("100-140 BROADWAY")).toMatchObject({ ok: true });
    expect((parseAddress("100-140 BROADWAY") as { houses: string[] }).houses).toHaveLength(21);
  });

  it("rejects a range wider than 40 or of mixed parity as range_too_wide", () => {
    expect(parseAddress("100-142 BROADWAY")).toEqual({ ok: false, reason: "range_too_wide" });
    expect(parseAddress("25-00 FDR DRIVE")).toEqual({ ok: false, reason: "range_too_wide" });
  });

  it("gives no_house_number and no_street_key", () => {
    expect(parseAddress("ELIZABETH STREET")).toEqual({ ok: false, reason: "no_house_number" });
    expect(parseAddress("PIER-16 SOUTH STREET")).toEqual({ ok: false, reason: "no_house_number" });
    expect(parseAddress("")).toEqual({ ok: false, reason: "no_house_number" });
    expect(parseAddress("74")).toEqual({ ok: false, reason: "no_street_key" });
    expect(parseAddress("74 ---")).toEqual({ ok: false, reason: "no_street_key" });
  });
});

describe("isApproximateYear (Req 19.3)", () => {
  it("is true only at or before 1950 and divisible by 5", () => {
    expect([1900, 1910, 1950].map(isApproximateYear)).toEqual([true, true, true]);
    expect([1897, 1949, 1955, 2000, 2010].map(isApproximateYear)).toEqual([false, false, false, false, false]);
  });
});

describe("buildLotIndex", () => {
  it("writes the PLUTO keys through lotKey() with exactly the six Lot_Entry fields", () => {
    const { index } = buildLotIndex([rec("74 EAST 7 STREET", "1897", { bbl: "1004480021.00000000" })]);
    expect(Object.keys(index)).toEqual([lotKey("74", "E 7th St")]);
    expect(index["74|e 7 st"]).toEqual({ bbl: "1004480021", year: 1897, approximate: false, conflict: false, lat: 40.7271577, lon: -73.9867156 });
    expect(serializeLotIndex(index)).not.toMatch(/SOMEONE|10003|ownername|zipcode/);
  });

  it("marks approximate years and leaves years after 1950 exact", () => {
    const { index } = buildLotIndex([rec("1 A STREET", "1910"), rec("2 A STREET", "2010"), rec("3 A STREET", "1950")]);
    expect(index["1|a st"].approximate).toBe(true);
    expect(index["2|a st"].approximate).toBe(false);
    expect(index["3|a st"].approximate).toBe(true);
  });

  it("keeps the lowest BBL on a duplicate key and sets conflict when years differ (Req 19.5)", () => {
    const records = [
      rec("10 B STREET", "1920", { bbl: "1000000030" }),
      rec("10 B STREET", "1899", { bbl: "1000000020" }),
      rec("10 B STREET", "0", { bbl: "1000000010" }), // no year: never the winner
      rec("12 B STREET", "1930", { bbl: "1000000040" }),
      rec("12 B STREET", "1930", { bbl: "1000000050" }),
    ];
    const { index, report } = buildLotIndex(records);
    expect(index["10|b st"]).toMatchObject({ bbl: "1000000020", year: 1899, conflict: true });
    expect(index["12|b st"]).toMatchObject({ bbl: "1000000040", year: 1930, conflict: false });
    expect(report.reasons).toMatchObject({ no_year: 1, duplicate_lower_priority: 2 });
    expect(report.conflicts).toEqual({ keys: 1, lots: 1 });
  });

  it("counts a range record as written when it wins any of its keys", () => {
    const { index, report } = buildLotIndex([
      rec("2-6 C STREET", "1901", { bbl: "1000000090" }),
      rec("4 C STREET", "1960", { bbl: "1000000010" }),
    ]);
    expect(Object.keys(index)).toEqual(["2|c st", "4|c st", "6|c st"]);
    expect(index["4|c st"]).toMatchObject({ bbl: "1000000010", conflict: true });
    expect(report.written_records).toBe(2);
    expect(report.reasons.duplicate_lower_priority).toBe(0);
    expect(report.ranges_expanded).toEqual({ records: 1, keys: 2 });
  });

  it("lists every dropped record with exactly one reason, in the order of Req 19.6", () => {
    const records = [
      rec("ELIZABETH STREET", "0"), // no_house_number wins over no_year
      rec(undefined, "1900"), // no_house_number
      rec("74", "1900"), // no_street_key
      rec("5 D STREET", undefined), // no_year
      rec("6 D STREET", "1900", { latitude: undefined }), // no_position
      rec("7 D STREET", "1900", { longitude: "abc" }), // no_position
      rec("100-200 D STREET", "1900"), // range_too_wide
      rec("100-200 D STREET", "0"), // no_year wins over range_too_wide
      rec("8 D STREET", "1931"), // written
    ];
    const { report } = buildLotIndex(records);
    expect(report.reasons).toEqual({
      no_house_number: 2,
      no_street_key: 1,
      no_year: 2,
      no_position: 2,
      range_too_wide: 1,
      duplicate_lower_priority: 0,
    });
    expect(report.dropped).toHaveLength(8);
    const sum = Object.values(report.reasons).reduce((a, b) => a + b, 0);
    expect(sum + report.written_records).toBe(report.input_count);
    expect(report.post_1950_buildings).toEqual({ keys: 0, lots: 0 });
  });

  it("counts Post_1950_Buildings and Approximate_Years over the Lot_Keys and their lots", () => {
    const { report } = buildLotIndex([
      rec("1 E STREET", "2012"),
      rec("3-5 E STREET", "1900"),
      rec("7 E STREET", "1951", { bbl: "1000000001" }),
      rec("7 E STREET", "1952", { bbl: "1000000002" }), // conflict: not a Post_1950_Building
    ]);
    expect(report.post_1950_buildings).toEqual({ keys: 1, lots: 1 });
    expect(report.approximate_years).toEqual({ keys: 2, lots: 1 });
    expect(report.distinct_bbls).toBe(3);
  });

  it("throws on a malformed BBL", () => {
    expect(() => buildLotIndex([rec("1 A STREET", "1900", { bbl: "12" })])).toThrow(/malformed BBL/);
  });
});

describe("serializeLotIndex (Req 19.7)", () => {
  it("sorts keys at both levels, one key per line, with no timestamp", () => {
    const { index } = buildLotIndex([rec("9 Z STREET", "1900"), rec("1 A STREET", "1905")]);
    const text = serializeLotIndex(index);
    expect(text.split("\n")[1]).toMatch(/^"1\|a st":\["\d{10}",1905,true,false,[-\d.]+,[-\d.]+\],$/);
    expect(text.split("\n")[2]).toMatch(/^"9\|z st":/);
    expect(parseLotIndex(JSON.parse(text))).toEqual(index);
    expect(serializeLotIndex({})).toBe("{}\n");
  });
});

describe("run (Req 19.9)", () => {
  const setup = () => {
    const dir = makeTmpDir("lot-build-");
    const pluto = path.join(dir, "pluto.json");
    writeFileSync(pluto, JSON.stringify([rec("74 EAST 7 STREET", "1897"), rec("331 EAST 6 STREET", "2012")]));
    return { pluto, index: path.join(dir, "ref", "lot_index.json"), report: path.join(dir, "report.json") };
  };

  it("writes the Lot_Index and the report", () => {
    const paths = setup();
    const r = run(paths);
    expect(r.ok).toBe(true);
    expect(parseLotIndex(JSON.parse(readFileSync(paths.index, "utf8")))["331|e 6 st"].year).toBe(2012);
    expect(JSON.parse(readFileSync(paths.report, "utf8"))).toMatchObject({ input_count: 2, entries: 2 });
  });

  it("writes nothing when the Lot_Index is over the cap", () => {
    const paths = setup();
    const r = run(paths, 100);
    expect(r.ok).toBe(false);
    expect(r.written).toEqual([]);
    expect(existsSync(paths.index)).toBe(false);
    expect(existsSync(paths.report)).toBe(false);
  });
});
