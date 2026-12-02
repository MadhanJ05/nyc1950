// The search overlays and the Pin_Tag (nyc-map task 5.5): the overlay → GeoJSON conversion, the Pin_Tag text, the
// Estimated_Pin ring image and the pure parts of the layer list. Offline; maplibre-gl is never loaded. Task 5.6 adds
// the full layer tests.
// Validates: Requirements 13.1, 13.4, 13.5, 13.6, 13.9, 13.11, 13.12, 13.13 (task 5.6 adds the exact layer order, the
// search layers' zoom ranges and a Pin_Tag property).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { EMPTY_OVERLAY, type SearchOverlay } from "@/lib/map/controller";
import { DISTRICT_DASH_ZOOM, LAYER_ORDER, PIN_SOURCE, SEARCH_DISTRICTS_SOURCE, SEARCH_VANISHED_SOURCE, sharedOverlay } from "@/lib/map/layers";
import { ESTIMATED_RING, estimatedRingImage, lineMidpoint, overlayData, pinTagText } from "@/lib/map/overlay";
import { buildStyle } from "@/lib/map/style";
import { MAP_TOKENS, MAP_VIEW_PALETTE } from "@/lib/map/tokens";
import type { LookupOutcome } from "@/lib/reader/types";

const SRC = join(__dirname, "..", "..", "src");
const square = (x: number): { type: "Polygon"; coordinates: [number, number][][] } => ({
  type: "Polygon",
  coordinates: [[[x, 40.7], [x + 0.01, 40.7], [x + 0.01, 40.71], [x, 40.71], [x, 40.7]]],
});

describe("Pin_Tag text (Req 13.6)", () => {
  it("follows the Glossary for found, other and estimated", () => {
    expect(pinTagText("74 E 7th St", "found", false)).toBe("74 E 7th St · APRIL 1950");
    expect(pinTagText(" 74  E 7th St ", "found_unconfirmed", false)).toBe("74 E 7th St · APRIL 1950");
    expect(pinTagText("74 E 7th St", "not_found", false)).toBe("74 E 7th St");
    expect(pinTagText("74 E 7th St", "partial", true)).toBe("74 E 7th St · ABOUT HERE");
    expect(pinTagText("200 W 63rd St", "found", true)).toBe("200 W 63rd St · APRIL 1950 · ABOUT HERE");
    expect(pinTagText("200 W 63rd St", null, false)).toBe("200 W 63rd St");
  });

  // nyc-map task 5.6. Validates: Requirements 13.6.
  it("is the address, then APRIL 1950 only when found, then ABOUT HERE only when estimated, for any case", () => {
    const outcomes: (LookupOutcome | null)[] = ["found", "found_unconfirmed", "budget_exhausted", "partial", "not_found", null];
    fc.assert(
      fc.property(fc.stringMatching(/^[1-9][0-9]{0,3} [A-Z][a-z]{1,8}( [A-Z][a-z]{1,8})? (St|Ave|Pl)$/), fc.constantFrom(...outcomes), fc.boolean(), (a, o, est) => {
        const found = o === "found" || o === "found_unconfirmed";
        expect(pinTagText(a, o, est)).toBe([a, ...(found ? ["APRIL 1950"] : []), ...(est ? ["ABOUT HERE"] : [])].join(" · "));
      }),
      { numRuns: 60 },
    );
  });
});

describe("overlay → GeoJSON (Req 13.4, 13.9, 13.12, 13.13)", () => {
  it("draws nothing for the empty overlay or a district with null geometry", () => {
    for (const fc of Object.values(overlayData(EMPTY_OVERLAY))) expect(fc.features).toEqual([]);
    const o: SearchOverlay = { districts: [{ ed: "31-533", sides: ["W 63rd St"], geometry: null }], pin: null, vanished: null };
    expect(overlayData(o)[SEARCH_DISTRICTS_SOURCE].features).toEqual([]);
  });

  it("draws every candidate with a geometry, carrying only the ED id and the estimated flag", () => {
    const o: SearchOverlay = {
      districts: ["31-1", "31-2", "31-3", "31-4"].map((ed, i) => ({ ed, sides: ["Side"], geometry: i === 2 ? null : square(-73.99 + i / 100) })),
      pin: { lon: -73.98, lat: 40.77, estimated: true, tag: "200 W 63rd St · ABOUT HERE" },
      vanished: { geometry: { type: "LineString", coordinates: [[-73.99, 40.77], [-73.98, 40.775]] }, label: "WEST END AVE" },
    };
    const d = overlayData(o);
    expect(d[SEARCH_DISTRICTS_SOURCE].features.map((f) => f.properties)).toEqual([{ ed: "31-1" }, { ed: "31-2" }, { ed: "31-4" }]);
    expect(d[PIN_SOURCE].features).toEqual([
      { type: "Feature", properties: { estimated: true }, geometry: { type: "Point", coordinates: [-73.98, 40.77] } },
    ]);
    expect(d[SEARCH_VANISHED_SOURCE].features).toHaveLength(1);
    expect(JSON.stringify(d)).not.toMatch(/ABOUT HERE|WEST END|Side/);
  });

  it("drops a Vanished_Segment that is not a usable line", () => {
    for (const geometry of [null, { type: "Point", coordinates: [0, 0] }, { type: "LineString", coordinates: [[0, 0]] }]) {
      expect(overlayData({ ...EMPTY_OVERLAY, vanished: { geometry, label: "X" } })[SEARCH_VANISHED_SOURCE].features).toEqual([]);
    }
  });

  it("puts the Vanished_Label at the line's midpoint by length", () => {
    const [lon, lat] = lineMidpoint({ type: "LineString", coordinates: [[0, 0], [1, 0], [3, 0]] });
    expect(lon).toBeCloseTo(1.5);
    expect(lat).toBe(0);
  });
});

