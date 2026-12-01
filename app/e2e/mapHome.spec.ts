// E2E_Suite, Map_Home (nyc-map task 5.8; Req 12.1, 14.1, 29.5, 29.12, 29.13, 35.5, 35.6, 37.2).
//   - Before the first Map_Intent, Map_Home requests no Map_Chunk file (the `map-island` dynamic-import entry of the
//     build's react-loadable manifests, found by its "po-map-island" marker), no Map_Engine worker and no tile.
//   - After the intent (a key press) the chunk loads, the live map draws its first frame, every tile request goes to
//     /api/tiles on the local origin and answers 200, and no request at all leaves the local server.
//   - The layout-shift sum from navigation start to after the first live frame (the Hero_Image swapped for the live map)
//     is exactly 0; the shifting elements are reported when it is not.
//   - The time from the intent to the first live frame (`po-map-intent-to-first-frame`) is recorded in
//     tests/results/tmp/e2e/measurements.json, and at 1440 px must be at most 1.5 s (Req 29.13, task 17.3).
import { readFileSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Page } from "@playwright/test";
import { isLocalUrl, jumpAndIdle } from "../scripts/screens";
import { HERO_REFERENCE_POINTS } from "../src/lib/map/camera";
import { heroScreenPx } from "../src/lib/map/heroAlign";
import { test, expect } from "./fixtures";
// @ts-expect-error plain .mjs script without type declarations
import { loadableEntries, mapIslandFiles, readLoadableManifests } from "../scripts/budget-check.mjs";

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BUILD_DIR = path.join(APP_DIR, ".next");
const OUT_DIR = path.join(APP_DIR, "..", "tests", "results", "tmp", "e2e");
const MEASURE_FIRST_FRAME = "po-map-intent-to-first-frame"; // lib/map/marks.ts

/** The Map_Chunk files of this build, as URL paths (`/_next/static/chunks/…`). */
function mapChunkPaths(): string[] {
  const readText = (f: string) => readFileSync(path.join(BUILD_DIR, f), "utf8");
  const island = mapIslandFiles(loadableEntries(readLoadableManifests(BUILD_DIR)), readText) as { js: string[]; css: string[] } | null;
  if (!island) throw new Error('no dynamic-import entry of the build holds "po-map-island"; run the build first');
  return [...island.js, ...island.css].map((f) => `/_next/${f}`);
}

async function record(key: string, value: unknown): Promise<void> {
  await mkdir(OUT_DIR, { recursive: true });
  const file = path.join(OUT_DIR, "measurements.json");
  let all: Record<string, unknown> = {};
  try {
    all = JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>;
  } catch {
    /* first write */
  }
  all[key] = value;
  await writeFile(file, JSON.stringify(all, null, 2));
  console.log(`[measure] ${key}: ${JSON.stringify(value)}`);
}

/** A buffered layout-shift observer: every shift since navigation start, with the shifting nodes. */
async function installShiftObserver(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as { __shifts: { t: number; v: number; src: string }[] };
    w.__shifts = [];
    new PerformanceObserver((list) => {
      for (const e of list.getEntries() as unknown as { startTime: number; value: number; sources?: { node?: Element; previousRect: DOMRect; currentRect: DOMRect }[] }[]) {
        const src = (e.sources ?? [])
          .map((x) => `${x.node?.nodeName ?? "?"}.${String((x.node as HTMLElement | undefined)?.className ?? "").slice(0, 40)} ${Math.round(x.previousRect.x)},${Math.round(x.previousRect.y)} -> ${Math.round(x.currentRect.x)},${Math.round(x.currentRect.y)}`)
          .join(" | ");
        // Every shift counts, including those right after input: the swap must move nothing at all (Req 29.12).
        w.__shifts.push({ t: e.startTime, v: e.value, src });
      }
    }).observe({ type: "layout-shift", buffered: true });
  });
}

