/**
 * Shared constants of the Home_Print (Req 32): the crop of the Fixture_Page_Image that Home shows as one real piece of the
 * 1950 census, and the aspect ratio that reserves its box.
 *
 * The fixture image is 2400 x 2869. Measured on it (the numbers the Print_Builder test re-derives): the numbered
 * column-index row ends at about y = 766, a printed rule runs at y = 773 to 780, and the first population line, found by
 * `computeGeometry`, starts at y = 792.6. The box ends at y = 770 (PRINT_BOTTOM): below the last numeral, above the rule and above every
 * stroke of every population line, so no name, age, occupation or race column is in it.
 */
export const PRINT_FIXTURE_FILE = "43290879-New_York-009353-0008.jpg";

/**
 * The scan has a black microfilm border that is not level: its inner edge is at x = 49 to 69 on the left, y = 56 to 79 at
 * the top and x = 2338 to 2352 on the right. The crop starts inside the paper on those three sides: the first column or
 * row whose median luminance (over one band of the edge) is above PAPER_THRESHOLD, taken as the worst of the bands, plus
 * PAPER_INSET pixels. `measurePaperBox` finds it; the test checks that the committed box is what it measures.
 */
export const PAPER_THRESHOLD = 60;
export const PAPER_INSET = 10;
/** Bottom edge of the crop: below the last column numeral (y = 766), above the printed rule (773). */
export const PRINT_BOTTOM = 770;

export interface GrayImage {
  data: ArrayLike<number>;
  width: number;
  height: number;
}

function median(values: number[]): number {
  const sorted = values.slice().sort((a, b) => a - b);
  return sorted[sorted.length >> 1]!;
}

/** Left, top and right paper edges (the first paper pixel column/row, inset) of the header band of a scan. */
export function measurePaperBox(img: GrayImage, bands = 12): { left: number; top: number; right: number } {
  const { data, width } = img;
  const at = (x: number, y: number) => data[y * width + x]!;
  // Edge bands run over the part of the header that holds no border of the other sides.
  const rows = { from: 100, to: PRINT_BOTTOM - 10 };
  const cols = { from: 200, to: width - 200 };
  let left = 0;
  let right = width - 1;
  const rowStep = (rows.to - rows.from) / bands;
  for (let b = 0; b < bands; b++) {
    const y0 = Math.round(rows.from + b * rowStep);
    const y1 = Math.round(rows.from + (b + 1) * rowStep);
    const colMedian = (x: number) => median(Array.from({ length: y1 - y0 }, (_, i) => at(x, y0 + i)));
    let l = 0;
    while (l < width && colMedian(l) <= PAPER_THRESHOLD) l++;
    let r = width - 1;
    while (r > 0 && colMedian(r) <= PAPER_THRESHOLD) r--;
    left = Math.max(left, l);
    right = Math.min(right, r);
  }
  let top = 0;
  const colStep = (cols.to - cols.from) / bands;
  for (let b = 0; b < bands; b++) {
    const x0 = Math.round(cols.from + b * colStep);
    const x1 = Math.round(cols.from + (b + 1) * colStep);
    const rowMedian = (y: number) => median(Array.from({ length: x1 - x0 }, (_, i) => at(x0 + i, y)));
    let t = 0;
    while (t < rows.to && rowMedian(t) <= PAPER_THRESHOLD) t++;
    top = Math.max(top, t);
  }
  return { left: left + PAPER_INSET, top: top + PAPER_INSET, right: right - PAPER_INSET };
}

/** Measured by `measurePaperBox` on the fixture image (checked by tests/images/homePrint.test.ts). */
export const PRINT_CROP_BOX = { left: 86, top: 91, width: 2232, height: PRINT_BOTTOM - 91 } as const;

/** Width / height of the crop box. */
export const PRINT_ASPECT = PRINT_CROP_BOX.width / PRINT_CROP_BOX.height;

/** Width in pixels of the encoded files: 2x the 720 CSS px the print is shown at on a 1440 px viewport. */
export const PRINT_OUTPUT_WIDTH = 1200;

/** The rendered size in CSS pixels at 1440 px: `<img width height>` reserve this box. */
export const PRINT_CSS_WIDTH = 720;
export const PRINT_CSS_HEIGHT = Math.round(PRINT_CSS_WIDTH / PRINT_ASPECT);

/** Duotone of the print (Design_Tokens `--ink` and `--paper`): shadows map to PRINT_INK, highlights to PRINT_PAPER. */
export const PRINT_INK = [0x2e, 0x24, 0x1b] as const;
export const PRINT_PAPER = [0xf3, 0xed, 0xe1] as const;
/** Share of the tone range given up at the dark end, so the contrast stays slightly soft. */
export const PRINT_SOFTNESS = 0.06;

/** 40 KB means 40 x 1024 bytes. */
export const PRINT_MAX_BYTES = 40 * 1024;
