// Properties 34, 35, 36 and the restated 8 (nyc-map tasks 6A.4, 6A.6; Requirements 56.2 to 56.7, 56.10).
import fc from "fast-check";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import path from "node:path";
import { classMasks, indexColourMasks, loadColourMasks, type ColourMaskData } from "../../src/lib/tiles/masks";
import {
  classColours,
  colourPixel,
  grayOf,
  hexToRgb,
  lightGradePixel,
  rgbToHsl,
  TONE,
  toneTile,
  toneVersionInput,
  type HistoricLayer,
  type Rgb,
} from "../../src/lib/tiles/tone";

// The committed Colour_Mask_Data, so the addressed tiles below are coloured as the Tile_Proxy colours them.
loadColourMasks(path.join(import.meta.dirname, "..", "..", "..", "data", "ref", "colour_masks.json"));

const QUICK = process.env.PROPERTY_QUICK === "1";
const RUNS = QUICK ? 40 : 200;
const SEED = QUICK ? 20261126 : undefined;
const opts = (n = RUNS) => ({ numRuns: n, ...(SEED === undefined ? {} : { seed: SEED }) });

const byte = fc.integer({ min: 0, max: 255 });
const pixel = fc.tuple(byte, byte, byte);
const layer = fc.constantFrom<HistoricLayer>("1951", "1924");

// ---------- Property 34
const lonArb = fc.double({ min: -74.02, max: -73.9, noNaN: true });
const latArb = fc.double({ min: 40.7, max: 40.88, noNaN: true });
const ptArb = fc.tuple(lonArb, latArb);
const polyArb = fc.array(ptArb, { minLength: 3, maxLength: 7 }).map((pts) => [[...pts, pts[0]]] as [number, number][][]);
const dataArb: fc.Arbitrary<ColourMaskData> = fc.record({
  water: fc.array(polyArb, { minLength: 1, maxLength: 3 }),
  park: fc.array(polyArb, { maxLength: 2 }),
  street: fc.array(fc.record({ w: fc.constantFrom(16, 28), line: fc.array(ptArb, { minLength: 2, maxLength: 4 }) }), { maxLength: 4 }),
}).map((d) => ({ version: 1, sha8: "00000000", ...d }));

function tileOf(lon: number, lat: number, z: number): [number, number] {
  const n = 2 ** z;
  const phi = (lat * Math.PI) / 180;
  return [Math.floor(((lon + 180) / 360) * n), Math.floor(((1 - Math.log(Math.tan(phi) + 1 / Math.cos(phi)) / Math.PI) / 2) * n)];
}

describe("Property 34: the Class_Masks agree across a tile edge", () => {
  it("a tile's 1 px margin equals what the neighbouring tile computes for those pixels", () => {
    fc.assert(
      fc.property(dataArb, fc.integer({ min: 11, max: 19 }), ptArb, fc.constantFrom("east", "south"), (data, z, [lon, lat], dir) => {
        const index = indexColourMasks(data);
        const [x, y] = tileOf(lon, lat, z);
        const a = classMasks(index, z, x, y, 1);
        const [nx, ny] = dir === "east" ? [x + 1, y] : [x, y + 1];
        const b = classMasks(index, z, nx, ny, 0);
        const n = a.size; // 258
        for (const kind of ["water", "park", "street"] as const) {
          const ma = a[kind];
          const mb = b[kind];
          if (!ma || !mb) {
            expect(ma === null && mb === null).toBe(true);
            continue;
          }
          for (let k = 0; k < 256; k++) {
            // a's margin column x = 257 (east) or row y = 257 (south), pixel k + 1 along it; b's column 0 or row 0.
            const va = dir === "east" ? ma[(k + 1) * n + 257] : ma[257 * n + (k + 1)];
            const vb = dir === "east" ? mb[k * 256] : mb[k];
            expect(va, `${kind} ${dir} ${k}`).toBe(vb);
          }
        }
      }),
      opts(QUICK ? 15 : 60),
    );
  });
});

// ---------- Property 35
const allStops: Rgb[] = Object.values(TONE.ramps).flatMap((r) => r.map(hexToRgb));
const span = [0, 1, 2].map((c) => [Math.min(...allStops.map((s) => s[c])), Math.max(...allStops.map((s) => s[c]))]);

