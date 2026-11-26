// The street, vanished and district label layers (nyc-map tasks 6.15, 6.16; Requirements 13.11, 13.14, 13.15, 14.7,
// 40.3, 40.5, 40.6, 40.7, 41.5).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { labelPoint, longestEdgeInView, type LonLat } from "@/lib/map/camera";
import { createMapController } from "@/lib/map/controller";
import { MAP_DATA_SOURCE } from "@/lib/map/dataGate";
import { attachExplore, blockerImage, searchDistrictLabel, searchLabelFeatures } from "@/lib/map/explore";
import { sideLabelNames } from "@/lib/map/labels";
import {
  EXPLORE_DISTRICT_LINE,
  LABEL_ZOOM,
  MAP_DATA_SOURCE_OPTIONS,
  MAP_DATA_SOURCES,
  notSideFilter,
  sharedOverlay,
  sideFilter,
  TOGGLE_LAYERS,
} from "@/lib/map/layers";
import { MAP_TOKENS } from "@/lib/map/tokens";

type AnyLayer = {
  id: string;
  type: string;
  source?: string;
  minzoom?: number;
  maxzoom?: number;
  filter?: unknown;
  layout?: Record<string, unknown>;
  paint?: Record<string, unknown>;
};
const { layers, sources } = sharedOverlay({ mono: "plex-mono-500.f1147dd6", text: "inter-tight-600.d0aa2947" });
const byId = Object.fromEntries((layers as AnyLayer[]).map((l) => [l.id, l]));
const LABELS = ["streets", "avenues", "streets-sides"] as const;

describe("label layers (design 5.1 and 5.2)", () => {
  it("has the zoom ranges of the design table", () => {
    const z = (id: string) => [byId[id].minzoom ?? null, byId[id].maxzoom ?? null];
    expect(z("districts-explore")).toEqual([14, null]);
    expect(z("districts-explore-label")).toEqual([17, null]);
    expect(z("streets")).toEqual([15, null]);
    expect(z("avenues")).toEqual([13, 15]);
    expect(z("streets-sides")).toEqual([15, null]);
    for (const id of ["vanished-casing", "vanished-line", "vanished-label"]) expect(z(id), id).toEqual([14, null]);
    expect(z("search-district-label")).toEqual([LABEL_ZOOM.searchLabels, null]);
    expect(z("search-district-label-edge")).toEqual([LABEL_ZOOM.searchLabelEdge, null]);
  });

  it("shares the Street_Label layout of design 5.2", () => {
    for (const id of LABELS) {
      const l = byId[id].layout!;
      expect(l["symbol-placement"]).toBe("line");
      expect(l["text-transform"]).toBe("uppercase");
      expect(l["text-letter-spacing"]).toBe(0.12);
      expect(l["symbol-spacing"]).toBe(300);
      expect(l["text-keep-upright"]).toBe(true);
      expect(l["text-font"]).toEqual(["plex-mono-500.f1147dd6"]);
      expect(JSON.stringify(l["text-field"])).toContain("· today ");
      expect(JSON.stringify(l["text-field"])).toContain('"font-scale":0.8');
      expect(byId[id].paint).toMatchObject({ "text-color": MAP_TOKENS.paper, "text-halo-color": MAP_TOKENS.ink });
    }
    expect(byId["vanished-label"].paint).toMatchObject({ "text-color": MAP_TOKENS.oxblood, "text-halo-color": MAP_TOKENS.paper });
    expect(byId["districts-explore"].paint).toMatchObject({
      "line-color": MAP_TOKENS.lamp,
      "line-width": EXPLORE_DISTRICT_LINE.width,
      "line-opacity": EXPLORE_DISTRICT_LINE.opacity,
    });
    expect(layers.some((l) => (l as AnyLayer).source === MAP_DATA_SOURCE.districts && l.type === "fill")).toBe(false);
  });

  it("draws no line under a Street_Label in Photo (Req 40.7); only the hidden Drawn_Map layers draw street lines", () => {
    for (const l of layers as AnyLayer[]) {
      if (l.source !== MAP_DATA_SOURCE.streets && l.source !== MAP_DATA_SOURCE.avenues) continue;
      if (l.type === "symbol") continue;
      expect(l.id.startsWith("map-"), l.id).toBe(true);
      expect((l.layout as { visibility?: string } | undefined)?.visibility, l.id).toBe("none");
    }
  });

  it("keeps the Sides' Street_Labels on `streets-sides` and drops them from `streets` (Req 40.6)", () => {
    expect(byId["streets-sides"].filter).toEqual(sideFilter([]));
    expect(byId.streets.filter).toEqual(notSideFilter([]));
    const names = sideLabelNames(["W. 63rd", "Amsterdam Ave.", "West End Ave", "Central Park West", "W. 66th extended"]);
    for (const n of ["w 63rd st", "amsterdam ave", "west end ave", "central park west", "w 66th st"]) expect(names, n).toContain(n);
    expect(names).not.toContain("w 64th st");
    expect(sideLabelNames(["", "?"])).toEqual([]);
  });

  it("gives every Map_Data source the gate's options and no data before the gate asks", () => {
    for (const id of MAP_DATA_SOURCES) {
      expect(sources[id]).toMatchObject({ type: "geojson", ...MAP_DATA_SOURCE_OPTIONS });
      expect((sources[id] as { data: { features: unknown[] } }).data.features).toEqual([]);
    }
  });

  it("switches only explore layers with the Layers_Control, never a search overlay", () => {
    for (const ids of Object.values(TOGGLE_LAYERS)) for (const id of ids) expect(id.startsWith("search-") || id.startsWith("pin")).toBe(false);
  });
});

