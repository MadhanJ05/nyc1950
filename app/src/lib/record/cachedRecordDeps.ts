// The bindings of `cachedRecord` (experience design section 18). The environment is passed in.
// The reader binding has no model client and these deps carry no `fetch`: this path can reach neither the model nor the network.
import { fixtureMode } from "../fixtures/mode";
import { bindCacheOnlyReader, bindCacheResolve } from "../images/shareDeps";
import type { ReaderEnv } from "../reader/bind";
import type { CachedRecordDeps } from "./cachedRecord";

/** The deps of `cachedRecord`, or null when Fixture_Mode is refused or the reader store cannot be bound. */
export function bindCachedRecordDeps(env: ReaderEnv): CachedRecordDeps | null {
  const d = bindCacheOnlyReader(env);
  if (d === null) return null;
  return {
    resolve: bindCacheResolve(env, fixtureMode(env) === "on"),
    pageIndex: d.pageIndex,
    aliases: d.aliases,
    knownStreets: d.knownStreets,
    suppressions: d.suppressions,
    cache: d.cache,
    now: d.now,
    readingCoverage: d.readingCoverage,
  };
}
