// One-off, offline: re-encodes the two Fixture_Page_Images from the local page cache (data/cache/pages, filled by
// earlier runs from the public NARA bucket) into app/tests/fixtures/ui/pages/.
// 2,400 px wide, JPEG quality 80 (mozjpeg) and lower in steps of 2 until the file is at most 1.5 MB (Req 24.9).
// No network. Run: npx tsx scripts/encode-fixture-images.ts
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import sharp from "sharp";

export const FIXTURE_WIDTH = 2400;
export const FIXTURE_MAX_BYTES = 1_500_000 as const;
export const FIXTURE_PAGES = [
  "43290879-New_York-009353-0008.jpg", // ED 31-533 sheet 7 (image 7)
  "43290879-Massachusetts-170358-0011.jpg", // ED 15-1029 image 10
] as const;

const repoRoot = path.resolve(import.meta.dirname, "..", "..");

export async function encodeFixture(bytes: Uint8Array): Promise<{ jpeg: Buffer; quality: number }> {
  for (let quality = 80; quality >= 40; quality -= 2) {
    const jpeg = await sharp(bytes).resize({ width: FIXTURE_WIDTH, withoutEnlargement: false }).jpeg({ quality, mozjpeg: true }).toBuffer();
    if (jpeg.length <= FIXTURE_MAX_BYTES) return { jpeg, quality };
  }
  throw new Error("cannot reach the size limit at quality 40");
}

async function main(): Promise<void> {
  const out = path.join(repoRoot, "app", "tests", "fixtures", "ui", "pages");
  mkdirSync(out, { recursive: true });
  for (const file of FIXTURE_PAGES) {
    const { jpeg, quality } = await encodeFixture(readFileSync(path.join(repoRoot, "data", "cache", "pages", file)));
    writeFileSync(path.join(out, file), jpeg);
    console.log(`${file}: ${jpeg.length} bytes, quality ${quality}`);
  }
}

if (process.argv[1] !== undefined && import.meta.url.endsWith(path.basename(process.argv[1]))) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
