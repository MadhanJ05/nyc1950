// Helper process of e2e/measurements.spec.ts, run with `tsx`: Playwright's own loader cannot import the app's JSON data
// modules, tsx can. It calls the app's real crop code on the fixture pages (Fixture_Mode, recorded data, no network).
//   probe.ts strip <W> <H>   -> the pixel box of the Strip_Image on a W x H page
//   probe.ts share           -> the Share_Card crop of 74 E 7th St: page file, W, H, source box, output size
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { BOX_STRIP } from "../src/lib/reader/images";
import { pixelBox } from "../src/lib/images/pageImage";
import { shareCrop, shareCropBox } from "../src/lib/images/shareCard";
import { bindShareDeps } from "../src/lib/images/shareDeps";

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

async function main(): Promise<void> {
  const [cmd, a, b] = process.argv.slice(2);
  if (cmd === "strip") {
    console.log(JSON.stringify(pixelBox(Number(a), Number(b), BOX_STRIP)));
    return;
  }
  if (cmd === "share") {
    // No model key is passed: the share deps cannot make a model call in any case.
    const deps = bindShareDeps({ READER_FIXTURES: "1", READER_FIXTURE_WORLD: "main", VERCEL_ENV: "" });
    if (deps === null) throw new Error("share deps not bound");
    const crop = await shareCrop("manhattan", "74 E 7th St", deps);
    if (crop === null) throw new Error("no share crop for 74 E 7th St");
    const meta = await sharp(await readFile(path.join(APP_DIR, "tests", "fixtures", "ui", "pages", crop.file))).metadata();
    const W = meta.width!;
    const H = meta.height!;
    const geo = await deps.cache.getGeometry({ ed: crop.ed, file: crop.file });
    const box = shareCropBox(geo!, crop.firstLine, crop.lastLine, W, H);
    console.log(JSON.stringify({ file: crop.file, W, H, box, width: crop.width, height: crop.height }));
    return;
  }
  throw new Error(`unknown command ${cmd}`);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
