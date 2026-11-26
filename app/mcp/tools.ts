// Census_MCP tool shapes, shared validation and the one error shell (census-mcp requirements 2 and 8).
//
// Model-free: this module and everything it imports must never reach `src/lib/reader/{model,bind,handlers,header,read,
// scan,pageOps,cost}.ts` or `@anthropic-ai/sdk` (a test walks the module graph). Handlers are plain functions
// `(deps, input) => Promise<ToolResult>` so the server and the tests can call them without a transport.

import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import sharp, { type OverlayOptions } from "sharp";
import { z } from "zod";
import {
  MASK_RGB,
  headerSuppressed,
  maskRects,
  pixelBox,
  renderPage,
  suppressedLinesOf,
  withheld,
} from "../src/lib/images/pageImage";
import { LINE_CROP_QUALITY, LINE_CROP_WIDTH } from "../src/lib/reader/evidence";
import { BOX_HEADER, ImageDecodeError, decodeSemaphore, fetchPage, imageSize } from "../src/lib/reader/images";
import { decodeGray } from "../src/lib/reader/decodeGray";
import { NAME_SIDE_LIMIT, computeGeometry, lineBoxPct, lineCropPixelBox, type PixelBox } from "../src/lib/reader/lineGeometry";
import type { Page } from "../src/lib/reader/pageIndex";
import { createBlockRuleLoader } from "../src/lib/resolver/blockRule";
import { FileGeocodeCache } from "../src/lib/resolver/cache/file";
import { loadCoverageTable } from "../src/lib/resolver/coverage";
import { getDataset } from "../src/lib/resolver/dataset";
import type { GeocodeCache, GeographiesEntry } from "../src/lib/resolver/geocodeCache";
import { resolve, type ResolverDeps } from "../src/lib/resolver/resolve";
import type { ReaderCache } from "../src/lib/reader/cache";
import type { SuppressionSet } from "../src/lib/reader/evidence";
import type { FetchLike } from "../src/lib/reader/images";
import type { PageIndex } from "../src/lib/reader/pageIndex";
import { createAliasLoader } from "../src/lib/reader/aliases";
import type { AliasIndex } from "../src/lib/reader/match";
import { lotEntryFromTuple, lotMatch, type LotEntry, type LotIndex } from "../src/lib/lot/lotIndex";

// ---------- deps and results ----------

export interface McpDeps {
  pageIndex: () => Promise<PageIndex>;
  suppressions: () => Promise<SuppressionSet>;
  /** Read through its `get` methods only. */
  cache: ReaderCache;
  /** S3 and the Census geocoder. In Fixture_Mode it rejects every call: there is no network at all. */
  fetch: FetchLike;
  now: () => number;
  /** True when READER_FIXTURES=1: page images come only from the two directories below and nothing is written. */
  fixtureMode: boolean;
  dirs: {
    /** Local_Page_Cache, `<repo>/data/cache/pages`. */
    pageCache: string;
    /** Fixture_Pages, `app/tests/fixtures/ui/pages`. */
    fixturePages: string;
    /** `app/data`: offline resolver dataset, geocode cache, coverage table. */
    data: string;
  };
}

export type ToolResult =
  | { content: [{ type: "text"; text: string }] }
  | { content: [{ type: "text"; text: string }, { type: "image"; data: string; mimeType: "image/jpeg" }] }
  | { content: [{ type: "text"; text: string }]; isError: true };

export const TOOL_NAMES = ["resolve_address", "list_district_pages", "read_page_region", "get_cached_reading", "get_year_built"] as const;
export type ToolName = (typeof TOOL_NAMES)[number];

/** The Name_Side_Limit in percent of the page width. */
export const NAME_SIDE_LIMIT_PCT = 52.5;

/** Fixed text of every unexpected failure (requirement 2.5). */
export const INTERNAL_ERROR_TEXT = "Internal error. See server stderr for detail.";

// ---------- Zod shapes ----------

export const City = z.enum(["manhattan", "boston"]);

