#!/usr/bin/env node
// Budget_Check (experience spec, Req 27.1, 27.2, 27.6).
// Sums the gzipped first-load JavaScript of Home and of the Record_Page from the production build output
// in .next. Needs `next build` to have run (the READER_FIXTURES=1 build is fine). No network, no API key.
// "First-load JS" means what the target browser (Chromium) downloads. Scripts marked `noModule` (Next's legacy
// polyfill chunk) are never fetched by Chromium, so they are excluded from the sum, as in Next's own build report.
// Besides `noModule` scripts, only the Suggestion_Index data (/suggest/*.json) is excluded. Nothing else is.
// The output prints the excluded noModule chunks. Limits are fixed: Home 170 KB, Record 170 KB (gzip, KB = 1000 B).
// Exit 0 when both pages are within budget, 1 when one is over, 2 when the build output is unusable.
// nyc-map Req 5.2: it also prints each Record_Page first-load chunk (name, gzip size) and exits 1 when a chunk holds
// the code of a lazy answer or state screen (LAZY_SCREEN_MARKERS). `--build-dir <dir>` reads another build copy.
// nyc-map Req 7.4, 29.6, 29.7 (task 5.7): the `(map)` pages (the `/(map)/…/page` keys of app-path-routes-manifest.json)
// Map_Home `/`, Map_Record `/record/manhattan/[slug]` and Map_Exhibition `/erased/san-juan-hill` at 170 KB each (a
// route not yet in the group prints "not present"); no route's first-load JS may hold MapLibre code (MAPLIBRE_MARKERS)
// or a Map_Chunk file; the Map_Chunk (the dynamic-import entry of react-loadable-manifest.json whose JS holds
// MAP_ISLAND_MARKER) at 300 KB JS and 12 KB CSS. With a (map) page built, a Map_Chunk that cannot be found fails.
// The Map_Engine worker in public/map-engine has its own limit, MAP_WORKER_LIMIT_KB (160 KB gzip, nyc-map task 5.9).
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

// KB = 1000 bytes, the unit `next build` reports. Stricter than 1024.
export const KB = 1000;

export const PAGES = [
  { name: "Home", route: "/", limitKB: 170 },
  { name: "Record", route: "/record/[city]/[slug]", limitKB: 170, listChunks: true },
];

/** A chunk counts toward first-load JS only when it is a script and not the Suggestion_Index data (Req 27.1). */
export function isCountedChunk(file) {
  const clean = file.split("?")[0];
  return clean.endsWith(".js") && !clean.includes("/suggest/") && !clean.startsWith("suggest/");
}

/** Script files that carry the `noModule` attribute in an HTML document (paths as in the src attribute). */
export function noModuleScripts(html) {
  const files = [];
  for (const tag of html.match(/<script\b[^>]*>/gi) ?? []) {
    if (!/\snomodule\b/i.test(tag)) continue;
    const src = /\ssrc="([^"]+)"/i.exec(tag);
    if (src) files.push(src[1]);
  }
  return files;
}

