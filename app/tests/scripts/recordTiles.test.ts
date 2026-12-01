// Tile_Recorder (nyc-map task 4.3; Req 11.4, 11.5, 11.6). Offline: the plan is computed from committed data, and real
// mode is driven only through an injected mock fetch into a temp directory under tests/results/tmp/. No request leaves
// the process (the noNycApi guard stays on; the mock is never the global fetch).
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { CITY_TILE_BOUNDS } from "@/lib/tiles/bounds";
import { outsideSurvey } from "@/lib/tiles/validate";
import {
  buildPlan,
  type FetchLike,
  loadPlanInputs,
  COMPARE_LANDMARK,
  main,
  MAX_TILES,
  parseTileKey,
  recordTiles,
  stableJson,
  tileKey,
} from "../../scripts/record-tiles";
import { tilesForCamera, VIEWPORTS } from "../../src/lib/map/camera";
import { searchCamera } from "../../src/lib/map/searchOnMap";
import type { TileAddress } from "../../src/lib/tiles/validate";
import { makeTmpDir } from "../ui/tmpDir";

const KEY = "fake-key-for-test-7f3a9c";
const inputs = await loadPlanInputs();
const plan = buildPlan(inputs);

const jpeg = (seed: number, size = 64): Uint8Array => {
  const b = new Uint8Array(size);
  b.set([0xff, 0xd8, 0xff, 0xe0]);
  for (let i = 4; i < size; i++) b[i] = (seed * 31 + i) & 0xff;
  return b;
};

type Reply = { status: number; body?: Uint8Array; type?: string };
function mockFetch(reply: (url: string) => Reply) {
  return vi.fn<FetchLike>(async (url) => {
    const r = reply(url);
    const body = r.body ?? new Uint8Array();
    return {
      status: r.status,
      headers: { get: (n: string) => (n.toLowerCase() === "content-type" ? (r.type ?? "image/jpeg") : null) },
      arrayBuffer: async () => body.slice().buffer,
    };
  });
}

const addrs: TileAddress[] = [
  { layer: "1951", z: 18, x: 77208, y: 98522 },
  { layer: "1924", z: 18, x: 77208, y: 98522 },
  { layer: "today", z: 17, x: 38604, y: 49261 },
];

const filesUnder = (dir: string): string[] =>
  existsSync(dir) ? (readdirSync(dir, { recursive: true, withFileTypes: true }) as import("node:fs").Dirent[])
    .filter((e) => e.isFile())
    .map((e) => path.join(e.parentPath, e.name)) : [];

