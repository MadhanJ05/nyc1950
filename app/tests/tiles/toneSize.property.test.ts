// Feature: nyc-map, Property 9: A toned tile is a 256 × 256 JPEG within the size cap
// Validates: Requirements 9.1, 9.2
//
// Subject: `toneTile` (src/lib/tiles/tone.ts), for each Aerial_Layer (`1951`, `1924`, `today`).
//
// For any decodable source tile, `toneTile` resolves (never throws: design Property 9 quantifies over every
// decodable source, so an unattainable cap is a failure here, not an allowed Fallback_Tile) to a 256 × 256 JPEG
// (SOI marker FF D8 FF, sharp format "jpeg") of at most 45 KB = MAX_TILE_BYTES = 45 × 1024 bytes, carrying no
// EXIF, ICC or XMP even when the source does.
//
// Sources, encoded as JPEG by sharp (quality 60 to 100, optionally with EXIF + ICC attached):
//   - pattern: a 2..8 px square pattern upscaled (nearest) to 256 × 256, or to 64 / 300 px so toneTile resizes;
//   - noise:   256 × 256 per-pixel noise from a seeded PRNG, in full colour or gray, the worst case for size.
// Sharp-backed, so at most 20 runs (tasks.md overview).
//
// Offline: no network, no model call.
//
// Seed: a fresh seed per run, printed with console.info and passed to fast-check. To replay a failure set
// PROPERTY_SEED=<the printed integer>. PROPERTY_QUICK=1 uses a fixed seed and fewer runs.
import fc from "fast-check";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { MAX_TILE_BYTES, TILE_SIZE, toneTile, type Rgb } from "../../src/lib/tiles/tone";
import type { AerialLayer } from "../../src/lib/tiles/validate";

const QUICK = process.env.PROPERTY_QUICK === "1";
const SHARP_RUNS = QUICK ? 5 : 20;

function readSeed(): number {
  const given = process.env.PROPERTY_SEED;
  if (given !== undefined && given !== "") {
    const n = Number(given);
    if (!Number.isInteger(n)) throw new Error(`PROPERTY_SEED must be an integer, got "${given}"`);
    return n;
  }
  if (QUICK) return 20261124;
  return Math.floor(Math.random() * 2 ** 32) | 0;
}

const SEED = readSeed();
console.info(`Property 9 (toneSize.property.test.ts): fast-check seed = ${SEED} (replay with PROPERTY_SEED=${SEED})`);

// ---------- generators ----------

const LAYERS: readonly AerialLayer[] = ["1951", "1924", "today"];
const byteArb = fc.integer({ min: 0, max: 255 });
const pixelArb: fc.Arbitrary<Rgb> = fc.tuple(byteArb, byteArb, byteArb);

type Source =
  | { kind: "pattern"; side: number; pattern: Rgb[]; size: number }
  | { kind: "noise"; seed: number; gray: boolean };

const patternArb: fc.Arbitrary<Source> = fc
  .integer({ min: 2, max: 8 })
  .chain((side) =>
    fc.record({
      kind: fc.constant("pattern" as const),
      side: fc.constant(side),
      pattern: fc.array(pixelArb, { minLength: side * side, maxLength: side * side }),
      size: fc.constantFrom(TILE_SIZE, TILE_SIZE, 64, 300),
    }),
  );

const noiseArb: fc.Arbitrary<Source> = fc.record({
  kind: fc.constant("noise" as const),
  seed: fc.integer(),
  gray: fc.boolean(),
});

// About half the runs are noise, the case that stresses the cap.
const sourceArb = fc.oneof({ arbitrary: patternArb, weight: 1 }, { arbitrary: noiseArb, weight: 1 });

/** mulberry32: a small deterministic PRNG, so a noise source is reproducible from its seed. */
function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) & 0xff;
  };
}

async function sourceJpeg(src: Source, quality: number, withMeta: boolean): Promise<Uint8Array> {
  let raw: Uint8Array;
  let size: number;
  if (src.kind === "pattern") {
    const small = new Uint8Array(src.side * src.side * 3);
    src.pattern.forEach((p, i) => small.set(p, i * 3));
    size = src.size;
    raw = await sharp(small, { raw: { width: src.side, height: src.side, channels: 3 } })
      .resize(size, size, { kernel: "nearest", fit: "fill" })
      .raw()
      .toBuffer();
  } else {
    size = TILE_SIZE;
    const next = prng(src.seed);
    raw = new Uint8Array(size * size * 3);
    for (let i = 0; i < raw.length; i += 3) {
      const r = next();
      raw[i] = r;
      raw[i + 1] = src.gray ? r : next();
      raw[i + 2] = src.gray ? r : next();
    }
  }
  let img = sharp(raw, { raw: { width: size, height: size, channels: 3 } });
  if (withMeta) img = img.withMetadata({ exif: { IFD0: { Copyright: "upstream" } } }).withIccProfile("srgb");
  return new Uint8Array(await img.jpeg({ quality }).toBuffer());
}

// ---------- property ----------

describe("Property 9: a toned tile is a 256 × 256 JPEG within the size cap", () => {
  it("toneTile returns a metadata-free 256 × 256 JPEG of at most 45 KB for any decodable source", async () => {
    expect(MAX_TILE_BYTES).toBe(45 * 1024);
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...LAYERS),
        sourceArb,
        fc.integer({ min: 60, max: 100 }),
        fc.boolean(),
        async (layer, src, quality, withMeta) => {
          const input = await sourceJpeg(src, quality, withMeta);
          const out = await toneTile(input, layer);
          expect([out[0], out[1], out[2]]).toEqual([0xff, 0xd8, 0xff]);
          expect(out.length).toBeLessThanOrEqual(MAX_TILE_BYTES);
          const meta = await sharp(out).metadata();
          expect([meta.format, meta.width, meta.height]).toEqual(["jpeg", TILE_SIZE, TILE_SIZE]);
          expect(meta.exif).toBeUndefined();
          expect(meta.icc).toBeUndefined();
          expect(meta.xmp).toBeUndefined();
        },
      ),
      { numRuns: SHARP_RUNS, seed: SEED },
    );
  }, 60_000);
});