function normalise(raw) {
  return raw.replace(/^\.?\/?(_next|\.next)\//, "").replace(/^\//, "");
}

/** Unique, counted chunk paths (relative to .next, no leading "/_next/"), in first-seen order. */
export function uniqueChunks(lists, excluded = []) {
  const skip = new Set(excluded.map((raw) => normalise(raw)));
  const seen = new Set();
  for (const list of lists) {
    for (const raw of list) {
      const file = normalise(raw);
      if (isCountedChunk(file) && !skip.has(file)) seen.add(file);
    }
  }
  return [...seen];
}

/** Sum of the gzip sizes in bytes. `gzipBytes(file)` returns the gzip size of one chunk. A shared chunk counts once. */
export function sumGzipBytes(lists, gzipBytes, excluded = []) {
  return uniqueChunks(lists, excluded).reduce((total, file) => total + gzipBytes(file), 0);
}

/**
 * The answer and state screens that must stay out of the Record_Page first-load JS (nyc-map Req 5.1, 5.2), each
 * with the stable marker its source carries: a quoted `data-screen` literal, which survives minification. The quotes
 * matter: the bare `service-state"` also matches the unrelated `data-service-state":""`. This is the one list;
 * tests/ui/lazyScreens.test.ts checks every marker still appears in its source file.
 */
export const LAZY_SCREEN_MARKERS = [
  { component: "Not_Found_Answer", source: "src/components/answer/AnswerFrame.tsx", marker: '"not-found-answer"' },
  { component: "Partial_Answer", source: "src/components/answer/AnswerFrame.tsx", marker: '"partial-answer"' },
  { component: "Not_Placed_Screen", source: "src/components/NotPlaced/NotPlaced.tsx", marker: '"not-placed-screen"' },
  { component: "not covered screen", source: "src/components/NotCovered/NotCovered.tsx", marker: '"not-covered-screen"' },
  { component: "offline demo screen", source: "src/components/FixtureMiss/FixtureMiss.tsx", marker: '"offline-demo-screen"' },
  { component: "Service_State", source: "src/components/ServiceState/ServiceState.tsx", marker: '"service-state"' },
  { component: "Reading_Screen", source: "src/components/ReadingScreen/ReadingScreen.tsx", marker: '"reading-screen"' },
  { component: "Page_Viewer", source: "src/components/PageViewer/PageViewer.tsx", marker: '"page-viewer"' },
];

/** The lazy screens whose marker occurs in a chunk's text. */
export function screensIn(code, markers = LAZY_SCREEN_MARKERS) {
  return markers.filter((m) => code.includes(m.marker));
}

export function overBudget(bytes, limitKB) {
  return bytes > limitKB * KB;
}

/**
 * nyc-map Req 7.4, 29.6, 29.7. The three Map_App routes, each with the 170 KB first-load limit, once they are pages of
 * the `(map)` route group (`/(map)/…/page` keys of app-path-routes-manifest.json). A route not yet in the group is
 * reported as not present and is not a failure: Map_Home moves there in task 5.8, the other two in later tasks.
 */
export const MAP_ROUTES = [
  { name: "Map_Home", route: "/", limitKB: 170 },
  { name: "Map_Record", route: "/record/manhattan/[slug]", limitKB: 170 },
  { name: "Map_Exhibition", route: "/erased/san-juan-hill", limitKB: 170 },
];

/** The Map_Chunk limits (gzip, KB = 1000 B), Req 29.7. */
export const MAP_CHUNK_LIMITS = { jsKB: 300, cssKB: 12 };

/**
 * The marker literal of components/map/MapIsland.tsx (`data-map-island="po-map-island"`); it survives minification
 * and occurs in no other source file, so the dynamic-import entry whose JS holds it is the Map_Chunk.
 */
export const MAP_ISLAND_MARKER = '"po-map-island"';

/**
 * Strings of maplibre-gl's main bundle (dist/maplibre-gl.mjs) that survive minification: an error message and three
 * DOM class names the engine builds in JS. App code names some `maplibregl-*` classes in CSS only, never in JS, and a
 * chunk counts as holding Map_Engine code only when it has at least MAPLIBRE_MIN_HITS of them, so one class name in
 * app code would not trip the check and one renamed string in a MapLibre release would not blind it.
 * tests/scripts/budgetCheck.test.ts checks every marker is still in the installed maplibre-gl.mjs.
 */
export const MAPLIBRE_MARKERS = [
  "Style is not done loading",
  "maplibregl-ctrl-attrib-inner",
  "maplibregl-canvas-container",
  "maplibregl-ctrl-logo",
];
export const MAPLIBRE_MIN_HITS = 2;

/** The MapLibre markers that occur in a chunk's text. */
export function mapLibreMarkersIn(code, markers = MAPLIBRE_MARKERS) {
  return markers.filter((m) => code.includes(m));
}

/** True when a chunk's text holds Map_Engine code (at least MAPLIBRE_MIN_HITS markers). */
export function hasMapLibreCode(code) {
  return mapLibreMarkersIn(code).length >= MAPLIBRE_MIN_HITS;
}

/**
 * The `(map)` route-group pages of an app-path-routes-manifest.json object (`{"/(map)/page": "/", …}`), as a map
 * from the served route to the manifest key. Only `page` entries count; route handlers and other groups do not.
 */
export function mapGroupPages(appPathRoutes) {
  const pages = new Map();
  for (const [key, route] of Object.entries(appPathRoutes)) {
    if (key.startsWith("/(map)/") && key.endsWith("/page")) pages.set(route, key);
  }
  return pages;
}

/**
 * The dynamic-import entries of react-loadable-manifest.json objects, as unique file lists (paths relative to .next).
 * Several pages list the same import; an entry is kept once per distinct file list.
 */
export function loadableEntries(manifests) {
  const seen = new Map();
  for (const manifest of manifests) {
    for (const entry of Object.values(manifest)) {
      const files = (entry?.files ?? []).map(normalise);
      seen.set(files.join("\n"), files);
    }
  }
  return [...seen.values()];
}

/**
 * The Map_Chunk files: the JS and CSS of every dynamic-import entry with a JS file whose text holds
 * MAP_ISLAND_MARKER. `readText(file)` returns a file's text. Returns null when no entry matches.
 */
export function mapIslandFiles(entries, readText) {
  const js = new Set();
  const css = new Set();
  for (const files of entries) {
    const scripts = files.filter((f) => f.endsWith(".js"));
    if (!scripts.some((f) => readText(f).includes(MAP_ISLAND_MARKER))) continue;
    for (const f of scripts) js.add(f);
    for (const f of files.filter((f) => f.endsWith(".css"))) css.add(f);
  }
  return js.size ? { js: [...js], css: [...css] } : null;
}

/** Every react-loadable-manifest.json under `<buildDir>/server/app`, parsed. */
export function readLoadableManifests(buildDir) {
  const root = path.join(buildDir, "server/app");
  if (!existsSync(root)) return [];
  return readdirSync(root, { recursive: true })
    .filter((f) => path.basename(f) === "react-loadable-manifest.json")
    .sort()
    .map((f) => JSON.parse(readFileSync(path.join(root, f), "utf8")));
}

/** The app-path-routes-manifest.json of a build, or `{}` when the build has none. */
export function readAppPathRoutes(buildDir) {
  const file = path.join(buildDir, "app-path-routes-manifest.json");
  return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
}

/** Every route of .next/diagnostics/route-bundle-stats.json with its first-load chunk paths. */
function allRouteStats(buildDir) {
  const file = path.join(buildDir, "diagnostics/route-bundle-stats.json");
  if (!existsSync(file)) throw new Error(`missing ${file}; run \`npm run build\` first`);
  return JSON.parse(readFileSync(file, "utf8"));
}

/**
 * Chunks a route loads on first visit, as Next itself lists them in .next/diagnostics/route-bundle-stats.json
 * (shared bootstrap plus the layout and page entry chunks; the nomodule polyfill is not loaded by current browsers).
 */
export function firstLoadChunks(buildDir, page) {
  const file = path.join(buildDir, "diagnostics/route-bundle-stats.json");
  if (!existsSync(file)) throw new Error(`missing ${file}; run \`npm run build\` first`);
  const route = JSON.parse(readFileSync(file, "utf8")).find((r) => r.route === page.route);
  if (!route) throw new Error(`route ${page.route} not found in ${file}`);
  return [route.firstLoadChunkPaths];
}

/** noModule scripts in the route's prerendered HTML, when the build has one (dynamic-param routes may not). */
function noModuleChunks(buildDir, page) {
  const name = page.route === "/" ? "index" : page.route.slice(1);
  const file = path.join(buildDir, "server/app", `${name}.html`);
  return existsSync(file) ? noModuleScripts(readFileSync(file, "utf8")) : [];
}

/** `--build-dir <dir>` (test use: a copy of .next) or the app's own .next. */
function buildDirFromArgs(argv, root) {
  const i = argv.indexOf("--build-dir");
  if (i === -1) return path.join(root, ".next");
  if (!argv[i + 1]) {
    console.error("budget-check: --build-dir needs a directory");
    process.exit(2);
  }
  return path.resolve(argv[i + 1]);
}

function main() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const buildDir = buildDirFromArgs(process.argv.slice(2), root);
  if (!existsSync(path.join(buildDir, "BUILD_ID"))) {
    console.error(`budget-check: no production build in ${buildDir}. Run \`npm run build\` first.`);
    process.exit(2);
  }
  const gzipBytes = (file) => gzipSync(readFileSync(path.join(buildDir, file)), { level: 9 }).length;
  let failed = false;
  for (const page of PAGES) {
    const { bytes, excluded } = measureFirstLoad(buildDir, page, gzipBytes);
    const over = overBudget(bytes, page.limitKB);
    failed ||= over;
    console.log(`${over ? "FAIL" : "ok  "} ${page.name.padEnd(6)} ${page.route.padEnd(24)} ${(bytes / KB).toFixed(1)} KB gzip, limit ${page.limitKB} KB`);
    const skipped = excluded.reduce((n, f) => n + gzipBytes(f), 0);
    console.log(`     noModule scripts excluded from the sum: ${excluded.length} (${(skipped / KB).toFixed(1)} KB gzip; Next's route list does not include the polyfill chunk)`);
    if (page.listChunks) {
      // nyc-map Req 5.2: list the first-load chunks and fail when one carries a lazy screen's code.
      console.log(`     first-load chunks of ${page.route}:`);
      let hits = 0;
      for (const file of uniqueChunks(firstLoadChunks(buildDir, page), excluded)) {
        const found = screensIn(readFileSync(path.join(buildDir, file), "utf8"));
        console.log(`       ${found.length ? "FAIL" : "ok  "} ${file.padEnd(44)} ${(gzipBytes(file) / KB).toFixed(1).padStart(6)} KB gzip`);
        for (const s of found) {
          console.log(`            contains the ${s.component} (marker ${s.marker}, ${s.source}); it must load only when reached`);
        }
        hits += found.length;
      }
      console.log(hits
        ? `FAIL ${page.name} first-load JS contains ${hits} lazy screen(s); load them with next/dynamic (nyc-map Req 5.1, 5.2)`
        : `ok   ${page.name} first-load JS contains none of the ${LAZY_SCREEN_MARKERS.length} lazy screen markers`);
      failed ||= hits > 0;
    }
  }
  failed = mapChecks(buildDir, root, gzipBytes) || failed;
  process.exit(failed ? 1 : 0);
}

