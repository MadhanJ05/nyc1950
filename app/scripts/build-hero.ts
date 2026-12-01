// Hero_Builder (nyc-map Req 29.1, 29.2; design section 3 "Fixture_Tile_Set, Tile_Recorder, Hero_Builder").
//
//   npm --prefix app run hero:build
//
// Offline: reads only the committed Fixture_Tile_Set (app/tests/fixtures/map-tiles/, each tile checked against
// manifest.json) and makes no network request. For each Viewport class it:
// 1. takes the tile level MapLibre draws at the Home_Camera zoom, round(zoom + 1) (desktop 13, mobile 12), and fails
//    when any Home_Camera tile of that level is missing from the set;
// 2. stitches the `1951` tiles that cover the Home_Camera's first frame at the reference Viewport, each decoded and
//    toned exactly as the Tile_Proxy does (`decodeTileRgb` + `toneTileRaw`, the Tone_Map of `toneTile`, No_Data
//    included); a tile wholly outside the City_Tile_Bounds (never served) is `--ink` with the No_Data grain; then the
//    City_Coverage is drawn over it as the live map draws it (nyc-map task 25);
// 3. resamples the frame to the Hero_Image size (lanczos3), so the Home_Camera centre lands at `heroCentrePx()`;
// 4. encodes AVIF and WebP at the highest quality whose size is within the cap (binary search over the quality
//    range), with every encoder option pinned, so the same set gives byte-identical files (Req 29.2).
// No labels, vignette or client grain are drawn (the only grain is the Tone_Map's own No_Data grain): the live map's
// labels arrive after its first frame, and the client draws the film grain and vignette (Req 9.10, 29.14).
//
// `buildHero()` is the in-memory core (tile source in, buffers out); the CLI below only writes the four files, and
// writes none when any cap cannot be met at the minimum quality.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import sharp from "sharp";
import { tileLevelsFor, tilesForCamera, toWorld, homePadding, VIEWPORTS, type ViewportClass } from "../src/lib/map/camera";
import manifest from "../src/lib/map/dataManifest.json";
import { HERO_IMAGES, heroCamera, heroCentrePx, heroFileName, heroScale, type HeroFormat } from "../src/lib/map/hero";
import { COVERAGE_EDGE } from "../src/lib/map/layers";
import { CITY_TILE_BOUNDS, intersectsBounds, tileExtent } from "../src/lib/tiles/bounds";
import { readFixtureTile } from "../src/lib/tiles/fixtureTiles";
import { loadColourMasks } from "../src/lib/tiles/masks";
import { decodeTileRgb, noDataPixel, TILE_SIZE, toneTileRaw, toneVersion } from "../src/lib/tiles/tone";
import type { TileAddress } from "../src/lib/tiles/validate";

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const FIXTURE_ROOT = path.join(APP_DIR, "tests", "fixtures", "map-tiles");
export const OUT_DIR = path.join(APP_DIR, "public", "map-hero");
/** The committed Colour_Mask_Data (pipeline/build_colour_masks.py): the Hero_Image is coloured with it (task 6A.9). */
export const COLOUR_MASKS = path.join(APP_DIR, "..", "data", "ref", "colour_masks.json");

const LAYER = "1951" as const;
/** `--ink`, the ground where no tile is served. */
export const INK = "#0E0D0B";
const VIEWPORT_ORDER: ViewportClass[] = ["desktop", "mobile"];
const FORMAT_ORDER: HeroFormat[] = ["avif", "webp"];

/**
 * Quality search range per format. Below `min` the photograph degrades visibly; the builder fails instead. The WebP
 * floor was 40 until Tone_Version 2 (deeper 1951 contrast) and 30 until the Colour_Tone (task 6A.9): colour adds chroma,
 * so the mobile frame needs q 28 for its 70 KB cap. WebP is the fallback for browsers without AVIF; q 26 to 30 was
 * checked by eye on the colour mobile frame (slight softening, no blocking that shows under the grain).
 */
export const QUALITY_RANGE: Readonly<Record<HeroFormat, { min: number; max: number }>> = {
  avif: { min: 30, max: 90 },
  webp: { min: 26, max: 95 },
};