describe("Tile_Recorder plan (Req 11.4, 11.5)", () => {
  it("is deterministic, sorted, de-duplicated and within 900 tiles", async () => {
    expect(stableJson(buildPlan(await loadPlanInputs()))).toBe(stableJson(plan));
    expect([...plan.tiles].sort()).toEqual(plan.tiles);
    expect(new Set(plan.tiles).size).toBe(plan.tiles.length);
    expect(plan.counts.total).toBe(plan.tiles.length);
    expect(plan.counts.total).toBeLessThanOrEqual(MAX_TILES);
    expect(stableJson(plan)).not.toMatch(/timestamp|generated_at|"date"/i);
  });

  it("holds every tile of every camera for its layers, and 1924 only at landing cameras", () => {
    const set = new Set(plan.tiles);
    for (const c of plan.cameras) {
      // Over the City_Tile_Bounds since 1 Dec 2026; a 1924 tile off Manhattan is the ink ground, never a fixture (task 25).
      const xyz = tilesForCamera(c.camera, VIEWPORTS[c.viewport], c.levels, c.padding, CITY_TILE_BOUNDS);
      expect(xyz.length).toBe(c.tile_count);
      for (const layer of c.layers) {
        for (const t of xyz) expect(set.has(tileKey({ layer, ...t }))).toBe(!outsideSurvey({ layer, ...t }));
      }
      expect(c.layers.includes("1924")).toBe(c.area === "eastVillage" || c.area === "sanJuanHill");
    }
    const landing1924 = new Set(
      plan.cameras
        .filter((c) => c.area === "eastVillage" || c.area === "sanJuanHill")
        .flatMap((c) => tilesForCamera(c.camera, VIEWPORTS[c.viewport], c.levels, c.padding, CITY_TILE_BOUNDS).map((t) => tileKey({ layer: "1924", ...t }))),
    );
    for (const k of plan.tiles.filter((k) => k.startsWith("1924/"))) expect(landing1924.has(k)).toBe(true);
  });

  it("adds the three screens no other camera covers, from screens.json and the offline resolver (nyc-map task 19.2)", () => {
    const screens = plan.cameras.filter((c) => c.area === "screens");
    expect(screens.map((c) => c.id)).toEqual(
      ["mobile", "desktop"].flatMap((vc) => [`explore-z16-east-village-${vc}`, `scenario-rate-limited-${vc}`, `scenario-address-not-on-map-${vc}`]),
    );
    for (const c of screens) expect(c.layers).toEqual(["1951"]);
    expect(inputs.exploreEastVillage).toEqual({ lon: -73.986638, lat: 40.727296, zoom: 16 });
    for (const c of screens.filter((x) => x.id.startsWith("explore-"))) expect(c.camera).toEqual(inputs.exploreEastVillage);
    // The scenario landings are the Search cameras of the real resolver's answers (no canned response, no geocoder call).
    const byId = new Map(inputs.scenarioResolves.map((r) => [r.id, r.response]));
    expect([...byId.keys()]).toEqual(["rate_limited", "address_not_on_map"]);
    expect(byId.get("rate_limited")?.candidates.map((c) => c.ed)).toEqual(["31-52"]);
    expect(byId.get("address_not_on_map")?.address_exists_today).toBe(false);
    for (const c of screens.filter((x) => x.id.startsWith("scenario-"))) {
      const id = c.id.replace(/^scenario-/, "").replace(/-(mobile|desktop)$/, "").replace(/-/g, "_");
      expect(c.camera).toEqual(searchCamera(byId.get(id)!, VIEWPORTS[c.viewport]));
    }
  });

  it("lists the Landmark_Fixture compare camera's own tiles separately (nyc-map task 7.6, Req 11.9)", () => {
    const lfCams = plan.cameras.filter((c) => c.area === "landmarkFixture");
    expect(lfCams.map((c) => c.id)).toEqual([`${COMPARE_LANDMARK.id}-compare-mobile`, `${COMPARE_LANDMARK.id}-compare-desktop`]);
    for (const c of lfCams) {
      expect([c.camera.lon, c.camera.lat, c.camera.zoom]).toEqual([...inputs.compareLandmark, COMPARE_LANDMARK.zoom]);
      expect(c.layers).toEqual(["1951"]);
    }
    const others = new Set(
      plan.cameras
        .filter((c) => c.area !== "landmarkFixture")
        .flatMap((c) => tilesForCamera(c.camera, VIEWPORTS[c.viewport], c.levels, c.padding).flatMap((t) => c.layers.map((layer) => tileKey({ layer, ...t })))),
    );
    const own = new Set(
      lfCams.flatMap((c) => tilesForCamera(c.camera, VIEWPORTS[c.viewport], c.levels, c.padding).flatMap((t) => c.layers.map((layer) => tileKey({ layer, ...t })))),
    );
    expect(plan.landmark_fixture.tiles).toEqual([...own].filter((k) => !others.has(k)).sort());
    expect(plan.landmark_fixture.count).toBe(plan.landmark_fixture.tiles.length);
    expect(plan.landmark_fixture.count).toBeGreaterThan(0);
    expect(plan.counts.total).toBeLessThanOrEqual(plan.limits.max_tiles);
  });

  it("covers the Home_Camera, both Demo_Areas and 200 W 63rd St at both Viewports", () => {
    const ids = plan.cameras.map((c) => c.id).sort();
    for (const vc of ["mobile", "desktop"]) {
      for (const a of ["home", "74-e-7th-st", "331-e-6th-st", "san-juan-hill-frame", "200-w-63rd-st", "city"]) {
        expect(ids).toContain(`${a}-${vc}`);
      }
    }
    for (const c of plan.cameras) {
      if (c.id.startsWith("74-") || c.id.startsWith("331-")) expect(c.camera.zoom).toBeGreaterThanOrEqual(16);
      if (c.id.startsWith("200-")) expect(c.camera.zoom).toBeLessThanOrEqual(16);
      for (const z of c.levels) expect(z >= 10 && z <= 18).toBe(true);
      // The whole city at the zoom-out limit (nyc-map task 25).
      if (c.id.startsWith("city-")) expect(c.layers).toEqual(["1951"]);
    }
  });
});

