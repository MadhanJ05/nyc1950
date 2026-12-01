// Copies the static data of the resolver and the page reader into app/data/ so that each route handler
// bundle (outputFileTracingIncludes in next.config.ts) ships it.
// Runs as the npm `prebuild` step. Offline: reads committed files only.
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Paths relative to the repository root. Optional files are skipped when absent.
export const DATA_FILES = [
  { src: "data/outlines/manhattan.geojson", required: true },
  { src: "data/outlines/boston.geojson", required: true },
  { src: "data/ref/coverage.json", required: true },
  { src: "data/ref/manhattan_block_rule.json", required: false },
  // Page reader (page-reader tasks 9.2 and 13.1). The reader loaders read `<cwd>/data/<basename>`, so the
  // flat copy here is what they find. `page_index.json` comes from pipeline/build_page_index.py.
  { src: "data/ref/aliases.json", required: true },
  { src: "data/ref/suppressions.json", required: true },
  { src: "data/ref/page_index.json", required: true },
  // Street_Snap (page-reader task 27.4): the Street_Name_List from pipeline/build_street_names.py.
  { src: "data/ref/street_names.json", required: true },
  // Exhibition_Pages and Home doors (experience task 7.6): the page text, the content flag and the Showcase_EDs.
  { src: "docs/content/erased-neighborhoods.md", required: true },
  { src: "data/ref/content_flags.json", required: true },
  { src: "data/ref/showcases.json", required: true },
  // How_It_Works_Page (experience task 7.8): the measured accuracy figures, read at build time by lib/content/baselines.ts.
  { src: "tests/baselines/reader_baseline.json", required: true },
  { src: "tests/baselines/resolver_runtime.json", required: true },
  // Fixture_Mode (experience task 3.4): the committed geocode cache, read only by /api/resolve when READER_FIXTURES=1.
  // Optional: only Fixture_Mode reads it, so a build without it still works.
  { src: "tests/fixtures/geocode_cache.json", required: false },
  // Lot_Index (nyc-map task 2.3): built by scripts/build-lot-index.ts (`npm run lot:build`) from PLUTO and committed.
  // Read only on the server by lib/lot/loadLotIndex.ts from `<cwd>/data/lot_index.json` (Req 19.11).
  { src: "data/ref/lot_index.json", required: true },
  // Rename extents (nyc-map task 6.6): the server copy of the Street_Name_Table stretches, written by
  // pipeline/build_street_labels.py; the place card and the search read it to show a street's 1950 name.
  { src: "data/ref/rename_extents.json", required: true },
  // Vanished streets (nyc-map task 6.8): the server copy written by pipeline/build_vanished_streets.py, with the
  // avenue names at each line's ends, for the place card's "this street was cleared" statement (Req 44.6).
  { src: "data/ref/vanished_streets.json", required: true },
  // The Landmark_Set server copy (nyc-map task 7.x): the Here_Route's Neighbourhood_1950 and Nearest_Landmark.
  { src: "data/ref/landmarks.json", required: true },
  // Colour_Mask_Data (nyc-map task 6A.2): server-only vector data the Tile_Proxy rasterises into Class_Masks
  // (pipeline/build_colour_masks.py). Traced for /api/tiles only (next.config.ts).
  { src: "data/ref/colour_masks.json", required: true },
  // The five boroughs (nyc-map task 25, pipeline/build_city_coverage.py): the Here_Route names the borough of a tap
  // outside Manhattan. Traced for /api/here only (next.config.ts).
  { src: "data/ref/nyc_boroughs.json", required: true },
];

/**
 * Copy the data files into destDir (flat, by basename).
 * Returns { copied, skipped } lists of repo-relative paths.
 * Throws when a required file is missing.
 */
export function copyData({ repoRoot, destDir, files = DATA_FILES }) {
  const copied = [];
  const skipped = [];
  for (const { src, required } of files) {
    const from = path.join(repoRoot, src);
    if (!existsSync(from)) {
      if (required) throw new Error(`copy-data: required file missing: ${src}`);
      skipped.push(src);
      continue;
    }
    mkdirSync(destDir, { recursive: true });
    copyFileSync(from, path.join(destDir, path.basename(src)));
    copied.push(src);
  }
  return { copied, skipped };
}

/**
 * The Map_Engine worker (nyc-map task 5.4). maplibre-gl 6.x finds its module worker next to its own module URL, which
 * a bundle breaks, so the MapIsland calls `setWorkerUrl(mapWorkerPath(getVersion()))` (lib/map/mapOptions.ts) and this
 * copies the installed worker to that own-origin path: `public/map-engine/maplibre-gl-worker-<version>.js`. The exact
 * version in the name makes the URL change with the package, so it is served as immutable (next.config.ts). The
 * trailing source-map comment is dropped, so no browser asks for a map file that is not served. Older copies in the
 * directory (generated, gitignored) are removed.
 */
export const MAP_WORKER_PUBLIC_DIR = "public/map-engine";
export const mapWorkerFileName = (version) => `maplibre-gl-worker-${version}.js`;

export function copyMapWorker({ appRoot }) {
  const pkgDir = path.join(appRoot, "node_modules", "maplibre-gl");
  const { version } = JSON.parse(readFileSync(path.join(pkgDir, "package.json"), "utf8"));
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`copy-data: unexpected maplibre-gl version ${version}`);
  const src = readFileSync(path.join(pkgDir, "dist", "maplibre-gl-worker.mjs"), "utf8");
  const body = src.replace(/\n?\/\/# sourceMappingURL=\S+\s*$/, "\n");
  const dir = path.join(appRoot, MAP_WORKER_PUBLIC_DIR);
  mkdirSync(dir, { recursive: true });
  const name = mapWorkerFileName(version);
  for (const f of readdirSync(dir)) {
    if (f !== name && /^maplibre-gl-worker-.*\.js$/.test(f)) rmSync(path.join(dir, f));
  }
  writeFileSync(path.join(dir, name), body);
  return { version, file: path.join(MAP_WORKER_PUBLIC_DIR, name) };
}

const here = path.dirname(fileURLToPath(import.meta.url));

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const repoRoot = path.resolve(here, "..", "..");
  const destDir = path.resolve(here, "..", "data");
  const { copied, skipped } = copyData({ repoRoot, destDir });
  console.log(`copy-data: copied ${copied.length} file(s) into app/data/`);
  if (skipped.length) console.log(`copy-data: skipped (absent): ${skipped.join(", ")}`);
  const worker = copyMapWorker({ appRoot: path.resolve(here, "..") });
  console.log(`copy-data: Map_Engine worker ${worker.version} -> app/${worker.file}`);
}