describe("Property 35: the Colour_Tone stays in the palette", () => {
  it("every output lies within the per-channel span of the palette ramps", () => {
    fc.assert(
      fc.property(pixel, layer, fc.double({ min: 0, max: 1, noNaN: true }), fc.double({ min: 0, max: 1, noNaN: true }), fc.double({ min: 0, max: 1, noNaN: true }), ([r, g, b], l, w, p, s) => {
        const out = colourPixel(r, g, b, l, w, p, s);
        out.forEach((v, c) => {
          expect(v).toBeGreaterThanOrEqual(span[c][0]);
          expect(v).toBeLessThanOrEqual(span[c][1]);
        });
      }),
      opts(),
    );
  });

  it("with every coverage 0 or 1 the output is its class colour at the pixel's lightness (within 3)", () => {
    fc.assert(
      fc.property(pixel, layer, fc.constantFrom("built", "water", "park", "street"), ([r, g, b], l, cls) => {
        const cov = { built: [0, 0, 0], water: [1, 0, 0], park: [0, 1, 0], street: [0, 0, 1] }[cls] as [number, number, number];
        const out = colourPixel(r, g, b, l, ...cov);
        const want = classColours(grayOf(r, g, b), l);
        // A street at 55 % over built.
        const expectC =
          cls === "street"
            ? want.built.map((v, c) => v + (want.street[c] - v) * TONE.colour.streetAlpha)
            : want[cls as "built" | "water" | "park"];
        out.forEach((v, c) => expect(Math.abs(v - expectC[c]), `${cls} ch ${c}`).toBeLessThanOrEqual(3));
      }),
      opts(),
    );
  });
});

// ---------- Property 36
describe("Property 36: the Colour_Tone is deterministic", () => {
  it("toneTile gives byte-identical output for the same bytes, address and layer", async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(pixel, { minLength: 16, maxLength: 16 }), layer, async (pattern, l) => {
        const raw = new Uint8Array(256 * 256 * 3);
        for (let i = 0; i < 256 * 256; i++) raw.set(pattern[((i >> 8) % 4) * 4 + ((i & 255) % 4)], i * 3);
        const jpg = new Uint8Array(await sharp(raw, { raw: { width: 256, height: 256, channels: 3 } }).png().toBuffer());
        const addr = { z: 16, x: 19300, y: 24630 };
        const a = await toneTile(jpg, l, addr);
        const b = await toneTile(jpg, l, addr);
        expect(Buffer.from(a).equals(Buffer.from(b))).toBe(true);
      }),
      opts(QUICK ? 3 : 10),
    );
  });

  it("the Tone_Version input changes with the Colour_Mask_Data hash", () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 0xffffffff }), fc.integer({ min: 0, max: 0xffffffff }), (x, y) => {
        const [a, b] = [x, y].map((v) => v.toString(16).padStart(8, "0"));
        fc.pre(a !== b);
        expect(toneVersionInput(a)).not.toBe(toneVersionInput(b));
      }),
      opts(),
    );
  });
});

// ---------- Property 8, restated for the Light_Grade
describe("Property 8: the Light_Grade never raises saturation and keeps the hue", () => {
  it("S_out <= S_in, and the hue stays within 2 degrees when S_in >= 0.1 and the output is not near black or white", () => {
    fc.assert(
      fc.property(pixel, ([r, g, b]) => {
        const [h0, s0] = rgbToHsl(r, g, b);
        const out = lightGradePixel(r, g, b);
        const [h1, s1, l1] = rgbToHsl(...out);
        expect(s1).toBeLessThanOrEqual(s0 + 1e-9);
        if (s0 >= 0.1 && l1 > 0.12 && l1 < 0.88 && s1 > 0.05) {
          const d = Math.abs(((h1 - h0 + 540) % 360) - 180);
          // The grade keeps the hue within 2 degrees; rounding the output to 8 bits moves a channel by up to half a unit,
          // which turns the hue by up to 60 / C degrees for an output chroma of C units (42,26,68 -> 29,19,43 has C = 24).
          const c = Math.max(...out) - Math.min(...out);
          expect(d, `${[r, g, b]} -> ${out}`).toBeLessThanOrEqual(2 + 60 / c);
        }
      }),
      opts(QUICK ? 400 : 2000),
    );
  });
});
