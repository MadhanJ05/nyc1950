// Census Geocoder client: URL builder, response parser, fetch with timeout and retry,
// and the direction-flip filter.
// Spec: .kiro/specs/district-resolver/design.md sections 3.1 and 3.2
// (requirements 10.12, 11.1 to 11.4, 14.1). Server-side only: the service has no CORS.
import { normalize } from "./streetKey";

/** One address match of the Census geographies response, trimmed to what the resolver uses. */
export interface GeocodeMatch {
  /** matchedAddress */
  matched: string;
  /** 5-digit ZIP from addressComponents.zip, or "" */
  zip: string;
  /** addressComponents.preDirection, lowercased, or "" */
  pre: string;
  /** Street-centerline point (coordinates.y / coordinates.x) */
  lat: number;
  lon: number;
  /** Interior point of the 2020 census block on the address's side of the street (14.1) */
  side_point: { lat: number; lon: number } | null;
  tiger_side: "L" | "R" | null;
  tiger_line_id: string | null;
  block_geoid: string | null;
}

/** The Resolve_Request values that go into a Census Geocoder call. Same shape as the cache key input. */
export interface GeocodeRequest {
  /** House number and street name, as typed */
  street: string;
  /** City as typed (trimmed); null when coverage came from the ZIP (11.1) */
  city: string | null;
  /** Coverage_Table state code, `NY` or `MA` */
  state: string;
  /** ZIP when the request gives one */
  zip: string | null;
}

/** Census Geocoder endpoint. Server-side only: the service sends no CORS headers. */
export const GEOCODER_ENDPOINT = "https://geocoding.geo.census.gov/geocoder/geographies/onelineaddress";

/** Name (not number) of the census-block layer. `layers=10` returns block groups instead. */
export const BLOCKS_LAYER = "2020 Census Blocks";

/** Per-attempt timeout (11.1) and number of attempts: total at most 20 s. */
export const GEOCODE_TIMEOUT_MS = 10_000;
export const GEOCODE_ATTEMPTS = 2;

/**
 * Build the geographies URL for a request (design 3.2, 10.12, 11.1). Every value goes through
 * `URLSearchParams`, so reserved characters in user input stay inside one query parameter value.
 *
 * Uses the `onelineaddress` endpoint (verified live, docs/resolver-findings.md), so the
 * street, city, state and ZIP are joined into one `address` value: `street, city, state zip`.
 * The city is left out when `city` is null, and the ZIP when `zip` is null.
 */
