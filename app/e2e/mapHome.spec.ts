// E2E_Suite, Map_Home (nyc-map task 5.8; Req 12.1, 14.1, 29.5, 29.12, 29.13, 35.5, 35.6, 37.2).
//   - Before the first Map_Intent, Map_Home requests no Map_Chunk file (the `map-island` dynamic-import entry of the
//     build's react-loadable manifests, found by its "po-map-island" marker), no Map_Engine worker and no tile.
//   - After the intent (a key press) the chunk loads, the live map draws its first frame, every tile request goes to
//     /api/tiles on the local origin and answers 200, and no request at all leaves the local server.
//   - The layout-shift sum from navigation start to after the first live frame (the Hero_Image swapped for the live map)
//     is exactly 0; the shifting elements are reported when it is not.
//   - The time from the intent to the first live frame (`po-map-intent-to-first-frame`) is recorded in
//     tests/results/tmp/e2e/measurements.json for the checkpoint (its 1.5 s floor, Req 29.13, comes with task 17.x).
import { readFileSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Page } from "@playwright/test";
import { isLocalUrl } from "../scripts/screens";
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
  test(`Map_Home at ${vp.width} px loads the map island only on the first Map_Intent, from the local server, with no layout shift`, { tag: "@world-main" }, async ({ page, context }) => {
    test.setTimeout(90_000);
    await page.setViewportSize(vp);
    const chunk = mapChunkPaths();
    const requests: { url: string; t: number }[] = [];
    const tileStatus: { path: string; status: number }[] = [];
    const t0 = Date.now();
    // Context-level, so the Map_Engine worker's own requests are seen as well as the page's.
    context.on("request", (r) => requests.push({ url: r.url(), t: Date.now() - t0 }));
    context.on("response", (r) => {
      const u = new URL(r.url());
      if (u.pathname.startsWith("/api/tiles/")) tileStatus.push({ path: u.pathname, status: r.status() });
    });

    await page.goto("/", { waitUntil: "load" });
    await installShiftObserver(page);
    await expect(page.locator("[data-hero-image] img")).toBeVisible();
    // An untouched Home: give any eager import time to show itself, then check nothing of the map was asked for.
    await page.waitForTimeout(1500);
    await expect(page.locator("[data-map-island-loader]")).toHaveAttribute("data-map-island-loader", "idle");
    await expect(page.locator("[data-map-island]")).toHaveCount(0);
    const before = requests.map((r) => new URL(r.url).pathname);
    expect(before.filter((p) => chunk.includes(p)), "Map_Chunk files requested before the first Map_Intent").toEqual([]);
    expect(before.filter((p) => p.startsWith("/map-engine/") || p.startsWith("/api/tiles/")), "map worker or tiles before the intent").toEqual([]);
    const nBefore = requests.length;

    // The first Map_Intent: any key press (Req 29.5). Shift types nothing and scrolls nothing.
    await page.keyboard.press("Shift");
    await expect(page.locator('[data-map-island-mount][data-first-frame="true"]')).toBeAttached({ timeout: 20_000 });
    await expect(page.locator('[data-map-island][data-live="true"]')).toBeAttached();
    // The 300 ms cross-fade and the first tile develops, then a quiet frame.
    await page.waitForTimeout(1000);
    await page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))));

    const after = requests.slice(nBefore).map((r) => new URL(r.url));
    // Positive control: the files this test calls the Map_Chunk are the ones the intent loads.
    const loaded = new Set(after.map((u) => u.pathname));
    expect(chunk.filter((p) => p.endsWith(".js") && !loaded.has(p)), "Map_Chunk JS files the intent did not load").toEqual([]);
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
    await record(`map_home_layout_shift_${vp.width}`, { shift: cls, entries: shifts.length, sources: shifts.map((s) => s.src) });
    expect(cls, `layout shift across the intent and the first live frame: ${JSON.stringify(shifts)}`).toBe(0);
  });
}
