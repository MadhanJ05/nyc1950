// Fixture_Mode seeding of the MCP server (census-mcp requirement 11). Model-free: it reads the Household_Fixture and
// the Header_Fixture of ED 31-533 sheet 7 directly and seeds the Page_Geometry the same way the app's Fixture_Mode
// does for world `main` (`computeGeometry` on the fixture page image). It makes no network request.

import { readFile } from "node:fs/promises";
import path from "node:path";
import type { ReaderCache } from "../src/lib/reader/cache";
import { decodeGray } from "../src/lib/reader/decodeGray";
import { computeGeometry } from "../src/lib/reader/lineGeometry";
import { parseCachedReadingValue, parseHeaderValue } from "../src/lib/reader/parse";
import { FIXTURE_PAGE, HEADER_FILE, HOUSEHOLD_FILE } from "../src/lib/fixtures/paths";
import { APP_DIR, FIXTURE_PAGES_DIR } from "./paths";

export interface FixtureSeedIo {
  /** Text of a file under the app directory. */
  readApp(...segments: readonly string[]): Promise<string>;
  /** Bytes of a Fixture_Page. */
  pageBytes(file: string): Promise<Uint8Array>;
}

export const defaultFixtureSeedIo: FixtureSeedIo = {
  readApp: (...s) => readFile(path.join(APP_DIR, ...s), "utf8"),
  pageBytes: (file) => readFile(path.join(FIXTURE_PAGES_DIR, file)),
};

/**
 * Puts the fixture Household_Reading, Header_Reading and Page_Geometry of ED 31-533 sheet 7 into `cache`.
 * Rejects when a fixture file is missing or malformed.
 */
export async function seedFixtureMode(cache: ReaderCache, io: FixtureSeedIo = defaultFixtureSeedIo): Promise<void> {
  const [household, header, bytes] = await Promise.all([
    io.readApp(...HOUSEHOLD_FILE),
    io.readApp(...HEADER_FILE),
    io.pageBytes(FIXTURE_PAGE.file),
  ]);
  const reading = parseCachedReadingValue((JSON.parse(household) as { reading?: unknown }).reading);
  const pageHeader = parseHeaderValue((JSON.parse(header) as { header?: unknown }).header);
  if (reading === null || pageHeader === null) throw new Error("fixture household or header is malformed");
  await cache.putReading(FIXTURE_PAGE, reading);
  await cache.putHeader(FIXTURE_PAGE, pageHeader);
  await cache.putGeometry(FIXTURE_PAGE, computeGeometry(await decodeGray(bytes)).geometry);
}
