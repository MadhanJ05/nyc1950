// The Drawn_Map and the Base (nyc-map tasks 6B.5, 6B.7, 6B.8; Requirements 58.1, 58.3, 60.3).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { backgroundOf, labelPaint } from "@/lib/map/base";
import { parseBase, withBase } from "@/lib/map/cameraUrl";
import { FIRST_ZOOM, filesToRequest, MAP_BASE_FIRST_ZOOM, MAP_DATA_SETS } from "@/lib/map/dataGate";
import { DRAWN_MAP_LAYERS, LAYER_ORDER } from "@/lib/map/layers";
import { buildStyle, RASTER_LAYER_ID } from "@/lib/map/style";
import { MAP_TOKENS, MAP_VIEW_PALETTE } from "@/lib/map/tokens";

const STEERING = join(import.meta.dirname, "..", "..", "..", ".kiro", "steering", "design-system.md");

describe("the Drawn_Map palette (Req 58.3)", () => {
  it("is the steering's Map view table", () => {
    const md = readFileSync(STEERING, "utf8");
    const cell = (label: string) => {
      const m = md.match(new RegExp(`\\| ${label} \\| ([^|]+) \\|`));
      if (!m) throw new Error(`no ${label} row`);
      return m[1].trim();
    };
    expect(cell("Manhattan land")).toBe(MAP_VIEW_PALETTE.manhattanLand);
    expect(cell("Other boroughs and NJ")).toBe(MAP_VIEW_PALETTE.otherLand);
    expect(cell("Water")).toBe(MAP_VIEW_PALETTE.water);
    expect(cell("Park")).toBe(`${MAP_VIEW_PALETTE.park}, edge ${MAP_VIEW_PALETTE.parkEdge}`);
    expect(cell("Street")).toBe(`${MAP_VIEW_PALETTE.street}, casing ${MAP_VIEW_PALETTE.streetCasing}`);
    expect(cell("Avenue")).toBe(`${MAP_VIEW_PALETTE.avenue}, casing ${MAP_VIEW_PALETTE.avenueCasing}`);
    expect(cell("Rail")).toBe(MAP_VIEW_PALETTE.rail);
    expect(cell("Els and elevated highway")).toBe(MAP_VIEW_PALETTE.el);
  });

  it("draws labels --sepia on --paper in Map and --paper on --ink in Photo", () => {
    expect(labelPaint("map")).toEqual({ text: MAP_TOKENS.sepia, halo: MAP_TOKENS.paper });
    expect(labelPaint("photo")).toEqual({ text: MAP_TOKENS.paper, halo: MAP_TOKENS.ink });
    expect(backgroundOf("map")).toBe(MAP_VIEW_PALETTE.otherLand);
  });
});

describe("the Drawn_Map layers (design 24.4)", () => {
  it("sit above the raster and below every overlay, in the design order", () => {
    expect(DRAWN_MAP_LAYERS[0]).toBe(LAYER_ORDER[0]);
    expect(LAYER_ORDER.indexOf("map-el")).toBeLessThan(LAYER_ORDER.indexOf("districts-explore"));
    expect([...DRAWN_MAP_LAYERS]).toEqual(LAYER_ORDER.filter((id) => id.startsWith("map-")));
  });

  it("paint only the Drawn_Map palette", () => {
    const then = buildStyle({ toneVersion: "0a1b2c3d", origin: "http://x" });
    const allowed = new Set<string>(Object.values(MAP_VIEW_PALETTE));
    for (const l of then.layers.filter((l) => l.id.startsWith("map-"))) {
      for (const [k, v] of Object.entries((l as { paint?: Record<string, unknown> }).paint ?? {})) {
        if (k.endsWith("-color")) expect(allowed.has(v as string), `${l.id} ${k}`).toBe(true);
      }
    }
  });
});

// Property 38: the Drawn_Map requests no tile.
describe("Property 38: the Drawn_Map requests no tile", () => {
  it("in Map, every raster layer of the style (either year) is hidden and every Drawn_Map layer is shown; in Photo the reverse", () => {
    for (const base of ["map", "photo"] as const) {
      for (const s of [buildStyle({ toneVersion: "0a1b2c3d", origin: "http://x", base }), buildStyle({ toneVersion: "0a1b2c3d", origin: "http://x", base, year: "1924" })]) {
        for (const l of s.layers) {
          const vis = (l as { layout?: { visibility?: string } }).layout?.visibility ?? "visible";
          if (l.type === "raster") expect(vis, `${base} ${l.id}`).toBe(base === "map" ? "none" : "visible");
          if (l.id.startsWith("map-")) expect(vis, `${base} ${l.id}`).toBe(base === "map" ? "visible" : "none");
        }
        expect(s.layers.some((l) => l.id === RASTER_LAYER_ID)).toBe(true);
      }
    }
  });

  it("asks for the Basemap_Set only in Map, and for the street sets from zoom 11 there", () => {
    const on = { districts: true, landmarks: true, streets: true, neighbourhoods: true };
    const all = new Set(MAP_DATA_SETS);
    const at = (zoom: number, base: "photo" | "map") => filesToRequest({ firstFrame: true, zoom, toggles: on, requested: new Set(), available: all, base });
    expect(at(11, "photo")).not.toContain("basemap");
    expect(at(11, "map")).toEqual(expect.arrayContaining(["basemap", "avenues", "streets"]));
    expect(MAP_BASE_FIRST_ZOOM.districts).toBe(FIRST_ZOOM.districts);
  });
});

// Property 37: the Base round-trips in the Camera_URL.
describe("Property 37: the Base round-trips in the Camera_URL", () => {
  it("formatting then parsing gives the same Base, with base=map present exactly for Map", () => {
    const other = fc.dictionary(fc.constantFrom("at", "place", "x"), fc.string({ maxLength: 6 }), { maxKeys: 2 });
    fc.assert(
      fc.property(fc.constantFrom<"photo" | "map">("photo", "map"), other, (base, params) => {
        const start = new URLSearchParams(params).toString();
        const q = withBase(start ? `?${start}` : "", base);
        expect(parseBase(q)).toBe(base);
        expect(new URLSearchParams(q.slice(1)).getAll("base")).toEqual(base === "map" ? ["map"] : []);
      }),
      { numRuns: 100 },
    );
  });

  it("ignores any other base value as the default Photo", () => {
    for (const q of ["?base=MAP", "?base=photo", "?base=", "?base=map&base=map", "?base=satellite"]) expect(parseBase(q), q).toBe("photo");
    expect(withBase("?at=40.72680,-73.98620,17z&base=map", "photo")).toBe("?at=40.72680,-73.98620,17z");
  });
});
