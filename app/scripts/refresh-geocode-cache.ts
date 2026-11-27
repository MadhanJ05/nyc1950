// Geocode_Refresh_Command: rebuilds tests/fixtures/geocode_cache.json (schema_version 2).
//
// NETWORK. THE USER RUNS THIS EXPLICITLY, never an agent, hook or test:
//
//     npm --prefix app run geocode:refresh
//     npm --prefix app run geocode:refresh -- --address "331 E 6th St, New York, NY"
//
// With `--address "<street>, <City>, <ST>"` it sends one request, for that address only, and adds or
// replaces its entry; the Fixture_Set lists are not read. That is for a Fixture_Scenario address outside
// the eval lists (nyc-map task 12.3: 331 E 6th St, looked up once with the owner's approval, 26 Nov 2026).
//
// It sends one free US Census Geocoder `geographies/onelineaddress` request for each of the 64
// Fixture_Set addresses (29 in resolver_addresses_round1.json, 35 in resolver_addresses_nyc_boston.json),
// built with the same buildGeocodeUrl() the runtime uses (street = fixture address, city and state
// from the fixture's "City, ST" field, no ZIP). It is the only Evaluation_Harness command that
// touches the network (requirement 20.14). The harness (`eval:resolver`), vitest and pytest never
// import or run it: importing this module has no side effects, and main() runs only when this
// file is the entry point.
//
// What it does with the results (requirements 20.12, 20.13):
// - Success (2 attempts at most, 10 s each, parseable response): the cache entry for that address
//   is replaced, including a response with zero matches (a cached "no match").
//   Whatever the geocoder returned is stored as is. The E/W direction-flip filter runs at resolve time.
// - Failure: the existing entry is kept, the address is listed, the run goes on, exit code 1.
// - It waits 250 ms between requests.
//
// Legacy entries: the pre-v2 file (810 entries, `[{lat, lon, matched, pre}]`, keyed by raw
// "addr, City, ST") is not a geographies cache. Its entries were migrated to data/ref/corner_cache.json
// by pipeline/migrate_corner_cache.py, and FileGeocodeCache.save() does not write them to the v2 file.
// So for a failed address whose only existing entry is a legacy one, "keep the old entry" can only
// mean that the corner cache still has it; the v2 file ends up with no entry for that address (the
// harness reports it `not_cached`, which is also what it would report for a legacy entry), and the
// address is listed as failed. If no request succeeds, the file is not rewritten at all.
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { FileGeocodeCache } from "../src/lib/resolver/cache/file";
import { cacheKey, type GeographiesEntry } from "../src/lib/resolver/geocodeCache";
import {
  buildGeocodeUrl,
  fetchGeographies,
  type FetchLike,
  type GeocodeRequest,
} from "../src/lib/resolver/geocoder";

const REPO_ROOT = fileURLToPath(new URL("../../", import.meta.url));
export const FIXTURE_FILES = [
  path.join(REPO_ROOT, "tests", "fixtures", "resolver_addresses_round1.json"),
  path.join(REPO_ROOT, "tests", "fixtures", "resolver_addresses_nyc_boston.json"),
];
export const EXPECTED_FIXTURE_COUNT = 64;
/** The committed cache the refresh writes (a script, so it may name a file outside app/). */
export const GEOCODE_CACHE_PATH = path.join(REPO_ROOT, "tests", "fixtures", "geocode_cache.json");
export const REQUEST_DELAY_MS = 250;

/** One Fixture_Set address. The file format is `[id, state, city, truth_ed, address, "City, ST"]`. */
export interface Fixture {
  id: string;
  state: string;
  city: string;
  truthEd: string;
  address: string;
  cityState: string;
}

/** What the cache held for a failed address before the run. */
export type OldEntry = "geographies" | "legacy" | "none";

export interface FailedAddress {
  id: string;
  address: string;
  error: string;
  /** `geographies`: kept in the file. `legacy`: dropped from the v2 file (still in the corner cache). */
  old: OldEntry;
}

export interface RefreshResult {
  failed: FailedAddress[];
  /** Addresses whose entry was written or replaced. */
  replaced: number;
  /** Total `fetch` attempts are counted by the caller's fetch; this is the number of addresses tried. */
  requested: number;
  /** True when the cache file was rewritten. */
  saved: boolean;
  exitCode: 0 | 1;
}

export interface RefreshDeps {
  fixtures: readonly Fixture[];
  /** Must be opened writable. */
  cache: FileGeocodeCache;
  fetch: FetchLike;
  /** Injected so tests do not wait. */
  sleep: (ms: number) => Promise<void>;
  delayMs?: number;
  log?: (line: string) => void;
}

/** Validates the raw fixture JSON. Throws with the file name and row index on a bad row. */
export function parseFixtures(raw: unknown, source: string): Fixture[] {
  if (!Array.isArray(raw)) throw new Error(`${source}: expected a JSON array`);
  return raw.map((row, i) => {
    const ok =
      Array.isArray(row) &&
      row.length === 6 &&
      row.every((c) => typeof c === "string" && c.trim() !== "");
    if (!ok) throw new Error(`${source}: row ${i} is not [id, state, city, truth_ed, address, "City, ST"]`);
    const [id, state, city, truthEd, address, cityState] = row as string[];
    if (!/^[^,]+,\s*[A-Za-z]{2}$/.test(cityState)) {
      throw new Error(`${source}: row ${i} (${id}) has a malformed "City, ST" field`);
    }
    return { id, state, city, truthEd, address, cityState };
  });
}

