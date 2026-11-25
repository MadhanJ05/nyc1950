// Fixture overrides of the reader binding (experience Req 24.1, 24.3, 24.4, 24.10; design section 15).
//
// This is the seam `bindReader` calls when Fixture_Mode is on. It supplies:
//
//   memoryStore   one in-memory store per process (and world), seeded once with
//                   - every Page_Scan of the committed recording `tests/baselines/pages_haiku_nyc_boston.json`, through
//                     the reader's own `parseScan`;
//                   - an empty Page_Scan for every other page of each scenario ED (Req 24.4);
//                   - the Household_Fixture and the Header_Fixture of ED 31-533 sheet 7;
//                   - the Page_Geometry of that sheet: the Fixture_Geometry_Snapshot in world `main` (what
//                     `computeGeometry` gives for the fixture image, without decoding it at start, nyc-map Req 6.1),
//                     the Calibrated_Geometry in worlds `calibrated` and `withheld`.
//   fetch         the page-image source of Fixture_Mode: the two Fixture_Page_Images, 503 for any other URL.
//   suppressions  the Suppression_List of the world, from `tests/fixtures/ui/scenarios.json`.
//   readingCoverage  the lines the Household_Fixture declares it transcribed (`transcribed_lines`), for the fixture
//                 page only: the fixture reading covers those lines, not the whole Household_Crop (nyc-map Req 1.2).
//
// The store is usable at once: every operation waits for the seeding to finish. Never reads the process environment
// and never opens the file of an answer key or of the reader baseline (Req 24.8).
import { readFile } from "node:fs/promises";
import path from "node:path";
import type { BindOverrides } from "../reader/bind";
import { createReaderCache, type KvStore, type ReaderCache } from "../reader/cache";
import { suppressionKey, type SuppressionSet } from "../reader/evidence";
import { parseHeaderValue } from "../reader/header";
import { MemoryKv } from "../reader/kv/memory";
import { calibratedGeometry } from "../reader/lineGeometry";
import { BUCKET_MS, COUNTER_TTL_SEC, NEW_LOOKUP_LIMIT, lookupLimitKey } from "../reader/lookupLimit";
import { loadPageIndex, type PageIndex } from "../reader/pageIndex";
import { canonicalStreet } from "../reader/validate";
import { format as formatStreetKey, normalize } from "../resolver/streetKey";
import { clientKey } from "../removal/clientKey";
import { parseCachedReadingValue } from "../reader/read";
import { parseScan } from "../reader/scan";
import type { CoveredCity, CoveredLines, PageGeometry } from "../reader/types";
import type { ReadingCoverageSource } from "../reader/lookup";
import { fixtureFetch } from "./fetch";
import { parseFixtureGeometry } from "./geometrySnapshot";
import { FIXTURE_PAGE, GEOMETRY_FILE, HEADER_FILE, HOUSEHOLD_FILE } from "./paths";
import type { FixtureWorld } from "./mode";
import { loadScenarios, scenarioEds, type ScenarioFile } from "./scenarios";

/** The recording the scans come from (read only), relative to the repository root. */
export const RECORDING_FILE = ["tests", "baselines", "pages_haiku_nyc_boston.json"] as const;
export { FIXTURE_PAGE, GEOMETRY_FILE, HEADER_FILE, HOUSEHOLD_FILE };

const CITIES: readonly CoveredCity[] = ["manhattan", "boston"];

/** Reads of the seeding, injectable for tests. Paths are given relative to the app directory or the repository root. */
export interface SeedIo {
  /** Text of a file under the app directory (`<cwd>/...`). */
  readApp(...segments: readonly string[]): Promise<string>;
  /** Text of a file under the repository root (`<cwd>/../...`). */
  readRepo(...segments: readonly string[]): Promise<string>;
  pageIndex(): Promise<PageIndex>;
  scenarios(): Promise<ScenarioFile>;
}

export const defaultSeedIo: SeedIo = {
  readApp: (...s) => readFile(path.join(/*turbopackIgnore: true*/ process.cwd(), ...s), "utf8"),
  readRepo: (...s) => readFile(path.join(/*turbopackIgnore: true*/ process.cwd(), "..", ...s), "utf8"),
  pageIndex: loadPageIndex,
  scenarios: loadScenarios,
};

interface RecordedPage {
  ed: string;
  file: string;
  response_text: string;
  stop_reason?: string | null;
}

function recordedPages(text: string): RecordedPage[] {
  const doc = JSON.parse(text) as { pages?: Record<string, unknown> };
  const out: RecordedPage[] = [];
  for (const v of Object.values(doc.pages ?? {})) {
    const p = v as Partial<RecordedPage> | null;
    if (p !== null && typeof p === "object" && typeof p.ed === "string" && typeof p.file === "string" && typeof p.response_text === "string") {
      out.push({ ed: p.ed, file: p.file, response_text: p.response_text, stop_reason: p.stop_reason ?? null });
    }
  }
  return out;
}

