// POST /api/resolve: the Runtime_Resolver route handler.
// Spec: .kiro/specs/district-resolver/design.md section 4 (requirements 11.7, 13.10, 19.1-19.10).
//
// This is the only file that reads environment variables (19.9). It binds the geocode cache:
//   - Upstash Redis when UPSTASH_REDIS_REST_URL + UPSTASH_REDIS_REST_TOKEN are both set,
//     else KV_REST_API_URL + KV_REST_API_TOKEN (what Vercel's Upstash integration may inject);
//   - otherwise an in-memory cache. That cache lives in one function instance, so on Vercel Hobby
//     separate instances do not share it and a cold instance starts empty. Acceptable until the
//     Upstash credentials exist.
// The credentials never leave this file's bindings: not into a response, a log line or an error.
//
// Data (copied into app/data/ by the `prebuild` step, traced into this route by next.config.ts):
// data/manhattan.geojson, data/boston.geojson, data/coverage.json and, when present,
// data/manhattan_block_rule.json. Each is read from `<cwd>/data` (19.2).
//
// Fixture_Mode (experience Req 24): READER_FIXTURES=1 serves recorded data only. The geocode cache is then the
// read-only, committed `data/geocode_cache.json`, the geocoder rejects every call (no network), and a scenario with a
// canned response is answered from the scenario list. An address that is not in the cache comes back as
// `geocoder_unavailable` with `fixture_miss: true` (Req 24.7). With VERCEL_ENV=production the route refuses (503).
//
// Only the names Next.js allows are exported from a route file.
import { fixtureMode } from "../../../lib/fixtures/mode";
import {
  fixtureGeocodeCache,
  fixtureResolveResponse,
  markFixtureMiss,
  refusedResolveResponse,
  rejectingGeocode,
} from "../../../lib/fixtures/resolve";
import { consoleLogger, safeLog } from "../../../lib/reader/log";
import { createBlockRuleLoader } from "../../../lib/resolver/blockRule";
import { MemoryGeocodeCache } from "../../../lib/resolver/cache/memory";
import { UpstashConfigError, UpstashGeocodeCache, upstashCredentials } from "../../../lib/resolver/cache/upstash";
import { loadCoverageTable } from "../../../lib/resolver/coverage";
import { getDataset } from "../../../lib/resolver/dataset";
import type { FetchLike } from "../../../lib/resolver/geocoder";
import type { GeocodeCache } from "../../../lib/resolver/geocodeCache";
import { handleResolve, methodNotAllowed, onceOnSuccess } from "../../../lib/resolver/handler";
import type { ResolverDeps } from "../../../lib/resolver/resolve";

export const runtime = "nodejs"; // 19.7
export const dynamic = "force-dynamic";
export const maxDuration = 30; // 19.6: worst case is 2 x 10 s geocoder attempts plus two 3 s cache calls

// One in-memory cache per function instance, and one Upstash binding per credential pair.
const memoryCache = new MemoryGeocodeCache();
let upstash: { id: string; cache: GeocodeCache } | null = null;
let warnedBadConfig = false;

/** The geocode cache for this request: Upstash when configured, else the in-memory one (11.7). */
function bindCache(): GeocodeCache {
  const creds = upstashCredentials(process.env);
  if (creds === null) return memoryCache;
  const id = `${creds.url}\u0000${creds.token}`;
  if (upstash === null || upstash.id !== id) {
    try {
      upstash = { id, cache: new UpstashGeocodeCache(creds.url, creds.token) };
    } catch (err) {
      // A malformed URL must not take the route down: serve from memory and say so once (no values).
      if (!warnedBadConfig) {
        warnedBadConfig = true;
        console.warn(`resolve: geocode store configuration rejected (${err instanceof UpstashConfigError ? "invalid" : "error"}); using the in-memory cache`);
      }
      return memoryCache;
    }
  }
  return upstash.cache;
}

// Loaded lazily and once per instance. A failed load is forgotten and retried (19.10, 10.14).
const loadCoverage = onceOnSuccess(() => loadCoverageTable());
let loadBlockRule: ResolverDeps["blockRule"];

// Late-bound so a test (or the platform) can replace `globalThis.fetch`.
const fetchGeocode: FetchLike = (url, init) => globalThis.fetch(url, init);

function buildDeps(fixtures: boolean): ResolverDeps {
  loadBlockRule ??= createBlockRuleLoader(); // <cwd>/data/manhattan_block_rule.json; null when absent (16.8)
  return {
    dataset: () => getDataset(),
    coverage: loadCoverage,
    blockRule: loadBlockRule,
    // Fixture_Mode (Req 24.1): the committed geocode cache, read only, and a geocoder that makes no request.
    cache: fixtures ? fixtureGeocodeCache() : bindCache(),
    fetchGeocode: fixtures ? rejectingGeocode : fetchGeocode,
  };
}

export async function POST(req: Request): Promise<Response> {
  const mode = fixtureMode(process.env);
  if (mode === "refused") {
    safeLog(consoleLogger, { code: "fixture_refused" }); // Req 24.2
    return refusedResolveResponse();
  }
  if (mode === "on") {
    const canned = await fixtureResolveResponse(req);
    if (canned !== null) return canned;
  }
  const res = await handleResolve(req, buildDeps(mode === "on"));
  return mode === "on" ? markFixtureMiss(res) : res; // Req 24.7
}

const notAllowed = (): Response => methodNotAllowed();
export const GET = notAllowed;
export const PUT = notAllowed;
export const PATCH = notAllowed;
export const DELETE = notAllowed;
export const HEAD = notAllowed;
export const OPTIONS = notAllowed;
