// The resolver side of Fixture_Mode (experience Req 24.1, 24.2, 24.6; design section 15).
//
// `/api/resolve` in Fixture_Mode:
//   - answers a request that names a scenario with a canned `resolve` with that response (`fixtureResolveResponse`);
//   - otherwise runs the real resolver over a read-only geocode cache, the committed
//     `tests/fixtures/geocode_cache.json` copied to `<cwd>/data/geocode_cache.json` by `scripts/copy-data.mjs`;
//   - never makes a geocoder request: `rejectingGeocode` fails every call, which the resolver reports as
//     `geocoder_unavailable` for an address that is not in the cache;
//   - answers a cache miss as `geocoder_unavailable` with `fixture_miss: true` (`markFixtureMiss`), so the UI can say
//     that this is an offline demo and not that the Census service is down (Req 24.7);
//   - in production (`READER_FIXTURES=1` with `VERCEL_ENV=production`) refuses: `refusedResolveResponse`.
import path from "node:path";
import { FileGeocodeCache } from "../resolver/cache/file";
import type { FetchLike } from "../resolver/geocoder";
import type { GeocodeCache } from "../resolver/geocodeCache";
import { httpFor } from "../resolver/handler";
import { orderResponse } from "../resolver/shape";
import { cannedScenarioFor, loadScenarios } from "./scenarios";

export const GEOCODE_CACHE_FILE = ["data", "geocode_cache.json"] as const;

/** The read-only geocode cache of Fixture_Mode. One per process; `put` throws. */
let geocodeCache: GeocodeCache | null = null;
export function fixtureGeocodeCache(): GeocodeCache {
  // No key rewriting: the resolver sends `New York` for `Manhattan` itself (district-resolver Req 10.19), so the
  // recording's `|NEW YORK|NY|` keys are the keys production asks for.
  geocodeCache ??= new FileGeocodeCache({ path: path.join(/*turbopackIgnore: true*/ process.cwd(), ...GEOCODE_CACHE_FILE), readOnly: true });
  return geocodeCache;
}

/** The geocoder of Fixture_Mode: no request is made, every call fails. */
export const rejectingGeocode: FetchLike = () => Promise.reject(new Error("geocoder disabled in Fixture_Mode"));

const JSON_HEADERS = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } as const;

/**
 * The HTTP answer for a request that names a scenario with a canned `resolve`, or null when no scenario matches (the
 * route then runs the real resolver). The status code follows the response status, as the real handler does.
 */
export async function fixtureResolveResponse(req: Request): Promise<Response | null> {
  let body: unknown;
  try {
    body = JSON.parse(await req.clone().text()) as unknown;
  } catch {
    return null;
  }
  const scenario = cannedScenarioFor(await loadScenarios(), body);
  if (scenario?.resolve === undefined) return null;
  const response = orderResponse(scenario.resolve);
  return new Response(JSON.stringify(response), { status: httpFor(response.status), headers: JSON_HEADERS });
}

/**
 * Req 24.7: in Fixture_Mode the geocoder never answers, so a `geocoder_unavailable` from the resolver means one thing:
 * the address is not in the recorded cache. The same 503 body then carries `fixture_miss: true`. Any other response is
 * returned as it is. Never called outside Fixture_Mode.
 */
export async function markFixtureMiss(res: Response): Promise<Response> {
  if (res.status !== 503) return res;
  let body: unknown;
  try {
    body = JSON.parse(await res.clone().text()) as unknown;
  } catch {
    return res;
  }
  if (typeof body !== "object" || body === null || (body as { status?: unknown }).status !== "geocoder_unavailable") return res;
  return new Response(JSON.stringify({ ...body, fixture_miss: true }), { status: 503, headers: res.headers });
}

/** What every route answers when Fixture_Mode is requested in production (Req 24.2): 503, a fixed code, no data. */
export function refusedResolveResponse(): Response {
  const body = { error: { code: "reader_unavailable", message: "This service is not available." } };
  return new Response(JSON.stringify(body), { status: 503, headers: JSON_HEADERS });
}
