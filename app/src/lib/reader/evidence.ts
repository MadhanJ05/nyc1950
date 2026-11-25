// Evidence builder and Line_Crop rendering.
// Spec: .kiro/specs/page-reader/design.md sections 9 and 22.4; requirements 8.1, 8.2, 8.4 and 19.1.
//
// Also holds the Suppression_List loader (task 10.1). Not in this file: the Line_Crop route. A line's position comes
// from the Line_Geometry (lineGeometry.ts) and from nothing else: this file holds no row or column percentage.
// Reads no environment variable and makes no model call.

import { readFile as fsReadFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { decodeGray } from "./geometryOps";
import { ImageDecodeError, pageUrl } from "./images";
import { GEOMETRY_VERSION, computeGeometry, lineBoxPct, lineCropPixelBox, type PixelBox } from "./lineGeometry";
import { ReaderUnavailableError, type Page } from "./pageIndex";
import type { Evidence, PageGeometry } from "./types";

// ---------- constants ----------

export const LINE_COUNT = 30;
export const LINE_CROP_WIDTH = 1600;
export const LINE_CROP_QUALITY = 80;

const ED_RE = /^\d{1,3}-\d{1,4}[A-Za-z]?$/;
const LINE_CROP_URL_PREFIX = "/api/reader/line/";
/** `/api/reader/line/<ed>/<file>/<line>?g=<token>`; the token must be the current Geometry_Version (Req 19.13). */
const LINE_CROP_PATH_RE = /^\/api\/reader\/line\/([^/?]+)\/([^/?]+)\/(\d+)\?g=([^&#?]*)$/;

// ---------- Suppression_List ----------

/**
 * The removals made on request, as one set of keys (requirements 8.7, 9.6, 9.7, 18.18, 18.19):
 * - a person entry (ED, file, line) is the key `"${ed}|${file}|${line}"` and hides that person;
 * - a header entry (ED, file, no line) is the key `"${ed}|${file}|header"` and hides that Page's header.
 * A person key never equals a header key (a line is an integer), so neither kind hides the other.
 */
export type SuppressionSet = ReadonlySet<string>;
export const EMPTY_SUPPRESSIONS: SuppressionSet = new Set<string>();
export const suppressionKey = (ed: string, file: string, line: number): string => `${ed}|${file}|${line}`;
export const headerSuppressionKey = (ed: string, file: string): string => `${ed}|${file}|header`;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** An ED or file name usable inside a key: non-empty, no surrounding blanks (they would never match), no `|`. */
const isKeyPart = (v: unknown): v is string => typeof v === "string" && v !== "" && v === v.trim() && !v.includes("|");

/**
 * Parses the text of `suppressions.json`: `{ "schema_version": 1, "entries": [ { "ed", "file", "line"? } ] }`.
 * Other fields of an entry (a note, a date) are ignored.
 *
 * Fails safe: any problem (bad JSON, another schema version, an entry that is not an object, an `ed` or
 * `file` that is not a usable string, a `line` that is present but not an integer 1-30) throws
 * `ReaderUnavailableError`. A removal that cannot be read must never turn into "show everyone", so the
 * reader is unavailable instead. Messages name no entry value.
 */
export function parseSuppressions(text: string): SuppressionSet {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    throw new ReaderUnavailableError("The Suppression_List cannot be parsed.", { cause: e });
  }
  if (!isRecord(raw) || raw.schema_version !== 1 || !Array.isArray(raw.entries)) {
    throw new ReaderUnavailableError("The Suppression_List has an unsupported layout.");
  }
  const keys = new Set<string>();
  for (const entry of raw.entries) {
    if (!isRecord(entry) || !isKeyPart(entry.ed) || !isKeyPart(entry.file)) {
      throw new ReaderUnavailableError("The Suppression_List has an invalid entry.");
    }
    if (!("line" in entry)) {
      keys.add(headerSuppressionKey(entry.ed, entry.file));
    } else if (Number.isInteger(entry.line) && (entry.line as number) >= 1 && (entry.line as number) <= LINE_COUNT) {
      keys.add(suppressionKey(entry.ed, entry.file, entry.line as number));
    } else {
      throw new ReaderUnavailableError("The Suppression_List has an invalid entry.");
    }
  }
  return keys;
}

export interface SuppressionLoaderOptions {
  /** Default: `<cwd>/data/suppressions.json` (copied from `data/ref/` at prebuild, task 9.2). */
  path?: string;
  /** Default: node:fs/promises readFile(path, "utf8"). */
  readFile?: (path: string) => Promise<string>;
}

/**
 * A loader that reads the file once per instance and returns the same set afterwards. A failed load is
 * forgotten, so the next call tries again; it is never turned into an empty set. Rejects with
 * `ReaderUnavailableError` when the file is missing, unreadable or invalid. Concurrent callers share one load.
 */
export function createSuppressionLoader(options: SuppressionLoaderOptions = {}): () => Promise<SuppressionSet> {
  const file = options.path ?? path.join(process.cwd(), "data", "suppressions.json");
  const read = options.readFile ?? ((p: string) => fsReadFile(p, "utf8"));
  let pending: Promise<SuppressionSet> | null = null;
  return () => {
    if (pending) return pending;
    const attempt = (async () => {
      let text: string;
      try {
        text = await read(file);
      } catch (e) {
        throw new ReaderUnavailableError("The Suppression_List file cannot be read.", { cause: e });
      }
      return parseSuppressions(text);
    })();
    pending = attempt;
    attempt.catch(() => {
      if (pending === attempt) pending = null;
    });
    return attempt;
  };
}

/** Process-wide loader for the committed file. The route files (task 9.2) bind it as `ReaderDeps.suppressions`. */
export const loadSuppressions = createSuppressionLoader();

// ---------- Evidence ----------

/** Evidence for one person read from `line` of `page`. Does not validate; see `validEvidence`. */
export function buildEvidence(page: Page, line: number, geometry: PageGeometry): Evidence {
  const band = Number.isInteger(line) && line >= 1 && line <= LINE_COUNT ? geometry.bands[line - 1] : undefined;
  return {
    ed: page.ed,
    file: page.file,
    image_url: pageUrl(page.folder, page.file),
    image_index: page.image_index,
    line,
    line_crop_url: `${LINE_CROP_URL_PREFIX}${encodeURIComponent(page.ed)}/${encodeURIComponent(page.file)}/${line}?g=${encodeURIComponent(GEOMETRY_VERSION)}`,
    line_box_pct: band ? lineBoxPct(band) : { x: 0, y: 0, w: 0, h: 0 },
    geometry_source: geometry.source,
  };
}

/** `/api/reader/header/<ed>/<file>`: the Header_Crop of a Page (Req 18.12). The same two components as the Line_Crop URL. */
export function headerCropUrl(ed: string, file: string): string {
  return `/api/reader/header/${encodeURIComponent(ed)}/${encodeURIComponent(file)}`;
}

const isNonEmptyString = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";
const isFiniteNumber = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

function safeDecode(s: string): string | null {
  try {
    return decodeURIComponent(s);
  } catch {
    return null;
  }
}

/**
 * True only when every Evidence field is present and in range, and the image URL and the
 * Line_Crop URL both encode the same ED, file and line as the Evidence fields (requirement 8.2).
 * Never throws, whatever it is given.
 */
export function validEvidence(e: unknown): e is Evidence {
  if (typeof e !== "object" || e === null) return false;
  const r = e as Record<string, unknown>;
  if (!isNonEmptyString(r.ed) || !ED_RE.test(r.ed)) return false;
  if (!isNonEmptyString(r.file) || r.file.includes("/")) return false;
  if (!isNonEmptyString(r.image_url) || !isNonEmptyString(r.line_crop_url)) return false;
  if (!Number.isInteger(r.image_index) || (r.image_index as number) < 1) return false;
  if (!Number.isInteger(r.line) || (r.line as number) < 1 || (r.line as number) > LINE_COUNT) return false;
  const box = r.line_box_pct as Record<string, unknown> | null | undefined;
  if (typeof box !== "object" || box === null) return false;
  if (![box.x, box.y, box.w, box.h].every(isFiniteNumber)) return false;
  if ((box.w as number) <= 0 || (box.h as number) <= 0) return false;
  if (r.geometry_source !== "detected" && r.geometry_source !== "calibrated") return false;

  // image_url: the S3 URL of the same file (last path segment).
  let url: URL;
  try {
    url = new URL(r.image_url);
  } catch {
    return false;
  }
  const lastSegment = url.pathname.split("/").pop() ?? "";
  if (safeDecode(lastSegment) !== r.file) return false;

  // line_crop_url: /api/reader/line/<ed>/<file>/<line>?g=<current Geometry_Version> for the same ED, file and line.
  const m = LINE_CROP_PATH_RE.exec(r.line_crop_url);
  if (!m) return false;
  if (m[4] !== encodeURIComponent(GEOMETRY_VERSION)) return false;
  return safeDecode(m[1]) === r.ed && safeDecode(m[2]) === r.file && m[3] === String(r.line);
}

// ---------- Line_Crop rendering ----------

export interface LineCropRender {
  /** Grayscale JPEG, width 1600, quality 80, one channel, no metadata. */
  jpeg: Uint8Array;
  /** The Page_Geometry computed from the decoded image this crop was cut from. Never read from the cache (Req 19.9). */
  geometry: PageGeometry;
  /** The integer pixel box that was cut, on the decoded image. */
  box: PixelBox;
  /** Printed rules the Line_Geometry located (0 for a Calibrated_Geometry that found none). */
  rules: number;
}

/**
 * The Line_Crop of line `line` of the page image `bytes` (design 22.4): decodes the image once to a grayscale
 * raster, computes the Page_Geometry from that raster, takes the Line_Band of the line, converts it with
 * `lineCropPixelBox` (`bandPixelBox` with `right` clamped to `floor(W x 0.525)`), cuts that box from the same raster, resizes it to width 1600 (lanczos3) and encodes a
 * single-channel JPEG at quality 80 without metadata. A pure function of the bytes, the line and the
 * Geometry_Version, so repeated renders are byte-identical. Never reads the Page_Geometry cache.
 * Throws RangeError for a bad line and ImageDecodeError for an undecodable image or an empty band box.
 */
export async function renderLineCrop(bytes: Uint8Array, line: number): Promise<LineCropRender> {
  if (!Number.isInteger(line) || line < 1 || line > LINE_COUNT) {
    throw new RangeError("line must be an integer from 1 to 30");
  }
  const gray = await decodeGray(bytes);
  const { geometry, rules } = computeGeometry(gray);
  const band = geometry.bands[line - 1];
  if (!band) throw new ImageDecodeError("no band for the line");
  const box = lineCropPixelBox(band, gray.width, gray.height);
  const cutW = box.right - box.left;
  const cutH = box.bottom - box.top;
  if (cutW < 1 || cutH < 1) throw new ImageDecodeError("empty line band");
  try {
    // The raster is already decoded (inside the decode semaphore, by decodeGray); cutting and encoding it needs no second decode.
    const out = await sharp(gray.data, { raw: { width: gray.width, height: gray.height, channels: 1 } })
      .extract({ left: box.left, top: box.top, width: cutW, height: cutH })
      .resize(LINE_CROP_WIDTH, Math.max(1, Math.round((cutH * LINE_CROP_WIDTH) / cutW)), { kernel: "lanczos3", fit: "fill" })
      .toColourspace("b-w")
      .jpeg({ quality: LINE_CROP_QUALITY }) // no withMetadata(): nothing is carried over
      .toBuffer();
    return { jpeg: new Uint8Array(out), geometry, box, rules };
  } catch (err) {
    throw new ImageDecodeError(err instanceof Error ? err.message : "undecodable image");
  }
}
