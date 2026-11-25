// The handwriting crop of the Share_Card (experience design section 12; Requirements 17.3 to 17.6, 23.1).
//
// `shareCrop` finds, with no model call and no network geocoding request, the lines of a Record_URL's address on a
// cached page and cuts them out of one page image. It returns `null` whenever the honest card is the text-only one:
// the address is not in the geocode cache, a page of the ED is not scanned, the page has no cached reading or no
// `detected` geometry, a line in the crop (or an overlapping header) is on the Suppression_List, or the page image
// cannot be fetched in 8 s with one attempt. A `calibrated` geometry is a guess about where a line is, so it never
// gives a crop.
//
// What it reads: the resolver (cache only, via the injected `resolve`), the Reader_Cache (scans, readings, geometry),
// the Page_Index, the Alias_Table, the Suppression_List, and at most one page image. No pixel of that image from right
// of `floor(W x 0.525)` is used (the Name_Side_Limit, strict in pixels).
import sharp from "sharp";
import type { ReaderCache } from "../reader/cache";
import { suppressionKey, type SuppressionSet } from "../reader/evidence";
import { BOX_HEADER, decodeSemaphore, fetchPage, type FetchLike } from "../reader/images";
import { bandPixelBox, type PixelBox } from "../reader/lineGeometry";
import { findLineMatches, interpretPages, type AliasIndex, type PageSlot } from "../reader/match";
import type { PageIndex } from "../reader/pageIndex";
import type { CoveredCity, LineMatch, LineSegment, PageGeometry, PageScan } from "../reader/types";
import type { ResolveResponse } from "../resolver/types";
import { MAX_EDS, parseAddress } from "../ui/orchestrator";
import { CITY_QUERY } from "../ui/messages";
import { headerSuppressed, pixelBox, suppressedLinesOf } from "./pageImage";

/** The one page fetch of a Share_Card: 8 s, one attempt (design section 12, step 5). */
export const SHARE_FETCH_TIMEOUT_MS = 8_000;
/** The crop covers at most this many lines (design section 12, step 3). */
export const SHARE_MAX_LINES = 6;
/** The crop starts at 6% of the page width. */
export const SHARE_LEFT = 0.06;
/**
 * The Share_Crop_Limit: the crop ends at x <= 36% of the page width (address, name and relationship columns only).
 * The card travels without its context, so its crop stops before the race column; it is stricter than the
 * Name_Side_Limit (0.525), which the in-app Line_Crop, strip and thumbnail keep.
 */
export const SHARE_CROP_LIMIT = 0.36;
/** The width of the crop image: the crop is never enlarged. */
export const SHARE_CROP_WIDTH = 1200;
export const SHARE_CROP_QUALITY = 80;

export interface ShareCrop {
  /** A grayscale JPEG of the crop. */
  jpeg: Uint8Array;
  width: number;
  height: number;
  /** The source of the crop, for the plate caption: the ED and the lines of the page (never a person). */
  ed: string;
  file: string;
  firstLine: number;
  lastLine: number;
}

/** Everything `shareCrop` reads. All of it is injected: this module never reads the environment. */
export interface ShareCropDeps {
  /** A cache-only `handleResolve`: it answers from the geocode cache and never makes a geocoding request. */
  resolve: (req: Request) => Promise<Response>;
  pageIndex: () => Promise<PageIndex>;
  aliases: () => Promise<AliasIndex>;
  suppressions: () => Promise<SuppressionSet>;
  cache: Pick<ReaderCache, "getScans" | "getGeometry" | "getReading">;
  fetch: FetchLike;
}

/** The lines the crop covers: the segment's lines, at most `SHARE_MAX_LINES` from the first. */
export function cropLines(segment: Pick<LineSegment, "first_line" | "last_line">): { first: number; last: number } {
  return { first: segment.first_line, last: Math.min(segment.last_line, segment.first_line + SHARE_MAX_LINES - 1) };
}

/**
 * The source pixel box of the crop on a W x H page: x from 6% to `floor(W x 0.36)` (Share_Crop_Limit, strict), y from the top of the
 * first line's band to the bottom of the last line's band. `null` when the geometry has no band for a line or the box
 * is empty.
 */
export function shareCropBox(geo: PageGeometry, first: number, last: number, W: number, H: number): PixelBox | null {
  const a = geo.bands[first - 1];
  const b = geo.bands[last - 1];
  if (a === undefined || b === undefined || last < first) return null;
  const top = bandPixelBox(a, W, H).top;
  const bottom = bandPixelBox(b, W, H).bottom;
  const box: PixelBox = { left: Math.floor(W * SHARE_LEFT), top, right: Math.floor(W * SHARE_CROP_LIMIT), bottom };
  return box.right > box.left && box.bottom > box.top ? box : null;
}

const overlaps = (a: PixelBox, b: PixelBox): boolean => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

/**
 * True when the crop must not be made: a suppressed line is in the crop's line range or its band overlaps the crop
 * area, or the page's header is suppressed and the crop overlaps the Header_Crop box (Req 17.5).
 */
export function cropBlocked(
  page: { ed: string; file: string },
  sup: SuppressionSet,
  geo: PageGeometry,
  first: number,
  last: number,
  box: PixelBox,
  W: number,
  H: number,
): boolean {
  for (let n = first; n <= last; n++) if (sup.has(suppressionKey(page.ed, page.file, n))) return true;
  for (const n of suppressedLinesOf(page, sup)) {
    const band = geo.bands[n - 1];
    if (band !== undefined && overlaps(bandPixelBox(band, W, H), box)) return true;
  }
  return headerSuppressed(page, sup) && overlaps(pixelBox(W, H, BOX_HEADER), box);
}

