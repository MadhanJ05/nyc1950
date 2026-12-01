// Style builder, tile URLs and the po-tile protocol (nyc-map tasks 5.1 and 5.6; Req 7.2, 7.3, 7.6, 9.8, 14.4, 42.2).
// Offline. maplibre-gl is never loaded: style.ts, layers.ts and tileUrl.ts import only its types, and the protocol test
// replaces the module with a stub that captures the registered handler.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CITY_TILE_BOUNDS } from "@/lib/tiles/bounds";
import { coverageFilter } from "@/lib/map/layers";
import { buildStyle, glyphStacksOf, glyphsUrl, MANIFEST_GLYPH_STACKS, type StyleOptions } from "@/lib/map/style";

/** The style for 1951 and for 1924 (one map since 30 Nov 2026, nyc-map task 22: no `today` style). */
const bothYears = (o: Omit<StyleOptions, "year">) => ({ then: buildStyle(o), y1924: buildStyle({ ...o, year: "1924" }) });
import { fallbackNoticeShown, fallbackShare, poTileRequest, tileTemplate } from "@/lib/map/tileUrl";
import { MAP_TOKEN_VARS, MAP_TOKENS } from "@/lib/map/tokens";

const V = "0a1b2c3d";
const SRC = join(__dirname, "..", "..", "src");

const captured = vi.hoisted(() => ({ handlers: new Map<string, (p: { url: string }, a: AbortController) => Promise<unknown>>() }));
vi.mock("maplibre-gl", () => ({
  addProtocol: (name: string, fn: (p: { url: string }, a: AbortController) => Promise<unknown>) => captured.handlers.set(name, fn),
}));


/** A style with the City_Coverage filters (the one other year-dependent value, nyc-map task 25) taken out. */
function withoutCoverageFilters<T extends { layers: { id: string }[] }>(s: T): T {
  const copy = structuredClone(s);
  for (const l of copy.layers) if (l.id.startsWith("coverage-")) delete (l as { filter?: unknown }).filter;
  return copy;
}

describe("buildStyle", () => {
  it("builds 1951 and 1924 with no sprite, an --ink background and one own-origin raster source with v", () => {
    const { then, y1924 } = bothYears({ toneVersion: V, glyphStacks: [] });
    for (const [style, layer] of [[then, "1951"], [y1924, "1924"]] as const) {
      expect(style.version).toBe(8);
      expect(style).not.toHaveProperty("sprite");
      expect(style).not.toHaveProperty("glyphs");
      expect(style.layers[0]).toEqual({ id: "background", type: "background", paint: { "background-color": MAP_TOKENS.ink } });
      // The whole city since 1 Dec 2026 (nyc-map task 25): zoom 10 to 18 over the City_Tile_Bounds.
      expect(style.sources.aerial).toEqual({
        type: "raster",
        tiles: [`po-tile:///api/tiles/${layer}/{z}/{x}/{y}?v=${V}`],
        tileSize: 256,
        minzoom: 10,
        maxzoom: 18,
        bounds: [...CITY_TILE_BOUNDS],
      });
      // The City_Coverage draws the survey of the year: the whole city for 1951, Manhattan for 1924.
      expect(style.layers.find((l) => l.id === "coverage-outside")).toMatchObject({ filter: coverageFilter("outside", layer) });
      expect(style.layers.find((l) => l.id === "coverage-edge")).toMatchObject({ filter: coverageFilter("edge", layer) });
    }
    expect(withoutCoverageFilters(then).layers.slice(2)).toEqual(withoutCoverageFilters(y1924).layers.slice(2));
  });

  it("sets glyphs on both styles only when stacks exist, from our own origin", () => {
    const { then, y1924 } = bothYears({ toneVersion: V, origin: "http://localhost:3000", glyphStacks: ["plex-mono-500.3fa2c1d0"] });
    expect(then.glyphs).toBe("http://localhost:3000/map-glyphs/{fontstack}/{range}.pbf");
    expect(y1924.glyphs).toBe(then.glyphs);
    expect(() => glyphsUrl("https://example.org/x")).toThrow();
    expect(() => buildStyle({ toneVersion: V, glyphStacks: ["a"] })).toThrow(/origin/);
  });

  it("reads glyph stacks from the manifest tolerantly; the committed manifest names the two Glyph_Builder stacks", () => {
    // Task 6.3: scripts/build-glyphs.ts writes `glyphs: { mono: "plex-mono-500.<sha8>", text: "inter-tight-600.<sha8>" }`.
    expect(MANIFEST_GLYPH_STACKS).toHaveLength(2);
    expect(MANIFEST_GLYPH_STACKS[0]).toMatch(/^inter-tight-600\.[0-9a-f]{8}$/);
    expect(MANIFEST_GLYPH_STACKS[1]).toMatch(/^plex-mono-500\.[0-9a-f]{8}$/);
    expect(glyphStacksOf({})).toEqual([]);
    expect(glyphStacksOf(null)).toEqual([]);
    expect(glyphStacksOf({ glyphs: { text: "inter-tight-600.12345678", mono: "plex-mono-500.3fa2c1d0", x: 3 } })).toEqual([
      "inter-tight-600.12345678",
      "plex-mono-500.3fa2c1d0",
    ]);
  });

  it("rejects a Tone_Version that is not 8 hex digits, and any layer but 1951 and 1924 (no today on the map)", () => {
    expect(() => tileTemplate("1951", "abc")).toThrow();
    expect(() => tileTemplate("today" as never, V)).toThrow(/1951 or 1924/);
  });

  it("mirrors the Design_Tokens of tokens.css", () => {
    const css = readFileSync(join(SRC, "app", "styles", "tokens.css"), "utf8");
    for (const [k, v] of Object.entries(MAP_TOKENS)) {
      const name = MAP_TOKEN_VARS[k as keyof typeof MAP_TOKENS];
      expect(css).toContain(`${name}: ${v};`);
    }
  });

  it("loads no MapLibre code outside lib/map/protocol.ts (type imports only)", () => {
    for (const f of ["style.ts", "layers.ts", "tileUrl.ts", "tokens.ts"]) {
      const text = readFileSync(join(SRC, "lib", "map", f), "utf8");
      expect(text, f).not.toMatch(/^import(?! type)[^;]*from "maplibre-gl"/m);
    }
  });
});

