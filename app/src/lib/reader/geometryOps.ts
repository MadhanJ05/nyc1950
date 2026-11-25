// Read path of the Line_Geometry: decode a Page image to a grayscale raster and make sure the Page_Geometry of a
// Page is in the Reader_Cache.
// Spec: .kiro/specs/page-reader/design.md sections 22.6 and 22.8; requirements 19.11, 19.12, 19.16.
//
// `ensurePageGeometry` makes no model call, writes no attempt to the attempt ledger, puts nothing in the image memo
// and adds $0 to the Spend_Ledger. It never throws and never changes the state of a Page: when anything goes wrong
// it stores nothing and the result of the request is what it would have been without it.
//
// This file reads no environment variable. All I/O (fetch, cache, clock, log) is injected.

import sharp from "sharp";
import type { ReaderCache } from "./cache";
import { ImageDecodeError, decodeSemaphore, fetchPage, type FetchLike } from "./images";
import { computeGeometry, type GrayImage } from "./lineGeometry";
import { safeLog, type ReaderLogger } from "./log";
import type { Page } from "./pageIndex";
import { attemptTimeout, canStart, type Deadline, type ImageMemo } from "./pageOps";

/** The one S3 attempt of a geometry fetch gives up after this long (Req 19.11). */
export const GEOMETRY_FETCH_TIMEOUT_MS = 8000;

/**
 * Decodes image bytes to one grayscale channel, row-major, 0 = black. Runs inside the 4-decode semaphore of
 * `images.ts`, so the raw-pixel memory of all decodes together stays bounded. Throws `ImageDecodeError` when the
 * bytes cannot be decoded.
 */
export async function decodeGray(bytes: Uint8Array): Promise<GrayImage> {
  return decodeSemaphore.run(async () => {
    try {
      const { data, info } = await sharp(bytes).removeAlpha().grayscale().raw().toBuffer({ resolveWithObject: true });
      if (info.channels !== 1 || info.width < 1 || info.height < 1 || data.length !== info.width * info.height) {
        throw new Error("not a single-channel raster");
      }
      return { width: info.width, height: info.height, data: new Uint8Array(data.buffer, data.byteOffset, data.byteLength) };
    } catch (err) {
      throw new ImageDecodeError(err instanceof Error ? err.message : "undecodable image");
    }
  });
}

/** What `ensurePageGeometry` needs. Deliberately has no model, guard or attempt ledger. */
export interface GeometryDeps {
  cache: ReaderCache;
  fetch: FetchLike;
  now: () => number;
  /** Receives one `line_geometry` event per computation (Req 19.16). */
  log?: ReaderLogger;
}

/**
 * Makes sure the Page_Geometry of `page` is cached (design 22.6). In order:
 *  1. a valid cached Page_Geometry: done, no S3 request;
 *  2. the image bytes that `readPage` or `readHeader` already fetched in this request (`imageMemo`): no S3 request.
 *     A memo entry that records a failed or skipped fetch means no geometry now;
 *  3. no memo entry (the reading and the header came from the cache): one S3 attempt of at most 8 s, no retry, only
 *     while a new attempt may still start. It is not recorded anywhere and not put in the memo.
 * The bytes are decoded, `computeGeometry` runs and the result is stored, `detected` and `calibrated` alike.
 * Any failure stores nothing and is swallowed.
 */
export async function ensurePageGeometry(
  page: Page,
  deps: GeometryDeps,
  deadline: Deadline,
  imageMemo?: ImageMemo,
): Promise<void> {
  try {
    if ((await deps.cache.getGeometry(page)) !== null) return;

    let bytes: Uint8Array;
    const memoized = imageMemo?.get(page.file);
    if (memoized !== undefined) {
      const img = await memoized;
      if (!img.ok) return;
      bytes = img.bytes;
    } else {
      if (!canStart(deadline, deps.now())) return;
      const timeoutMs = attemptTimeout(deadline, deps.now(), GEOMETRY_FETCH_TIMEOUT_MS);
      const fetched = await fetchPage(page, { fetch: deps.fetch, timeoutMs, maxAttempts: 1 });
      if (!fetched.ok) return;
      bytes = fetched.bytes;
    }

    const t0 = deps.now();
    const gray = await decodeGray(bytes);
    const { geometry, rules } = computeGeometry(gray);
    await deps.cache.putGeometry(page, geometry);
    if (deps.log) {
      safeLog(deps.log, {
        code: "line_geometry",
        ed: page.ed,
        file: page.file,
        source: geometry.source,
        count: rules,
        ms: deps.now() - t0,
      });
    }
  } catch {
    /* no geometry now: the Evidence says `calibrated` and a later read request tries again (Req 19.12) */
  }
}