describe("Tile_Recorder --dry (Req 11.4)", () => {
  it("writes the plan, makes no request and reads no key", async () => {
    const dir = makeTmpDir("record-tiles-dry-");
    const planPath = path.join(dir, "tile-plan.json");
    const fetch = mockFetch(() => ({ status: 500 }));
    const code = await main({ argv: ["--dry"], env: {}, fetch, inputs, planPath, log: () => {}, error: () => {} });
    expect(code).toBe(0);
    expect(fetch).not.toHaveBeenCalled();
    expect(readFileSync(planPath, "utf8")).toBe(stableJson(plan));
  });

  it("rejects an unknown argument", async () => {
    const error = vi.fn();
    expect(await main({ argv: ["--wet"], env: {}, inputs, log: () => {}, error })).toBe(1);
    expect(error).toHaveBeenCalled();
  });
});

describe("Tile_Recorder real mode with a mocked fetch (Req 11.5, 11.6)", () => {
  it("exits 1 with a clear message and writes nothing when NYC_API_KEY is missing", async () => {
    const dir = makeTmpDir("record-tiles-nokey-");
    const out = path.join(dir, "map-tiles");
    const fetch = mockFetch(() => ({ status: 200, body: jpeg(1) }));
    const error = vi.fn();
    for (const env of [{}, { NYC_API_KEY: "  " }]) {
      expect(await main({ argv: [], env, fetch, inputs, outDir: out, log: () => {}, error })).toBe(1);
    }
    expect(error).toHaveBeenCalledWith(expect.stringContaining("NYC_API_KEY is not set"));
    expect(fetch).not.toHaveBeenCalled();
    expect(existsSync(out)).toBe(false);
  });

  it("writes raw JPEGs, a sorted manifest with SHA-256 and no timestamp, the README, and never the key", async () => {
    const dir = makeTmpDir("record-tiles-ok-");
    const out = path.join(dir, "map-tiles");
    const bodies = new Map<string, Uint8Array>();
    const fetch = mockFetch((url) => {
      if (url.includes("photo%3A1924")) return { status: 404 };
      const b = jpeg(bodies.size + 1, 80 + bodies.size);
      bodies.set(url, b);
      return { status: 200, body: b };
    });
    const logs: string[] = [];
    const res = await recordTiles(addrs, { fetch, apiKey: KEY, outDir: out, log: (l) => logs.push(l), retryDelayMs: 0 });
    expect(res.ok).toBe(true);

    for (const [url, init] of fetch.mock.calls) {
      expect(url.startsWith("https://api.nyc.gov/geoserver/gwc/service/tms/1.0.0/")).toBe(true);
      expect(url).not.toContain(KEY);
      expect(init.headers).toEqual({ "Ocp-Apim-Subscription-Key": KEY });
    }

    const text = readFileSync(path.join(out, "manifest.json"), "utf8");
    const manifest = JSON.parse(text) as { missing: string[]; tiles: Record<string, { bytes: number; sha256: string }> };
    expect(Object.keys(manifest)).toEqual(["missing", "tiles"]);
    expect(manifest.missing).toEqual(["1924/18/77208/98522"]);
    const keys = Object.keys(manifest.tiles);
    expect(keys).toEqual(["1951/18/77208/98522", "today/17/38604/49261"]);
    expect(text).toBe(stableJson(manifest));
    expect(text).not.toMatch(/timestamp|generated|date/i);
    for (const k of keys) {
      const { layer, z, x, y } = parseTileKey(k);
      const bytes = readFileSync(path.join(out, layer, String(z), String(x), `${y}.jpg`));
      expect(manifest.tiles[k]).toEqual({ bytes: bytes.byteLength, sha256: createHash("sha256").update(bytes).digest("hex") });
    }
    expect(readFileSync(path.join(out, "README.md"), "utf8")).toContain("CC BY 4.0");

    const files = filesUnder(out);
    expect(files.length).toBe(4);
    for (const f of files) {
      const s = readFileSync(f).toString("latin1");
      expect(s).not.toContain(KEY);
      expect(s).not.toContain("Ocp-Apim");
    }
    expect(logs.join("\n")).not.toContain(KEY);
  });

  it("exits with too_many_tiles before any request and writes nothing above 900 tiles", async () => {
    const dir = makeTmpDir("record-tiles-count-");
    const out = path.join(dir, "map-tiles");
    const many: TileAddress[] = Array.from({ length: MAX_TILES + 1 }, (_, i) => ({ layer: "1951", z: 18, x: 77000 + i, y: 98522 }));
    const fetch = mockFetch(() => ({ status: 200, body: jpeg(1) }));
    const res = await recordTiles(many, { fetch, apiKey: KEY, outDir: out, retryDelayMs: 0 });
    expect(res).toMatchObject({ ok: false, reason: "too_many_tiles" });
    expect(fetch).not.toHaveBeenCalled();
    expect(existsSync(out)).toBe(false);
  });

  it("writes nothing when the downloaded bytes exceed the limit", async () => {
    const dir = makeTmpDir("record-tiles-bytes-");
    const out = path.join(dir, "map-tiles");
    const fetch = mockFetch(() => ({ status: 200, body: jpeg(2, 1000) }));
    const res = await recordTiles(addrs, { fetch, apiKey: KEY, outDir: out, maxBytes: 2999, retryDelayMs: 0 });
    expect(res).toMatchObject({ ok: false, reason: "too_many_bytes" });
    expect(existsSync(out)).toBe(false);
  });

  it("main exits 1 and writes nothing when the real 12 MB limit is exceeded", async () => {
    const dir = makeTmpDir("record-tiles-12mb-");
    const out = path.join(dir, "map-tiles");
    // Every planned tile at 30,000 bytes: 503 x 30 KB is over 12,000,000 bytes.
    const body = jpeg(3, 30_000);
    const fetch = mockFetch(() => ({ status: 200, body }));
    const error = vi.fn();
    const code = await main({
      argv: [],
      env: { NYC_API_KEY: KEY },
      fetch,
      inputs,
      outDir: out,
      log: () => {},
      error,
      recordOptions: { concurrency: 32, retryDelayMs: 0 },
    });
    expect(plan.counts.total * 30_000).toBeGreaterThan(12_000_000);
    expect(code).toBe(1);
    expect(existsSync(out)).toBe(false);
    for (const c of error.mock.calls) expect(String(c[0])).not.toContain(KEY);
  });

  it("writes nothing on an upstream error, after retrying 5xx, and keeps the key out of the message", async () => {
    const dir = makeTmpDir("record-tiles-err-");
    const out = path.join(dir, "map-tiles");
    const fetch = mockFetch((url) => (url.includes("photo%3A2024") ? { status: 503 } : { status: 200, body: jpeg(4) }));
    const logs: string[] = [];
    const res = await recordTiles(addrs, { fetch, apiKey: KEY, outDir: out, attempts: 2, retryDelayMs: 0, log: (l) => logs.push(l) });
    expect(res).toMatchObject({ ok: false, reason: "upstream_error" });
    expect(fetch.mock.calls.filter(([u]) => u.includes("photo%3A2024")).length).toBe(2);
    expect(existsSync(out)).toBe(false);

    const thrower = vi.fn<FetchLike>(async () => {
      throw new Error(`boom ${KEY}`);
    });
    const res2 = await recordTiles(addrs, { fetch: thrower, apiKey: KEY, outDir: out, attempts: 1, retryDelayMs: 0, log: (l) => logs.push(l) });
    expect(res2.ok).toBe(false);
    if (!res2.ok) expect(res2.message).not.toContain(KEY);
    expect(logs.join("\n")).not.toContain(KEY);
    expect(existsSync(out)).toBe(false);
  });

  it("rejects a non-JPEG answer and a non-empty output directory", async () => {
    const dir = makeTmpDir("record-tiles-misc-");
    const out = path.join(dir, "map-tiles");
    const html = mockFetch(() => ({ status: 200, body: new TextEncoder().encode("<html>"), type: "text/html" }));
    expect(await recordTiles(addrs, { fetch: html, apiKey: KEY, outDir: out, retryDelayMs: 0 })).toMatchObject({
      ok: false,
      reason: "upstream_error",
    });
    expect(existsSync(out)).toBe(false);

    writeFileSync(path.join(dir, "stale.txt"), "x");
    const ok = mockFetch(() => ({ status: 200, body: jpeg(5) }));
    expect(await recordTiles(addrs, { fetch: ok, apiKey: KEY, outDir: dir, retryDelayMs: 0 })).toMatchObject({
      ok: false,
      reason: "out_dir_not_empty",
    });
    expect(ok).not.toHaveBeenCalled();
    expect(readdirSync(dir).sort()).toEqual(["stale.txt"]);
  });
});