export const Region = z.union([
  z.strictObject({ line: z.number() }),
  z.strictObject({ header: z.literal(true) }),
  z.strictObject({ box: z.strictObject({ x0: z.number(), y0: z.number(), x1: z.number(), y1: z.number() }) }),
  z.strictObject({ page: z.literal(true) }),
]);

export const resolveAddressShape = {
  address: z.string().describe("Street address, e.g. '350 Fifth Avenue, New York, NY'."),
  city: City.optional().describe("Optional city hint: manhattan or boston."),
  offline: z.boolean().optional().describe("When true, make no network request: use the geocode cache only."),
};
export const listDistrictPagesShape = {
  city: City,
  ed: z.string().describe("1950 enumeration district ID, e.g. '31-533'."),
};
export const readPageRegionShape = {
  city: City,
  ed: z.string().describe("1950 enumeration district ID."),
  file: z.string().describe("Page image file name from list_district_pages."),
  region: Region.describe(
    "Exactly one of { line: 1-30 }, { header: true }, { box: { x0, y0, x1, y1 } } in percent of the page (x1 at most 52.5), or { page: true }.",
  ),
};
export const getCachedReadingShape = {
  city: City,
  ed: z.string().describe("1950 enumeration district ID."),
  file: z.string().describe("Page image file name from list_district_pages."),
};

/** nyc-map Req 32.1: the year the building on a Manhattan lot was built, from the committed Lot_Index. */
export const getYearBuiltShape = {
  house_number: z.string().describe("House number as written, e.g. '74' or '22 1/2'. At most 12 characters."),
  street: z.string().describe("Manhattan street, e.g. 'E 7th St' or 'East 7th Street'. At most 80 characters."),
};

const SHAPES = {
  resolve_address: resolveAddressShape,
  list_district_pages: listDistrictPagesShape,
  read_page_region: readPageRegionShape,
  get_cached_reading: getCachedReadingShape,
  get_year_built: getYearBuiltShape,
} as const;

export type RegionValue =
  | { line: number }
  | { header: true }
  | { box: { x0: number; y0: number; x1: number; y1: number } }
  | { page: true };

export interface ToolInputs {
  resolve_address: { address: string; city?: "manhattan" | "boston"; offline?: boolean };
  list_district_pages: { city: "manhattan" | "boston"; ed: string };
  read_page_region: { city: "manhattan" | "boston"; ed: string; file: string; region: RegionValue };
  get_cached_reading: { city: "manhattan" | "boston"; ed: string; file: string };
  get_year_built: { house_number: string; street: string };
}

// ---------- Tool_Error ----------

export function textResult(text: string): ToolResult {
  return { content: [{ type: "text", text }] };
}

export function jsonResult(value: unknown): ToolResult {
  return textResult(JSON.stringify(value, null, 2));
}

/** A Tool_Error: `<field>: <reason>`. Never a stack trace, path or secret. */
export function toolError(field: string, reason: string): ToolResult {
  return { content: [{ type: "text", text: `${field}: ${reason}` }], isError: true };
}

// ---------- validation ----------

export type Validated<T> = { ok: true; value: T } | { ok: false; error: ToolResult };

const REGION_FORMS = "region: must be exactly one of { line }, { header: true }, { box }, { page: true }";

function fail(field: string, reason: string): { ok: false; error: ToolResult } {
  return { ok: false, error: toolError(field, reason) };
}