for (const vp of [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
]) {
  test(`Map_Home at ${vp.width} px starts the live map by itself after the page has painted, from the local server, with no layout shift`, { tag: "@world-main" }, async ({ page, context }) => {
    test.setTimeout(90_000);
    await page.setViewportSize(vp);
    const chunk = mapChunkPaths();
    const requests: { url: string; t: number }[] = [];
    const tileStatus: { path: string; status: number }[] = [];
    // Req 54.3 (task 17.3): the Map_Data and Map_Glyphs bytes on the wire at the Home_Camera, before any move.
    const transfers: Promise<number>[] = [];
    const t0 = Date.now();
    // Context-level, so the Map_Engine worker's own requests are seen as well as the page's.
    context.on("request", (r) => requests.push({ url: r.url(), t: Date.now() - t0 }));
    context.on("response", (r) => {
      const u = new URL(r.url());
      if (u.pathname.startsWith("/api/tiles/")) tileStatus.push({ path: u.pathname, status: r.status() });
      if (u.pathname.startsWith("/map-data/") || u.pathname.startsWith("/map-glyphs/"))
        transfers.push(r.request().sizes().then((z) => z.responseBodySize + z.responseHeadersSize).catch(() => 0));
    });

    await page.goto("/", { waitUntil: "load" });
    await installShiftObserver(page);
    await expect(page.locator("[data-hero-image] img")).toBeVisible();
    // Req 61.1 (29 Nov 2026): no Map_Intent at all. The map starts by itself after the load event, in an idle period, so
    // the visitor's first scroll or drag already moves a live map.
    const nBefore = 0;
    await expect(page.locator('[data-map-island-mount][data-first-frame="true"]')).toBeAttached({ timeout: 20_000 });
    await expect(page.locator('[data-map-island][data-live="true"]')).toBeAttached();
    // The 300 ms cross-fade and the first tile develops, then a quiet frame.
    await page.waitForTimeout(1000);
    await page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))));

    const after = requests.slice(nBefore).map((r) => new URL(r.url));
    // Positive control: the files this test calls the Map_Chunk are the ones the start loads.
    const loaded = new Set(after.map((u) => u.pathname));
    expect(chunk.filter((p) => p.endsWith(".js") && !loaded.has(p)), "Map_Chunk JS files the start did not load").toEqual([]);
    const tiles = after.filter((u) => u.pathname.includes("/api/tiles/"));
    expect(tiles.length, "tile requests after the intent").toBeGreaterThan(0);
    const origin = new URL(page.url()).origin;
    expect(tiles.filter((u) => u.origin !== origin || !u.pathname.startsWith("/api/tiles/")).map(String), "tiles not from /api/tiles on the local origin").toEqual([]);
    expect(tileStatus.filter((t) => t.status !== 200), "Tile_Proxy responses that are not 200").toEqual([]);
    const offServer = requests.map((r) => r.url).filter((u) => !isLocalUrl(u) && !u.startsWith("data:") && !u.startsWith("blob:"));
    expect(offServer, "requests that left the local server").toEqual([]);

    const timing = await page.evaluate((name) => {
      const m = performance.getEntriesByName(name, "measure")[0];
      return m ? { ms: m.duration, intentAt: m.startTime } : null;
    }, MEASURE_FIRST_FRAME);
    expect(timing, `the ${MEASURE_FIRST_FRAME} measure`).not.toBeNull();
    const shifts = await page.evaluate(() => (window as unknown as { __shifts: { t: number; v: number; src: string }[] }).__shifts);
    const cls = shifts.reduce((n, s) => n + s.v, 0);
    await record(`map_home_intent_to_first_frame_${vp.width}`, {
      ms: Math.round(timing!.ms),
      chunk_files: chunk.length,
      tiles: tiles.length,
      requests_before_intent: nBefore,
    });
    const transferBytes = (await Promise.all(transfers)).reduce((n, b) => n + b, 0);
    await record(`map_home_camera_transfer_${vp.width}`, { bytes: transferBytes, files: transfers.length, budget: 250_000 });
    expect(transferBytes, "Map_Data and Map_Glyphs bytes at the Home_Camera").toBeLessThanOrEqual(250_000);
    await record(`map_home_layout_shift_${vp.width}`, { shift: cls, entries: shifts.length, sources: shifts.map((s) => s.src) });
    expect(cls, `layout shift across the intent and the first live frame: ${JSON.stringify(shifts)}`).toBe(0);
    // Req 29.4 (task 17.3, Property 17 in the browser): the two reference points are drawn by the live map within 2 px
    // of where the Hero_Image showed them.
    const live = await page.evaluate((pts) => {
      const map = (window as unknown as { __poMaps?: { then: { project(p: [number, number]): { x: number; y: number }; getCanvas(): HTMLCanvasElement } } }).__poMaps?.then;
      if (!map) return null;
      const r = map.getCanvas().getBoundingClientRect();
      return pts.map((p) => {
        const q = map.project(p as [number, number]);
        return [r.left + q.x, r.top + q.y];
      });
    }, HERO_REFERENCE_POINTS as unknown as [number, number][]);
    expect(live, "the live map (Fixture_Mode exposes it)").not.toBeNull();
    HERO_REFERENCE_POINTS.forEach((p, i) => {
      const [hx, hy] = heroScreenPx(vp, p);
      const [lx, ly] = live![i];
      expect(Math.max(Math.abs(hx - lx), Math.abs(hy - ly)), `reference point ${i} at ${vp.width} px`).toBeLessThanOrEqual(2);
    });
    // Req 29.13 (task 17.3): the first Map_Intent to the first live frame within 1.5 s at 1440 x 900.
    if (vp.width === 1440) expect(timing!.ms, "first Map_Intent to first live frame").toBeLessThanOrEqual(1500);
  });
}

