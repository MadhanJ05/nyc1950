// Page image fetch and crops.
// Spec: .kiro/specs/page-reader/design.md section 4; requirements 3.1, 3.2, 3.3, 3.6, 3.7.
//
// - fetchPage: S3 only (no IIIF path), 20 s per attempt, at most 2 attempts, retry only after a
//   timeout, a connection error or a 5xx response. Any other failure is final.
// - cropBox / BOX_STRIP / BOX_TOP: the integer pixel geometry of pipeline/lib.py crop().
// - makeCrop: sharp grayscale, lanczos3, JPEG quality 85, single channel, at most 4 decodes at once.
// - makeStreetCrop / makeScanCrops: the Street_Crop (BOX_STREET rotated 90 degrees clockwise) and the pair of
//   scan images, cut from one decoded page (design section 18).
//
// This file reads no environment variable and makes no model call. I/O is injected.

import sharp from "sharp";

// ---------- S3 URL ----------

export const S3_PREFIX = "https://nara-1950-census.s3.us-east-2.amazonaws.com/";
export const FETCH_TIMEOUT_MS = 20_000;
export const MAX_FETCH_ATTEMPTS = 2;

/** `<folder>/<file>` under the S3 prefix. Every path segment is percent-encoded; slashes in the folder stay separators. */
export function pageUrl(folder: string, file: string): string {
  const segments = [...folder.split("/"), file].filter((s) => s !== "");
  return S3_PREFIX + segments.map(encodeURIComponent).join("/");
}

// ---------- fetch ----------

/** The part of `fetch` this module uses. The global `fetch` fits. */
export type FetchLike = (url: string, init: { signal: AbortSignal }) => Promise<Response>;

export type FetchFailureReason = "timeout" | "network" | "http_5xx" | "http_4xx" | "http_other" | "empty" | "decode";

export type AttemptResult =
  | { ok: true; bytes: Uint8Array }
  | { ok: false; reason: Exclude<FetchFailureReason, "decode">; retryable: boolean; status?: number };

export type FetchPageResult =
  | { ok: true; bytes: Uint8Array; width: number; height: number; attempts: number }
  | { status: "fetch_failed"; ok: false; reason: FetchFailureReason; attempts: number; httpStatus?: number };

function isTimeout(err: unknown): boolean {
  const name = (err as { name?: unknown } | null)?.name;
  return name === "TimeoutError" || name === "AbortError";
}

/**
 * One fetch attempt with its own `AbortSignal.timeout`. The timeout also covers reading the body.
 * Retryable: timeout, connection error (any thrown error), HTTP 5xx. Everything else is final.
 * Never throws.
 */
export async function fetchAttempt(url: string, fetchFn: FetchLike, timeoutMs: number): Promise<AttemptResult> {
  let res: Response;
  let body: ArrayBuffer;
  try {
    const signal = AbortSignal.timeout(Math.max(1, Math.floor(timeoutMs)));
    res = await fetchFn(url, { signal });
    if (res.status >= 500 && res.status <= 599) {
      await res.body?.cancel().catch(() => undefined);
      return { ok: false, reason: "http_5xx", retryable: true, status: res.status };
    }
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      const reason = res.status >= 400 && res.status <= 499 ? "http_4xx" : "http_other";
      return { ok: false, reason, retryable: false, status: res.status };
    }
    body = await res.arrayBuffer();
  } catch (err) {
    return { ok: false, reason: isTimeout(err) ? "timeout" : "network", retryable: true };
  }
  if (body.byteLength === 0) return { ok: false, reason: "empty", retryable: false, status: res.status };
  return { ok: true, bytes: new Uint8Array(body) };
}

export interface FetchPageOptions {
  fetch?: FetchLike;
  /** Per-attempt timeout. Default 20 s. */
  timeoutMs?: number;
  /** Total attempts, 1 or 2. Default 2. Never more than 2. */
  maxAttempts?: number;
}

/**
 * Fetches a Page image from S3 and checks that it is a decodable image (header check; the full
 * decode happens in `makeCrop`, which throws `ImageDecodeError` for a body that is only damaged
 * later on). Never throws. A decode failure is final: no retry.
 */