function isNum(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

/** Shape check: types, required fields, no unknown keys. Touches nothing outside `input`. */
function parseShape<T extends ToolName>(tool: T, input: unknown): Validated<ToolInputs[T]> {
  const parsed = z.strictObject(SHAPES[tool]).safeParse(input);
  if (parsed.success) return { ok: true, value: parsed.data as unknown as ToolInputs[T] };
  const issue = parsed.error.issues[0];
  const field = issue.path.length > 0 ? issue.path.join(".") : "input";
  if (issue.path[0] === "region" && (issue.code === "invalid_union" || issue.path.length === 1)) {
    return { ok: false, error: toolError("region", REGION_FORMS.slice("region: ".length)) };
  }
  if (issue.code === "unrecognized_keys") {
    return fail(field === "input" ? "input" : field, `unknown field ${(issue as { keys?: string[] }).keys?.join(", ") ?? ""}`.trim());
  }
  return fail(field, issue.message.toLowerCase());
}

/** Value checks of a Region that need no data. The Name_Side_Limit check comes first, so it is always named. */
export function checkRegion(region: RegionValue): ToolResult | null {
  if ("line" in region) {
    if (!Number.isInteger(region.line) || region.line < 1 || region.line > 30) {
      return toolError("region.line", "must be a whole number from 1 to 30");
    }
  } else if ("box" in region) {
    const { x0, y0, x1, y1 } = region.box;
    if (isNum(x1) && x1 > NAME_SIDE_LIMIT_PCT) {
      return toolError(
        "region.box.x1",
        `${x1} is right of the Name_Side_Limit (${NAME_SIDE_LIMIT_PCT}% of the page width); use { page: true } to see the full width`,
      );
    }
    if (![x0, y0, x1, y1].every(isNum)) return toolError("region.box", "x0, y0, x1 and y1 must be finite numbers");
    if (!(0 <= x0 && x0 < x1 && x1 <= 100)) return toolError("region.box", "needs 0 <= x0 < x1 <= 100");
    if (!(0 <= y0 && y0 < y1 && y1 <= 100)) return toolError("region.box", "needs 0 <= y0 < y1 <= 100");
  }
  return null;
}

/**
 * Validates every input field of `tool`. The order is: shape and Region values (no dependency used), then `city`/`ed`/
 * `file` against the Page_Index (the only dependency read). No image, cache or network access happens here.
 */
export async function validateInput<T extends ToolName>(deps: McpDeps, tool: T, input: unknown): Promise<Validated<ToolInputs[T]>> {
  const shaped = parseShape(tool, input);
  if (!shaped.ok) return shaped;
  const value = shaped.value;
  if (tool === "resolve_address") return shaped;
  if (tool === "get_year_built") {
    // The Lot_Route's limits (nyc-map Req 20.1): house 12 characters, street 80.
    const y = value as ToolInputs["get_year_built"];
    if (y.house_number.trim() === "") return fail("house_number", "must not be blank");
    if (y.house_number.length > 12) return fail("house_number", "must be at most 12 characters");
    if (y.street.trim() === "") return fail("street", "must not be blank");
    if (y.street.length > 80) return fail("street", "must be at most 80 characters");
    return shaped;
  }

  const v = value as ToolInputs["list_district_pages"] & Partial<ToolInputs["read_page_region"]>;
  if (v.region !== undefined) {
    const bad = checkRegion(v.region);
    if (bad !== null) return { ok: false, error: bad };
  }
  const index = await deps.pageIndex();
  if (!index.has(v.city, v.ed)) return fail("ed", `unknown ED "${v.ed}" for city ${v.city}`);
  if (v.file !== undefined && !index.pages(v.city, v.ed).some((p) => p.file === v.file)) {
    return fail("file", `"${v.file}" is not in the Page_Index for ED ${v.ed}`);
  }
  return shaped;
}

// ---------- error shell ----------

/** The one try/catch of every handler: the detail goes to stderr, the client gets fixed text. */
export async function shell(run: () => Promise<ToolResult>): Promise<ToolResult> {
  try {
    return await run();
  } catch (err) {
    console.error("census-mcp:", err);
    return { content: [{ type: "text", text: INTERNAL_ERROR_TEXT }], isError: true };
  }
}

// ---------- handlers (bodies come in tasks 2 to 4) ----------

/** The committed geocode cache (read-only file) with an in-process layer for new lookups: nothing is written to disk. */
class LayeredGeocodeCache implements GeocodeCache {
  private readonly session = new Map<string, GeographiesEntry>();
  constructor(private readonly file: GeocodeCache) {}
  async get(key: string): Promise<GeographiesEntry | null> {
    return this.session.get(key) ?? (await this.file.get(key));
  }
  async put(key: string, entry: GeographiesEntry): Promise<void> {
    this.session.set(key, entry);
  }
}

const HINT_CITY_TEXT = { manhattan: "New York", boston: "Boston" } as const;

const geocodeCaches = new Map<string, GeocodeCache>();

function geocodeCacheFor(dataDir: string): GeocodeCache {
  let cache = geocodeCaches.get(dataDir);
  if (cache === undefined) {
    cache = new LayeredGeocodeCache(new FileGeocodeCache({ path: path.join(dataDir, "geocode_cache.json"), readOnly: true }));
    geocodeCaches.set(dataDir, cache);
  }
  return cache;
}

/** Bound to a thrower: `offline: true` must make no request, so a cache miss reports an unavailable geocoder. */
const offlineGeocode: ResolverDeps["fetchGeocode"] = async () => {
  throw new Error("offline: no network request is allowed");
};

export function resolveAddress(deps: McpDeps, input: unknown): Promise<ToolResult> {
  return shell(async () => {
    const v = await validateInput(deps, "resolve_address", input);
    if (!v.ok) return v.error;
    const { address, city, offline } = v.value;
    const root = deps.dirs.data;
    const resolverDeps: ResolverDeps = {
      dataset: () => getDataset({ dataRoot: root }),
      coverage: () => loadCoverageTable(path.join(root, "coverage.json")),
      blockRule: createBlockRuleLoader({ dataRoot: root }),
      cache: geocodeCacheFor(root),
      // The only network call of this tool is the Census geocoder, made by `resolve()` on a cache miss.
      fetchGeocode: offline === true ? offlineGeocode : (deps.fetch as ResolverDeps["fetchGeocode"]),
    };
    // The hint is sent as the city text the geocode cache is keyed by ("New York", "Boston"), so committed entries hit.
    const response = await resolve(city === undefined ? { address } : { address, city: HINT_CITY_TEXT[city] }, resolverDeps);
    return jsonResult(response);
  });
}

export function listDistrictPages(deps: McpDeps, input: unknown): Promise<ToolResult> {
  return shell(async () => {
    const v = await validateInput(deps, "list_district_pages", input);
    if (!v.ok) return v.error;
    const { city, ed } = v.value;
    const index = await deps.pageIndex();
    // Cache reads only (Req 4.4: no network, no model). A missing header or geometry is null, never guessed.
    const pages = await Promise.all(
      index.pages(city, ed).map(async (p) => {
        const [header, geometry] = await Promise.all([deps.cache.getHeader(p), deps.cache.getGeometry(p)]);
        return {
          file: p.file,
          image_index: p.image_index,
          sheet_number: header?.sheet_number ?? null,
          cached: existsSync(path.join(deps.dirs.pageCache, p.file)),
          geometry_source: geometry?.source ?? null,
        };
      }),
    );
    return jsonResult({ city, ed, pages });
  });
}

// ---------- read_page_region ----------

/** The Withheld_Note (experience requirements glossary). The only text a withheld or suppressed target returns. */
export const WITHHELD_NOTE = "This page is withheld at the request of a person on it.";

const LONG_EDGE_MAX = 1600;
const HEADER_LONG_EDGE_MAX = 2576;
const HEADER_QUALITY = 85;

type RegionImage = { kind: "ok"; bytes: Uint8Array } | { kind: "error"; error: ToolResult };

/**
 * The page bytes: the Local_Page_Cache first. Then, in Fixture_Mode, the Fixture_Pages only (no network, no write);
 * otherwise an unsigned GET to the NARA_Bucket, written to the Local_Page_Cache.
 */
async function loadPageBytes(deps: McpDeps, page: Page): Promise<RegionImage> {
  const cached = path.join(deps.dirs.pageCache, page.file);
  try {
    return { kind: "ok", bytes: new Uint8Array(await readFile(cached)) };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
      return { kind: "error", error: toolError("file", "the cached page image could not be read") };
    }
  }
  if (deps.fixtureMode) {
    try {
      return { kind: "ok", bytes: new Uint8Array(await readFile(path.join(deps.dirs.fixturePages, page.file))) };
    } catch {
      return {
        kind: "error",
        error: toolError("file", "this page image is not available in Fixture_Mode (only the Fixture_Pages and the Local_Page_Cache are read)"),
      };
    }
  }
  const fetched = await fetchPage(page, { fetch: deps.fetch });
  if (!fetched.ok) return { kind: "error", error: toolError("file", `the page image could not be fetched (${fetched.reason})`) };
  try {
    await mkdir(deps.dirs.pageCache, { recursive: true });
    await writeFile(cached, fetched.bytes);
  } catch (err) {
    console.error("census-mcp: page cache write failed:", err); // the image is still served
  }
  return { kind: "ok", bytes: fetched.bytes };
}