// ---------- token contrast (Req 13.11, 40.5) over app/src/app/styles/tokens.css
const css = readFileSync(join(__dirname, "..", "..", "src", "app", "styles", "tokens.css"), "utf8");
const token = (name: string): string => {
  const m = css.match(new RegExp(`${name}:\\s*(#[0-9A-Fa-f]{6})`));
  if (!m) throw new Error(`no ${name} in tokens.css`);
  return m[1];
};
const lum = (hex: string): number => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a: string, b: string): number => {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
};

describe("label contrast over tokens.css", () => {
  it("--paper on --ink is at least 4.5:1", () => expect(ratio(token("--paper"), token("--ink"))).toBeGreaterThanOrEqual(4.5));
  it("--lamp against --sepia is at least 3:1", () => expect(ratio(token("--lamp"), token("--sepia"))).toBeGreaterThanOrEqual(3));
  it("--oxblood on --paper is at least 4.5:1", () => expect(ratio(token("--oxblood"), token("--paper"))).toBeGreaterThanOrEqual(4.5));
});

// ---------- Search District_Labels
const SQUARE: LonLat[] = [
  [-73.99, 40.77],
  [-73.98, 40.77],
  [-73.98, 40.775],
  [-73.99, 40.775],
  [-73.99, 40.77],
];

describe("Search District_Labels (Req 13.2, 13.3, 13.13)", () => {
  it("puts the label inside the district, and from zoom 16 along its longest edge in view", () => {
    const [lon, lat] = labelPoint(SQUARE);
    expect(lon).toBeGreaterThan(-73.99);
    expect(lon).toBeLessThan(-73.98);
    expect(lat).toBeGreaterThan(40.77);
    expect(lat).toBeLessThan(40.775);
    const d = [{ ed: "31-533", sides: [], geometry: { type: "Polygon" as const, coordinates: [SQUARE] } }];
    const view: [number, number, number, number] = [-74, 40.76, -73.97, 40.78];
    expect(searchLabelFeatures(d as never, 15, view).features[0].geometry).toMatchObject({ type: "Point" });
    const edge = searchLabelFeatures(d as never, 16.5, view).features[0];
    expect(edge.geometry).toMatchObject({ type: "LineString" });
    expect(edge.properties.label).toBe(searchDistrictLabel("31-533"));
    expect(searchDistrictLabel("31-533")).toBe("DISTRICT 31-533 · 1950");
  });

  it("uses points at every zoom when several districts are shown", () => {
    const d = ["31-1", "31-2"].map((ed) => ({ ed, sides: [], geometry: { type: "Polygon" as const, coordinates: [SQUARE] } }));
    for (const f of searchLabelFeatures(d as never, 17, [-74, 40.76, -73.97, 40.78]).features) expect(f.geometry).toMatchObject({ type: "Point" });
  });

  it("clips the longest edge to the view and returns null when no edge is in view", () => {
    const e = longestEdgeInView(SQUARE, [-73.985, 40.76, -73.97, 40.78])!;
    for (const p of e) expect(p[0]).toBeGreaterThanOrEqual(-73.985 - 1e-9);
    expect(longestEdgeInView(SQUARE, [-73.5, 40.0, -73.4, 40.1])).toBeNull();
  });

  it("makes a transparent blocker image of the measured size", () => {
    const img = blockerImage(156.4, 56);
    expect([img.width, img.height]).toEqual([156, 56]);
    expect(img.data.every((v) => v === 0)).toBe(true);
  });
});

// ---------- health on a source error, with a fake map
function fakeMap() {
  const handlers = new Map<string, ((e: unknown) => void)[]>();
  const setData = vi.fn();
  return {
    handlers,
    setData,
    on: (t: string, f: (e: unknown) => void) => handlers.set(t, [...(handlers.get(t) ?? []), f]),
    off: (t: string, f: (e: unknown) => void) => handlers.set(t, (handlers.get(t) ?? []).filter((g) => g !== f)),
    fire: (t: string, e: unknown) => (handlers.get(t) ?? []).forEach((f) => f(e)),
    getSource: () => ({ setData }),
    getLayer: () => ({}),
    setLayoutProperty: vi.fn(),
    setFilter: vi.fn(),
    setPaintProperty: vi.fn(),
    hasImage: () => false,
    getImage: () => null,
    addImage: vi.fn(),
    removeImage: vi.fn(),
    getZoom: () => 16,
    getBounds: () => ({ getWest: () => -74, getSouth: () => 40.7, getEast: () => -73.9, getNorth: () => 40.8 }),
    isStyleLoaded: () => true,
  };
}

describe("attachExplore", () => {
  it("requests the due sets once after the first frame and marks a failed set's toggle unavailable, with no retry", () => {
    const map = fakeMap();
    const controller = createMapController({ camera: { lon: -73.98, lat: 40.75, zoom: 16 } });
    const off = attachExplore(map as never, controller, { reducedMotion: true, origin: "http://127.0.0.1:3000" });
    expect(map.setData).not.toHaveBeenCalledWith(expect.stringContaining("/map-data/"));
    controller.setFirstFrame();
    const urls = map.setData.mock.calls.map((c) => c[0]).filter((u) => typeof u === "string");
    expect(urls.length).toBeGreaterThan(0);
    for (const u of urls) expect(u).toMatch(/^http:\/\/127\.0\.0\.1:3000\/map-data\/[a-z_-]+\.[0-9a-f]{8}\.json$/);
    map.fire("moveend", {});
    expect(map.setData.mock.calls.filter((c) => typeof c[0] === "string")).toHaveLength(urls.length);
    map.fire("error", { sourceId: MAP_DATA_SOURCE.streets, error: { message: "404" } });
    expect(controller.getState().health.streets).toBe("unavailable");
    off();
    expect(map.handlers.get("moveend")).toEqual([]);
  });
});
