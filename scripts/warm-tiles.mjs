#!/usr/bin/env node
// Tile warm-up after a deploy (nyc-map task 25.6, 1 Dec 2026).
//
//   node scripts/warm-tiles.mjs https://previous-occupants.vercel.app
//
// A new Vercel deployment starts with an empty CDN cache for the Tile_Proxy, and a first tile costs about 1.5 s
// (the NYC tile service plus the Tone_Map), so the first visitor after a deploy watched the map fill in slowly. This
// asks once for every 1951 tile of the first views a visitor sees, so the CDN holds them before anyone looks:
//   - the Home_Camera of each Viewport class (desktop 1440 x 900, phone 390 x 844), at the levels MapLibre draws there;
//   - one zoom out from each;
//   - the whole city at the zoom-out limit (`surveyMinZoom`).
// The Tone_Version comes from the live page itself (the `toneVersion` prop of the map island in the HTML), so the URLs
// are exactly the ones the browser asks for (`?v=<Tone_Version>`, cached for a year). Six requests at a time, at most
// MAX_TILES in all, a generic User-Agent, nothing but GET. Free: the tiles come from the NYC GeoServer Tile Services
// through our own Tile_Proxy, which holds the key; this script never sees it.
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const appRequire = createRequire(path.join(REPO, "app", "package.json"));
const { tsImport } = await import(pathToFileURL(appRequire.resolve("tsx/esm/api")).href);
const appModule = (rel) => tsImport(pathToFileURL(path.join(REPO, "app", "src", rel)).href, import.meta.url);

export const MAX_TILES = 400;
export const CONCURRENCY = 6;
const UA = "tile-warm/1.0";

/** The 1951 tiles of the first views, deduplicated, sorted by z, x, y. */
export async function warmPlan() {
  const camera = await appModule("lib/map/camera.ts");
  const options = await appModule("lib/map/mapOptions.ts");
  const bounds = await appModule("lib/tiles/bounds.ts");
  const keys = new Set();
  for (const c of ["desktop", "mobile"]) {
    const v = camera.VIEWPORTS[c];
    const home = camera.HOME_CAMERA[c];
    const pad = camera.homePadding(v);
    const city = (b) => ({ lon: (b[0] + b[2]) / 2, lat: (b[1] + b[3]) / 2 });
    const minZoom = options.surveyMinZoom("1951", v);
    const views = [home, { ...home, zoom: Math.max(minZoom, home.zoom - 1) }, { ...city(bounds.CITY_TILE_BOUNDS), zoom: minZoom }];
    for (const cam of views) {
      for (const t of camera.tilesForCamera(cam, v, camera.tileLevelsFor(cam.zoom), pad, bounds.CITY_TILE_BOUNDS)) keys.add(`${t.z}/${t.x}/${t.y}`);
    }
  }
  return [...keys].map((k) => k.split("/").map(Number)).sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]);
}

/** The Tone_Version the live page hands its map island. */
export async function liveToneVersion(base) {
  const res = await fetch(new URL("/", base), { headers: { "User-Agent": UA } });
  if (!res.ok) throw new Error(`warm-tiles: ${base} answered ${res.status}`);
  const html = await res.text();
  const m = /toneVersion\\?"\s*:\s*\\?"([0-9a-f]{8})/.exec(html);
  if (!m) throw new Error("warm-tiles: no toneVersion in the page");
  return m[1];
}

async function main() {
  const base = process.argv[2];
  if (!base || !/^https?:\/\/[^/]+\/?$/.test(base)) {
    console.error("usage: node scripts/warm-tiles.mjs <origin, e.g. https://previous-occupants.vercel.app>");
    process.exit(2);
  }
  const v = await liveToneVersion(base);
  const plan = (await warmPlan()).slice(0, MAX_TILES);
  const t0 = Date.now();
  const tally = { hit: 0, miss: 0, other: 0, failed: 0 };
  let next = 0;
  const worker = async () => {
    while (next < plan.length) {
      const [z, x, y] = plan[next++];
      try {
        const res = await fetch(new URL(`/api/tiles/1951/${z}/${x}/${y}?v=${v}`, base), { headers: { "User-Agent": UA } });
        await res.arrayBuffer();
        const cache = (res.headers.get("x-vercel-cache") ?? "").toUpperCase();
        if (!res.ok) tally.failed++;
        else if (cache === "HIT") tally.hit++;
        else if (cache === "MISS") tally.miss++;
        else tally.other++;
      } catch {
        tally.failed++;
      }
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  console.log(`warm-tiles: ${plan.length} tiles of Tone_Version ${v} in ${((Date.now() - t0) / 1000).toFixed(1)} s: ` +
    `${tally.miss} filled, ${tally.hit} already cached, ${tally.other} uncached answers, ${tally.failed} failed`);
  if (tally.failed > 0) process.exitCode = 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await main();