export function buildGeocodeUrl(req: GeocodeRequest): string {
  const stateZip = [req.state.trim(), req.zip?.trim() ?? ""].filter((s) => s !== "").join(" ");
  const address = [req.street.trim(), req.city?.trim() ?? "", stateZip].filter((s) => s !== "").join(", ");
  const params = new URLSearchParams();
  params.set("address", address);
  params.set("benchmark", "Public_AR_Current");
  params.set("vintage", "Current_Current");
  params.set("layers", BLOCKS_LAYER);
  params.set("format", "json");
  return `${GEOCODER_ENDPOINT}?${params.toString()}`;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** A decimal number string such as `+40.7271968` or `-073.9871476` within [-limit, limit]; else null. */
function parseCoordinate(v: unknown, limit: number): number | null {
  if (typeof v !== "string" || !/^[+-]?\d+(\.\d+)?$/.test(v)) return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= -limit && n <= limit ? n : null;
}

const finiteNumber = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

function parseMatch(raw: unknown): GeocodeMatch | null {
  if (!isObject(raw)) return null;
  const coords = raw.coordinates;
  if (typeof raw.matchedAddress !== "string" || !isObject(coords)) return null;
  if (!finiteNumber(coords.x) || !finiteNumber(coords.y)) return null;
  if (coords.y < -90 || coords.y > 90 || coords.x < -180 || coords.x > 180) return null;

  const comps = isObject(raw.addressComponents) ? raw.addressComponents : {};
  const zipRaw = typeof comps.zip === "string" ? comps.zip.trim() : "";
  const zipFromMatched = /,\s*(\d{5})(?:-\d{4})?\s*$/.exec(raw.matchedAddress)?.[1] ?? "";
  const zip = /^\d{5}/.test(zipRaw) ? zipRaw.slice(0, 5) : zipFromMatched;
  const pre = typeof comps.preDirection === "string" ? comps.preDirection.trim().toLowerCase() : "";

  const tiger = isObject(raw.tigerLine) ? raw.tigerLine : {};
  const tiger_side = tiger.side === "L" || tiger.side === "R" ? tiger.side : null;
  const idRaw = tiger.tigerLineId;
  const tiger_line_id =
    typeof idRaw === "string" && idRaw.trim() !== "" ? idRaw.trim() : typeof idRaw === "number" ? String(idRaw) : null;

  const geos = isObject(raw.geographies) ? raw.geographies : {};
  const blocks = geos[BLOCKS_LAYER];
  const block = Array.isArray(blocks) && isObject(blocks[0]) ? blocks[0] : null;
  const blat = block ? parseCoordinate(block.INTPTLAT, 90) : null;
  const blon = block ? parseCoordinate(block.INTPTLON, 180) : null;
  const side_point = blat !== null && blon !== null ? { lat: blat, lon: blon } : null;
  const block_geoid = block && typeof block.GEOID === "string" && /^\d{15}$/.test(block.GEOID) ? block.GEOID : null;

  return {
    matched: raw.matchedAddress,
    zip,
    pre,
    lat: coords.y,
    lon: coords.x,
    side_point,
    tiger_side,
    tiger_line_id,
    block_geoid,
  };
}

/**
 * Parse a Census geographies response (design 3.2). Returns the matches in the order given
 * (possibly none), or null when the body has no `result.addressMatches` array. A single match
 * without a matched address or valid coordinates is dropped. `side_point` is null unless
 * `2020 Census Blocks[0]` has numeric `INTPTLAT` and `INTPTLON` within range (14.1).
 */
export function parseGeographies(body: unknown): GeocodeMatch[] | null {
  if (!isObject(body) || !isObject(body.result)) return null;
  const list = body.result.addressMatches;
  if (!Array.isArray(list)) return null;
  const out: GeocodeMatch[] = [];
  for (const raw of list) {
    const m = parseMatch(raw);
    if (m) out.push(m);
  }
  return out;
}

/** The part of `fetch` that the client uses; lets tests and the route handler inject their own. */
export type FetchLike = (
  url: string,
  init: { signal: AbortSignal },
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

export type GeographiesResult =
  | { ok: true; matches: GeocodeMatch[]; attempts: number }
  | { ok: false; attempts: number; error: string };

/**
 * Call the Census Geocoder (11.1). Each attempt has a 10 s `AbortSignal.timeout`; at most 2
 * attempts, no wait between them. A non-2xx status, a timeout or other network error, a body
 * that is not JSON, or a body without `result.addressMatches` fails the attempt. Never throws.
 * The error text names the failure kind only, never the URL or the address.
 */
export async function fetchGeographies(url: string, fetchFn: FetchLike): Promise<GeographiesResult> {
  let error = "no attempt made";
  for (let attempt = 1; attempt <= GEOCODE_ATTEMPTS; attempt++) {
    try {
      const res = await fetchFn(url, { signal: AbortSignal.timeout(GEOCODE_TIMEOUT_MS) });
      if (!res.ok) {
        error = `HTTP ${res.status}`;
        continue;
      }
      const matches = parseGeographies(await res.json());
      if (matches === null) {
        error = "response has no result.addressMatches";
        continue;
      }
      return { ok: true, matches, attempts: attempt };
    } catch (e) {
      const name = e instanceof Error ? e.name : "";
      error = name === "TimeoutError" || name === "AbortError" ? "timeout" : "network or parse error";
    }
  }
  return { ok: false, attempts: GEOCODE_ATTEMPTS, error };
}

/**
 * The direction (`n`, `s`, `e`, `w`, `ne`, ... or "") of the street part of a request address,
 * read by the Street_Normalizer. "" when the street has no direction or is invalid.
 */
export function requestedDirection(street: string): string {
  return normalize(street)?.dir ?? "";
}

/**
 * Direction-flip filter (11.2, 11.3). The Census Geocoder can answer an `E` address with the
 * `W` one. When the requested direction is `e` or `w`, keep the matches whose pre-direction
 * equals it or is empty, in the order given, and drop the others. For any other requested
 * direction (including none) keep every match. Always returns a new array.
 * Filtering twice gives the same list.
 */
export function flipFilter<T extends { pre: string }>(matches: readonly T[], requestedDir: string): T[] {
  const want = requestedDir.toLowerCase();
  if (want !== "e" && want !== "w") return [...matches];
  return matches.filter((m) => {
    const pre = m.pre.toLowerCase();
    return pre === "" || pre === want;
  });
}