/** First-load JS bytes of a route (gzip), without the noModule scripts its HTML marks. Exits 2 on unusable output. */
function measureFirstLoad(buildDir, page, gzipBytes) {
  try {
    let excluded = noModuleChunks(buildDir, page).map(normalise).filter((f) => existsSync(path.join(buildDir, f)));
    const lists = firstLoadChunks(buildDir, page);
    const listed = new Set(lists.flat().map(normalise));
    excluded = excluded.filter((f) => listed.has(f));
    return { bytes: sumGzipBytes(lists, gzipBytes, excluded), excluded };
  } catch (err) {
    console.error(`budget-check: ${page.name} (${page.route}): ${err.message}`);
    process.exit(2);
  }
}

const kb = (bytes) => `${(bytes / KB).toFixed(1)} KB`;

/**
 * nyc-map Req 7.4, 29.6, 29.7: the Map_App routes at 170 KB, no Map_Engine code and no Map_Chunk file in the
 * first-load JS of any route, and the Map_Chunk measured on its own. Returns true when a rule fails.
 */
function mapChecks(buildDir, root, gzipBytes) {
  let failed = false;
  const readText = (file) => readFileSync(path.join(buildDir, file), "utf8");
  const mapPages = mapGroupPages(readAppPathRoutes(buildDir));
  console.log(`     (map) route group pages in the build: ${mapPages.size ? [...mapPages.keys()].join(", ") : "none"}`);

  // Req 29.6: each Map_App route at 170 KB once it is a (map) page.
  for (const page of MAP_ROUTES) {
    if (!mapPages.has(page.route)) {
      console.log(`--   ${page.name.padEnd(14)} ${page.route.padEnd(26)} not present in the (map) group yet; not measured`);
      continue;
    }
    const { bytes } = measureFirstLoad(buildDir, page, gzipBytes);
    const over = overBudget(bytes, page.limitKB);
    failed ||= over;
    console.log(`${over ? "FAIL" : "ok  "} ${page.name.padEnd(14)} ${page.route.padEnd(26)} ${kb(bytes)} gzip first-load JS, limit ${page.limitKB} KB`);
  }
  // Any other (map) page (none is planned; a temporary probe, say) shares the layout and gets the same limit.
  const named = new Set(MAP_ROUTES.map((p) => p.route));
  for (const route of [...mapPages.keys()].filter((r) => !named.has(r)).sort()) {
    const page = { name: "(map) page", route, limitKB: MAP_ROUTES[0].limitKB };
    const { bytes } = measureFirstLoad(buildDir, page, gzipBytes);
    const over = overBudget(bytes, page.limitKB);
    failed ||= over;
    console.log(`${over ? "FAIL" : "ok  "} ${page.name.padEnd(14)} ${route.padEnd(26)} ${kb(bytes)} gzip first-load JS, limit ${page.limitKB} KB`);
  }

  // Req 29.7: the Map_Chunk, found by its marker among the dynamic-import entries.
  const island = mapIslandFiles(loadableEntries(readLoadableManifests(buildDir)), readText);
  if (!island) {
    if (mapPages.size) {
      failed = true;
      console.log(`FAIL Map_Chunk not found: no dynamic-import entry holds ${MAP_ISLAND_MARKER} although the build has (map) pages`);
    } else {
      console.log(`--   Map_Chunk not present (the build has no (map) page yet); not measured`);
    }
  } else {
    const js = island.js.reduce((n, f) => n + gzipBytes(f), 0);
    const css = island.css.reduce((n, f) => n + gzipBytes(f), 0);
    const jsOver = overBudget(js, MAP_CHUNK_LIMITS.jsKB);
    const cssOver = overBudget(css, MAP_CHUNK_LIMITS.cssKB);
    console.log(`${jsOver ? "FAIL" : "ok  "} Map_Chunk JS  ${kb(js)} gzip, limit ${MAP_CHUNK_LIMITS.jsKB} KB (${island.js.join(", ")})`);
    console.log(`${cssOver ? "FAIL" : "ok  "} Map_Chunk CSS ${kb(css)} gzip, limit ${MAP_CHUNK_LIMITS.cssKB} KB (${island.css.join(", ") || "no CSS file"})`);
    failed ||= jsOver || cssOver;
    // Self-check of the detector: the Map_Chunk is the one place MapLibre code must be found.
    const found = mapLibreMarkersIn(island.js.map(readText).join("\n"));
    const seen = found.length >= MAPLIBRE_MIN_HITS;
    failed ||= !seen;
    console.log(seen
      ? `ok   MapLibre detector fires on the Map_Chunk (${found.length} of ${MAPLIBRE_MARKERS.length} markers)`
      : `FAIL MapLibre detector finds only ${found.length} of ${MAPLIBRE_MARKERS.length} markers in the Map_Chunk; update MAPLIBRE_MARKERS`);
  }
  const islandJs = new Set(island?.js ?? []);

  // Req 7.4, 29.6: no route's first-load JS holds Map_Engine code or a Map_Chunk file.
  let stats;
  try {
    stats = allRouteStats(buildDir);
  } catch (err) {
    console.error(`budget-check: ${err.message}`);
    process.exit(2);
  }
  for (const { route, firstLoadChunkPaths } of stats) {
    const files = uniqueChunks([firstLoadChunkPaths]);
    const bad = files.filter((f) => islandJs.has(f) || hasMapLibreCode(readText(f)));
    failed ||= bad.length > 0;
    console.log(bad.length
      ? `FAIL MapLibre code in the first-load JS of ${route}: ${bad.join(", ")}; load it only through the map-island dynamic import`
      : `ok   no MapLibre code in the first-load JS of ${route} (${files.length} chunks)`);
  }

  // The Map_Engine worker is a static copy in public/, fetched by the worker thread only once the map starts; it is
  // no part of the Map_Chunk or of any first-load JS, so it has its own limit (nyc-map task 5.9).
  const engineDir = path.join(root, "public/map-engine");
  const workers = (existsSync(engineDir) ? readdirSync(engineDir).filter((f) => f.endsWith(".js")).sort() : []).map((name) => ({
    name,
    bytes: gzipSync(readFileSync(path.join(engineDir, name)), { level: 9 }).length,
  }));
  const worker = mapWorkerCheck(workers);
  for (const line of worker.lines) console.log(line);
  failed ||= worker.failed;

  // nyc-map task 6.17 (Req 54.1, 54.4): the Map_Data and glyph files, and none of their content in any bundle.
  const data = mapDataCheck(readMapData(root));
  for (const line of data.lines) console.log(line);
  failed ||= data.failed;
  const bundles = [...new Set([...islandJs, ...stats.flatMap((s) => uniqueChunks([s.firstLoadChunkPaths]))])];
  const embedded = embeddedMapData(readMapData(root), bundles.map((f) => ({ file: f, text: readText(f) })));
  for (const line of embedded.lines) console.log(line);
  failed ||= embedded.failed;
  return failed;
}

