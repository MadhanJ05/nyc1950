// The bindings of the Share_Card route (experience design section 12, Requirements 17.6 and 24.1).
//
// Cache-only by construction: the geocoder is `rejectingGeocode` (no request), the reader is bound with the model key
// removed (no model call is possible) and the lookup store is never written. In Fixture_Mode the reader is bound to
// the fixtures (recorded scans, fixture page images, 503 for any other URL) and the resolver to the committed
// geocode cache. The environment is passed in: this module takes it as an argument.
import { fixtureMode } from "../fixtures/mode";
import { fixtureGeocodeCache, fixtureResolveResponse, rejectingGeocode } from "../fixtures/resolve";
import { bindReader, type ReaderEnv } from "../reader/bind";
import type { ReaderDeps } from "../reader/handlers";
import { createBlockRuleLoader } from "../resolver/blockRule";
import { UpstashGeocodeCache, upstashCredentials } from "../resolver/cache/upstash";
import { loadCoverageTable } from "../resolver/coverage";
import { getDataset } from "../resolver/dataset";
import type { GeocodeCache } from "../resolver/geocodeCache";
import { handleResolve, onceOnSuccess } from "../resolver/handler";
import type { ResolverDeps } from "../resolver/resolve";
import type { ShareCropDeps } from "./shareCard";

const loadCoverage = onceOnSuccess(() => loadCoverageTable());
const loadBlockRule = createBlockRuleLoader();

/** Upstash when configured, else the read-only committed geocode cache. Never the network. */
function geocodeCache(env: ReaderEnv, fixtures: boolean): GeocodeCache {
  const creds = fixtures ? null : upstashCredentials(env);
  if (creds === null) return fixtureGeocodeCache();
  try {
    return new UpstashGeocodeCache(creds.url, creds.token);
  } catch {
    return fixtureGeocodeCache();
  }
}

/**
 * The cache-only resolver of one request: the committed or Upstash geocode cache and `rejectingGeocode`, so it never
 * makes a network request. In Fixture_Mode a request that names a scenario gets the canned answer. Shared by the
 * Share_Card and the server-rendered Record_Page.
 */
export function bindCacheResolve(env: ReaderEnv, fixtures: boolean): (req: Request) => Promise<Response> {
  const resolver: ResolverDeps = {
    dataset: () => getDataset(),
    coverage: loadCoverage,
    blockRule: loadBlockRule,
    cache: geocodeCache(env, fixtures),
    fetchGeocode: rejectingGeocode,
  };
  const quiet = { log: () => undefined };
  return async (req) => (fixtures ? await fixtureResolveResponse(req) : null) ?? handleResolve(req, resolver, quiet);
}

/**
 * The reader deps for a path that must stay inside the caches: the reader binding without a model client, and `null`
 * when Fixture_Mode is refused or the store cannot be bound. Used by the Share_Card and the server-rendered Record_Page.
 */
export function bindCacheOnlyReader(env: ReaderEnv): ReaderDeps | null {
  if (fixtureMode(env) === "refused") return null;
  const bound = bindReader({ ...env, ANTHROPIC_API_KEY: undefined });
  if (!bound.ok) return null;
  const d = bound.deps;
  return d;
}

/** The deps of `shareCrop`, or `null` (the text-only card) when Fixture_Mode is refused or the reader cannot be bound. */
export function bindShareDeps(env: ReaderEnv): ShareCropDeps | null {
  const mode = fixtureMode(env);
  if (mode === "refused") return null;
  const fixtures = mode === "on";
  // No model key: whatever the environment holds, this route cannot make a model call.
  const d = bindCacheOnlyReader(env);
  if (d === null) return null;
  return {
    resolve: bindCacheResolve(env, fixtures),
    pageIndex: d.pageIndex,
    aliases: d.aliases,
    suppressions: d.suppressions,
    cache: d.cache,
    fetch: d.fetch,
  };
}
