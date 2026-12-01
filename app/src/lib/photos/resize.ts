// The Lot_Photo's image work (nyc-map Req 62.2; design "Lot_Photo"). Server only (sharp).
//
// The Archives' file is the scanned negative: about 2800 × 4200 greyscale, 3 MB, with the film's black edge around the
// picture. `resizePhoto` trims that edge conservatively (`filmEdges`: a dark band touching each side, at most 6 % of the
// side, so a dark photo keeps its picture), then writes a 900 px wide greyscale JPEG (mozjpeg, quality 70), about
// 100 to 150 KB: sharp enough for a 400 px card on a 2x screen and for the full-photo view.

import "server-only";
import sharp from "sharp";

export const PHOTO_WIDTH = 900;
export const PHOTO_QUALITY = 70;
/** The width the edge analysis runs at (a fast, smoothed copy). */
export const EDGE_SAMPLE_WIDTH = 400;
/** No side loses more than this share of its length. */
export const EDGE_MAX_SHARE = 0.06;
/** A line whose mean grey (0 to 255) is at or under this is film edge. */
export const EDGE_DARK = 40;
/** Larger than any real negative (2800 × 4200); sharp refuses more, so a hostile file can't exhaust memory. */
export const PHOTO_MAX_PIXELS = 40_000_000;

export interface Edges {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

/**
 * Lines to cut from each side of a `w` × `h` greyscale raster: the run of dark lines from that side, when it ends
 * within EDGE_MAX_SHARE of the side and three bright lines follow, plus one line of margin; else 0. Pure.
 */
export function filmEdges(gray: Uint8Array, w: number, h: number): Edges {
  const rowMean = (y: number): number => {
    let s = 0;
    for (let x = 0; x < w; x++) s += gray[y * w + x];
    return s / w;
  };
  const colMean = (x: number): number => {
    let s = 0;
    for (let y = 0; y < h; y++) s += gray[y * w + x];
    return s / h;
  };
  const edge = (len: number, mean: (i: number) => number): number => {
    const max = Math.floor(len * EDGE_MAX_SHARE);
    for (let i = 0; i <= max; i++) {
      if (mean(i) > EDGE_DARK && i + 2 < len && mean(i + 1) > EDGE_DARK && mean(i + 2) > EDGE_DARK) return i === 0 ? 0 : Math.min(max, i + 1);
    }
    return 0;
  };
  return {
    top: edge(h, rowMean),
    bottom: edge(h, (i) => rowMean(h - 1 - i)),
    left: edge(w, colMean),
    right: edge(w, (i) => colMean(w - 1 - i)),
  };
}

/** The archive file, edge trimmed and resized to PHOTO_WIDTH as a greyscale JPEG. Throws on a file sharp can't read. */
export async function resizePhoto(input: Uint8Array): Promise<Uint8Array> {
  const opts = { limitInputPixels: PHOTO_MAX_PIXELS, failOn: "error" as const };
  const meta = await sharp(input, opts).metadata();
  const W = meta.width ?? 0;
  const H = meta.height ?? 0;
  if (W < 50 || H < 50) throw new Error("photo too small");
  const sample = await sharp(input, opts).greyscale().resize({ width: Math.min(EDGE_SAMPLE_WIDTH, W) }).raw().toBuffer({ resolveWithObject: true });
  const e = filmEdges(new Uint8Array(sample.data.buffer, sample.data.byteOffset, sample.data.byteLength), sample.info.width, sample.info.height);
  const k = W / sample.info.width;
  const left = Math.round(e.left * k);
  const top = Math.round(e.top * k);
  const width = Math.max(1, W - left - Math.round(e.right * k));
  const height = Math.max(1, H - top - Math.round(e.bottom * k));
  const out = await sharp(input, opts)
    .extract({ left, top, width, height })
    .resize({ width: Math.min(PHOTO_WIDTH, width), withoutEnlargement: true })
    .toColourspace("b-w")
    .jpeg({ quality: PHOTO_QUALITY, mozjpeg: true })
    .toBuffer();
  return new Uint8Array(out.buffer, out.byteOffset, out.byteLength);
}