/** The ED's pages from the Page_Index, whichever covered city it belongs to. */
function pagesOfEd(index: PageIndex, ed: string): { ed: string; file: string }[] {
  for (const city of CITIES) {
    const pages = index.pages(city, ed);
    if (pages.length > 0) return pages.map((p) => ({ ed, file: p.file }));
  }
  return [];
}

/**
 * The lines the Household_Fixture declares it transcribed (`transcribed_lines: [first, last]`, nyc-map Req 1.2): the
 * coverage of the fixture reading, which is a hand transcription of part of the page, not a reading of the whole
 * Household_Crop. Null when the declaration is missing or malformed, or when a fixture person lies outside it.
 */
export function parseTranscribedLines(doc: unknown): CoveredLines | null {
  if (typeof doc !== "object" || doc === null) return null;
  const { transcribed_lines: t, reading } = doc as { transcribed_lines?: unknown; reading?: unknown };
  if (!Array.isArray(t) || t.length !== 2) return null;
  const [first, last] = t as unknown[];
  if (!Number.isInteger(first) || !Number.isInteger(last)) return null;
  const f = first as number;
  const l = last as number;
  if (f < 1 || l > 30 || f > l) return null;
  const persons = parseCachedReadingValue(reading)?.persons;
  if (persons === undefined || persons.some((p) => p.line < f || p.line > l)) return null;
  return [f, l];
}

/**
 * The coverage source of Fixture_Mode: the Household_Fixture's transcribed lines for the fixture page, and the
 * Household_Crop (undefined) for any other page. Reads the fixture file once; a malformed declaration rejects, so no
 * statement about the uncovered lines is ever made from a guess.
 */
export function fixtureReadingCoverage(io: Pick<SeedIo, "readApp"> = defaultSeedIo): ReadingCoverageSource {
  let declared: Promise<CoveredLines> | null = null;
  return async (page) => {
    if (page.ed !== FIXTURE_PAGE.ed || page.file !== FIXTURE_PAGE.file) return undefined;
    declared ??= io.readApp(...HOUSEHOLD_FILE).then((text) => {
      const lines = parseTranscribedLines(JSON.parse(text));
      if (lines === null) throw new Error("fixture household has no valid transcribed_lines");
      return lines;
    });
    return [...(await declared)];
  };
}

/** The Page_Geometry the world serves for the fixture page: the Fixture_Geometry_Snapshot in `main`, no image decode. */
export async function fixtureGeometry(world: FixtureWorld, io: Pick<SeedIo, "readApp"> = defaultSeedIo): Promise<PageGeometry> {
  if (world !== "main") return calibratedGeometry();
  return parseFixtureGeometry(await io.readApp(...GEOMETRY_FILE));
}

/** Puts the Fixture_Data of `world` into the cache. Rejects when a fixture file is missing or malformed. */
export async function seedFixtureCache(cache: ReaderCache, world: FixtureWorld, io: SeedIo = defaultSeedIo): Promise<void> {
  const [recording, household, header, index, scenarios] = await Promise.all([
    io.readRepo(...RECORDING_FILE),
    io.readApp(...HOUSEHOLD_FILE),
    io.readApp(...HEADER_FILE),
    io.pageIndex(),
    io.scenarios(),
  ]);

  // Pages without a recording: scanned, with no entries (Req 24.4). The recorded pages overwrite them below.
  for (const ed of scenarioEds(scenarios)) {
    for (const page of pagesOfEd(index, ed)) await cache.putScan(page, { v: 1, entries: [] });
  }
  for (const rec of recordedPages(recording)) {
    const scan = parseScan(rec.response_text, rec.stop_reason);
    if (scan === null) throw new Error("fixture recording holds an unreadable scan");
    await cache.putScan({ ed: rec.ed, file: rec.file }, scan);
  }

  const reading = parseCachedReadingValue((JSON.parse(household) as { reading?: unknown }).reading);
  const pageHeader = parseHeaderValue((JSON.parse(header) as { header?: unknown }).header);
  if (reading === null || pageHeader === null) throw new Error("fixture household or header is malformed");
  if (parseTranscribedLines(JSON.parse(household)) === null) throw new Error("fixture household has no valid transcribed_lines");
  await cache.putReading(FIXTURE_PAGE, reading);
  await cache.putHeader(FIXTURE_PAGE, pageHeader);
  await cache.putGeometry(FIXTURE_PAGE, await fixtureGeometry(world, io));
}

/**
 * The seeded store: a `MemoryKv` whose every operation waits for `ready`. The seeding itself goes through `inner`
 * (a view of the same data that does not wait), which `createSeedView` builds.
 */
