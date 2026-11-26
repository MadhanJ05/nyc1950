// Tile request validation examples (nyc-map task 3.2; Req 8.1, 8.2, 8.3). Property 4 is task 3.3.
import { describe, expect, it } from "vitest";
import { validateTileRequest } from "@/lib/tiles/validate";

/** Standard slippy-map formula: the XYZ tile at zoom z that contains (lon, lat). */
function tileAt(z: number, lon: number, lat: number): { x: number; y: number } {
  const n = 2 ** z;
  const r = (lat * Math.PI) / 180;
  return {
    x: Math.floor(((lon + 180) / 360) * n),
    y: Math.floor(((1 - Math.asinh(Math.tan(r)) / Math.PI) / 2) * n),
  };
}

// Central Park, well inside Manhattan.
const PARK = { lon: -73.9654, lat: 40.7829 };

function req(z: number, x: number | string, y: number | string, extra: Partial<{ layer: string; searchKeys: string[] }> = {}) {
  return { layer: "1951", z: String(z), x: String(x), y: String(y), searchKeys: ["v"], ...extra };
}

describe("validateTileRequest: accepts", () => {
  it.each(["1951", "1924", "today"])("an in-bounds tile of layer %s", (layer) => {
    const { x, y } = tileAt(16, PARK.lon, PARK.lat);
    expect(validateTileRequest(req(16, x, y, { layer }))).toEqual({ ok: true, addr: { layer, z: 16, x, y }, tone: "colour" });
  });

  it.each([11, 18])("both ends of the Proxied_Zoom_Range (z %i)", (z) => {
    const { x, y } = tileAt(z, PARK.lon, PARK.lat);
    expect(validateTileRequest(req(z, x, y)).ok).toBe(true);
  });

  it("no query at all, and a repeated v", () => {
    const { x, y } = tileAt(15, PARK.lon, PARK.lat);
    expect(validateTileRequest(req(15, x, y, { searchKeys: [] })).ok).toBe(true);
    expect(validateTileRequest(req(15, x, y, { searchKeys: ["v", "v"] })).ok).toBe(true);
  });
});

describe("validateTileRequest: rejects with 404", () => {
  const { x, y } = tileAt(15, PARK.lon, PARK.lat);

  it.each(["2024", "photo:1951", "TODAY", "", "1951 ", "__proto__", "toString"])("layer %j as bad_layer", (layer) => {
    expect(validateTileRequest(req(15, x, y, { layer }))).toEqual({ ok: false, reason: "bad_layer", http: 404 });
  });

  it.each([
    ["z leading zero", "015", String(x), String(y)],
    ["z sign", "+15", String(x), String(y)],
    ["z decimal", "15.0", String(x), String(y)],
    ["x leading zero", "15", `0${x}`, String(y)],
    ["x negative", "15", "-1", String(y)],
    ["x hex", "15", "0x10", String(y)],
    ["x whitespace", "15", ` ${x}`, String(y)],
    ["y with extension", "15", String(x), `${y}.jpg`],
    ["y empty", "15", String(x), ""],
    ["y seven digits", "15", String(x), "1000000"],
    ["y full-width digits", "15", String(x), "１２"],
  ])("%s as bad_coord", (_label, z, xs, ys) => {
    expect(validateTileRequest({ layer: "1951", z, x: xs, y: ys, searchKeys: ["v"] })).toEqual({
      ok: false,
      reason: "bad_coord",
      http: 404,
    });
  });

  it.each([10, 19, 0])("z %i outside 11 to 18 as bad_coord", (z) => {
    expect(validateTileRequest(req(z, 0, 0))).toMatchObject({ ok: false, reason: "bad_coord" });
  });

  it("x or y equal to 2^z as bad_coord", () => {
    expect(validateTileRequest(req(11, 2 ** 11, 0))).toMatchObject({ reason: "bad_coord" });
    expect(validateTileRequest(req(11, 0, 2 ** 11))).toMatchObject({ reason: "bad_coord" });
  });

  it.each([[["v", "w"]], [["V"]], [["key"]], [[""]]])("query keys %j as bad_query", (searchKeys) => {
    expect(validateTileRequest(req(15, x, y, { searchKeys }))).toEqual({ ok: false, reason: "bad_query", http: 404 });
  });

  it("an in-range tile outside the Manhattan_Tile_Bounds as out_of_bounds", () => {
    const far = tileAt(15, -71.0589, 42.3601); // Boston
    expect(validateTileRequest(req(15, far.x, far.y))).toEqual({ ok: false, reason: "out_of_bounds", http: 404 });
    expect(validateTileRequest(req(11, 0, 0))).toMatchObject({ reason: "out_of_bounds" });
    expect(validateTileRequest(req(18, 2 ** 18 - 1, 2 ** 18 - 1))).toMatchObject({ reason: "out_of_bounds" });
  });
});

// nyc-map task 6A.7: `tone=original` (Req 57.2).
describe("validateTileRequest: the Original_View query", () => {
  const base = { layer: "1951", z: "16", x: "19300", y: "24630" };
  const keys = (q: string) => [...new URLSearchParams(q).keys()];
  const tones = (q: string) => new URLSearchParams(q).getAll("tone");
  const check = (q: string, layer = "1951") =>
    validateTileRequest({ ...base, layer, searchKeys: keys(q), toneValues: tones(q) });
  it("accepts tone=original on a historic layer, with or without v", () => {
    const ok = check("v=0a1b2c3d&tone=original");
    expect(ok.ok && ok.tone).toBe("original");
    expect(check("tone=original").ok).toBe(true);
    const plain = check("v=0a1b2c3d");
    expect(plain.ok && plain.tone).toBe("colour");
  });
  it("refuses any other tone value, a repeated tone, and tone on today", () => {
    for (const q of ["tone=colour", "tone=", "tone=original&tone=original", "tone=ORIGINAL"]) expect(check(q).ok, q).toBe(false);
    expect(check("tone=original", "today").ok).toBe(false);
  });
});
