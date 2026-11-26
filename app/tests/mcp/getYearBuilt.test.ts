// nyc-map task 18.2: the get_year_built Read_Only_Tool (Requirements 32.1, 32.2, 32.4). Offline: committed files only.
import { describe, expect, it } from "vitest";
import { buildDeps } from "../../mcp/server";
import { getYearBuilt, NO_LOT_TEXT, type ToolResult } from "../../mcp/tools";

const text = (r: ToolResult): string => r.content[0].text;
const call = async (input: unknown): Promise<ToolResult> => getYearBuilt(await buildDeps({ READER_FIXTURES: "1" }), input);

describe("get_year_built", () => {
  it("answers the committed Lot_Index: 74 E 7th St 1897, 92 E 7th St 2009, 331 E 6th St 2012", async () => {
    for (const [house_number, street, year] of [
      ["74", "E 7th St", 1897],
      ["92", "East 7th Street", 2009],
      ["331", "E 6th St", 2012],
    ] as const) {
      const r = await call({ house_number, street });
      expect("isError" in r && r.isError).toBeFalsy();
      const body = JSON.parse(text(r));
      expect(body.year, `${house_number} ${street}`).toBe(year);
      expect(Object.keys(body).sort()).toEqual(["approximate", "bbl", "conflict", "year"]);
      expect(body.bbl).toMatch(/^\d{10}$/);
    }
  });

  it("says no lot matches, as a text answer and not an error", async () => {
    const r = await call({ house_number: "9999", street: "E 7th St" });
    expect("isError" in r && r.isError).toBeFalsy();
    expect(text(r)).toBe(NO_LOT_TEXT);
  });

  it("names the field of a missing, blank, overlong or unknown input", async () => {
    const err = async (input: unknown): Promise<string> => {
      const r = await call(input);
      expect("isError" in r && r.isError).toBe(true);
      return text(r);
    };
    expect(await err({ street: "E 7th St" })).toMatch(/^house_number:/);
    expect(await err({ house_number: " ", street: "E 7th St" })).toMatch(/^house_number: must not be blank/);
    expect(await err({ house_number: "1234567890123", street: "E 7th St" })).toMatch(/^house_number: must be at most 12/);
    expect(await err({ house_number: "74", street: "x".repeat(81) })).toMatch(/^street: must be at most 80/);
    expect(await err({ house_number: "74", street: "E 7th St", city: "boston" })).toMatch(/unknown field city/);
  });
});