describe("search layers (Req 13.1, 13.5, 13.11, 13.12)", () => {
  const { layers } = sharedOverlay();

  it("keeps the design 5.1 order, splits the District_Overlay line at zoom 14 and puts text only on the label layers", () => {
    const ids = layers.map((l) => l.id);
    const pos = ids.map((id) => LAYER_ORDER.indexOf(id as (typeof LAYER_ORDER)[number]));
    expect(pos.every((p) => p >= 0)).toBe(true);
    expect([...pos].sort((a, b) => a - b)).toEqual(pos);
    const byId = Object.fromEntries(layers.map((l) => [l.id, l as { maxzoom?: number; minzoom?: number; paint?: Record<string, unknown>; layout?: Record<string, unknown> }]));
    expect(byId["search-district-line"].maxzoom).toBe(DISTRICT_DASH_ZOOM);
    expect(byId["search-district-line"].paint).toMatchObject({ "line-width": 1, "line-opacity": 0.7 });
    expect(byId["search-district-line"].paint).not.toHaveProperty("line-dasharray");
    expect(byId["search-district-dash"].minzoom).toBe(DISTRICT_DASH_ZOOM);
    const dash = byId["search-district-dash"].paint!["line-dasharray"] as number[];
    expect(dash.map((v) => v * 1.5)).toEqual([6, 4]);
    expect(byId["search-district-fill"].minzoom).toBe(16);
    expect(byId.pin.paint).toMatchObject({ "circle-radius": 6, "circle-stroke-width": 2, "circle-color": MAP_TOKENS.paper, "circle-stroke-color": MAP_TOKENS.lamp });
    expect(byId["pin-halo"].paint).toMatchObject({ "circle-radius": 28, "circle-color": MAP_TOKENS.lampSoft });
    const TEXT_LAYERS = new Set([
      "districts-explore-label",
      "streets",
      "avenues",
      "streets-sides",
      "vanished-label",
      "search-district-label",
      "search-district-label-edge",
      "landmarks",
      "neighbourhoods",
      // The Label_Hierarchy (Req 64)
      "house-numbers",
      "place-labels",
      "names-nb",
      "names-places",
      "names-water",
      "names-borough",
    ]);
    for (const [id, l] of Object.entries(byId)) {
      if (TEXT_LAYERS.has(id)) expect(l.layout, id).toHaveProperty("text-field");
      else expect(l.layout ?? {}, id).not.toHaveProperty("text-field");
    }
    // No glyph stacks, no text layer (a style without `glyphs` must hold no `text-field`).
    for (const l of sharedOverlay({}).layers) expect((l as { layout?: object }).layout ?? {}).not.toHaveProperty("text-field");
  });

  it("paints only Design_Token values and reads only Map_Data names, ED ids and the Pin's estimated flag", () => {
    const text = JSON.stringify(layers);
    const colours = [...text.matchAll(/"[a-z-]+-color":"([^"]+)"/g)].map((m) => m[1]);
    expect(colours.length).toBeGreaterThan(0);
    // Design_Tokens, and the Drawn_Map palette of the steering's Map view table (Req 58.3).
    for (const c of colours) expect([...Object.values(MAP_TOKENS), ...Object.values(MAP_VIEW_PALETTE)]).toContain(c);
    const gets = [...text.matchAll(/\["get","([^"]+)"\]/g)].map((m) => m[1]);
    // Req 13.12: no Person_Record value. `n`/`t` are street names from Map_Data, `ed` an ED id, `label` the
    // "DISTRICT <ed> · 1950" text of a Search District_Label.
    // `k` is a Basemap_Set kind and `c` a street class (Drawn_Map, Req 58.2).
    // `lot`: whether the Place_Pin stands on a Lot_Point (task 9.5).
    // The Landmark_Set (group 7): `title`, `fate_kind`, `min_zoom`, `rank`, and the Neighbourhood's 1950 name (its
    // today name left the label, Req 61.7); the Map_Icons
    // (task 7.8) also read `kind` and `status_1950`. The City_Coverage (task 25) reads `k` and its survey year `y`.
    expect(new Set(gets)).toEqual(
      new Set(["estimated", "ed", "n", "t", "label", "k", "c", "y", "lot", "title", "fate_kind", "min_zoom", "rank", "name_1950", "kind", "status_1950", "r", "s", "z"]),
    );
    expect(text).not.toMatch(/"(name|given|surname|age|occupation|race|relationship|sex|person\w*)"/i);
  });

  it("selects nothing: the island adds no click or hover handler", () => {
    const island = readFileSync(join(SRC, "components", "map", "MapIsland.tsx"), "utf8");
    expect(island).not.toMatch(/\.on\("(click|mouseenter|mousemove|mouseleave|touchstart)"/);
  });

  // nyc-map task 5.6. Validates: Requirements 13.1.
  it("exports exactly the design 5.1 order, and both styles draw background, aerial, then that order", () => {
    expect([...LAYER_ORDER]).toEqual([
      "map-land",
      "map-pier",
      "map-water",
      "map-park",
      "map-park-edge",
      "map-avenue-casing",
      "map-street-casing",
      "map-street",
      "map-avenue",
      "map-rail",
      "map-el",
      "coverage-outside",
      "coverage-edge",
      "districts-explore",
      "search-district-fill",
      "search-district-line",
      "search-district-dash",
      "vanished-casing",
      "vanished-line",
      "search-vanished-casing",
      "search-vanished-line",
      "landmark-line-casing",
      "landmark-line",
      "pin-halo",
      "pin",
      "pin-estimated",
      "place-pin",
      "districts-explore-label",
      "house-numbers",
      "streets",
      "avenues",
      "streets-sides",
      "vanished-label",
      "place-dots",
      "place-labels",
      "names-nb",
      "neighbourhoods",
      "landmark-dots",
      "landmarks",
      "names-places",
      "names-water",
      "names-borough",
      "search-district-label",
      "search-district-label-edge",
      "pin-blocker",
    ]);
    for (const s of [buildStyle({ toneVersion: "0a1b2c3d", glyphStacks: [] }), buildStyle({ toneVersion: "0a1b2c3d", glyphStacks: [], year: "1924" })]) {
      const ids = s.layers.map((l) => l.id);
      expect(ids).toEqual(["background", "aerial", ...LAYER_ORDER.filter((id) => ids.includes(id))]);
    }
  });

  it("gives the search layers the zoom ranges of design 5.1", () => {
    const zooms = Object.fromEntries(
      layers.map((l) => [l.id, [(l as { minzoom?: number }).minzoom ?? null, (l as { maxzoom?: number }).maxzoom ?? null]]),
    );
    expect(zooms["search-district-fill"]).toEqual([16, null]);
    expect(zooms["search-district-line"]).toEqual([null, 14]);
    expect(zooms["search-district-dash"]).toEqual([14, null]);
    for (const id of ["search-vanished-casing", "search-vanished-line", "pin-halo", "pin", "pin-estimated"]) expect(zooms[id], id).toEqual([null, null]);
    // The Vanished_Street_Set layers (a later task) are 14+ once they exist.
    for (const id of ["vanished-casing", "vanished-line"]) if (zooms[id]) expect(zooms[id][0], id).toBe(14);
  });
});

describe("Estimated_Pin ring (Req 13.5)", () => {
  it("is a hollow ring of 12 --lamp dashes with no dot", () => {
    const img = estimatedRingImage(2);
    const size = ESTIMATED_RING.boxPx * 2;
    expect([img.width, img.height, img.data.length]).toEqual([size, size, size * size * 4]);
    const alpha = (x: number, y: number): number => img.data[(y * size + x) * 4 + 3];
    expect(alpha(size / 2, size / 2)).toBe(0);
    expect(alpha(0, 0)).toBe(0);
    // Walk the ring's centre line and count the dashes.
    const r = ESTIMATED_RING.radiusPx * 2;
    let runs = 0;
    let prev = false;
    const samples = 720;
    const on: boolean[] = [];
    for (let i = 0; i < samples; i++) {
      const a = (i / samples) * 2 * Math.PI + 0.01;
      on.push(alpha(Math.floor(size / 2 + r * Math.cos(a)), Math.floor(size / 2 + r * Math.sin(a))) > 128);
    }
    prev = on[samples - 1];
    for (const v of on) {
      if (v && !prev) runs++;
      prev = v;
    }
    expect(runs).toBe(ESTIMATED_RING.dashes);
    const [r0, g0, b0] = img.data.slice((Math.floor(size / 2) * size + Math.floor(size / 2 + r)) * 4);
    expect(`#${[r0, g0, b0].map((v) => v.toString(16).padStart(2, "0")).join("")}`.toUpperCase()).toBe(MAP_TOKENS.lamp);
  });
});
