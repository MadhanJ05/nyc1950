// nyc-map task 2.10: Lot_Points by BBL, the Display_Address and the Search_Address.
// Requirements 19.12, 19.14, 43.1; design section 16.1 and note N6.
import { describe, expect, it } from "vitest";
import { lotKey, type LotEntry, type LotIndex } from "@/lib/lot/lotIndex";
import {
  compareHouse,
  displayAddress,
  formatStreetKey,
  lotPoints,
  ordinal,
  searchAddress,
  type DisplayTable,
} from "@/lib/lot/lotPoints";

const entry = (bbl: string, year: number, lat = 40.72, lon = -73.98): LotEntry => ({
  bbl,
  year,
  approximate: false,
  conflict: false,
  lat,
  lon,
});

describe("displayAddress", () => {
  it("formats `74|e 7 st` as '74 E 7th St' and round-trips through lotKey (Req 19.14)", () => {
    expect(displayAddress(["74|e 7 st"])).toBe("74 E 7th St");
    expect(lotKey("74", "E 7th St")).toBe("74|e 7 st");
  });

  it("joins the lowest and highest numbers of a range with an en dash", () => {
    const keys = ["248|w 64 st", "242|w 64 st", "246|w 64 st", "244|w 64 st"];
    expect(displayAddress(keys)).toBe("242\u2013248 W 64th St");
    expect(searchAddress(keys)).toBe("242 W 64th St, Manhattan");
  });

  it("orders house numbers numerically, not lexically", () => {
    expect(displayAddress(["10|e 7 st", "8|e 7 st", "9|e 7 st"])).toBe("8\u201310 E 7th St");
    expect(displayAddress(["22 1/2|e 7 st", "22|e 7 st", "100|e 7 st"])).toBe("22\u2013100 E 7th St");
  });

  it("title-cases named cores and types and capitalises the direction", () => {
    expect(displayAddress(["15|st nicholas ave"])).toBe("15 St Nicholas Ave");
    expect(displayAddress(["1|broadway"])).toBe("1 Broadway");
    expect(displayAddress(["300|w end ave"])).toBe("300 W End Ave");
    expect(displayAddress(["5|ne 1 ave"])).toBe("5 NE 1st Ave");
  });

  it("applies the Street_Name_Table `display` replacement when a table is given", () => {
    const table: DisplayTable = [{ tiger: "W End Ave", display: "West End Ave" }];
    expect(displayAddress(["300|w end ave"], table)).toBe("300 West End Ave");
    expect(searchAddress(["300|w end ave"], table)).toBe("300 West End Ave, Manhattan");
    expect(displayAddress(["74|e 7 st"], table)).toBe("74 E 7th St");
    expect(displayAddress(["300|w end ave"], [])).toBe("300 W End Ave");
  });

  it("keys a `display` entry with an ordinal the same way as the Lot_Key", () => {
    const table: DisplayTable = [{ tiger: "E 7th St", display: "East Seventh Street" }];
    expect(displayAddress(["74|e 7 st"], table)).toBe("74 East Seventh Street");
  });

  it("picks the most-keyed street, then the lexically lowest, when a BBL holds two", () => {
    expect(displayAddress(["1|a st", "3|b st", "5|b st"])).toBe("3\u20135 B St");
    expect(displayAddress(["7|b st", "9|a st"])).toBe("9 A St");
  });

  it("returns '' for no usable key", () => {
    expect(displayAddress([])).toBe("");
    expect(displayAddress(["no-bar"])).toBe("");
  });
});

describe("helpers", () => {
  it("restores English ordinals", () => {
    expect(["1", "2", "3", "4", "11", "12", "13", "21", "22", "23", "101", "111", "112"].map(ordinal)).toEqual([
      "1st", "2nd", "3rd", "4th", "11th", "12th", "13th", "21st", "22nd", "23rd", "101st", "111th", "112th",
    ]);
  });

  it("formats a Street_Key with no direction or type", () => {
    expect(formatStreetKey({ dir: "", core: "avenue a", type: "" })).toBe("Avenue A");
    expect(formatStreetKey({ dir: "w", core: "125", type: "st" })).toBe("W 125th St");
  });

  it("compares house numbers with suffixes and halves", () => {
    const sorted = ["15A", "100", "22 1/2", "9", "15", "22"].sort(compareHouse);
    expect(sorted).toEqual(["9", "15", "15A", "22", "22 1/2", "100"]);
  });
});

describe("lotPoints", () => {
  it("groups keys by BBL with the mean centroid, sorted by BBL (Req 19.12)", () => {
    const index: LotIndex = {
      "74|e 7 st": entry("1004470040", 1897, 40.7270, -73.9870),
      "248|w 64 st": entry("1011560001", 1940, 40.7740, -73.9880),
      "242|w 64 st": entry("1011560001", 1940, 40.7742, -73.9884),
      "246|w 64 st": entry("1011560001", 1940, 40.7740, -73.9880),
      "244|w 64 st": entry("1011560001", 1940, 40.7738, -73.9876),
    };
    const pts = lotPoints(index);
    expect(pts.map((p) => p.bbl)).toEqual(["1004470040", "1011560001"]);

    const [single, range] = pts;
    expect(single).toMatchObject({
      address: "74 E 7th St",
      searchAddress: "74 E 7th St, Manhattan",
      isRange: false,
      lowest: "74",
      keys: ["74|e 7 st"],
      lat: 40.727,
      lon: -73.987,
    });
    expect(single.entry.year).toBe(1897);

    expect(range.address).toBe("242\u2013248 W 64th St");
    expect(range.searchAddress).toBe("242 W 64th St, Manhattan");
    expect(range.isRange).toBe(true);
    expect(range.lowest).toBe("242");
    expect(range.keys).toEqual(["242|w 64 st", "244|w 64 st", "246|w 64 st", "248|w 64 st"]);
    expect(range.entry).toBe(index["242|w 64 st"]);
    expect(range.lat).toBeCloseTo(40.774, 9);
    expect(range.lon).toBeCloseTo(-73.988, 9);
  });

  it("returns no points for an empty index and skips malformed keys", () => {
    expect(lotPoints({})).toEqual([]);
    expect(lotPoints({ junk: entry("1000010001", 1900) })).toEqual([]);
  });

  it("passes the display table through to every point", () => {
    const pts = lotPoints({ "300|w end ave": entry("1012340001", 1910) }, [
      { tiger: "W End Ave", display: "West End Ave" },
    ]);
    expect(pts[0].address).toBe("300 West End Ave");
    expect(lotKey(pts[0].lowest, "West End Ave")).toBe("300|w end ave");
  });
});
