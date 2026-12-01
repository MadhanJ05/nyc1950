// Photo_Recorder (nyc-map Req 62.9; task 23.3): records the Fixture_Photo_Set from a running Photo_Route.
//
//   npx tsx scripts/record-photos.ts --from http://127.0.0.1:3111            the default lots (FIXTURE_PHOTO_LOTS)
//   npx tsx scripts/record-photos.ts --from http://127.0.0.1:3111 <bbl> …    other lots
//
// The server must run outside Fixture_Mode (READER_FIXTURES unset), so its Photo_Route asks the Municipal Archives
// (one search and one download per lot, no key). Each answer is kept byte for byte, so Fixture_Mode serves exactly what
// the live route serves: a 200 becomes `<bbl>.jpg` and a manifest entry with its size and SHA-256, a 404 becomes
// `{ "none": true }`. Any other answer exits 1 and writes nothing. Writes `app/tests/fixtures/photos/` (manifest.json
// with sorted keys and no timestamp, and README.md with the credit). No test runs this script.

import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { archiveFileName, photoCredit, photoPath, PHOTO_BBL_RE } from "../src/lib/photos/archive";

/** The lots the Screenshot_Set and the E2E_Suite open (task 23.3). */
export const FIXTURE_PHOTO_LOTS = [
  { bbl: "1004480021", why: "74 E 7th St, the found Fixture_Record (Place_Card, Place_Facts, Map_Record)" },
  { bbl: "1004480040", why: "331 E 6th St, the post-1950 lot (built 2012): the 1940 photo shows what stood there before" },
  { bbl: "1004127501", why: "180 Orchard St, a condominium lot (7501) with no 1940 photo under its number" },
] as const;

const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "tests", "fixtures", "photos");

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const at = args.indexOf("--from");
  const from = at >= 0 ? args[at + 1] : undefined;
  if (!from || !/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(from)) {
    console.error("usage: record-photos.ts --from http://127.0.0.1:<port> [bbl …] (a local server, outside Fixture_Mode)");
    process.exit(2);
  }
  const named = args.filter((a, i) => i !== at && i !== at + 1);
  const lots = named.length > 0 ? named.map((bbl) => ({ bbl, why: "" })) : [...FIXTURE_PHOTO_LOTS];
  const photos: Record<string, { bytes: number; sha256: string } | { none: true }> = {};
  const files = new Map<string, Uint8Array>();
  for (const { bbl } of lots) {
    if (!PHOTO_BBL_RE.test(bbl)) throw new Error(`not a Manhattan BBL: ${bbl}`);
    const res = await fetch(from + photoPath(bbl));
    if (res.status === 404) {
      photos[bbl] = { none: true };
      console.log(`${bbl} ${archiveFileName(bbl)}: no photo`);
    } else if (res.status === 200 && res.headers.get("content-type") === "image/jpeg") {
      const bytes = new Uint8Array(await res.arrayBuffer());
      photos[bbl] = { bytes: bytes.byteLength, sha256: createHash("sha256").update(bytes).digest("hex") };
      files.set(bbl, bytes);
      console.log(`${bbl} ${archiveFileName(bbl)}: ${bytes.byteLength} bytes`);
    } else {
      console.error(`${bbl}: HTTP ${res.status}; nothing written`);
      process.exit(1);
    }
    await new Promise((r) => setTimeout(r, 1000)); // one lot a second: gentle on the Archives
  }
  mkdirSync(OUT, { recursive: true });
  for (const f of readdirSync(OUT)) if (f.endsWith(".jpg")) rmSync(path.join(OUT, f));
  for (const [bbl, bytes] of files) writeFileSync(path.join(OUT, `${bbl}.jpg`), bytes);
  const sorted = Object.fromEntries(Object.keys(photos).sort().map((k) => [k, photos[k]]));
  writeFileSync(path.join(OUT, "manifest.json"), JSON.stringify({ photos: sorted }, null, 2) + "\n");
  const lines = [
    "# Fixture_Photo_Set",
    "",
    "Resized copies of the NYC Department of Taxes photographs of 1939–41, as the Photo_Route (`/api/photo`) serves them,",
    "recorded by `scripts/record-photos.ts` (nyc-map task 23.3). Fixture_Mode serves these and never asks the Archives.",
    "",
    "Credit, as the Municipal Archives require for published use:",
    "",
    ...lots.filter((l) => files.has(l.bbl)).map((l) => `- ${photoCredit(l.bbl)}${l.why ? ` (${l.why})` : ""}`),
    "",
    "Non-commercial use of Municipal Archives materials is exempt from licensing (DORIS, Permission to Publish).",
    ...(lots.some((l) => !files.has(l.bbl)) ? ["", "Lots recorded with no photo:", "", ...lots.filter((l) => !files.has(l.bbl)).map((l) => `- ${l.bbl}${l.why ? `: ${l.why}` : ""}`)] : []),
    "",
  ];
  writeFileSync(path.join(OUT, "README.md"), lines.join("\n"));
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