/**
 * A grayscale JPEG of the pixel box `box` of the page: the intersecting mask rectangles are painted at full resolution
 * before any resize (the order `renderStrip` and `renderPage` use). `width` fixes the output width (the Line_Crop
 * form); otherwise the long edge is capped at `longEdge` and the crop is never enlarged.
 */
async function renderBox(
  bytes: Uint8Array,
  box: PixelBox,
  rects: (W: number, H: number) => PixelBox[],
  out: { width: number; quality: number } | { longEdge: number; quality: number },
): Promise<Uint8Array> {
  return decodeSemaphore.run(async () => {
    try {
      const meta = await sharp(bytes).metadata();
      if (!meta.width || !meta.height) throw new Error("no image size");
      const W = meta.width;
      const H = meta.height;
      // `box` was computed on the same size as the geometry; a different decoded size would be a bug, not an input.
      const cw = box.right - box.left;
      const ch = box.bottom - box.top;
      if (cw < 1 || ch < 1 || box.right > W || box.bottom > H) throw new RangeError("empty or out-of-page box");
      const overlays: OverlayOptions[] = [];
      for (const r of rects(W, H)) {
        const left = Math.max(r.left, box.left);
        const top = Math.max(r.top, box.top);
        const right = Math.min(r.right, box.right);
        const bottom = Math.min(r.bottom, box.bottom);
        if (left >= right || top >= bottom) continue;
        overlays.push({
          input: { create: { width: right - left, height: bottom - top, channels: 3, background: MASK_RGB } },
          left: left - box.left,
          top: top - box.top,
        });
      }
      const extracted = await sharp(bytes)
        .extract({ left: box.left, top: box.top, width: cw, height: ch })
        .removeAlpha()
        .toColourspace("srgb")
        .raw()
        .toBuffer({ resolveWithObject: true });
      const raw = { width: extracted.info.width, height: extracted.info.height, channels: extracted.info.channels };
      let pipeline = sharp(extracted.data, { raw });
      if (overlays.length > 0) {
        const masked = await pipeline.composite(overlays).raw().toBuffer({ resolveWithObject: true });
        pipeline = sharp(masked.data, { raw: { width: masked.info.width, height: masked.info.height, channels: masked.info.channels } });
      }
      pipeline = pipeline.grayscale();
      pipeline =
        "width" in out
          ? pipeline.resize(out.width, Math.max(1, Math.round((ch * out.width) / cw)), { kernel: "lanczos3", fit: "fill" })
          : pipeline.resize({ width: out.longEdge, height: out.longEdge, fit: "inside", withoutEnlargement: true, kernel: "lanczos3" });
      return new Uint8Array(await pipeline.toColourspace("b-w").jpeg({ quality: out.quality }).toBuffer());
    } catch (err) {
      throw new ImageDecodeError(err instanceof Error ? err.message : "undecodable image");
    }
  });
}