export async function fetchPage(
  page: { folder: string; file: string },
  opts: FetchPageOptions = {},
): Promise<FetchPageResult> {
  const fetchFn: FetchLike = opts.fetch ?? ((url, init) => fetch(url, init));
  const timeoutMs = opts.timeoutMs ?? FETCH_TIMEOUT_MS;
  const maxAttempts = Math.min(MAX_FETCH_ATTEMPTS, Math.max(1, Math.floor(opts.maxAttempts ?? MAX_FETCH_ATTEMPTS)));
  const url = pageUrl(page.folder, page.file);

  let attempts = 0;
  for (;;) {
    attempts += 1;
    const r = await fetchAttempt(url, fetchFn, timeoutMs);
    if (r.ok) {
      const size = await imageSize(r.bytes);
      if (!size) return { ok: false, status: "fetch_failed", reason: "decode", attempts };
      return { ok: true, bytes: r.bytes, width: size.width, height: size.height, attempts };
    }
    if (!r.retryable || attempts >= maxAttempts) {
      return { ok: false, status: "fetch_failed", reason: r.reason, attempts, httpStatus: r.status };
    }
  }
}

/** Width and height from the image header, or null when the bytes are not a decodable image. */
export async function imageSize(bytes: Uint8Array): Promise<{ width: number; height: number } | null> {
  try {
    const m = await sharp(bytes).metadata();
    if (!m.width || !m.height || m.width < 1 || m.height < 1) return null;
    return { width: m.width, height: m.height };
  } catch {
    return null;
  }
}

// ---------- crop geometry ----------

/** Percent box of the page: [x, y, w, h]. Same convention as `pipeline/lib.py`. */
export type Box = readonly [number, number, number, number];

/** Address_Crop: line numbers, street, house number. `lib.BOX_STRIP`. */
export const BOX_STRIP: Box = [5, 17, 13, 52];
/** Household_Crop: lines 1-30, every person column. `lib.BOX_TOP`. */
export const BOX_TOP: Box = [5, 17, 88, 52];
/**
 * Street_Crop box: column 1 (the street names, written vertically in Manhattan and Boston). Same vertical band as
 * BOX_STRIP, so line positions in the two crops line up. Read off 8 cached pages (design section 18.1).
 */
export const BOX_STREET: Box = [7.4, 17, 1.9, 52];

/**
 * Header_Crop: the printed header block at the top right of a page (date started, sheet number, enumerator's
 * signature). Not part of `lib.py`; the box was read off sample pages (design section 17).
 */
export const BOX_HEADER: Box = [68, 3, 32, 11];

export const MAX_EDGE = 2576;
export const MAX_PIXELS = 3_750_000;

export interface CropGeometry {
  /** Source pixel box, `left`/`top` inclusive, `right`/`bottom` exclusive (PIL `crop` convention). */
  left: number;
  top: number;
  right: number;
  bottom: number;
  /** Output size after the API-limit downscale. */
  width: number;
  height: number;
}

/**
 * Mirrors `pipeline/lib.py crop()` line for line:
 *
 *   box   = (int(W*x/100), int(H*y/100), int(W*(x+w)/100), int(H*(y+h)/100))
 *   s     = min(1.0, 2576 / max(cw, ch), (3_750_000 / (cw*ch)) ** 0.5)
 *   out   = (int(cw*s), int(ch*s)) if s < 1.0 else (cw, ch)
 *
 * Rounding: Python's `int()` truncates toward zero and the original code never calls `round()`,
 * so there is no round-half-even case to reproduce. The JavaScript equivalent of `int()` is
 * `Math.trunc` (never `Math.round`, which rounds half up). All inputs to `trunc` are
 * non-negative, so trunc equals floor.
 *
 * Operation order is kept identical: `W * x` is an exact integer product (W, x are integers),
 * then one correctly rounded IEEE division by 100, in both languages. Because the quotient of
 * an integer by 100 is either an integer or at least 0.01 away from one, the truncation cannot
 * flip on a last-bit difference.
 *
 * The one operation that is not bit-identical by construction is `x ** 0.5`: Python calls the C
 * library `pow`, JavaScript calls its own `Math.pow`. Both are within 1 ulp, and the golden
 * table of task 2.4 is what proves they give the same integers over the tested sizes. `Math.pow`
 * is used (not `Math.sqrt`) because it is the direct counterpart of Python's `**`.
 */
export function cropBox(W: number, H: number, box: Box): CropGeometry {
  const [x, y, w, h] = box;
  const left = Math.trunc((W * x) / 100);
  const top = Math.trunc((H * y) / 100);
  const right = Math.trunc((W * (x + w)) / 100);
  const bottom = Math.trunc((H * (y + h)) / 100);
  const cw = right - left;
  const ch = bottom - top;
  if (!(cw > 0 && ch > 0)) {
    // lib.py would raise ZeroDivisionError here. Pages are never this small.
    throw new RangeError(`empty crop for a ${W}x${H} page`);
  }
  const s = Math.min(1.0, MAX_EDGE / Math.max(cw, ch), Math.pow(MAX_PIXELS / (cw * ch), 0.5));
  const width = s < 1.0 ? Math.trunc(cw * s) : cw;
  const height = s < 1.0 ? Math.trunc(ch * s) : ch;
  return { left, top, right, bottom, width, height };
}