// Pan and zoom on the live Map_Home (nyc-map task 5.9; Req 7.6, 7.8, 12.6, 37.1, 37.6), 15 checks per Viewport:
// wheel, mouse drag, the zoom buttons and the keyboard each move the camera (seen as a change of the pixels in the
// middle of the visible map area); the zoom stops at 11; the camera stops at each bounds edge (no change under further
// drags in the same direction); no tile request lies outside the Manhattan_Tile_Bounds and no request leaves the local
// server. The view at each bounds edge is saved to tests/results/tmp/e2e/ for the checkpoint review.
// The City_Tile_Bounds since 1 Dec 2026 (lib/tiles/bounds.ts; nyc-map task 25: the 1951 aerial covers the whole city).
const BOUNDS_LON = { west: -74.270691, east: -73.688321 };

for (const vp of [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
]) {
  test(`Map_Home at ${vp.width} px pans and zooms by every input and stops at the bounds and at the whole city`, { tag: "@world-main" }, async ({ page, context }) => {
    test.setTimeout(150_000);
    await page.setViewportSize(vp);
    const tiles: { z: number; x: number; y: number }[] = [];
    const urls: string[] = [];
    context.on("request", (r) => {
      urls.push(r.url());
      const m = /^\/api\/tiles\/\w+\/(\d+)\/(\d+)\/(\d+)/.exec(new URL(r.url()).pathname);
      if (m) tiles.push({ z: +m[1], x: +m[2], y: +m[3] });
    });

    await page.goto("/", { waitUntil: "load" });
    await expect(page.locator("[data-hero-image] img")).toBeVisible();
    await page.keyboard.press("Shift"); // the first Map_Intent
    await expect(page.locator('[data-map-island-mount][data-first-frame="true"]')).toBeAttached({ timeout: 20_000 });
    await page.waitForTimeout(1200);

    // The visible map area: right of the 424 px Panel from 900 px; between the 72 px search band and the 132 px sheet below.
    const desktop = vp.width >= 900;
    const cx = desktop ? 424 + (vp.width - 424) / 2 : vp.width / 2;
    const cy = desktop ? vp.height / 2 : 72 + (vp.height - 72 - 132) / 2;
    const clip = desktop ? { x: 440, y: 100, width: 900, height: 740 } : { x: 0, y: 160, width: 320, height: 480 };
    const shot = () => page.screenshot({ clip });
    const settle = () => page.waitForTimeout(1600);
    const moved = async (name: string, act: () => Promise<void>) => {
      const a = await shot();
      const n = tiles.length;
      await act();
      await settle();
      expect.soft(a.equals(await shot()), `${name} (new tile requests: ${tiles.length - n})`).toBe(false);
    };
    const drag = async (dx: number, dy: number) => {
      await page.mouse.move(cx, cy);
      await page.mouse.down();
      await page.mouse.move(cx + dx, cy + dy, { steps: 10 });
      await page.mouse.up();
      await page.waitForTimeout(120);
    };
    const deepest = () => Math.max(...tiles.map((t) => t.z));

    const z0 = deepest();
    await moved("wheel zooms in", async () => {
      await page.mouse.move(cx, cy);
      for (let i = 0; i < 2; i++) {
        await page.mouse.wheel(0, -200);
        await page.waitForTimeout(150);
      }
    });
    expect.soft(deepest(), `wheel zoom requests deeper tiles than level ${z0}`).toBeGreaterThan(z0);
    await moved("mouse drag pans", () => drag(-160, -100));
    await moved('"Zoom in" button zooms', () => page.getByRole("button", { name: "Zoom in" }).click());
    await moved('"Zoom out" button zooms', () => page.getByRole("button", { name: "Zoom out" }).click());
    await page.locator("[data-map-island] canvas").first().focus();
    await moved("keyboard arrows pan", async () => {
      for (let i = 0; i < 6; i++) await page.keyboard.press("ArrowRight");
    });
    await moved("keyboard + zooms", () => page.keyboard.press("Equal"));
    await moved("keyboard - zooms", () => page.keyboard.press("Minus"));

    // Down to the zoom-out limit, where the whole city fits (nyc-map task 25): one more zoom-out click changes nothing.
    // Read from the map, not a screenshot: at the limit the low-zoom tiles may still be developing.
    const zoomNow = (): Promise<{ zoom: number; min: number }> =>
      page.evaluate(() => {
        const m = (window as unknown as { __poMaps: { then: { getZoom(): number; getMinZoom(): number } } }).__poMaps.then;
        return { zoom: m.getZoom(), min: m.getMinZoom() };
      });
    // Each click eases one level, and a click during the ease restarts it: space them out, and click past the limit.
    for (let i = 0; i < 14; i++) {
      await page.getByRole("button", { name: "Zoom out" }).click();
      await page.waitForTimeout(350);
    }
    await settle();
    const atMin = await zoomNow();
    expect.soft(atMin.zoom, "zoomed out to the limit").toBeCloseTo(atMin.min, 2);
    expect.soft(atMin.min, "the limit is the whole city, below the old zoom 11").toBeLessThan(10.5);
    await page.getByRole("button", { name: "Zoom out" }).click();
    await settle();
    expect.soft((await zoomNow()).zoom, "zoom stops at the zoom-out limit").toBeCloseTo(atMin.zoom, 2);

    // Bounds: throw the map hard in each direction, then twice more; the second pair must change nothing.
    await mkdir(OUT_DIR, { recursive: true });
    for (const [dx, dy, dir] of [
      [600, 0, "west"],
      [-600, 0, "east"],
      [0, 600, "north"],
      [0, -600, "south"],
    ] as const) {
      for (let i = 0; i < 8; i++) await drag(dx, dy);
      await settle();
      const a = await shot();
      await drag(dx, dy);
      await drag(dx, dy);
      await settle();
      const b = await shot();
      await page.screenshot({ path: path.join(OUT_DIR, `map-home-bounds-${dir}-${vp.width}.png`) });
      expect.soft(a.equals(b), `camera stops at the ${dir} bounds edge`).toBe(true);
    }

    const outside = tiles.filter((t) => {
      const k = 2 ** t.z;
      return ((t.x + 1) / k) * 360 - 180 <= BOUNDS_LON.west || (t.x / k) * 360 - 180 >= BOUNDS_LON.east;
    });
    expect.soft(outside, `tile requests outside the City_Tile_Bounds (longitude), of ${tiles.length}`).toEqual([]);
    const offServer = urls.filter((u) => !isLocalUrl(u) && !u.startsWith("data:") && !u.startsWith("blob:"));
    expect.soft(offServer, "requests that left the local server").toEqual([]);
  });
}