async function resolveEds(deps: ShareCropDeps, city: CoveredCity, address: string): Promise<{ city: CoveredCity; eds: string[] } | null> {
  const req = new Request("http://share-card.invalid/api/resolve", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ address, city: CITY_QUERY[city] }),
  });
  const res = await deps.resolve(req);
  const body = (await res.json()) as Partial<ResolveResponse> | null;
  if (body === null || (body.status !== "confident" && body.status !== "candidates")) return null;
  if (body.city !== "manhattan" && body.city !== "boston") return null;
  const candidates = Array.isArray(body.candidates) ? body.candidates : [];
  const eds = candidates.slice(0, MAX_EDS).map((c) => c.ed);
  return eds.length === 0 ? null : { city: body.city, eds };
}

/** The matches of the first ED that has any, or `undefined` when an ED on the way is not fully scanned (not cache-served). */
async function cachedMatches(deps: ShareCropDeps, city: CoveredCity, eds: readonly string[], house: string, street: string): Promise<LineMatch[] | null> {
  const [index, aliases] = await Promise.all([deps.pageIndex(), deps.aliases()]);
  for (const ed of eds) {
    const pages = index.pages(city, ed);
    if (pages.length === 0) continue;
    const scans = await deps.cache.getScans(pages.map((p) => ({ ed, file: p.file })));
    const slots: PageSlot[] = [];
    for (let i = 0; i < pages.length; i++) {
      const scan: PageScan | null | undefined = scans[i];
      if (!scan) return null; // a page without a cached scan: the reader would have to scan it, the card does not
      slots.push({ state: "scanned", file: pages[i].file, image_index: pages[i].image_index, scan });
    }
    const interpreted = interpretPages(slots, { city, aliases, known: null });
    const found = findLineMatches(ed, interpreted.map(({ entries: _entries, ...page }) => page), { house_number: house, street, city }, aliases);
    if (found.length > 0) return found;
  }
  return null;
}

/** Cuts the crop out of the page bytes: the box, grayscale, at most `SHARE_CROP_WIDTH` wide. Never enlarges. */
export async function renderShareCrop(bytes: Uint8Array, box: PixelBox): Promise<{ jpeg: Uint8Array; width: number; height: number }> {
  return decodeSemaphore.run(async () => {
    const meta = await sharp(bytes).metadata();
    if (!meta.width || !meta.height) throw new Error("no image size");
    if (box.right > Math.floor(meta.width * SHARE_CROP_LIMIT)) throw new RangeError("share crop crosses the Share_Crop_Limit");
    if (box.left < 0 || box.top < 0 || box.bottom > meta.height || box.right <= box.left || box.bottom <= box.top) throw new RangeError("share crop box");
    const out = await sharp(bytes)
      .extract({ left: box.left, top: box.top, width: box.right - box.left, height: box.bottom - box.top })
      .removeAlpha()
      .grayscale()
      .resize({ width: SHARE_CROP_WIDTH, withoutEnlargement: true, kernel: "lanczos3" })
      .toColourspace("b-w")
      .jpeg({ quality: SHARE_CROP_QUALITY })
      .toBuffer({ resolveWithObject: true });
    return { jpeg: new Uint8Array(out.data), width: out.info.width, height: out.info.height };
  });
}

/**
 * The handwriting crop for a Record_URL, or `null` for the text-only card. Never throws, makes no model call and no
 * geocoding request, and fetches at most one page image.
 */
export async function shareCrop(city: CoveredCity, address: string, deps: ShareCropDeps): Promise<ShareCrop | null> {
  try {
    const parsed = parseAddress(address);
    if (parsed === null) return null;
    const resolved = await resolveEds(deps, city, address);
    if (resolved === null) return null;
    const matches = await cachedMatches(deps, resolved.city, resolved.eds, parsed.house, parsed.street);
    if (matches === null) return null;

    // The first exact segment on a page with a cached `detected` geometry and a cached reading.
    for (const match of matches) {
      if (match.match_strength !== "exact") continue;
      for (const segment of match.segments) {
        const ref = { ed: match.ed, file: segment.file };
        const [geo, reading] = await Promise.all([deps.cache.getGeometry(ref), deps.cache.getReading(ref)]);
        if (geo === null || geo.source !== "detected" || reading === null) continue;
        const { first, last } = cropLines(segment);
        const sup = await deps.suppressions();
        const page = (await deps.pageIndex()).page(ref.ed, ref.file);
        if (page === undefined) return null;
        // A suppressed line in the range ends it before any S3 request; the pixel overlap check follows the fetch.
        for (let n = first; n <= last; n++) if (sup.has(suppressionKey(ref.ed, ref.file, n))) return null;
        const fetched = await fetchPage(page, { fetch: deps.fetch, timeoutMs: SHARE_FETCH_TIMEOUT_MS, maxAttempts: 1 });
        if (!fetched.ok) return null;
        const box = shareCropBox(geo, first, last, fetched.width, fetched.height);
        if (box === null || cropBlocked(ref, sup, geo, first, last, box, fetched.width, fetched.height)) return null;
        const crop = await renderShareCrop(fetched.bytes, box);
        return { ...crop, ed: ref.ed, file: ref.file, firstLine: first, lastLine: last };
      }
    }
    return null;
  } catch {
    return null;
  }
}
