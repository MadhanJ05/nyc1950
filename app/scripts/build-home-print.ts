// Print_Builder (experience spec 11.5, Req 32.1, 32.2). Offline, no network: crops the Home_Print from the Fixture_Page_Image,
// maps its grayscale to a warm duotone (ink to paper), and writes app/public/home/print.avif and print.webp, each at most 40 KB. The same input gives the same bytes.
// Quality search: 55, 50, ... down to 20. When 40 KB is not reached for a format at quality 20, nothing is written and the
// script exits 1.
// Usage: npm --prefix app run home-print:build
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import sharp from "sharp";
import {
  PRINT_CROP_BOX,
  PRINT_FIXTURE_FILE,
  PRINT_INK,
  PRINT_MAX_BYTES,
  PRINT_OUTPUT_WIDTH,
  PRINT_PAPER,
  PRINT_SOFTNESS,
} from "../src/lib/images/homePrint";

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const FIXTURE_PATH = path.join(APP_DIR, "tests", "fixtures", "ui", "pages", PRINT_FIXTURE_FILE);
export const OUT_DIR = path.join(APP_DIR, "public", "home");

export type PrintFormat = "avif" | "webp";
export const QUALITIES = [55, 50, 45, 40, 35, 30, 25, 20] as const;

export interface PreparedPrint {
  data: Buffer;
  width: number;
  height: number;
}

/**
 * The cropped, flattened and toned print as raw RGB. Flat field: the scan is darker on the left than on the right, so each
 * pixel is divided by a heavy blur of its surroundings (paper becomes 1, ink stays dark). Then the duotone: v in 0..1 maps
 * from PRINT_INK to PRINT_PAPER, with the dark end lifted by PRINT_SOFTNESS.
 */
export async function preparePrint(source: Buffer): Promise<PreparedPrint> {
  const gray = await sharp(source)
    .extract({ left: PRINT_CROP_BOX.left, top: PRINT_CROP_BOX.top, width: PRINT_CROP_BOX.width, height: PRINT_CROP_BOX.height })
    .grayscale()
    .resize({ width: PRINT_OUTPUT_WIDTH })
    .raw()
    .toBuffer({ resolveWithObject: true });
  const { width, height } = gray.info;
  const flat = await sharp(gray.data, { raw: { width, height, channels: 1 } }).blur(30).raw().toBuffer();
  const rgb = Buffer.alloc(width * height * 3);
  for (let i = 0; i < gray.data.length; i++) {
    const v = Math.min(1, (gray.data[i]! / Math.max(flat[i]!, 24)) * 0.94);
    const t = PRINT_SOFTNESS + (1 - PRINT_SOFTNESS) * v;
    for (let c = 0; c < 3; c++) rgb[i * 3 + c] = Math.round(PRINT_INK[c]! + (PRINT_PAPER[c]! - PRINT_INK[c]!) * t);
  }
  return { data: rgb, width, height };
}

function encoder(p: PreparedPrint, format: PrintFormat, quality: number): Promise<Buffer> {
  const base = sharp(p.data, { raw: { width: p.width, height: p.height, channels: 3 } }).withMetadata({}); // no EXIF, no profile
  return format === "avif"
    ? base.avif({ quality, effort: 6, chromaSubsampling: "4:2:0" }).toBuffer()
    : base.webp({ quality, effort: 6 }).toBuffer();
}

/** The first encoding at or under the byte limit, or null. */
export async function encodePrint(prepared: PreparedPrint, format: PrintFormat): Promise<{ bytes: Buffer; quality: number } | null> {
  for (const quality of QUALITIES) {
    const bytes = await encoder(prepared, format, quality);
    if (bytes.length <= PRINT_MAX_BYTES) return { bytes, quality };
  }
  return null;
}

/** Builds both files into `outDir`. Writes nothing and returns the failing formats when one cannot reach the limit. */
export async function buildHomePrint(outDir: string = OUT_DIR, fixture: string = FIXTURE_PATH) {
  const prepared = await preparePrint(readFileSync(fixture));
  const done = { avif: await encodePrint(prepared, "avif"), webp: await encodePrint(prepared, "webp") };
  const failed = (Object.keys(done) as PrintFormat[]).filter((f) => done[f] === null);
  if (failed.length > 0) return { ok: false as const, failed };
  mkdirSync(outDir, { recursive: true });
  for (const f of ["avif", "webp"] as const) writeFileSync(path.join(outDir, `print.${f}`), done[f]!.bytes);
  return {
    ok: true as const,
    files: { avif: { bytes: done.avif!.bytes.length, quality: done.avif!.quality }, webp: { bytes: done.webp!.bytes.length, quality: done.webp!.quality } },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const r = await buildHomePrint();
  if (!r.ok) {
    console.error(`home-print: ${r.failed.join(", ")} did not reach ${PRINT_MAX_BYTES} bytes at quality 20; nothing written`);
    process.exit(1);
  }
  console.log(`home-print: avif ${r.files.avif.bytes} B (q${r.files.avif.quality}), webp ${r.files.webp.bytes} B (q${r.files.webp.quality})`);
}