class FixtureKv extends MemoryKv {
  constructor(private readonly ready: () => Promise<void>) {
    super();
  }
  /** The operations of the plain store, without the wait. */
  view(): KvStore {
    const base = MemoryKv.prototype;
    return {
      get: (k) => base.get.call(this, k),
      mget: (ks) => base.mget.call(this, ks),
      set: (k, v, ttl) => base.set.call(this, k, v, ttl),
      incrBy: (k, by, ttl) => base.incrBy.call(this, k, by, ttl),
      hincrBy: (k, f, by, ttl) => base.hincrBy.call(this, k, f, by, ttl),
      hgetall: (k) => base.hgetall.call(this, k),
    };
  }
  override async get(key: string): Promise<string | null> {
    await this.ready();
    return super.get(key);
  }
  override async mget(keys: string[]): Promise<(string | null)[]> {
    await this.ready();
    return super.mget(keys);
  }
  override async set(key: string, value: string, ttlSec?: number): Promise<void> {
    await this.ready();
    return super.set(key, value, ttlSec);
  }
  override async incrBy(key: string, by: number, ttlSec?: number): Promise<number> {
    await this.ready();
    return super.incrBy(key, by, ttlSec);
  }
  override async hincrBy(key: string, field: string, by: number, ttlSec?: number): Promise<number> {
    await this.ready();
    return super.hincrBy(key, field, by, ttlSec);
  }
  override async hgetall(key: string): Promise<Record<string, string>> {
    await this.ready();
    return super.hgetall(key);
  }
}

export type FixtureStore = MemoryKv;

/** The secret of the Client_Key in Fixture_Mode. Not a secret: it protects nothing. */
export const FIXTURE_SECRET = "fixture-only-not-a-secret";
/** The address every Fixture_Mode request is counted under. */
export const FIXTURE_CLIENT = "127.0.0.1";
/** The identity of the Client_Key in Fixture_Mode: one fixed client per street, so only the `rate_limited` street is limited. */
export const fixtureLimitIdentity = (_req: Request, streetKey: string): string => `${FIXTURE_CLIENT}|${streetKey}`;

/**
 * Puts the `rate_limited` Fixture_Scenario of the file into the New_Lookup counter: the limit already reached for its
 * street, in the current 10-minute bucket (it drops out of the six-bucket window after 50 to 60 minutes). Goes through
 * the same key function as the limiter. Nothing is written when the file has no such scenario.
 */
export async function seedLookupLimit(store: KvStore, scenarios: ScenarioFile, nowMs: number): Promise<void> {
  const scenario = scenarios.scenarios.find((s) => s.id === "rate_limited");
  if (scenario === undefined) return;
  const streetKey = normalize(canonicalStreet(String(scenario.street)));
  if (streetKey === null) return;
  const key = lookupLimitKey(clientKey(fixtureLimitIdentity(new Request("http://fixture.invalid/"), formatStreetKey(streetKey)), FIXTURE_SECRET), Math.floor(nowMs / BUCKET_MS));
  await store.incrBy(key, NEW_LOOKUP_LIMIT, COUNTER_TTL_SEC);
}

const STORE_KEY = Symbol.for("previous-occupants.fixtures.memoryKv");
interface Held {
  world: FixtureWorld;
  store: FixtureKv;
}

/**
 * The one in-memory store of Fixture_Mode in this process, seeded for `world`. On `globalThis` for the same reason as
 * the reader's shared store: the bundler may give each route its own copy of this module. The world of a running
 * server never changes; asking for another world builds a new store (tests do that).
 */
export function fixtureStore(world: FixtureWorld = "main", io: SeedIo = defaultSeedIo): FixtureStore {
  const holder = globalThis as unknown as Record<symbol, Held | undefined>;
  const held = holder[STORE_KEY];
  if (held !== undefined && held.world === world) return held.store;
  let seeding: Promise<void> | null = null;
  const store: FixtureKv = new FixtureKv(() => {
    if (seeding === null) {
      seeding = seedFixtureCache(createReaderCache(store.view()), world, io).then(async () =>
        seedLookupLimit(store.view(), await io.scenarios(), Date.now()),
      );
      seeding.catch(() => undefined); // each waiting call still sees the rejection; this only avoids an unhandled one
    }
    return seeding;
  });
  holder[STORE_KEY] = { world, store };
  return store;
}

/** Drops the fixture store. For tests. */
export function resetFixtureStore(): void {
  delete (globalThis as unknown as Record<symbol, Held | undefined>)[STORE_KEY];
}

/** The Suppression_List of a world (`main`: line 12 of sheet 7; `calibrated`: none; `withheld`: line 6). */
export async function fixtureSuppressions(world: FixtureWorld, io: Pick<SeedIo, "scenarios"> = defaultSeedIo): Promise<SuppressionSet> {
  const file = await io.scenarios();
  return new Set(file.worlds[world].suppress.map((s) => suppressionKey(s.ed, s.file, s.line)));
}

/** The overrides for `bindReader` in Fixture_Mode. */
export function fixtureOverrides(world: FixtureWorld): BindOverrides {
  return {
    memoryStore: fixtureStore(world),
    fetch: fixtureFetch,
    secret: FIXTURE_SECRET,
    limitIdentity: fixtureLimitIdentity,
    suppressions: () => fixtureSuppressions(world),
    readingCoverage: (page) => (sharedCoverage ??= fixtureReadingCoverage())(page),
  };
}

let sharedCoverage: ReadingCoverageSource | null = null;