// nyc-map task 5.6: every URL in the style of both years, their identity apart from the raster, and both manifest states.
// Validates: Requirements 7.2, 7.3, 9.8.
describe("style URLs and the 1951/1924 identity (task 5.6)", () => {
  const ORIGIN = "http://localhost:3000";
  const STACKS = ["inter-tight-600.12345678", "plex-mono-500.3fa2c1d0"];
  const TILE = /^po-tile:\/\/\/api\/tiles\/(1951|1924)\/\{z\}\/\{x\}\/\{y\}\?v=[0-9a-f]{8}$/;
  /** The City_Coverage file (nyc-map task 25): an immutable own-origin Map_Data file, loaded with the style. */
  const COVERAGE = /^http:\/\/localhost:3000\/map-data\/coverage\.[0-9a-f]{8}\.json$/;
  const GLYPHS = `${ORIGIN}/map-glyphs/{fontstack}/{range}.pbf`;

  /** Every string anywhere in a value that looks like a URL or a path. */
  const urlsIn = (v: unknown): string[] => {
    if (typeof v === "string") return /:\/\/|^\/|^www\.|\.(pbf|png|json|pmtiles)\b/i.test(v) ? [v] : [];
    if (Array.isArray(v)) return v.flatMap(urlsIn);
    if (v && typeof v === "object") return Object.values(v).flatMap(urlsIn);
    return [];
  };

  /** The style with the raster source's tile template removed: all that may differ between the two years. */
  const withoutTiles = (s: ReturnType<typeof buildStyle>) => {
    const copy = withoutCoverageFilters(structuredClone(s));
    delete (copy.sources.aerial as { tiles?: string[] }).tiles;
    return copy;
  };

  const checkStyles = (then: ReturnType<typeof buildStyle>, other: ReturnType<typeof buildStyle>, glyphs: boolean) => {
    for (const style of [then, other]) {
      expect(style).not.toHaveProperty("sprite");
      const urls = urlsIn(style);
      for (const u of urls) expect(u === GLYPHS || TILE.test(u) || COVERAGE.test(u), u).toBe(true);
      expect(urls.filter((u) => TILE.test(u))).toHaveLength(1);
      // Only the raster source has URLs; the overlay sources carry inline GeoJSON, never a `url` or a data URL.
      for (const [id, src] of Object.entries(style.sources)) {
        expect(src, id).not.toHaveProperty("url");
        if (id === "coverage") expect(typeof (src as { data: unknown }).data === "string" ? COVERAGE.test((src as { data: string }).data) : (src as { data: { type: string } }).data.type === "FeatureCollection").toBe(true);
        else if (id !== "aerial") expect(src).toMatchObject({ type: "geojson", data: { type: "FeatureCollection" } });
      }
      if (glyphs) expect(style.glyphs).toBe(GLYPHS);
      else expect(style).not.toHaveProperty("glyphs");
    }
    expect(withoutTiles(then)).toEqual(withoutTiles(other));
    expect(then.sources.aerial).not.toEqual(other.sources.aerial);
  };

  it("has own-origin URLs with v only, and the two years differ only in the raster tiles, for any options", () => {
    fc.assert(
      fc.property(
        fc.stringMatching(/^[0-9a-f]{8}$/),
        fc.constantFrom("1951" as const, "1924" as const),
        fc.boolean(),
        fc.option(fc.integer({ min: 0, max: 600 }), { nil: undefined }),
        (v, year, glyphs, rasterFadeMs) => {
          const opts = { toneVersion: v, origin: ORIGIN, glyphStacks: glyphs ? STACKS : [], rasterFadeMs };
          const other = year === "1951" ? "1924" : "1951";
          const then = buildStyle({ ...opts, year });
          const otherStyle = buildStyle({ ...opts, year: other });
          checkStyles(then, otherStyle, glyphs);
          expect(then.sources.aerial).toMatchObject({ tiles: [`po-tile:///api/tiles/${year}/{z}/{x}/{y}?v=${v}`] });
          expect(otherStyle.sources.aerial).toMatchObject({ tiles: [`po-tile:///api/tiles/${other}/{z}/{x}/{y}?v=${v}`] });
        },
      ),
      { numRuns: 40 },
    );
  });

  it("follows the committed manifest by default: it names glyph stacks (task 6.3), so glyphs on both styles", () => {
    const { then, y1924 } = bothYears({ toneVersion: V, origin: ORIGIN });
    checkStyles(then, y1924, true);
  });

  it("sets glyphs on both styles once the manifest names stacks (stubbed manifest)", async () => {
    vi.resetModules();
    vi.doMock("@/lib/map/dataManifest.json", () => ({ default: { glyphs: { mono: STACKS[1], text: STACKS[0] } } }));
    try {
      const mod = await import("@/lib/map/style");
      expect(mod.MANIFEST_GLYPH_STACKS).toEqual(STACKS);
      const opts = { toneVersion: V, origin: ORIGIN };
      checkStyles(mod.buildStyle(opts), mod.buildStyle({ ...opts, year: "1924" }), true);
    } finally {
      vi.doUnmock("@/lib/map/dataManifest.json");
      vi.resetModules();
    }
  });
});