/** The pixel box of a `box` Region: the right edge never passes `floor(W x 0.525)`. */
function regionBoxPixels(b: { x0: number; y0: number; x1: number; y1: number }, W: number, H: number): PixelBox {
  return {
    left: Math.floor((W * b.x0) / 100),
    top: Math.floor((H * b.y0) / 100),
    right: Math.min(Math.ceil((W * b.x1) / 100), Math.floor(W * NAME_SIDE_LIMIT), W),
    bottom: Math.min(Math.ceil((H * b.y1) / 100), H),
  };
}

function imageResult(text: unknown, jpeg: Uint8Array): ToolResult {
  return {
    content: [
      { type: "text", text: JSON.stringify(text, null, 2) },
      { type: "image", data: Buffer.from(jpeg).toString("base64"), mimeType: "image/jpeg" },
    ],
  };
}

export function readPageRegion(deps: McpDeps, input: unknown): Promise<ToolResult> {
  return shell(async () => {
    const v = await validateInput(deps, "read_page_region", input);
    if (!v.ok) return v.error;
    const { city, ed, file, region } = v.value;
    const page = (await deps.pageIndex()).pages(city, ed).find((p) => p.file === file);
    if (page === undefined) return toolError("file", `"${file}" is not in the Page_Index for ED ${ed}`);

    // The Suppression_List first: without it no image may be rendered (Req 6.5).
    let sup: SuppressionSet;
    try {
      sup = await deps.suppressions();
    } catch (err) {
      console.error("census-mcp: Suppression_List load failed:", err);
      return toolError("suppressions", "the Suppression_List could not be loaded, so no image is returned");
    }
    const key = { ed, file };
    const note = textResult(WITHHELD_NOTE);
    // Targets that need no geometry to refuse (Req 6.3, 6.4).
    if ("line" in region && suppressedLinesOf(key, sup).includes(region.line)) return note;
    if ("header" in region && headerSuppressed(key, sup)) return note;

    // Cached geometry may already prove the page withheld, so no image is read for it (Req 6.2).
    let geometry = await deps.cache.getGeometry(key);
    if (geometry !== null && withheld(key, sup, geometry)) return note;

    const loaded = await loadPageBytes(deps, page);
    if (loaded.kind === "error") return loaded.error;
    const bytes = loaded.bytes;

    let W: number;
    let H: number;
    try {
      const gray = await decodeGray(bytes);
      W = gray.width;
      H = gray.height;
      geometry ??= computeGeometry(gray).geometry;
    } catch {
      return toolError("file", "the page image could not be decoded");
    }
    if (withheld(key, sup, geometry)) return note;

    const rects = (w: number, h: number): PixelBox[] => maskRects(key, sup, geometry, w, h);
    let jpeg: Uint8Array;
    let extra: Record<string, unknown> = {};
    try {
      if ("page" in region) {
        jpeg = await renderPage(bytes, "preview", rects);
      } else if ("header" in region) {
        jpeg = await renderBox(bytes, pixelBox(W, H, BOX_HEADER), rects, { longEdge: HEADER_LONG_EDGE_MAX, quality: HEADER_QUALITY });
      } else if ("box" in region) {
        jpeg = await renderBox(bytes, regionBoxPixels(region.box, W, H), rects, { longEdge: LONG_EDGE_MAX, quality: LINE_CROP_QUALITY });
      } else {
        const band = geometry.bands[region.line - 1];
        if (band === undefined) return toolError("region.line", "the page has no band for this line");
        jpeg = await renderBox(bytes, lineCropPixelBox(band, W, H), rects, { width: LINE_CROP_WIDTH, quality: LINE_CROP_QUALITY });
        extra = { line: { n: region.line, band: lineBoxPct(band), geometry_source: geometry.source } };
      }
    } catch (err) {
      console.error("census-mcp: render failed:", err);
      return toolError("file", "the page image could not be decoded");
    }
    const size = await imageSize(jpeg);
    return imageResult({ ed, file, region, pixel_size: size ?? null, ...extra }, jpeg);
  });
}

