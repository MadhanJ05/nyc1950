import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  hasMapLibreCode,
  isCountedChunk,
  loadableEntries,
  mapGroupPages,
  mapIslandFiles,
  MAPLIBRE_MARKERS,
  MAPLIBRE_MIN_HITS,
  MAP_WORKER_LIMIT_KB,
  mapWorkerCheck,
  mapDataCheck,
  embeddedMapData,
  MAP_DATA_LIMITS_KIB,
  noModuleScripts,
  overBudget,
  readAppPathRoutes,
  readLoadableManifests,
  sumGzipBytes,
  uniqueChunks,
  // @ts-expect-error plain .mjs script without type declarations
} from "../../scripts/budget-check.mjs";

// Budget_Check summing logic (Req 27.1, 27.2, 27.6). Offline: no build output needed.
describe("budget-check summing", () => {
  it("counts a chunk shared by several lists once, and normalises build paths", () => {
    const files = uniqueChunks([
      [".next/static/chunks/a.js", "/_next/static/chunks/b.js"],
      ["static/chunks/a.js", "static/chunks/c.js"],
    ]);
    expect(files).toEqual(["static/chunks/a.js", "static/chunks/b.js", "static/chunks/c.js"]);
  });

  it("excludes the Suggestion_Index data and non-script files", () => {
    expect(isCountedChunk("static/chunks/a.js")).toBe(true);
    expect(isCountedChunk("static/chunks/a.css")).toBe(false);
    expect(isCountedChunk("suggest/index.v1.json")).toBe(false);
    expect(isCountedChunk("static/suggest/x.js")).toBe(false);
  });

  it("sums gzip bytes over unique counted chunks only", () => {
    const sizes: Record<string, number> = { "static/chunks/a.js": 100, "static/chunks/b.js": 250 };
    const total = sumGzipBytes(
      [["static/chunks/a.js", "static/chunks/b.js"], ["static/chunks/a.js", "suggest/index.json"]],
      (f: string) => sizes[f],
    );
    expect(total).toBe(350);
  });

  it("excludes noModule scripts (never fetched by Chromium) and nothing else", () => {
    const html = '<script src="/_next/static/chunks/a.js" async=""></script><script src="/_next/static/chunks/poly.js" noModule=""></script>';
    const nomod = noModuleScripts(html);
    expect(nomod).toEqual(["/_next/static/chunks/poly.js"]);
    const sizes: Record<string, number> = { "static/chunks/a.js": 100, "static/chunks/poly.js": 400, "static/chunks/b.js": 50 };
    const lists = [["/_next/static/chunks/a.js", "/_next/static/chunks/poly.js", ".next/static/chunks/b.js"]];
    expect(sumGzipBytes(lists, (f: string) => sizes[f], nomod)).toBe(150);
    expect(sumGzipBytes(lists, (f: string) => sizes[f])).toBe(550);
  });

  it("fails strictly above the limit and passes at it", () => {
    expect(overBudget(170_000, 170)).toBe(false);
    expect(overBudget(170_001, 170)).toBe(true);
  });
});

// nyc-map Req 7.4, 29.6, 29.7 (task 5.7): the map rules, on tiny synthetic build directories under
// tests/fixtures/budget-check/ (map-ok: Map_Home in the (map) group, island lazy; map-leak: the same build with the
// island chunk listed in Home's first-load JS). No real build output needed.
const FIXTURES = fileURLToPath(new URL("../fixtures/budget-check/", import.meta.url));
const SCRIPT = fileURLToPath(new URL("../../scripts/budget-check.mjs", import.meta.url));
const runCheck = (dir: string) =>
  spawnSync(process.execPath, [SCRIPT, "--build-dir", FIXTURES + dir], { encoding: "utf8" });

describe("budget-check map rules", () => {
  it("detects MapLibre code only with at least two markers, and every marker is in the installed maplibre-gl", () => {
    const engine = readFileSync(fileURLToPath(new URL("../../node_modules/maplibre-gl/dist/maplibre-gl.mjs", import.meta.url)), "utf8");
    for (const m of MAPLIBRE_MARKERS) expect(engine.includes(m), m).toBe(true);
    expect(hasMapLibreCode(engine)).toBe(true);
    expect(MAPLIBRE_MIN_HITS).toBe(2);
    expect(hasMapLibreCode('x("Style is not done loading.");y="maplibregl-ctrl-logo"')).toBe(true);
    expect(hasMapLibreCode('el.querySelector(".maplibregl-canvas-container")')).toBe(false);
    expect(hasMapLibreCode('self.home={"data-map-backdrop":""}')).toBe(false);
  });

  it("reads the (map) group pages from the app-path routes, pages only", () => {
    const pages = mapGroupPages({
      "/(map)/page": "/",
      "/(map)/record/manhattan/[slug]/page": "/record/manhattan/[slug]",
      "/(map)/x/route": "/x",
      "/record/[city]/[slug]/page": "/record/[city]/[slug]",
    });
    expect([...pages.entries()]).toEqual([
      ["/", "/(map)/page"],
      ["/record/manhattan/[slug]", "/(map)/record/manhattan/[slug]/page"],
    ]);
    expect(mapGroupPages({}).size).toBe(0);
    expect([...mapGroupPages(readAppPathRoutes(FIXTURES + "map-ok")).keys()]).toEqual(["/"]);
  });

  it("finds the Map_Chunk by its marker among the dynamic-import entries, or null", () => {
    const dir = FIXTURES + "map-ok/";
    const entries = loadableEntries([...readLoadableManifests(dir), ...readLoadableManifests(dir)]);
    expect(entries).toHaveLength(2);
    const readText = (f: string) => readFileSync(dir + f, "utf8");
    expect(mapIslandFiles(entries, readText)).toEqual({ js: ["static/chunks/island.js"], css: ["static/chunks/island.css"] });
    expect(mapIslandFiles(entries.filter((e: string[]) => !e.includes("static/chunks/island.js")), readText)).toBeNull();
  });

  it("passes a build whose island is lazy and fails one whose first-load JS holds it", () => {
    const ok = runCheck("map-ok");
    expect(ok.status, ok.stdout + ok.stderr).toBe(0);
    expect(ok.stdout).toMatch(/ok {3}Map_Home +\/ +0\.\d KB gzip first-load JS, limit 170 KB/);
    expect(ok.stdout).toMatch(/-- {3}Map_Record +\/record\/manhattan\/\[slug\] +not present/);
    expect(ok.stdout).toMatch(/ok {3}Map_Chunk JS +0\.\d KB gzip, limit 300 KB/);
    expect(ok.stdout).toMatch(/ok {3}Map_Chunk CSS 0\.\d KB gzip, limit 12 KB/);
    const leak = runCheck("map-leak");
    expect(leak.status).toBe(1);
    expect(leak.stdout).toContain("FAIL MapLibre code in the first-load JS of /: static/chunks/island.js");
  });
});