describe("tile URLs and fallbackShare", () => {
  it("maps exactly the Tile_Proxy shape to an own-origin path", () => {
    expect(poTileRequest(`po-tile:///api/tiles/1951/15/9650/12314?v=${V}`)).toEqual({
      path: `/api/tiles/1951/15/9650/12314?v=${V}`,
      tile: { layer: "1951", z: 15, x: 9650, y: 12314 },
    });
    for (const bad of [
      `po-tile://evil.example/api/tiles/1951/15/1/1?v=${V}`,
      `https:///api/tiles/1951/15/1/1?v=${V}`,
      `po-tile:///api/tiles/1950/15/1/1?v=${V}`,
      // The map asks for no today tile since 30 Nov 2026 (nyc-map task 22), so the protocol maps none.
      `po-tile:///api/tiles/today/15/1/1?v=${V}`,
      `po-tile:///api/tiles/1951/15/01/1?v=${V}`,
      `po-tile:///api/tiles/1951/15/1/1?v=${V}&k=1`,
      `po-tile:///api/tiles/1951/15/1/1`,
      `po-tile:///api/lot?v=${V}`,
    ]) expect(poTileRequest(bad), bad).toBeNull();
  });

  it("shows the notice at exactly half and hides it below", () => {
    const t = (fallback: boolean) => ({ fallback });
    expect(fallbackShare([])).toBe(0);
    expect(fallbackShare([t(true), t(false)])).toBe(0.5);
    expect(fallbackNoticeShown(fallbackShare([t(true), t(false)]))).toBe(true);
    expect(fallbackNoticeShown(fallbackShare([t(true), t(false), t(false)]))).toBe(false);
    expect(fallbackNoticeShown(fallbackShare([]))).toBe(false);
  });

  // nyc-map task 5.6. Validates: Requirements 14.4.
  it("shows the notice above half and at exactly half of a large view, not one tile below it", () => {
    const tiles = (f: number, n: number) => Array.from({ length: n }, (_, i) => ({ fallback: i < f }));
    expect(fallbackNoticeShown(fallbackShare(tiles(2, 3)))).toBe(true);
    expect(fallbackNoticeShown(fallbackShare(tiles(4, 4)))).toBe(true);
    expect(fallbackNoticeShown(fallbackShare(tiles(49, 100)))).toBe(false);
    expect(fallbackNoticeShown(fallbackShare(tiles(50, 100)))).toBe(true);
    expect(fallbackNoticeShown(fallbackShare(tiles(51, 100)))).toBe(true);
    expect(fallbackNoticeShown(fallbackShare(tiles(0, 5)))).toBe(false);
  });

  it("shows the notice for any tile set exactly when at least half are Fallback_Tiles", () => {
    fc.assert(
      fc.property(fc.array(fc.boolean(), { maxLength: 300 }), (flags) => {
        const n = flags.length;
        const f = flags.filter(Boolean).length;
        const share = fallbackShare(flags.map((fallback) => ({ fallback })));
        expect(share).toBe(n === 0 ? 0 : f / n);
        expect(fallbackNoticeShown(share)).toBe(n > 0 && 2 * f >= n);
      }),
      { numRuns: 200 },
    );
  });
});

