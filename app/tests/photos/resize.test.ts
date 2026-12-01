// The Lot_Photo's trim and resize (nyc-map task 23.1; Req 62.2). Synthetic negatives only, no archive file.
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { EDGE_MAX_SHARE, filmEdges, PHOTO_WIDTH, resizePhoto } from "@/lib/photos/resize";

/** A `w` × `h` grey raster of `fill`, with a black band of `band` lines on each side. */
function raster(w: number, h: number, fill: number, band: { top: number; right: number; bottom: number; left: number }): Uint8Array {
  const g = new Uint8Array(w * h).fill(fill);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) if (y < band.top || y >= h - band.bottom || x < band.left || x >= w - band.right) g[y * w + x] = 3;
  return g;
}

describe("filmEdges", () => {
  it("cuts the dark band of each side and one line more", () => {
    expect(filmEdges(raster(200, 300, 150, { top: 5, right: 4, bottom: 11, left: 3 }), 200, 300)).toEqual({ top: 6, right: 5, bottom: 12, left: 4 });
  });

  it("cuts nothing from a side with no band", () => {
    expect(filmEdges(raster(200, 300, 150, { top: 0, right: 0, bottom: 0, left: 0 }), 200, 300)).toEqual({ top: 0, right: 0, bottom: 0, left: 0 });
  });

  it("keeps a dark photo whole: a band wider than the limit is picture, not film edge", () => {
    expect(filmEdges(raster(200, 300, 20, { top: 5, right: 5, bottom: 5, left: 5 }), 200, 300)).toEqual({ top: 0, right: 0, bottom: 0, left: 0 });
    const wide = Math.ceil(300 * EDGE_MAX_SHARE) + 5;
    expect(filmEdges(raster(200, 300, 150, { top: wide, right: 0, bottom: 0, left: 0 }), 200, 300).top).toBe(0);
  });
});

describe("resizePhoto", () => {
  it("writes a 900 px wide greyscale JPEG with the black edge gone", async () => {
    const W = 1400;
    const H = 2100;
    const g = raster(W, H, 160, { top: 18, right: 20, bottom: 40, left: 16 });
    const input = await sharp(Buffer.from(g), { raw: { width: W, height: H, channels: 1 } }).jpeg({ quality: 90 }).toBuffer();
    const out = await resizePhoto(new Uint8Array(input));
    const meta = await sharp(out).metadata();
    expect(meta.format).toBe("jpeg");
    expect(meta.width).toBe(PHOTO_WIDTH);
    expect(meta.channels).toBe(1);
    const { data, info } = await sharp(out).raw().toBuffer({ resolveWithObject: true });
    const at = (x: number, y: number) => data[y * info.width + x];
    for (const [x, y] of [[0, 0], [info.width - 1, 0], [0, info.height - 1], [info.width - 1, info.height - 1]]) expect(at(x, y)).toBeGreaterThan(100);
    expect(out.byteLength).toBeLessThan(150_000);
  });

  it("refuses what is not an image", async () => {
    await expect(resizePhoto(new TextEncoder().encode("<html>not a photo</html>"))).rejects.toThrow();
  });
});