/**
 * The quality each committed Hero_Image file in app/public/map-hero/ was encoded at (`hero:build` prints it). The
 * builder does not read this: it always searches. tests/scripts/buildHero.test.ts proves each value is the quality the
 * search finds for the committed Fixture_Tile_Set and Tone_Version (the encoding at q is the committed file and within
 * its cap, the one at q + 1 is over it), so after a rebuild that changes a quality, update it here.
 */
export const COMMITTED_QUALITY: Readonly<Record<string, number>> = {
  "hero-desktop.avif": 38,
  "hero-desktop.webp": 34,
  "hero-mobile.avif": 36,
  "hero-mobile.webp": 29,
};

/** Every encoder option, pinned (Req 29.2). No metadata is written: sharp strips it unless asked to keep it. */
export const AVIF_OPTIONS = { effort: 6, chromaSubsampling: "4:2:0", bitdepth: 8, lossless: false } as const;
export const WEBP_OPTIONS = {
  effort: 6,
  preset: "photo",
  smartSubsample: true,
  smartDeblock: false,
  nearLossless: false,
  lossless: false,
  alphaQuality: 100,
  minSize: false,
  mixed: false,
  exact: false,
} as const;

/** The raw bytes of a Fixture_Tile_Set tile, or null when it is not in the set. */
export type TileSource = (a: TileAddress) => Promise<Uint8Array | null>;

/** Reads tiles from a Fixture_Tile_Set directory, each checked against its manifest (size and SHA-256). */
export function fixtureTileSource(root: string = FIXTURE_ROOT): TileSource {
  return async (a) => {
    const r = await readFixtureTile(a, { root });
    return r.ok ? r.bytes : null;
  };
}

export class HeroBuildError extends Error {
  override name = "HeroBuildError";
}

export interface HeroFrame {
  viewport: ViewportClass;
  width: number;
  height: number;
  /** Interleaved RGB, width × height × 3. */
  rgb: Buffer;
  /** XYZ level the frame was stitched from. */
  level: number;
  /** Tiles stitched (in the set) and tiles drawn as `--ink` (outside the City_Tile_Bounds). */
  tiles: number;
  inkTiles: number;
  /** Share of output pixels that come from `--ink` tiles, 0..1. */
  inkFraction: number;
  /** Source px per output px (above 1: downsampled). */
  sourcePerOutput: number;
}

export interface HeroFile {
  name: string;
  viewport: ViewportClass;
  format: HeroFormat;
  width: number;
  height: number;
  quality: number;
  cap: number;
  bytes: Buffer;
}

export interface HeroBuild {
  toneVersion: string;
  frames: Omit<HeroFrame, "rgb">[];
  files: HeroFile[];
}