/** Gzip limits of the Map_Data sets (Req 54.1), in KiB (1024 B) as pipeline/map_data.py GZIP_LIMITS. */
// names, places, numbers: the Label_Hierarchy (Req 64, nyc-map task 26). The house numbers come only from zoom 17.
export const MAP_DATA_LIMITS_KIB = Object.freeze({
  districts: 60, avenues: 40, streets: 200, vanished: 20, landmarks: 40, basemap: 120, names: 24, places: 40, numbers: 320,
});
/** Each glyph file at most 120 KB uncompressed (KiB, as scripts/build-glyphs.ts), and at most four stacks (Req 42.3). */
export const GLYPH_LIMIT_KIB = 120;
export const GLYPH_MAX_STACKS = 4;

/** The committed Map_Data and glyph files named by src/lib/map/dataManifest.json, with their bytes. */
export function readMapData(root) {
  const manifest = JSON.parse(readFileSync(path.join(root, "src/lib/map/dataManifest.json"), "utf8"));
  const sets = [];
  for (const set of Object.keys(MAP_DATA_LIMITS_KIB)) {
    const file = manifest[set];
    if (typeof file !== "string") continue;
    const full = path.join(root, "public/map-data", file);
    sets.push({ set, file, bytes: existsSync(full) ? readFileSync(full) : null });
  }
  const glyphs = [];
  for (const stack of Object.values(manifest.glyphs ?? {}).sort()) {
    const full = path.join(root, "public/map-glyphs", stack, "0-255.pbf");
    glyphs.push({ stack, bytes: existsSync(full) ? readFileSync(full) : null });
  }
  return { sets, glyphs };
}