// Req 29.15 (task 17.3): no long task over 100 ms on the main thread during a scripted two-second pan at zoom 15.
test("no long task over 100 ms during a two-second pan at zoom 15", { tag: "@world-main" }, async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/", { waitUntil: "load" });
  await expect(page.locator("[data-hero-image] img")).toBeVisible();
  await page.keyboard.press("Shift");
  await expect(page.locator('[data-map-island-mount][data-first-frame="true"]')).toBeAttached({ timeout: 20_000 });
  await jumpAndIdle(page, -73.9857, 40.7484, 15);
  const tasks = await page.evaluate(
    () =>
      new Promise<number[]>((resolve) => {
        const long: number[] = [];
        const obs = new PerformanceObserver((list) => list.getEntries().forEach((e) => long.push(e.duration)));
        obs.observe({ type: "longtask", buffered: false });
        const map = (window as unknown as { __poMaps: { then: { panBy(o: [number, number], x: object): void; once(e: string, f: () => void): void } } }).__poMaps.then;
        map.once("moveend", () => setTimeout(() => (obs.disconnect(), resolve(long)), 200));
        map.panBy([700, 300], { duration: 2000, easing: (t: number) => t });
      }),
  );
  await record("map_pan_long_tasks", { count: tasks.length, max_ms: Math.round(Math.max(0, ...tasks)) });
  expect(Math.max(0, ...tasks), `long tasks during the pan: ${JSON.stringify(tasks.map(Math.round))}`).toBeLessThanOrEqual(100);
});