/** The toned 1951 first frame of the Home_Camera for one Viewport class, at the Hero_Image size. */
export async function renderHeroFrame(
  c: ViewportClass,
  readTile: TileSource,
  opts: { level?: number } = {},
): Promise<HeroFrame> {
  const v = VIEWPORTS[c];
  const pad = homePadding(v);
  const cam = heroCamera(c);
  const { width: W, height: H } = HERO_IMAGES[c];
  const k = heroScale(c);

  // Level: the one MapLibre draws a 256 px raster from at this zoom, round(zoom + 1) (its `roundZoom` with 512 px
  // tiles), so the Hero_Image shows the same tiles, detail and served area as the live map's first frame.
  const drawn = Math.round(cam.zoom + 1);
  if (opts.level === undefined && !tileLevelsFor(cam.zoom).includes(drawn)) {
    throw new HeroBuildError(`hero: level ${drawn} is not one of the Home_Camera ${c} levels ${tileLevelsFor(cam.zoom).join(", ")}`);
  }
  const levels = [opts.level ?? drawn];
  const cache = new Map<string, Uint8Array | null>();
  const read = async (a: TileAddress): Promise<Uint8Array | null> => {
    const key = `${a.z}/${a.x}/${a.y}`;
    if (!cache.has(key)) cache.set(key, await readTile(a));
    return cache.get(key) ?? null;
  };
  let level: number | null = null;
  const incomplete: string[] = [];
  for (const z of levels) {
    const needed = tilesForCamera(cam, v, [z], pad, CITY_TILE_BOUNDS);
    const missing: string[] = [];
    for (const t of needed) if ((await read({ layer: LAYER, ...t })) === null) missing.push(`${LAYER}/${t.z}/${t.x}/${t.y}`);
    if (missing.length === 0) {
      level = z;
      break;
    }
    incomplete.push(`level ${z}: ${missing.length} of ${needed.length} missing (first ${missing[0]})`);
  }
  if (level === null) {
    throw new HeroBuildError(`hero: the Fixture_Tile_Set lacks Home_Camera ${c} tiles (${incomplete.join("; ")})`);
  }

  // The frame's source rectangle in level px. Output px (ix, iy) is CSS px (ix / k, iy / k) of the reference
  // Viewport; the Home_Camera centre is at heroCentrePx().
  const T = TILE_SIZE * 2 ** level;
  const S = 512 * 2 ** cam.zoom;
  const [ox, oy] = toWorld([cam.lon, cam.lat]);
  const [hx, hy] = heroCentrePx(c);
  const srcPerOut = T / (S * k);
  const sx0 = (ox - hx / k / S) * T;
  const sy0 = (oy - hy / k / S) * T;
  const sw = W * srcPerOut;
  const sh = H * srcPerOut;

  const tx0 = Math.floor(sx0 / TILE_SIZE);
  const ty0 = Math.floor(sy0 / TILE_SIZE);
  const tx1 = Math.ceil((sx0 + sw) / TILE_SIZE) - 1;
  const ty1 = Math.ceil((sy0 + sh) / TILE_SIZE) - 1;
  const mw = (tx1 - tx0 + 1) * TILE_SIZE;
  const mh = (ty1 - ty0 + 1) * TILE_SIZE;
  const mosaic = Buffer.alloc(mw * mh * 3);
  const mask = Buffer.alloc(mw * mh); // 255 where the pixel is --ink
  let tiles = 0;
  let inkTiles = 0;
  for (let ty = ty0; ty <= ty1; ty++) {
    for (let tx = tx0; tx <= tx1; tx++) {
      const a: TileAddress = { layer: LAYER, z: level, x: tx, y: ty };
      // The City_Tile_Bounds since 1 Dec 2026 (nyc-map task 25): the live map serves the whole city's 1951 tiles.
      const inBounds = intersectsBounds(tileExtent(level, tx, ty), CITY_TILE_BOUNDS);
      const bytes = inBounds ? await read(a) : null;
      if (inBounds && bytes === null) {
        throw new HeroBuildError(`hero: tile ${LAYER}/${level}/${tx}/${ty} is in the City_Tile_Bounds but not in the Fixture_Tile_Set`);
      }
      const ox0 = (tx - tx0) * TILE_SIZE;
      const oy0 = (ty - ty0) * TILE_SIZE;
      let px: Uint8Array;
      if (bytes) {
        const { rgb, width, height } = await decodeTileRgb(bytes);
        px = toneTileRaw(rgb, width, height, LAYER, a);
        tiles++;
      } else {
        px = new Uint8Array(TILE_SIZE * TILE_SIZE * 3);
        for (let p = 0; p < TILE_SIZE * TILE_SIZE; p++) px.set(noDataPixel(p % TILE_SIZE, Math.floor(p / TILE_SIZE)), p * 3);
        inkTiles++;
      }
      for (let row = 0; row < TILE_SIZE; row++) {
        const dst = ((oy0 + row) * mw + ox0) * 3;
        mosaic.set(px.subarray(row * TILE_SIZE * 3, (row + 1) * TILE_SIZE * 3), dst);
        if (!bytes) mask.fill(255, (oy0 + row) * mw + ox0, (oy0 + row) * mw + ox0 + TILE_SIZE);
      }
    }
  }

  // The City_Coverage over the frame (nyc-map task 25), as the live map draws it over the raster: the `--ink` ground
  // outside the 1951 survey's city line, with the same soft edge. Without it the Hero_Image would show the New Jersey
  // half of the Hudson that the live map's first frame covers.
  const covered = await withCoverage(mosaic, mw, mh, { level, tx0, ty0, zoom: cam.zoom });
  mosaic.set(covered);

  // Integer extract of the source rectangle (rounding moves a ground point by at most half a source px), then the
  // resample to the exact Hero_Image size.
  const left = Math.max(0, Math.round(sx0 - tx0 * TILE_SIZE));
  const top = Math.max(0, Math.round(sy0 - ty0 * TILE_SIZE));
  const ew = Math.min(mw - left, Math.round(sw));
  const eh = Math.min(mh - top, Math.round(sh));
  const resample = (buf: Buffer, channels: 1 | 3): Promise<Buffer> => {
    const img = sharp(buf, { raw: { width: mw, height: mh, channels } })
      .extract({ left, top, width: ew, height: eh })
      .resize(W, H, { fit: "fill", kernel: "lanczos3" });
    // sharp writes a one-channel raw input back as three channels unless one is extracted.
    return (channels === 1 ? img.extractChannel(0) : img).raw().toBuffer();
  };
  const rgb = await resample(mosaic, 3);
  let inkFraction = 0;
  if (inkTiles > 0) {
    const m = await resample(mask, 1);
    let n = 0;
    for (const b of m) if (b >= 128) n++;
    inkFraction = n / (W * H);
  }
  return { viewport: c, width: W, height: H, rgb, level, tiles, inkTiles, inkFraction, sourcePerOutput: srcPerOut };
}

