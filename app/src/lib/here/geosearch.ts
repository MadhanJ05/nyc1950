// The Borough_Lot lookup (nyc-map task 27, 1 Dec 2026): which tax lot a tap outside Manhattan is on, so its 1939–41
// photo can show. Server only.
//
// Manhattan's lots are in the committed Lot_Index; the other four boroughs' are not, so the Here_Route asks NYC Planning
// Labs GeoSearch (NYC Department of City Planning; free, no key; data from the Property Address Directory) for the
// address nearest the tapped point:
//
//   GET https://geosearch.planninglabs.nyc/v2/reverse?point.lat=<lat>&point.lon=<lon>&size=1
//     -> features[0].properties: { label, distance (km), addendum: { pad: { bbl } } }
//
// Only the tapped point (5 decimals, as the Here_Route rounds it) is sent: no person value, no typed text, a generic
// User-Agent. An answer counts only within 50 m and in the tapped borough (the BBL's first digit). A timeout or an error
// is "failed" (the card shows no photo; the Here_Route caches that answer briefly); no near lot is null. GeoSearch's
// label is never shown: it can be a modern co-name ("58 ANNA BLINN AVENUE" for 58 Brooklyn Avenue), and the card takes
// its heading from the Archives' 1940 title instead.
//
// Fixture_Mode: no network; the recorded answers of `app/tests/fixtures/geosearch/points.json`, the nearest within 50 m.

import "server-only";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { BOROUGH_CODE, CITY_PHOTO_BBL_RE } from "../photos/archive";

export const GEOSEARCH_ORIGIN = "https://geosearch.planninglabs.nyc";
export const GEOSEARCH_TIMEOUT_MS = 3500;
/** The farthest a lot's address point may lie from the tap (a lot's frontage, about half a block). */
export const GEOSEARCH_RADIUS_M = 50;
const USER_AGENT = "Mozilla/5.0 (compatible; history-map/1.0)";

export type BoroughLot = { bbl: string } | null | "failed";

export function geosearchReverseUrl(lat: number, lon: number): string {
  return `${GEOSEARCH_ORIGIN}/v2/reverse?point.lat=${lat}&point.lon=${lon}&size=1`;
}

/** The lot of a GeoSearch reverse answer, or null when it holds none in `borough` within the radius. Pure. */
export function lotOfAnswer(body: unknown, borough: string): { bbl: string } | null {
  const code = BOROUGH_CODE[borough];
  if (!code || code === "1") return null;
  const f = (body as { features?: unknown })?.features;
  const p = Array.isArray(f) ? (f[0] as { properties?: Record<string, unknown> } | undefined)?.properties : undefined;
  if (!p) return null;
  const km = p.distance;
  const bbl = ((p.addendum as { pad?: { bbl?: unknown } } | undefined)?.pad?.bbl ?? null) as unknown;
  if (typeof km !== "number" || !Number.isFinite(km) || km * 1000 > GEOSEARCH_RADIUS_M) return null;
  if (typeof bbl !== "string" || !CITY_PHOTO_BBL_RE.test(bbl) || bbl.slice(0, 1) !== code) return null;
  return { bbl };
}

export async function lookUpBoroughLot(lat: number, lon: number, borough: string, fetchImpl: typeof fetch, timeoutMs = GEOSEARCH_TIMEOUT_MS): Promise<BoroughLot> {
  try {
    const res = await fetchImpl(geosearchReverseUrl(lat, lon), {
      headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
      signal: AbortSignal.timeout(timeoutMs),
      cache: "no-store",
    });
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      return "failed";
    }
    return lotOfAnswer(await res.json(), borough);
  } catch {
    return "failed";
  }
}

/** One recorded GeoSearch answer (Fixture_Mode). */
export interface FixtureGeoPoint {
  lat: number;
  lon: number;
  bbl: string;
  /** What the point is, for the reader of the file. */
  note?: string;
}

export function defaultFixtureGeoPath(): string {
  return path.join(/*turbopackIgnore: true*/ process.cwd(), "tests", "fixtures", "geosearch", "points.json");
}

const metres = (a: { lat: number; lon: number }, b: { lat: number; lon: number }): number => {
  const k = Math.PI / 180;
  const x = (b.lon - a.lon) * k * Math.cos(((a.lat + b.lat) / 2) * k);
  const y = (b.lat - a.lat) * k;
  return Math.sqrt(x * x + y * y) * 6_371_000;
};

/** The recorded lot nearest the tap within the radius, in the tapped borough; null otherwise. No network. */
export async function fixtureBoroughLot(lat: number, lon: number, borough: string, file: string = defaultFixtureGeoPath()): Promise<BoroughLot> {
  let points: FixtureGeoPoint[];
  try {
    const raw = JSON.parse(await readFile(file, "utf8")) as { points?: unknown };
    points = Array.isArray(raw.points) ? (raw.points as FixtureGeoPoint[]) : [];
  } catch {
    return null;
  }
  const code = BOROUGH_CODE[borough];
  let best: { d: number; bbl: string } | null = null;
  for (const p of points) {
    if (typeof p?.bbl !== "string" || !CITY_PHOTO_BBL_RE.test(p.bbl) || p.bbl.slice(0, 1) !== code) continue;
    const d = metres({ lat, lon }, p);
    if (d <= GEOSEARCH_RADIUS_M && (!best || d < best.d)) best = { d, bbl: p.bbl };
  }
  return best ? { bbl: best.bbl } : null;
}
