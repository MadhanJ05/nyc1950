// Pixel-column luminance check for the Lamp_Vignette (Req 30.3). Pure helpers plus one sharp-based reader.
import sharp from "sharp";
import { vignetteAlpha } from "../src/lib/ui/vignetteLuma";

export interface Box {
  left: number;
  right: number;
}

/** Rec. 709 luma of an sRGB pixel, 0..255. */
export const luma709 = (r: number, g: number, b: number): number => 0.2126 * r + 0.7152 * g + 0.0722 * b;

/**
 * The column that crosses none of `boxes` and sits where the glow is strongest at the top of the page (so the check is not
 * trivially flat). Null when every column is covered.
 */
export function pickColumn(boxes: Box[], width: number, lampX: number, boxHeight: number): number | null {
  let best: { x: number; a: number } | null = null;
  for (let x = 0; x < width; x += 1) {
    if (boxes.some((b) => x >= Math.floor(b.left) - 1 && x <= Math.ceil(b.right) + 1)) continue;
    const a = vignetteAlpha(x, 0, width, boxHeight, lampX);
    if (best === null || a > best.a) best = { x, a };
  }
  return best?.x ?? null;
}

/**
 * The largest absolute difference between neighbouring values, with the row it starts at. Pairs that touch a row within
 * one pixel of `ignoreRows` (the deliberate full-width hairlines of the header, footer and badge) are skipped.
 */
export function maxStep(values: number[], ignoreRows: number[] = []): { step: number; row: number } {
  let step = 0;
  let row = 0;
  for (let i = 1; i < values.length; i += 1) {
    if (ignoreRows.some((r) => Math.abs(r - i) <= 1 || Math.abs(r - (i - 1)) <= 1)) continue;
    const d = Math.abs(values[i]! - values[i - 1]!);
    if (d > step) {
      step = d;
      row = i - 1;
    }
  }
  return { step, row };
}

/** Luma of column `x` over the full height of a PNG screenshot (device scale factor 1). */
export async function columnLuma(png: Buffer, x: number): Promise<number[]> {
  const { data, info } = await sharp(png).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const out: number[] = [];
  for (let y = 0; y < info.height; y += 1) {
    const i = (y * info.width + x) * info.channels;
    out.push(luma709(data[i]!, data[i + 1]!, data[i + 2]!));
  }
  return out;
}

/** The runs of columns that cross none of `boxes`, as "from-to" strings, for the test report. */
export function freeRanges(boxes: Box[], width: number): string[] {
  const out: string[] = [];
  let from = -1;
  for (let x = 0; x <= width; x += 1) {
    const free = x < width && !boxes.some((b) => x >= Math.floor(b.left) - 1 && x <= Math.ceil(b.right) + 1);
    if (free && from < 0) from = x;
    if (!free && from >= 0) {
      out.push(`${from}-${x - 1}`);
      from = -1;
    }
  }
  return out;
}