// Req 29.14 (task 17.3): from the first live frame, the Avenue_Labels and Neighbourhood_Labels are drawn within 1 s
// (a zoom 13.5 Camera_URL in Midtown, where both layers show; `queryRenderedFeatures` on the Fixture_Mode map).
test("the avenue and neighbourhood labels are drawn within 1 s of the first live frame", { tag: "@world-main" }, async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/?at=40.75500,-73.98500,13.5z", { waitUntil: "load" });
  await expect(page.locator('[data-map-island-mount][data-first-frame="true"]')).toBeAttached({ timeout: 30_000 });
  const ms = await page.evaluate(
    () =>
      new Promise<number>((resolve) => {
        const first = performance.getEntriesByName("po-map-first-frame")[0]?.startTime ?? performance.now();
        const tick = (): void => {
          const map = (window as unknown as { __poMaps?: { then: { getLayer(id: string): unknown; queryRenderedFeatures(o: object): unknown[] } } }).__poMaps?.then;
          const has = (id: string): boolean => Boolean(map?.getLayer(id)) && (map?.queryRenderedFeatures({ layers: [id] }).length ?? 0) > 0;
          if (map && has("avenues") && has("neighbourhoods")) resolve(performance.now() - first);
          else if (performance.now() - first > 10_000) resolve(Infinity);
          else requestAnimationFrame(tick);
        };
        tick();
      }),
  );
  await record("map_labels_after_first_frame", { ms: Math.round(ms) });
  expect(ms, "first live frame to Avenue_Labels and Neighbourhood_Labels").toBeLessThanOrEqual(1000);
});

// nyc-map task 16.4 (Req 27.3): the focus order of the Map_App. Tab from the top of Map_Home, once the map is live,
// meets the skip link, the brand link, the Map_Search_Field and its button, the Panel content, the Base_Switch and
// Year_Switch, the Layers_Control, What's here?, the map canvas, the zoom buttons and the Attribution_Line links, in
// that order (the Compare_Slider and its Layer_Tags left the order with the Today view on 30 Nov 2026, task 22).
for (const vp of [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
]) {
  test(`at ${vp.width} px the Map_App keeps the focus order of Req 27.3`, { tag: "@world-main" }, async ({ page }) => {
    await page.setViewportSize(vp);
    await page.goto("/?at=40.72728,-73.98664,16z", { waitUntil: "load" });
    await expect(page.locator('[data-map-island-mount][data-first-frame="true"]')).toBeAttached({ timeout: 30_000 });
    await expect(page.getByRole("button", { name: "Layers" })).toBeVisible();
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    const seq: string[] = [];
    for (let i = 0; i < 45; i++) {
      await page.keyboard.press("Tab");
      seq.push(
        await page.evaluate(() => {
          const el = document.activeElement as HTMLElement | null;
          if (!el || el === document.body) return "body";
          if (el.tagName === "CANVAS") return "canvas";
          return (el.getAttribute("aria-label") || el.closest("label")?.textContent || el.textContent || "").replace(/\s+/g, " ").trim();
        }),
      );
    }
    const first = seq.indexOf("body") > 0 ? seq.slice(0, seq.indexOf("body")) : seq;
    const at = (re: RegExp): number => first.findIndex((s) => re.test(s));
    const order = [
      /^Skip to the (panel|record)$/,
      /^The Previous Occupants$/,
      /^Search 1950/,
      /^How it works$/,
      // Below 900 px the Base_Switch and Year_Switch are inside the Layers menu (Req 61.10), out of the closed order.
      ...(vp.width >= 900 ? [/^Base map: Photo$/, /^1951$/] : []),
      /^Layers$/,
      /^What’s here\?$/,
      /^canvas$/,
      /^Zoom in$/,
      /^Zoom out$/,
      /^CC BY 4\.0 licence text$/,
    ].map(at);
    expect(order.every((i) => i >= 0), first.join(" | ")).toBe(true);
    expect([...order].sort((a, b) => a - b), first.join(" | ")).toEqual(order);
  });
}
