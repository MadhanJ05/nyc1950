// nyc-map task 2.2: the Lot_Key, the Lot_Match and the server loader of the Lot_Index.
// Requirements 19.2, 19.8, 19.11; design N6 (ordinal removal through the reader's keyOf()).
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { lotKey, lotMatch, type LotEntry, type LotIndex } from "@/lib/lot/lotIndex";
import { createLotIndexLoader, isLotIndexUnavailable, parseLotIndex } from "@/lib/lot/loadLotIndex";
import { buildAliasIndex, EMPTY_ALIASES } from "@/lib/reader/match";

const entry = (bbl: string, year: number): LotEntry => ({ bbl, year, approximate: false, conflict: false, lat: 40.72, lon: -73.98 });

describe("lotKey", () => {
  it("gives PLUTO's `74 EAST 7 STREET` and a typed '74 E 7th St' the same key (N6)", () => {
    expect(lotKey("74", "EAST 7 STREET")).toBe("74|e 7 st");
    expect(lotKey(" 74 ", "E 7th St")).toBe("74|e 7 st");
    expect(lotKey("331", "EAST 6 STREET")).toBe(lotKey("331", "e 6th st."));
  });

  it("trims and upper-cases the house number", () => {
    expect(lotKey(" 15a ", "West 64 Street")).toBe("15A|w 64 st");
    expect(lotKey("97  1/2", "W 64th St")).toBe("97 1/2|w 64 st");
  });

  it("returns null for an unusable house number or street", () => {
    expect(lotKey("", "E 7th St")).toBeNull();
    expect(lotKey("   ", "E 7th St")).toBeNull();
    expect(lotKey("ABC", "E 7th St")).toBeNull();
    expect(lotKey("7|4", "E 7th St")).toBeNull();
    expect(lotKey("74", "")).toBeNull();
    expect(lotKey("74", "  ")).toBeNull();
    expect(lotKey("74", "---")).toBeNull();
  });
});

describe("lotMatch", () => {
  const index: LotIndex = {
    "74|e 7 st": entry("1004460010", 1897),
    [lotKey("100", "PARK AVENUE SOUTH") as string]: entry("1008510001", 1911), // `100|s park ave`
  };
  const aliases = buildAliasIndex(
    JSON.parse(readFileSync(path.join(__dirname, "..", "..", "..", "data", "ref", "aliases.json"), "utf8")),
  );

  it("finds the entry by its direct key", () => {
    expect(lotMatch(index, "74", "E 7th St", EMPTY_ALIASES)?.year).toBe(1897);
    expect(lotMatch(index, "76", "E 7th St", EMPTY_ALIASES)).toBeNull();
  });

  it("falls back to the Alias_Table: the 1950 name '4th Ave' finds today's 'Park Ave S'", () => {
    expect(lotMatch(index, "100", "4th Ave", EMPTY_ALIASES)).toBeNull();
    expect(lotMatch(index, "100", "4th Ave", aliases)?.bbl).toBe("1008510001");
  });

  it("returns null for an unusable address and never reads Object.prototype", () => {
    expect(lotMatch(index, "", "E 7th St", aliases)).toBeNull();
    expect(lotMatch({} as LotIndex, "74", "constructor", aliases)).toBeNull();
  });
});

describe("loadLotIndex", () => {
  const good = JSON.stringify({ "74|e 7 st": entry("1004460010", 1897) });

  it("parses the file once and shares it between callers", async () => {
    let reads = 0;
    const load = createLotIndexLoader({ path: "x", readFile: async () => (reads++, good) });
    const [a, b] = await Promise.all([load(), load()]);
    expect(a).toBe(b);
    expect(await load()).toBe(a);
    expect(reads).toBe(1);
    expect(a["74|e 7 st"].year).toBe(1897);
  });

  it("rejects with LotIndexUnavailableError when the file is missing, and retries on the next call", async () => {
    const missing = createLotIndexLoader({ path: path.join(__dirname, "no-such-lot-index.json") });
    const err = await missing().catch((e: unknown) => e);
    expect(isLotIndexUnavailable(err)).toBe(true);

    let calls = 0;
    const flaky = createLotIndexLoader({
      path: "x",
      readFile: async () => {
        calls++;
        if (calls === 1) throw new Error("ENOENT");
        return good;
      },
    });
    await expect(flaky()).rejects.toThrow("cannot be read");
    expect((await flaky())["74|e 7 st"].bbl).toBe("1004460010");
  });

  it("expands the on-disk tuple form into six-field entries", () => {
    const idx = parseLotIndex({ "74|e 7 st": ["1004460010", 1897, false, false, 40.72, -73.98] });
    expect(idx["74|e 7 st"]).toEqual({ bbl: "1004460010", year: 1897, approximate: false, conflict: false, lat: 40.72, lon: -73.98 });
    expect(() => parseLotIndex({ "74|e 7 st": ["1004460010", 1897, false, false, 40.72] })).toThrow();
    expect(() => parseLotIndex({ "74|e 7 st": ["1", 1897, false, false, 40.72, -73.98] })).toThrow();
  });

  it("rejects a malformed index instead of treating it as empty", async () => {
    const bad = createLotIndexLoader({ path: "x", readFile: async () => '{"74|e 7 st":{"bbl":"1","year":1897}}' });
    const err = await bad().catch((e: unknown) => e);
    expect(isLotIndexUnavailable(err)).toBe(true);
    expect(() => parseLotIndex([])).toThrow();
    expect(() => parseLotIndex({ nobar: entry("1004460010", 1897) })).toThrow();
  });
});