/** The size rules: each set within its gzip limit, each glyph file within 120 KiB, at most four stacks. */
export function mapDataCheck({ sets, glyphs }) {
  const lines = [];
  let failed = false;
  const kib = (n) => `${(n / 1024).toFixed(1)} KiB`;
  for (const { set, file, bytes } of sets) {
    if (!bytes) {
      failed = true;
      lines.push(`FAIL Map_Data ${set}: ${file} is named in dataManifest.json but missing from public/map-data`);
      continue;
    }
    const gz = gzipSync(bytes, { level: 9 }).length;
    const over = gz > MAP_DATA_LIMITS_KIB[set] * 1024;
    failed ||= over;
    lines.push(`${over ? "FAIL" : "ok  "} Map_Data ${set.padEnd(9)} ${kib(gz)} gzip, limit ${MAP_DATA_LIMITS_KIB[set]} KiB (${file})`);
  }
  if (glyphs.length > GLYPH_MAX_STACKS) {
    failed = true;
    lines.push(`FAIL ${glyphs.length} glyph stacks, at most ${GLYPH_MAX_STACKS}`);
  }
  for (const { stack, bytes } of glyphs) {
    if (!bytes) {
      failed = true;
      lines.push(`FAIL glyphs ${stack}: 0-255.pbf missing from public/map-glyphs`);
      continue;
    }
    const over = bytes.length > GLYPH_LIMIT_KIB * 1024;
    failed ||= over;
    lines.push(`${over ? "FAIL" : "ok  "} glyphs ${stack.padEnd(24)} ${kib(bytes.length)} uncompressed, limit ${GLYPH_LIMIT_KIB} KiB`);
  }
  return { failed, lines };
}