/** The committed City_Coverage file (dataManifest.json `coverage`, pipeline/build_city_coverage.py). */
export const COVERAGE_FILE = path.join(APP_DIR, "public", "map-data", (manifest as { coverage?: string }).coverage ?? "");

/**
 * The 1951 City_Coverage drawn over a stitched mosaic of `level` tiles from tile (tx0, ty0), like the `coverage-outside`
 * fill and the blurred `coverage-edge` line of lib/map/layers.ts at the camera `zoom`: the fade is COVERAGE_EDGE in CSS
 * px, scaled to level px (a Gaussian of a third of the fade for MapLibre's linear `line-blur`). Returns the new RGB bytes.
 */
export async function withCoverage(
  rgb: Buffer,
  width: number,
  height: number,
  at: { level: number; tx0: number; ty0: number; zoom: number },
): Promise<Buffer> {
  const fc = JSON.parse(readFileSync(COVERAGE_FILE, "utf8")) as {
    features: { properties: { k: string; y: string }; geometry: { type: string; coordinates: number[][] | number[][][] } }[];
  };
  const T = TILE_SIZE * 2 ** at.level;
  const perCss = T / (512 * 2 ** at.zoom);
  const t = Math.max(0, Math.min(1, (at.zoom - 9) / 5));
  const fade = (COVERAGE_EDGE.fadeMinPx + (COVERAGE_EDGE.fadePx - COVERAGE_EDGE.fadeMinPx) * t) * perCss;
  const pt = ([lon, lat]: number[]): string => {
    const [wx, wy] = toWorld([lon, lat]);
    return `${(wx * T - at.tx0 * TILE_SIZE).toFixed(2)},${(wy * T - at.ty0 * TILE_SIZE).toFixed(2)}`;
  };
  let fills = "";
  let lines = "";
  for (const f of fc.features) {
    if (f.properties.y !== LAYER) continue;
    if (f.properties.k === "outside") fills += `<path d="${(f.geometry.coordinates as number[][][]).map((r) => `M${r.map(pt).join("L")}Z`).join("")}"/>`;
    else lines += `<path d="M${(f.geometry.coordinates as number[][]).map(pt).join("L")}"/>`;
  }
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">` +
    // σ = fade / 3: the line stays solid along its middle (99.7 %), over the fill's hard edge, as MapLibre's does.
    `<defs><filter id="f" x="-10%" y="-10%" width="120%" height="120%"><feGaussianBlur stdDeviation="${(fade / 3).toFixed(2)}"/></filter></defs>` +
    `<g fill="${INK}" fill-rule="evenodd">${fills}</g>` +
    `<g fill="none" stroke="${INK}" stroke-width="${(2 * fade).toFixed(2)}" stroke-linejoin="round" stroke-linecap="round" filter="url(#f)">${lines}</g>` +
    `</svg>`;
  return sharp(rgb, { raw: { width, height, channels: 3 } })
    .composite([{ input: Buffer.from(svg), left: 0, top: 0 }])
    .removeAlpha()
    .raw()
    .toBuffer();
}