// ---------- decode semaphore ----------

export const MAX_CONCURRENT_DECODES = 4;

/** FIFO counting semaphore. */
export class Semaphore {
  private free: number;
  private readonly waiters: (() => void)[] = [];
  constructor(readonly limit: number) {
    this.free = limit;
  }
  get inUse(): number {
    return this.limit - this.free;
  }
  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.free > 0) {
      this.free -= 1;
    } else {
      await new Promise<void>((resolve) => this.waiters.push(resolve));
      // The slot was handed over by release(); `free` was not incremented.
    }
    try {
      return await fn();
    } finally {
      const next = this.waiters.shift();
      if (next) next();
      else this.free += 1;
    }
  }
}

/** At most 4 page decodes at once per instance (bounds raw-pixel memory). */
export const decodeSemaphore = new Semaphore(MAX_CONCURRENT_DECODES);

// ---------- crop ----------

export class ImageDecodeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ImageDecodeError";
  }
}

export interface CropResult {
  jpeg: Uint8Array;
  width: number;
  height: number;
  geometry: CropGeometry;
}

/**
 * Crops a page image to `box` as a single-channel grayscale JPEG (quality 85, lanczos3 downscale).
 * Throws `ImageDecodeError` when the bytes cannot be decoded; callers mark the Page `fetch_failed`.
 * Pixel values may differ slightly from PIL's; parity is defined on the box and the output size.
 */
export async function makeCrop(bytes: Uint8Array, box: Box): Promise<CropResult> {
  return decodeSemaphore.run(() => cropOnce(bytes, box, false));
}

/**
 * Street_Crop (Req 3.9): BOX_STREET, grayscale, rotated 90 degrees clockwise so that the vertical street names read
 * horizontally (line 1 at the right end, line 30 at the left end), then the shared downscale limits. `geometry` is
 * the unrotated source box; `width` and `height` are the rotated output size.
 */
export async function makeStreetCrop(bytes: Uint8Array): Promise<CropResult> {
  return decodeSemaphore.run(() => cropOnce(bytes, BOX_STREET, true));
}

/**
 * The two images of a scan call, from one decode slot: image 1 the Address_Crop, image 2 the Street_Crop.
 * Throws `ImageDecodeError` when either cannot be produced (the Page is then `fetch_failed`, Req 3.11).
 */
export async function makeScanCrops(bytes: Uint8Array): Promise<{ address: CropResult; street: CropResult }> {
  return decodeSemaphore.run(async () => {
    const address = await cropOnce(bytes, BOX_STRIP, false);
    const street = await cropOnce(bytes, BOX_STREET, true);
    return { address, street };
  });
}

async function cropOnce(bytes: Uint8Array, box: Box, rotateClockwise: boolean): Promise<CropResult> {
  {
    try {
      const meta = await sharp(bytes).metadata();
      if (!meta.width || !meta.height) throw new Error("no image size");
      const geometry = cropBox(meta.width, meta.height, box);
      const { left, top, right, bottom, width, height } = geometry;
      let pipeline = sharp(bytes)
        .extract({ left, top, width: right - left, height: bottom - top })
        .grayscale();
      // The rotation turns a w x h box into an h x w image; `width` and `height` are of the unrotated box.
      if (rotateClockwise) pipeline = pipeline.rotate(90);
      const outW = rotateClockwise ? height : width;
      const outH = rotateClockwise ? width : height;
      const srcW = rotateClockwise ? bottom - top : right - left;
      const srcH = rotateClockwise ? right - left : bottom - top;
      if (outW !== srcW || outH !== srcH) {
        pipeline = pipeline.resize(outW, outH, { kernel: "lanczos3", fit: "fill" });
      }
      const { data, info } = await pipeline
        .toColourspace("b-w")
        .jpeg({ quality: 85 })
        .toBuffer({ resolveWithObject: true });
      return { jpeg: new Uint8Array(data), width: info.width, height: info.height, geometry };
    } catch (err) {
      throw new ImageDecodeError(err instanceof Error ? err.message : "undecodable image");
    }
  }
}