/**
 * Map_Data and glyphs are fetched by the Map_Engine worker, never bundled (Req 54.4): no first-load chunk and no
 * Map_Chunk file may hold a sample of a Map_Data file's features (200 characters from its middle) or a glyph file's
 * bytes (48 bytes from its middle, as base64 or as a latin-1 string).
 */
export function embeddedMapData({ sets, glyphs }, bundles) {
  const probes = [];
  for (const { set, bytes } of sets) {
    if (!bytes || bytes.length < 400) continue;
    const text = bytes.toString("utf8");
    const at = Math.floor(text.length / 2);
    probes.push({ what: `Map_Data ${set}`, needles: [text.slice(at, at + 200)] });
  }
  for (const { stack, bytes } of glyphs) {
    if (!bytes || bytes.length < 96) continue;
    const at = Math.floor(bytes.length / 2);
    const slice = bytes.subarray(at, at + 48);
    probes.push({ what: `glyphs ${stack}`, needles: [slice.toString("base64"), slice.toString("latin1")] });
  }
  const lines = [];
  let failed = false;
  for (const { what, needles } of probes) {
    const hits = bundles.filter((b) => needles.some((n) => b.text.includes(n))).map((b) => b.file);
    failed ||= hits.length > 0;
    lines.push(hits.length
      ? `FAIL ${what} content found in bundled JS: ${hits.join(", ")}; it must be fetched by the worker, never imported`
      : `ok   ${what} content is in no bundle (${bundles.length} files)`);
  }
  return { failed, lines };
}

/** The Map_Engine worker limit (gzip, KB = 1000 B): a separate budget outside the 300 KB Map_Chunk (nyc-map task 5.9). */
export const MAP_WORKER_LIMIT_KB = 160;

/**
 * The Map_Engine worker rule: each worker file in public/map-engine at most MAP_WORKER_LIMIT_KB gzip, printed with its
 * limit. No worker file prints an info line and does not fail (scripts/copy-data.mjs writes it before a build).
 */
export function mapWorkerCheck(workers) {
  if (workers.length === 0) {
    return { failed: false, lines: ["info no Map_Engine worker in public/map-engine (scripts/copy-data.mjs copies it)"] };
  }
  const lines = [];
  let failed = false;
  for (const w of workers) {
    const over = overBudget(w.bytes, MAP_WORKER_LIMIT_KB);
    failed ||= over;
    lines.push(`${over ? "FAIL" : "ok  "} Map_Engine worker ${kb(w.bytes)} gzip, limit ${MAP_WORKER_LIMIT_KB} KB (/map-engine/${w.name}; separate file, not in the Map_Chunk sum)`);
  }
  return { failed, lines };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
