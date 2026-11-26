// nyc-map task 2.7: example test on the committed Lot_Index `data/ref/lot_index.json`.
// Requirements 19.3 (six fields, Approximate_Year rule), 19.9 (≤ 4 MB), 19.10 (the three fixture years),
// 19.11 (read only on the server: no module outside lib/lot names the file), 30.6 (no person value).
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { LOT_ENTRY_ORDER, lotKey, lotMatch, type LotIndex } from "@/lib/lot/lotIndex";
import { createLotIndexLoader } from "@/lib/lot/loadLotIndex";
import { buildAliasIndex, type AliasIndex } from "@/lib/reader/match";

const REPO = path.join(__dirname, "..", "..", "..");
const LOT_INDEX = path.join(REPO, "data", "ref", "lot_index.json");
const SRC = path.join(REPO, "app", "src");

let raw: Record<string, unknown>;
let index: LotIndex;
let aliases: AliasIndex;

beforeAll(async () => {
  raw = JSON.parse(readFileSync(LOT_INDEX, "utf8")) as Record<string, unknown>;
  index = await createLotIndexLoader({ path: LOT_INDEX })();
  aliases = buildAliasIndex(JSON.parse(readFileSync(path.join(REPO, "data", "ref", "aliases.json"), "utf8")));
});

describe("committed Lot_Index: fixture addresses (Req 19.10)", () => {
  it.each([
    ["74", "EAST 7 STREET", 1897],
    ["92", "EAST 7 STREET", 2009],
    ["331", "EAST 6 STREET", 2012],
  ])("%s %s → built %i", (house, street, year) => {
    const e = lotMatch(index, house, street, aliases);
    expect(e).not.toBeNull();
    expect(e?.year).toBe(year);
    // Years after 1950 are exact (Q8), so the two post-1950 fixtures are never "about".
    if (year > 1950) expect(e?.approximate).toBe(false);
  });

  it('finds the same entry for "74 E 7th St" as for `74 EAST 7 STREET`', () => {
    expect(lotKey("74", "E 7th St")).toBe(lotKey("74", "EAST 7 STREET"));
    const typed = lotMatch(index, "74", "E 7th St", aliases);
    expect(typed).not.toBeNull();
    expect(typed).toEqual(lotMatch(index, "74", "EAST 7 STREET", aliases));
  });
});

describe("committed Lot_Index: entry shape (Req 19.3, 30.6)", () => {
  it("parses every on-disk entry, and none is dropped", () => {
    expect(Object.keys(index).length).toBe(Object.keys(raw).length);
    expect(Object.keys(index).length).toBeGreaterThan(0);
  });

  it("stores every entry on disk as a six-item tuple in the declared order", () => {
    expect(LOT_ENTRY_ORDER).toEqual(["bbl", "year", "approximate", "conflict", "lat", "lon"]);
    const bad = Object.entries(raw).filter(
      ([, v]) =>
        !Array.isArray(v) ||
        v.length !== 6 ||
        typeof v[0] !== "string" ||
        !Number.isInteger(v[1]) ||
        typeof v[2] !== "boolean" ||
        typeof v[3] !== "boolean" ||
        typeof v[4] !== "number" ||
        typeof v[5] !== "number",
    );
    expect(bad.slice(0, 5)).toEqual([]);
  });

  it("gives every parsed entry exactly the six fields", () => {
    const six = [...LOT_ENTRY_ORDER].sort();
    const bad = Object.entries(index).filter(([, e]) => {
      const keys = Object.keys(e).sort();
      return keys.length !== 6 || keys.some((k, i) => k !== six[i]);
    });
    expect(bad.slice(0, 5)).toEqual([]);
  });

  it("marks approximate only on a year at or before 1950 divisible by 5 (never after 1950)", () => {
    const after1950 = Object.entries(index).filter(([, e]) => e.approximate && e.year > 1950);
    expect(after1950.slice(0, 5)).toEqual([]);
    const notApprox = Object.entries(index).filter(([, e]) => e.approximate && e.year % 5 !== 0);
    expect(notApprox.slice(0, 5)).toEqual([]);
  });
});

describe("committed Lot_Index: size and server-only use (Req 19.9, 19.11)", () => {
  it("is at most 4 MB uncompressed", () => {
    expect(statSync(LOT_INDEX).size).toBeLessThanOrEqual(4 * 1024 * 1024);
  });

  it("is named by no file under app/src outside lib/lot", () => {
    const lotDir = path.join(SRC, "lib", "lot") + path.sep;
    const offenders: string[] = [];
    const walk = (d: string): void => {
      for (const e of readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) walk(p);
        else if (/\.(ts|tsx|js|jsx|mjs|cjs)$/.test(e.name) && !p.startsWith(lotDir)) {
          if (readFileSync(p, "utf8").includes("lot_index.json")) offenders.push(path.relative(REPO, p));
        }
      }
    };
    walk(SRC);
    expect(offenders).toEqual([]);
  });
});