export async function loadFixtures(files: readonly string[] = FIXTURE_FILES): Promise<Fixture[]> {
  const all: Fixture[] = [];
  for (const file of files) {
    let raw: unknown;
    try {
      raw = JSON.parse(await readFile(file, "utf8"));
    } catch {
      throw new Error(`cannot read fixture file ${file}`);
    }
    all.push(...parseFixtures(raw, file));
  }
  return all;
}

/** The request for a fixture: street = address, city and state from "City, ST", no ZIP. */
export function requestFor(f: Fixture): GeocodeRequest {
  const i = f.cityState.lastIndexOf(",");
  return {
    street: f.address,
    city: f.cityState.slice(0, i).trim(),
    state: f.cityState.slice(i + 1).trim().toUpperCase(),
    zip: null,
  };
}

/**
 * Runs the refresh over `fixtures`, sequentially. Pure of process state: it does not exit and
 * does not read argv. Throws only when the cache file cannot be read (before any request).
 */
export async function refreshGeocodeCache(deps: RefreshDeps): Promise<RefreshResult> {
  const { fixtures, cache, sleep } = deps;
  const delay = deps.delayMs ?? REQUEST_DELAY_MS;
  const log = deps.log ?? (() => {});

  // Read the existing file first: an unreadable cache must stop the run before any request.
  const before = new Map<string, OldEntry>();
  for (const f of fixtures) {
    const key = cacheKey(requestFor(f));
    if ((await cache.shapeOf(key)) === "geographies") {
      before.set(key, "geographies");
    } else {
      // The pre-v2 file used raw keys, "<address>, <City, ST>", not cacheKey() keys.
      const legacy = await cache.shapeOf(`${f.address}, ${f.cityState}`);
      before.set(key, legacy === "not_geographies" ? "legacy" : "none");
    }
  }

  const failed: FailedAddress[] = [];
  let replaced = 0;
  for (let i = 0; i < fixtures.length; i++) {
    const f = fixtures[i];
    if (i > 0) await sleep(delay);
    const req = requestFor(f);
    const key = cacheKey(req);
    const res = await fetchGeographies(buildGeocodeUrl(req), deps.fetch);
    const tag = `[${i + 1}/${fixtures.length}] ${f.id}`;
    if (res.ok) {
      const entry: GeographiesEntry = { kind: "geographies", v: 1, request: req, matches: res.matches };
      await cache.put(key, entry);
      replaced++;
      log(`${tag} ok, ${res.matches.length} match(es)`);
    } else {
      failed.push({ id: f.id, address: f.address, error: res.error, old: before.get(key) ?? "none" });
      log(`${tag} FAILED (${res.error})`);
    }
  }

  let saved = false;
  let exitCode: 0 | 1 = failed.length === 0 ? 0 : 1;
  if (replaced > 0) {
    try {
      await cache.save();
      saved = true;
    } catch (e) {
      log(`could not write ${cache.path}: ${e instanceof Error ? e.message : "unknown error"}`);
      exitCode = 1;
    }
  }
  return { failed, replaced, requested: fixtures.length, saved, exitCode };
}

function describeOld(old: OldEntry): string {
  if (old === "geographies") return "previous entry kept";
  if (old === "legacy") return "legacy entry not carried into the v2 file (still in data/ref/corner_cache.json)";
  return "no previous entry";
}

/**
 * The one address of `--address "<street>, <City>, <ST>"`, as a Fixture with the id `address`; `null` when the flag is
 * absent. Throws on a flag with no value or a value that is not "street, City, ST".
 */
export function addressArg(argv: readonly string[]): Fixture | null {
  const i = argv.indexOf("--address");
  if (i < 0) return null;
  const v = argv[i + 1]?.trim() ?? "";
  const m = /^(.+?),\s*([^,]+,\s*[A-Za-z]{2})$/.exec(v);
  if (!m) throw new Error('--address needs "<street>, <City>, <ST>"');
  return { id: "address", state: "", city: "", truthEd: "", address: m[1].trim(), cityState: m[2].trim() };
}

export async function main(argv: readonly string[] = process.argv.slice(2)): Promise<number> {
  let fixtures: Fixture[];
  try {
    const one = addressArg(argv);
    fixtures = one ? [one] : await loadFixtures();
    if (!one && fixtures.length !== EXPECTED_FIXTURE_COUNT) {
      console.error(`expected ${EXPECTED_FIXTURE_COUNT} fixture addresses, found ${fixtures.length}; no request sent`);
      return 2;
    }
  } catch (e) {
    console.error(e instanceof Error ? e.message : "cannot load fixtures");
    return 2;
  }
  const cache = new FileGeocodeCache({ path: GEOCODE_CACHE_PATH, readOnly: false });
  console.log(`Refreshing ${fixtures.length} addresses (Census Geocoder, network). Writes ${cache.path}`);
  let result: RefreshResult;
  try {
    result = await refreshGeocodeCache({
      fixtures,
      cache,
      fetch: (url, init) => fetch(url, init),
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      log: (line) => console.log(line),
    });
  } catch (e) {
    console.error(e instanceof Error ? e.message : "refresh failed");
    return 2;
  }
  console.log(
    `Replaced ${result.replaced} of ${result.requested} entries; ${result.failed.length} failed; ` +
      (result.saved ? `wrote ${cache.path}` : "cache file not written"),
  );
  for (const f of result.failed) {
    console.log(`  FAILED ${f.id} "${f.address}": ${f.error}; ${describeOld(f.old)}`);
  }
  return result.exitCode;
}

// Runs only when this file is the entry point (`tsx scripts/refresh-geocode-cache.ts`), never on import.
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then(
    (code) => {
      process.exitCode = code;
    },
    (e) => {
      console.error(e instanceof Error ? e.message : "refresh failed");
      process.exitCode = 2;
    },
  );
}
