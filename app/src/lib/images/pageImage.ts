// Page-derived images that leave the server outside the Line_Crop and Header_Crop routes (experience design sections 7 and 9).
// Pure box and mask logic, plus the strip render (sharp). No network, no model call.
//
// Two rules are enforced here and nowhere else:
//   - the Name_Side_Limit: no pixel right of 52.5% of the page width is ever put in an image (Req 23.1);
//   - suppression: a line on the Suppression_List is painted over (geometry `detected`) or the whole page is
//     withheld (geometry `calibrated` or unknown, because the position of the line is then a guess) (Req 22.5).
import sharp, { type OverlayOptions, type Sharp } from "sharp";
import { headerSuppressionKey, suppressionKey, type SuppressionSet } from "../reader/evidence";
import { BOX_HEADER, BOX_STRIP, ImageDecodeError, cropBox, decodeSemaphore, type Box } from "../reader/images";
import { NAME_SIDE_LIMIT, bandPixelBox, type PixelBox } from "../reader/lineGeometry";
import type { PageGeometry } from "../reader/types";

export { NAME_SIDE_LIMIT };

export const LINES_PER_PAGE = 30;

/** `--paper-2` (#E9E1D2): the opaque colour of every Suppression_Mask. */
export const MASK_RGB = { r: 0xe9, g: 0xe1, b: 0xd2 } as const;

/** Strip size and quality (design section 7): height 600 at quality 55, then height 480 at quality 40 above 20 KB. */
export const STRIP_MAX_BYTES = 20 * 1024;
export const STRIP_PRIMARY = { height: 600, quality: 55 } as const;
export const STRIP_FALLBACK = { height: 480, quality: 40 } as const;

type PageKey = { ed: string; file: string };

/** The lines of the Page that are on the Suppression_List, in ascending order. */
export function suppressedLinesOf(page: PageKey, sup: SuppressionSet): number[] {
  const lines: number[] = [];
  for (let n = 1; n <= LINES_PER_PAGE; n++) if (sup.has(suppressionKey(page.ed, page.file, n))) lines.push(n);
  return lines;
}

export const headerSuppressed = (page: PageKey, sup: SuppressionSet): boolean => sup.has(headerSuppressionKey(page.ed, page.file));

/**
 * A Withheld_Page: some line of the Page is suppressed and the geometry is not `detected` (null counts as unknown).
 * No image derived from a Withheld_Page is served: not the strip, the page image, the share crop or the header crop.
 */
export function withheld(page: PageKey, sup: SuppressionSet, geo: Pick<PageGeometry, "source"> | null): boolean {
  if (geo !== null && geo.source === "detected") return false;
  return suppressedLinesOf(page, sup).length > 0;
}

/**
 * The mask rectangles of a Page, in page pixels: for every suppressed line the full-width Line_Band (detected
 * geometry only), and the Header_Crop box when the header is suppressed. A page that is withheld has no rectangles:
 * it is never rendered.
 */
export function maskRects(page: PageKey, sup: SuppressionSet, geo: PageGeometry | null, W: number, H: number): PixelBox[] {
  return rectsFor(geo, suppressedLinesOf(page, sup), headerSuppressed(page, sup), W, H);
}

function rectsFor(geo: PageGeometry | null, lines: readonly number[], header: boolean, W: number, H: number): PixelBox[] {
  const rects: PixelBox[] = [];
  if (geo !== null && geo.source === "detected") {
    for (const n of lines) {
      const band = geo.bands[n - 1];
      if (band === undefined) continue;
      const b = bandPixelBox(band, W, H);
      rects.push({ left: 0, top: b.top, right: W, bottom: b.bottom });
    }
  }
  if (header) rects.push(pixelBox(W, H, BOX_HEADER));
  return rects;
}

/** The source pixel box of a percent box (the same truncation as `cropBox`). */
export function pixelBox(W: number, H: number, box: Box): PixelBox {
  const { left, top, right, bottom } = cropBox(W, H, box);
  return { left, top, right, bottom };
}

const intersects = (a: PixelBox, b: PixelBox): boolean => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

/** The mask overlays (box-relative) of the rectangles that intersect `box`. */
function overlaysIn(rects: readonly PixelBox[], box: PixelBox): OverlayOptions[] {
  const overlays: OverlayOptions[] = [];
  for (const r of rects) {
    if (!intersects(r, box)) continue;
    const left = Math.max(r.left, box.left) - box.left;
    const top = Math.max(r.top, box.top) - box.top;
    const width = Math.min(r.right, box.right) - box.left - left;
    const height = Math.min(r.bottom, box.bottom) - box.top - top;
    overlays.push({ input: { create: { width, height, channels: 3, background: MASK_RGB } }, left, top });
  }
  return overlays;
}

/**
 * The Strip_Image: the Address_Crop box (`BOX_STRIP`, x 5% to 18%, so inside the Name_Side_Limit) in grayscale.
 * The mask rectangles that intersect the box are painted at full resolution, before any resize. Throws
 * `ImageDecodeError` when the bytes cannot be decoded.
 */
