// Photo_Recorder (nyc-map Req 62.9; task 23.3): records the Fixture_Photo_Set from a running Photo_Route.
//
//   npx tsx scripts/record-photos.ts --from http://127.0.0.1:3111            the default lots (FIXTURE_PHOTO_LOTS)
//   npx tsx scripts/record-photos.ts --from http://127.0.0.1:3111 <bbl> …    other lots
//
// Taps outside Manhattan (nyc-map task 27): each of FIXTURE_BOROUGH_TAPS goes through the server's Here_Route (its
// GeoSearch lookup) for the lot and its Photo_Token, then the meta answer (the 1940 title) and the photo. The tap and
// its lot are written to `app/tests/fixtures/geosearch/points.json`, the Here_Route's answers in Fixture_Mode. Start
// the server with PHOTO_TOKEN_SECRET set, or the Here_Route signs no lot.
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
import { archiveFileName, photoCredit, photoMetaPath, photoPath, PHOTO_BBL_RE } from "../src/lib/photos/archive";

/** The lots the Screenshot_Set and the E2E_Suite open (task 23.3). */
export const FIXTURE_PHOTO_LOTS = [
  { bbl: "1004480021", why: "74 E 7th St, the found Fixture_Record (Place_Card, Place_Facts, Map_Record)" },
  { bbl: "1004480040", why: "331 E 6th St, the post-1950 lot (built 2012): the 1940 photo shows what stood there before" },
  { bbl: "1004127501", why: "180 Orchard St, a condominium lot (7501) with no 1940 photo under its number" },
  { bbl: "1010160036", why: "the Hotel Astor, a Landmark_Photo (task 28): a 1940 lot the Landmark_Card shows" },
] as const;

/** Taps outside Manhattan the E2E_Suite opens (task 27): a Brooklyn lot with its photo, a Queens lot with none. */
export const FIXTURE_BOROUGH_TAPS = [
  { lat: 40.6862, lon: -73.9442, why: "343 Tompkins Avenue, Bedford-Stuyvesant, Brooklyn: a lot outside Manhattan with its 1940 photo and title" },
  { lat: 40.7043, lon: -73.903, why: "Ridgewood, Queens: a lot with no 1940 photo under its number" },
] as const;

const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "tests", "fixtures", "photos");
const GEO_OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "tests", "fixtures", "geosearch");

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
  const photos: Record<string, { bytes: number; sha256: string; title?: string } | { none: true }> = {};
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
  const points: { lat: number; lon: number; bbl: string; note: string }[] = [];
  const credited: { bbl: string; why: string }[] = [...lots];
  if (named.length === 0) {
    for (const tap of FIXTURE_BOROUGH_TAPS) {
      const here = (await (await fetch(`${from}/api/here?lat=${tap.lat}&lon=${tap.lon}`)).json()) as { photo_lot?: { bbl: string; t: string } };
      const lot = here.photo_lot;
      if (!lot) {
        console.error(`${tap.lat},${tap.lon}: no lot from the Here_Route (is PHOTO_TOKEN_SECRET set?); nothing written`);
        process.exit(1);
      }
      points.push({ lat: tap.lat, lon: tap.lon, bbl: lot.bbl, note: tap.why });
      credited.push({ bbl: lot.bbl, why: tap.why });
      const meta = await fetch(from + photoMetaPath(lot.bbl, lot.t));
      if (meta.status === 404) {
        photos[lot.bbl] = { none: true };
        console.log(`${lot.bbl} ${archiveFileName(lot.bbl)}: no photo`);
      } else {
        const { title } = (await meta.json()) as { title: string | null };
        const res = await fetch(from + photoPath(lot.bbl, lot.t));
        if (meta.status !== 200 || res.status !== 200 || res.headers.get("content-type") !== "image/jpeg") {
          console.error(`${lot.bbl}: HTTP ${meta.status}/${res.status}; nothing written`);
          process.exit(1);
        }
        const bytes = new Uint8Array(await res.arrayBuffer());
        photos[lot.bbl] = { bytes: bytes.byteLength, sha256: createHash("sha256").update(bytes).digest("hex"), ...(title ? { title } : {}) };
        files.set(lot.bbl, bytes);
        console.log(`${lot.bbl} ${archiveFileName(lot.bbl)}: ${bytes.byteLength} bytes, "${title ?? ""}"`);
      }
      await new Promise((r) => setTimeout(r, 1000));
    }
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
    ...credited.filter((l) => files.has(l.bbl)).map((l) => `- ${photoCredit(l.bbl)}${l.why ? ` (${l.why})` : ""}`),
    "",
    "Non-commercial use of Municipal Archives materials is exempt from licensing (DORIS, Permission to Publish).",
    ...(credited.some((l) => !files.has(l.bbl)) ? ["", "Lots recorded with no photo:", "", ...credited.filter((l) => !files.has(l.bbl)).map((l) => `- ${l.bbl}${l.why ? `: ${l.why}` : ""}`)] : []),
    "",
  ];
  writeFileSync(path.join(OUT, "README.md"), lines.join("\n"));
  if (points.length > 0) {
    mkdirSync(GEO_OUT, { recursive: true });
    writeFileSync(path.join(GEO_OUT, "points.json"), JSON.stringify({ points }, null, 2) + "\n");
    writeFileSync(
      path.join(GEO_OUT, "README.md"),
      [
        "# Recorded GeoSearch answers",
        "",
        "The lots NYC Planning Labs GeoSearch (NYC Department of City Planning; data from the Property Address Directory, NYC",
        "Open Data) gave for the taps outside Manhattan the E2E_Suite makes, recorded by `scripts/record-photos.ts` (nyc-map",
        "task 27). In Fixture_Mode the Here_Route answers a tap with the nearest point here within 50 m and asks no one.",
        "",
      ].join("\n"),
    );
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