describe("budget-check Map_Engine worker rule (nyc-map task 5.9)", () => {
  it("passes a worker at the 160 KB limit and fails one byte over, printing each size with its limit", () => {
    expect(MAP_WORKER_LIMIT_KB).toBe(160);
    const at = mapWorkerCheck([{ name: "maplibre-gl-worker-6.18.0.js", bytes: 160_000 }]);
    expect(at.failed).toBe(false);
    expect(at.lines).toEqual([
      "ok   Map_Engine worker 160.0 KB gzip, limit 160 KB (/map-engine/maplibre-gl-worker-6.18.0.js; separate file, not in the Map_Chunk sum)",
    ]);
    const over = mapWorkerCheck([
      { name: "a.js", bytes: 1000 },
      { name: "b.js", bytes: 160_001 },
    ]);
    expect(over.failed).toBe(true);
    expect(over.lines.map((l: string) => l.slice(0, 4))).toEqual(["ok  ", "FAIL"]);
  });

  it("does not fail when no worker has been copied yet", () => {
    expect(mapWorkerCheck([]).failed).toBe(false);
  });
});


// nyc-map task 6.17: the Map_Data and glyph budgets (Req 54.1, 54.4).
describe("Map_Data and glyph budgets", () => {
  const big = (n: number) => Buffer.from(JSON.stringify({ features: Array.from({ length: n }, (_, i) => ({ n: `W ${i}th St ${Math.sin(i)}` })) }));
  it("passes sets within their gzip limits and fails a missing or oversized one", () => {
    const ok = mapDataCheck({ sets: [{ set: "vanished", file: "vanished.0123abcd.json", bytes: big(10) }], glyphs: [] });
    expect(ok.failed).toBe(false);
    expect(ok.lines[0]).toMatch(/^ok {3}Map_Data vanished .* limit 20 KiB/);
    let x = 12345;
    const random = Buffer.from(Array.from({ length: (MAP_DATA_LIMITS_KIB.vanished + 5) * 1024 }, () => ((x = (Math.imul(x, 1103515245) + 12345) >>> 0) >>> 24)));
    expect(mapDataCheck({ sets: [{ set: "vanished", file: "v", bytes: random }], glyphs: [] }).failed).toBe(true);
    expect(mapDataCheck({ sets: [{ set: "streets", file: "s", bytes: null }], glyphs: [] }).failed).toBe(true);
  });
  it("limits glyph files to 120 KiB and four stacks", () => {
    const g = (stack: string, n: number) => ({ stack, bytes: Buffer.alloc(n) });
    expect(mapDataCheck({ sets: [], glyphs: [g("a.0", 1000), g("b.0", 1000)] }).failed).toBe(false);
    expect(mapDataCheck({ sets: [], glyphs: [g("a.0", 121 * 1024)] }).failed).toBe(true);
    expect(mapDataCheck({ sets: [], glyphs: ["a", "b", "c", "d", "e"].map((s) => g(s, 10)) }).failed).toBe(true);
  });
  it("fails when a bundle holds Map_Data or glyph content", () => {
    const data = big(200);
    const glyph = Buffer.from(Array.from({ length: 400 }, (_, i) => (i * 31) % 256));
    const input = { sets: [{ set: "streets", file: "s", bytes: data }], glyphs: [{ stack: "p.0", bytes: glyph }] };
    expect(embeddedMapData(input, [{ file: "a.js", text: "console.log(1)" }]).failed).toBe(false);
    const text = data.toString("utf8");
    expect(embeddedMapData(input, [{ file: "b.js", text: `x=${text}` }]).failed).toBe(true);
    const mid = glyph.subarray(200, 248).toString("base64");
    expect(embeddedMapData(input, [{ file: "c.js", text: `x="${mid}"` }]).failed).toBe(true);
  });
});