describe("po-tile protocol", () => {
  afterEach(() => vi.unstubAllGlobals());

  const tileResponse = (fallback: boolean) =>
    new Response(new Uint8Array([1, 2, 3]), {
      status: 200,
      headers: { "Cache-Control": "public, max-age=60", ...(fallback ? { "X-Tile-Fallback": "1" } : {}) },
    });

  it("fetches the same path from our origin, reports fallbacks, returns the bytes and honours abort", async () => {
    const { registerTileProtocol } = await import("@/lib/map/protocol");
    const loads: unknown[] = [];
    const off = registerTileProtocol((l) => loads.push(l));
    registerTileProtocol(); // idempotent
    const handler = captured.handlers.get("po-tile")!;
    expect(handler).toBeTypeOf("function");

    const fetchSpy = vi.fn(async (_url: string, init: RequestInit) => {
      if (init.signal?.aborted) throw new DOMException("Aborted", "AbortError");
      return tileResponse(true);
    });
    vi.stubGlobal("fetch", fetchSpy);

    const res = (await handler({ url: `po-tile:///api/tiles/1951/15/9650/12314?v=${V}` }, new AbortController())) as {
      data: ArrayBuffer;
      cacheControl: string;
    };
    expect(fetchSpy.mock.calls[0][0]).toBe(`/api/tiles/1951/15/9650/12314?v=${V}`);
    expect(new Uint8Array(res.data)).toEqual(new Uint8Array([1, 2, 3]));
    expect(res.cacheControl).toBe("public, max-age=60");
    expect(loads).toEqual([{ tile: { layer: "1951", z: 15, x: 9650, y: 12314 }, fallback: true }]);

    const ac = new AbortController();
    ac.abort();
    await expect(handler({ url: `po-tile:///api/tiles/1951/15/1/1?v=${V}` }, ac)).rejects.toThrow();
    expect(loads).toHaveLength(1);

    await expect(handler({ url: "po-tile://evil.example/x" }, new AbortController())).rejects.toThrow(/refused/);
    expect(fetchSpy).toHaveBeenCalledTimes(2);

    off();
    vi.stubGlobal("fetch", async () => tileResponse(false));
    await handler({ url: `po-tile:///api/tiles/1924/15/1/1?v=${V}` }, new AbortController());
    expect(loads).toHaveLength(1);
  });
});