/**
 * libvips threads used for every encode. The AVIF encoder's output depends on its thread count (measured: 1, 2 and 4
 * threads give three different files), and sharp's default follows the machine's cores, so it is pinned. 4 is the
 * value the committed Hero_Image files were built with.
 */
export const ENCODER_THREADS = 4;

/** One encoding of a frame at a fixed quality, with every option and the thread count pinned. */
export async function encode(frame: HeroFrame, format: HeroFormat, quality: number): Promise<Buffer> {
  const img = sharp(frame.rgb, { raw: { width: frame.width, height: frame.height, channels: 3 } });
  const previous = sharp.concurrency();
  sharp.concurrency(ENCODER_THREADS);
  try {
    return await (format === "avif" ? img.avif({ ...AVIF_OPTIONS, quality }) : img.webp({ ...WEBP_OPTIONS, quality })).toBuffer();
  } finally {
    sharp.concurrency(previous);
  }
}

/**
 * The highest quality in the format's range whose encoding is at most `cap` bytes (binary search, assuming size grows
 * with quality). Throws a HeroBuildError when even the minimum quality is over the cap.
 */
export async function encodeWithinCap(
  frame: HeroFrame,
  format: HeroFormat,
  cap: number,
): Promise<{ bytes: Buffer; quality: number }> {
  const { min, max } = QUALITY_RANGE[format];
  const at = new Map<number, Buffer>();
  const enc = async (q: number): Promise<Buffer> => {
    if (!at.has(q)) at.set(q, await encode(frame, format, q));
    return at.get(q)!;
  };
  const floor = await enc(min);
  if (floor.length > cap) {
    throw new HeroBuildError(
      `hero: ${heroFileName(frame.viewport, format)} is ${floor.length} bytes at the minimum quality ${min}, over its cap of ${cap} bytes; nothing written`,
    );
  }
  let lo = min; // fits
  let hi = max + 1; // first quality assumed not to fit
  if ((await enc(max)).length <= cap) lo = max;
  else hi = max;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if ((await enc(mid)).length <= cap) lo = mid;
    else hi = mid;
  }
  return { bytes: at.get(lo)!, quality: lo };
}

/** The in-memory core: tile source in, the four Hero_Image buffers out. */
export async function buildHero(readTile: TileSource = fixtureTileSource()): Promise<HeroBuild> {
  loadColourMasks(COLOUR_MASKS);
  const frames: Omit<HeroFrame, "rgb">[] = [];
  const files: HeroFile[] = [];
  for (const c of VIEWPORT_ORDER) {
    const frame = await renderHeroFrame(c, readTile);
    const { rgb: _rgb, ...info } = frame;
    frames.push(info);
    for (const format of FORMAT_ORDER) {
      const cap = HERO_IMAGES[c].maxBytes[format];
      const { bytes, quality } = await encodeWithinCap(frame, format, cap);
      files.push({ name: heroFileName(c, format), viewport: c, format, width: frame.width, height: frame.height, quality, cap, bytes });
    }
  }
  return { toneVersion: toneVersion(), frames, files };
}

/** Writes every file of a successful build into `outDir`. */
export function writeHero(build: HeroBuild, outDir: string = OUT_DIR): void {
  mkdirSync(outDir, { recursive: true });
  for (const f of build.files) writeFileSync(path.join(outDir, f.name), f.bytes);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const build = await buildHero();
    writeHero(build);
    console.log(`hero: Tone_Version ${build.toneVersion}, layer ${LAYER}, written to ${path.relative(process.cwd(), OUT_DIR) || "."}`);
    for (const fr of build.frames) {
      console.log(
        `hero: ${fr.viewport} ${fr.width}x${fr.height} from level ${fr.level} (${fr.tiles} tiles, ${fr.inkTiles} --ink), ` +
          `${fr.sourcePerOutput.toFixed(3)} source px per output px, --ink ${(fr.inkFraction * 100).toFixed(2)}%`,
      );
    }
    for (const f of build.files) {
      console.log(`hero: ${f.name} ${f.width}x${f.height} q${f.quality} ${f.bytes.length} B of ${f.cap} B`);
    }
  } catch (e) {
    console.error(e instanceof HeroBuildError ? e.message : `hero: ${(e as Error).message}`);
    process.exit(1);
  }
}