// ---------- get_cached_reading ----------

/** The 11 `PersonRecord` fields (`src/lib/reader/types.ts`) and the 3 header fields: the only keys that may be output. */
const PERSON_KEYS = [
  "line", "surname", "given_name", "surname_from_ditto", "relationship", "sex",
  "age_as_written", "birthplace", "occupation", "industry", "legibility",
] as const;
const HEADER_KEYS = ["date_started", "sheet_number", "enumerator_name"] as const;

export const NO_READING_TEXT = "no reading is cached for this page";

/** Copies the allowed keys only, values verbatim: a stored `race` or any other key cannot pass. */
function pick(source: object, keys: readonly string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const record = source as Record<string, unknown>;
  for (const k of keys) if (Object.hasOwn(record, k)) out[k] = record[k];
  return out;
}

export function getCachedReading(deps: McpDeps, input: unknown): Promise<ToolResult> {
  return shell(async () => {
    const v = await validateInput(deps, "get_cached_reading", input);
    if (!v.ok) return v.error;
    const { ed, file } = v.value;
    const page = (await deps.pageIndex()).pages(v.value.city, ed).find((p) => p.file === file);
    if (page === undefined) return toolError("file", `"${file}" is not in the Page_Index for ED ${ed}`);

    // Cache `get` methods only: no write, no model, no network.
    const [reading, header] = await Promise.all([deps.cache.getReading(page), deps.cache.getHeader(page)]);
    if (reading === null && header === null) return jsonResult({ message: NO_READING_TEXT });

    // Without the Suppression_List nothing may be shown (as in read_page_region).
    let sup: SuppressionSet;
    try {
      sup = await deps.suppressions();
    } catch (err) {
      console.error("census-mcp: Suppression_List load failed:", err);
      return toolError("suppressions", "the Suppression_List could not be loaded, so no reading is returned");
    }
    const key = { ed, file };
    const hidden = new Set(suppressedLinesOf(key, sup));
    const persons = (reading?.persons ?? []).filter((p) => !hidden.has(p.line)).map((p) => pick(p, PERSON_KEYS));
    return jsonResult({ persons, header: header === null || headerSuppressed(key, sup) ? null : pick(header, HEADER_KEYS) });
  });
}