export async function renderStrip(
  bytes: Uint8Array,
  geo: PageGeometry | null,
  lines: readonly number[],
  header = false,
): Promise<Uint8Array> {
  return decodeSemaphore.run(async () => {
    try {
      const meta = await sharp(bytes).metadata();
      if (!meta.width || !meta.height) throw new Error("no image size");
      const W = meta.width;
      const H = meta.height;
      const box = pixelBox(W, H, BOX_STRIP);
      if (box.right > Math.floor(W * NAME_SIDE_LIMIT)) throw new RangeError("strip crosses the Name_Side_Limit");
      const cw = box.right - box.left;
      const ch = box.bottom - box.top;

      const overlays = overlaysIn(rectsFor(geo, lines, header, W, H), box);

      // Stage 1, full resolution: extract the box. Stage 2: paint the masks on the extracted pixels (sharp applies a
      // composite before an extract in one pipeline, so the two are separate). Stage 3: grayscale, resize, encode.
      const extracted = await sharp(bytes)
        .extract({ left: box.left, top: box.top, width: cw, height: ch })
        .removeAlpha()
        .toColourspace("srgb")
        .raw()
        .toBuffer({ resolveWithObject: true });
      let { data, info } = extracted;
      if (overlays.length > 0) {
        ({ data, info } = await sharp(data, { raw: { width: info.width, height: info.height, channels: info.channels } })
          .composite(overlays)
          .raw()
          .toBuffer({ resolveWithObject: true }));
      }

      const encode = async (height: number, quality: number): Promise<Uint8Array> => {
        const out = await sharp(data, { raw: { width: info.width, height: info.height, channels: info.channels } })
          .grayscale()
          .resize({ height, withoutEnlargement: true, kernel: "lanczos3" })
          .toColourspace("b-w")
          .jpeg({ quality })
          .toBuffer();
        return new Uint8Array(out);
      };
      const first = await encode(STRIP_PRIMARY.height, STRIP_PRIMARY.quality);
      if (first.byteLength <= STRIP_MAX_BYTES) return first;
      return encode(STRIP_FALLBACK.height, STRIP_FALLBACK.quality);
    } catch (err) {
      throw new ImageDecodeError(err instanceof Error ? err.message : "undecodable image");
    }
  });
}

/** The source pixel box of the thumbnail: x 0 to `floor(W x 0.525)`, full height (Req 12.3). */
export const thumbBox = (W: number, H: number): PixelBox => ({ left: 0, top: 0, right: Math.floor(W * NAME_SIDE_LIMIT), bottom: H });

export const PAGE_SIZES = ["thumb", "preview", "full"] as const;
export type PageSize = (typeof PAGE_SIZES)[number];
export const isPageSize = (v: unknown): v is PageSize => typeof v === "string" && (PAGE_SIZES as readonly string[]).includes(v);

/** Page_Image sizes (Req 12.1 to 12.3): long edge 1600 at quality 70, long edge 4000 at 80, thumbnail 360 px high at 60. */
export const PAGE_SPECS = {
  preview: { longEdge: 1600, quality: 70 },
  full: { longEdge: 4000, quality: 80 },
  thumb: { height: 360, quality: 60 },
} as const;

/**
 * A Page_Image in grayscale. `preview` and `full` are the whole page; `thumb` is x 0 to `floor(W x 0.525)` over the
 * full height, so it never crosses the Name_Side_Limit. `rects` (from `maskRects`, detected geometry only) are painted
 * at full resolution before any resize. Never enlarges. Throws `ImageDecodeError` when the bytes cannot be decoded.
 */
export async function renderPage(bytes: Uint8Array, size: PageSize, rects: (W: number, H: number) => PixelBox[]): Promise<Uint8Array> {
  return decodeSemaphore.run(async () => {
    try {
      const meta = await sharp(bytes).metadata();
      if (!meta.width || !meta.height) throw new Error("no image size");
      const W = meta.width;
      const H = meta.height;
      const box: PixelBox = size === "thumb" ? thumbBox(W, H) : { left: 0, top: 0, right: W, bottom: H };
      if (box.right <= 0) throw new RangeError("empty page box");
      if (size === "thumb" && box.right > Math.floor(W * NAME_SIDE_LIMIT)) throw new RangeError("thumb crosses the Name_Side_Limit");
      const cw = box.right - box.left;
      const ch = box.bottom - box.top;
      const overlays = overlaysIn(rects(W, H), box);

      const finish = (input: Sharp): Promise<Buffer> => {
        const spec = PAGE_SPECS[size];
        const g = input.grayscale();
        const resized =
          "height" in spec
            ? g.resize({ height: spec.height, withoutEnlargement: true, kernel: "lanczos3" })
            : g.resize({ width: spec.longEdge, height: spec.longEdge, fit: "inside", withoutEnlargement: true, kernel: "lanczos3" });
        return resized.toColourspace("b-w").jpeg({ quality: spec.quality }).toBuffer();
      };

      if (overlays.length === 0) {
        return new Uint8Array(await finish(sharp(bytes).extract({ left: box.left, top: box.top, width: cw, height: ch }).removeAlpha().toColourspace("srgb")));
      }
      // Masks first, at full resolution (sharp applies a composite before an extract in one pipeline, so two stages).
      const extracted = await sharp(bytes)
        .extract({ left: box.left, top: box.top, width: cw, height: ch })
        .removeAlpha()
        .toColourspace("srgb")
        .raw()
        .toBuffer({ resolveWithObject: true });
      const raw = { width: extracted.info.width, height: extracted.info.height, channels: extracted.info.channels };
      const masked = await sharp(extracted.data, { raw }).composite(overlays).raw().toBuffer({ resolveWithObject: true });
      return new Uint8Array(await finish(sharp(masked.data, { raw: { width: masked.info.width, height: masked.info.height, channels: masked.info.channels } })));
    } catch (err) {
      throw new ImageDecodeError(err instanceof Error ? err.message : "undecodable image");
    }
  });
}
