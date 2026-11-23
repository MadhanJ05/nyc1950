// Census Geocoder types and the direction-flip filter.
// Spec: .kiro/specs/district-resolver/design.md sections 3.1 and 3.2
// (requirements 11.2, 11.3). URL building, parsing and fetching arrive in task 6.2.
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