// ---------- get_year_built (nyc-map task 18.1; Req 32.1, 32.2) ----------

/** The text result when no lot matches: not an error, an answer. */
export const NO_LOT_TEXT = "No Manhattan lot in NYC PLUTO matches this house number and street.";

const lotData = new Map<string, Promise<{ index: LotIndex; aliases: AliasIndex }>>();

/** The committed Lot_Index (`app/data/lot_index.json`, tuple form) and Alias_Table, read once per data directory. */
function loadLotData(dataDir: string): Promise<{ index: LotIndex; aliases: AliasIndex }> {
  let p = lotData.get(dataDir);
  if (!p) {
    p = (async () => {
      const raw = JSON.parse(await readFile(path.join(dataDir, "lot_index.json"), "utf8")) as Record<string, unknown>;
      const out: Record<string, LotEntry> = {};
      for (const [k, v] of Object.entries(raw)) {
        const e = Array.isArray(v) ? lotEntryFromTuple(v) : null;
        if (e === null) throw new Error(`lot_index: bad entry ${JSON.stringify(k)}`);
        out[k] = e;
      }
      const aliases = await createAliasLoader({ path: path.join(dataDir, "aliases.json") })();
      return { index: Object.freeze(out), aliases };
    })();
    p.catch(() => lotData.delete(dataDir));
    lotData.set(dataDir, p);
  }
  return p;
}

/**
 * `{ bbl, year, approximate, conflict }` of the Lot_Match, or NO_LOT_TEXT. Reads only the committed files: no network,
 * no file write, no model call. The Lot_Route sends no BBL (Req 30.6); the tool does, for research use (Req 32.1).
 */
export function getYearBuilt(deps: McpDeps, input: unknown): Promise<ToolResult> {
  return shell(async () => {
    const v = await validateInput(deps, "get_year_built", input);
    if (!v.ok) return v.error;
    const { index, aliases } = await loadLotData(deps.dirs.data);
    const m = lotMatch(index, v.value.house_number.trim(), v.value.street.trim(), aliases);
    if (!m) return textResult(NO_LOT_TEXT);
    return jsonResult({ bbl: m.bbl, year: m.year, approximate: m.approximate, conflict: m.conflict });
  });
}
