// Evidence builder, Line_Crop geometry and Line_Crop rendering.
// Spec: .kiro/specs/page-reader/design.md section 9; requirements 8.1, 8.2 and 8.4.
//
// Also holds the Suppression_List loader (task 10.1). Not in this file: the Line_Crop route.
// Reads no environment variable and makes no model call.

import { readFile as fsReadFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { ImageDecodeError, decodeSemaphore, pageUrl } from "./images";
import { ReaderUnavailableError, type Page } from "./pageIndex";
import type { Evidence } from "./types";

// ---------- constants ----------

export const LINE_COUNT = 30;
/** Household_Crop rows (percent of page height): line 1 starts at 17 %, line 30 ends at 69 %. */
export const ROWS_TOP_PCT = 17;
export const ROWS_BOTTOM_PCT = 69;
/** Household_Crop horizontal extent (percent of page width). */
export const X_LEFT_PCT = 5;
export const X_RIGHT_PCT = 93;
/** Vertical margin on each side of a line's centre, in line pitches. */
export const MARGIN_PITCHES = 1.25;
export const LINE_CROP_WIDTH = 1600;
export const LINE_CROP_QUALITY = 80;

const ED_RE = /^\d{1,3}-\d{1,4}[A-Za-z]?$/;
const LINE_CROP_PATH_RE = /^\/api\/reader\/line\/([^/]+)\/([^/]+)\/(\d+)$/;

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

/** Percent geometry of line `n` (its own band, one pitch tall) for the full-page zoom outline. */
function lineBoxPct(n: number): Evidence["line_box_pct"] {
  const pitch = (ROWS_BOTTOM_PCT - ROWS_TOP_PCT) / LINE_COUNT;
  const round = (v: number) => Math.round(v * 1000) / 1000;
  return {
    x: X_LEFT_PCT,
    y: round(ROWS_TOP_PCT + (n - 1) * pitch),
    w: X_RIGHT_PCT - X_LEFT_PCT,
    h: round(pitch),
  };
}

/** Evidence for one person read from `line` of `page`. Does not validate; see `validEvidence`. */
export function buildEvidence(page: Page, line: number): Evidence {
  return {
    ed: page.ed,
    file: page.file,
    image_url: pageUrl(page.folder, page.file),
    image_index: page.image_index,
    line,
    line_crop_url: `/api/reader/line/${encodeURIComponent(page.ed)}/${encodeURIComponent(page.file)}/${line}`,
    line_box_pct: Number.isInteger(line) && line >= 1 && line <= LINE_COUNT ? lineBoxPct(line) : { x: 0, y: 0, w: 0, h: 0 },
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

  // image_url: the S3 URL of the same file (last path segment).
  let url: URL;
  try {
    url = new URL(r.image_url);
  } catch {
    return false;
  }
  const lastSegment = url.pathname.split("/").pop() ?? "";
  if (safeDecode(lastSegment) !== r.file) return false;

  // line_crop_url: /api/reader/line/<ed>/<file>/<line> for the same ED, file and line.
  const m = LINE_CROP_PATH_RE.exec(r.line_crop_url);
  if (!m) return false;
  return safeDecode(m[1]) === r.ed && safeDecode(m[2]) === r.file && m[3] === String(r.line);
}

// ---------- Line_Crop geometry ----------

export interface LineCropBox {
  left: number;
  top: number;
  /** Exclusive right and bottom edges, like `CropGeometry` in images.ts. */
  right: number;
  bottom: number;
  /** Output size after the resize to width 1600. */
  width: number;
  height: number;
}

const floorDiv = (a: number, b: number): number => Math.floor(a / b);
const ceilDiv = (a: number, b: number): number => Math.ceil(a / b);

/**
 * Crop box of line `n` (1..30) on a page of W x H pixels. A pure function of its three inputs.
 *
 *   T = trunc(H*17/100), B = trunc(H*69/100), L = trunc(W*5/100), R = trunc(W*93/100)
 *   p = (B - T) / 30,  c(n) = T + (n - 0.5) p
 *   top = max(0, floor(c - 1.25 p)),  bottom = min(H, ceil(c + 1.25 p))
 *
 * The vertical edges are evaluated in exact integer arithmetic. With D = B - T:
 *   c - 1.25 p = T + (4n - 7) D / 120,  c + 1.25 p = T + (4n + 3) D / 120.
 */
export function lineCropBox(W: number, H: number, n: number): LineCropBox {
  if (!Number.isInteger(W) || !Number.isInteger(H) || W < 1 || H < 1) {
    throw new RangeError("page size must be positive integers");
  }
  if (!Number.isInteger(n) || n < 1 || n > LINE_COUNT) {
    throw new RangeError("line must be an integer from 1 to 30");
  }
  const T = Math.trunc((H * ROWS_TOP_PCT) / 100);
  const B = Math.trunc((H * ROWS_BOTTOM_PCT) / 100);
  const L = Math.trunc((W * X_LEFT_PCT) / 100);
  const R = Math.trunc((W * X_RIGHT_PCT) / 100);
  const D = B - T;
  const top = Math.max(0, T + floorDiv((4 * n - 7) * D, 120));
  const bottom = Math.min(H, T + ceilDiv((4 * n + 3) * D, 120));
  const cropW = R - L;
  const cropH = bottom - top;
  if (cropW < 1 || cropH < 1) throw new RangeError("page too small for a line crop");
  return {
    left: L,
    top,
    right: R,
    bottom,
    width: LINE_CROP_WIDTH,
    height: Math.max(1, Math.round((cropH * LINE_CROP_WIDTH) / cropW)),
  };
}

// ---------- Line_Crop rendering ----------

/**
 * JPEG of line `line` of the page image `bytes`: grayscale, width 1600 (lanczos3), quality 80,
 * single channel, no metadata. Deterministic: same bytes and line give the same output bytes.
 * Throws RangeError for a bad line and ImageDecodeError for an undecodable image.
 */
export async function renderLineCrop(bytes: Uint8Array, line: number): Promise<Uint8Array> {
  if (!Number.isInteger(line) || line < 1 || line > LINE_COUNT) {
    throw new RangeError("line must be an integer from 1 to 30");
  }
  return decodeSemaphore.run(async () => {
    let box: LineCropBox;
    try {
      const meta = await sharp(bytes).metadata();
      if (!meta.width || !meta.height) throw new Error("no image size");
      box = lineCropBox(meta.width, meta.height, line);
    } catch (err) {
      throw new ImageDecodeError(err instanceof Error ? err.message : "undecodable image");
    }
    try {
      const out = await sharp(bytes)
        .extract({ left: box.left, top: box.top, width: box.right - box.left, height: box.bottom - box.top })
        .grayscale()
        .resize(box.width, box.height, { kernel: "lanczos3", fit: "fill" })
        .toColourspace("b-w")
        .jpeg({ quality: LINE_CROP_QUALITY }) // sharp drops EXIF/ICC unless withMetadata() is called
        .toBuffer();
      return new Uint8Array(out);
    } catch (err) {
      throw new ImageDecodeError(err instanceof Error ? err.message : "undecodable image");
    }
  });
}
