// Server-rendered cached records (experience Req 33, design section 18).
//
// `cachedRecord` answers a Direct_Load of a Record_URL from the caches alone: the offline resolver data with the
// Geocode_Cache, and the Reader_Cache. It builds the same LookupResult the client flow would build, with the same
// functions (`buildLookupRecord`, `cacheServed`, `assembleResult`), and returns null for anything that is not a complete,
// single-district, found record, so that the page falls back to the client flow unchanged (Req 33.6).
//
// It makes no model call and constructs no model client (its deps have none), calls `fetch` for nothing (it has no
// fetch), and writes nothing: the lookup store it hands to the reader functions is empty and refuses writes.
import type { KvStore, ReaderCache } from "../reader/cache";
import type { SuppressionSet } from "../reader/evidence";
import { assembleResult, buildLookupRecord, loadLookupInputs, scannedEds, type KnownStreetSets, type ReadingCoverageSource } from "../reader/lookup";
import { cacheServed } from "../reader/lookupLimit";
import type { AliasIndex } from "../reader/match";
import type { PageIndex } from "../reader/pageIndex";
import type { KnownStreetsLoader } from "../reader/streetNames";
import type { CoveredCity, LookupRequest, LookupResult } from "../reader/types";
import { validateLookupRequest } from "../reader/validate";
import type { ResolveResponse } from "../resolver/types";
import { CITY_QUERY } from "../ui/messages";
import { MAX_EDS, parseAddress } from "../ui/orchestrator";

/** Everything `cachedRecord` reads. There is no `fetch` and no model client in it, by construction. */
export interface CachedRecordDeps {
  /** The cache-only resolver: `handleResolve` over the Geocode_Cache with a geocoder that always rejects. */
  resolve: (req: Request) => Promise<Response>;
  pageIndex: () => Promise<PageIndex>;
  aliases: () => Promise<AliasIndex>;
  knownStreets?: KnownStreetsLoader;
  suppressions: () => Promise<SuppressionSet>;
  cache: ReaderCache;
  now: () => number;
  /** The coverage of a cached reading that is not the Household_Crop (Fixture_Mode). Absent: lines 1 to 30. */
  readingCoverage?: ReadingCoverageSource;
}

export interface CachedRecord {
  resolve: ResolveResponse;
  result: LookupResult;
}

const READ_ONLY = () => Promise.reject(new Error("cachedRecord: the lookup store is read-only"));

/** A lookup store with nothing in it that refuses every write: the reader functions read counters from it and find none. */
export const emptyStore: KvStore = {
  get: async () => null,
  mget: async (keys) => keys.map(() => null),
  hgetall: async () => ({}),
  set: READ_ONLY,
  incrBy: READ_ONLY,
  hincrBy: READ_ONLY,
};

const RECORD_OUTCOMES = new Set(["found", "found_unconfirmed"]);

/** The record of `address` in `city` when the caches can answer it completely, else null. Never throws. */
export async function cachedRecord(city: CoveredCity, address: string, deps: CachedRecordDeps): Promise<CachedRecord | null> {
  try {
    const parsed = parseAddress(address);
    if (parsed === null) return null;

    // 1. One district from the offline data and the Geocode_Cache (Req 33.1).
    const res = await deps.resolve(
      new Request("http://cached-record.invalid/api/resolve", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ address, city: CITY_QUERY[city] }),
      }),
    );
    const resolved = (await res.json()) as ResolveResponse | null;
    if (resolved === null || resolved.status !== "confident" || resolved.city !== city) return null;
    if (!Array.isArray(resolved.candidates) || resolved.candidates.length !== 1) return null;
    const eds = resolved.candidates.slice(0, MAX_EDS).map((c) => c.ed);

    // 2. The Lookup the client would have started, and the test that the cache can finish it with no model call.
    const [pageIndex, aliases, suppressions] = await Promise.all([deps.pageIndex(), deps.aliases(), deps.suppressions()]);
    const request: LookupRequest = { house_number: parsed.house, street: parsed.street, city: resolved.city, eds };
    const valid = validateLookupRequest(request, pageIndex);
    if (!valid.ok) return null;
    const record = buildLookupRecord(valid.value, { pageIndex, now: deps.now, randomId: () => "cachedRecord0000000000" });
    const known = async (_record: unknown, inputs: Parameters<typeof scannedEds>[1]): Promise<KnownStreetSets> => {
      const out = new Map<string, Awaited<ReturnType<KnownStreetsLoader>>>();
      if (deps.knownStreets === undefined) return out;
      for (const ed of scannedEds(record, inputs)) {
        try {
          out.set(ed, await deps.knownStreets(record.request.city, ed));
        } catch {
          out.set(ed, null);
        }
      }
      return out;
    };
    if (!(await cacheServed(record, { cache: deps.cache }, { pageIndex, aliases, known }))) return null;

    // 3. The same assembly as the client flow's last read (Req 33.2, 33.12).
    const inputs = await loadLookupInputs(record, { cache: deps.cache, store: emptyStore });
    const assembled = await assembleResult(
      record,
      { cache: deps.cache, store: emptyStore, pageIndex, aliases, known: await known(record, inputs), suppressions, readingCoverage: deps.readingCoverage },
      { inputs },
    );

    // 4. Only a record.
    if (!RECORD_OUTCOMES.has(assembled.result.outcome) || assembled.result.matches.length === 0) return null;
    return { resolve: resolved, result: assembled.result };
  } catch {
    return null; // a store read error, a missing data file: the client flow takes over (Req 33.6)
  }
}
