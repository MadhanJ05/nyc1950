// Geocode cache interface, key function and entry validation.
// Spec: .kiro/specs/district-resolver/design.md section 3.3 (requirements 11.5, 11.6, 11.7).
// Bindings live in cache/memory.ts, cache/file.ts and cache/upstash.ts.
import type { GeocodeMatch } from "./geocoder";

/** The trimmed Census geographies response for one normalized request (design section 3.3). */
export interface GeographiesEntry {
  /** Discriminator checked by the harness (20.2). */
  kind: "geographies";
  v: 1;
  request: { street: string; city: string | null; state: string; zip: string | null };
  /** May be empty: a cached "no match". */
  matches: GeocodeMatch[];
}

/**
 * Store for geocode responses. `get` returns null for a missing entry and for a stored value
 * that is not a valid GeographiesEntry. Bindings define whether `put` may fail: the Upstash
 * binding swallows store errors (a cache must never break a lookup), the read-only file
 * binding throws.
 */
export interface GeocodeCache {
  get(key: string): Promise<GeographiesEntry | null>;
  put(key: string, entry: GeographiesEntry): Promise<void>;
}

function collapse(s: string | null): string {
  return (s ?? "").replace(/\s+/g, " ").trim().toUpperCase();
}

/**
 * `${STREET}|${CITY}|${STATE}|${ZIP}`, upper-cased, inner whitespace collapsed, empty for nulls.
 * Example: "74 E 7TH ST|NEW YORK|NY|".
 */
export function cacheKey(r: {
  street: string;
  city: string | null;
  state: string;
  zip: string | null;
}): string {
  return [collapse(r.street), collapse(r.city), collapse(r.state), collapse(r.zip)].join("|");
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isStringOrNull(v: unknown): v is string | null {
  return v === null || typeof v === "string";
}

function isFiniteNumber(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

function isGeocodeMatch(m: unknown): m is GeocodeMatch {
  if (!isRecord(m)) return false;
  const sp = m.side_point;
  const spOk =
    sp === null ||
    (isRecord(sp) && isFiniteNumber(sp.lat) && isFiniteNumber(sp.lon));
  return (
    typeof m.matched === "string" &&
    typeof m.zip === "string" &&
    typeof m.pre === "string" &&
    isFiniteNumber(m.lat) &&
    isFiniteNumber(m.lon) &&
    spOk &&
    (m.tiger_side === null || m.tiger_side === "L" || m.tiger_side === "R") &&
    isStringOrNull(m.tiger_line_id) &&
    isStringOrNull(m.block_geoid)
  );
}

/** True when `value` has the exact GeographiesEntry shape (not the legacy `locations` shape). */
export function isGeographiesEntry(value: unknown): value is GeographiesEntry {
  if (!isRecord(value) || value.kind !== "geographies" || value.v !== 1) return false;
  const req = value.request;
  if (
    !isRecord(req) ||
    typeof req.street !== "string" ||
    typeof req.state !== "string" ||
    !isStringOrNull(req.city) ||
    !isStringOrNull(req.zip)
  ) {
    return false;
  }
  return Array.isArray(value.matches) && value.matches.every(isGeocodeMatch);
}

/** Copy of an entry with a fixed field order, so serialization is deterministic. */
export function canonicalEntry(e: GeographiesEntry): GeographiesEntry {
  return {
    kind: "geographies",
    v: 1,
    request: {
      street: e.request.street,
      city: e.request.city,
      state: e.request.state,
      zip: e.request.zip,
    },
    matches: e.matches.map((m) => ({
      matched: m.matched,
      zip: m.zip,
      pre: m.pre,
      lat: m.lat,
      lon: m.lon,
      side_point: m.side_point === null ? null : { lat: m.side_point.lat, lon: m.side_point.lon },
      tiger_side: m.tiger_side,
      tiger_line_id: m.tiger_line_id,
      block_geoid: m.block_geoid,
    })),
  };
}
