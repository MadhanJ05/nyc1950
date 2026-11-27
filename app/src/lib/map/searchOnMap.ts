// A Search on the map (nyc-map task 8.3; Req 13.4, 13.5, 13.13, 17.1 to 17.6; design section 6).
//
// Pure. From a Resolve_Response and the typed address: the SearchOverlay the island draws (every candidate district with
// a geometry, the Pin at the geocoded position or, for a position known only to a street segment, the Estimated_Pin at
// its midpoint) and the Landing_Camera the Flight ends on. Nothing here selects, ranks or offers a district (Req 17.12):
// every candidate is drawn the same way.

import type { LookupOutcome } from "../reader/types";
import type { ResolveResponse } from "../resolver/types";
import { districtLabelWidth, labelPoint, landingCamera, mapPadding, type Camera, type LonLat, type LonLatBox, type Viewport } from "./camera";
import type { SearchOverlay } from "./controller";
import { districtLabelText, pinTagText } from "./overlay";
export { mapMovedText } from "./overlay";

/** The bounding box of a candidate's outer ring, or null without a geometry. */
export function ringBox(ring: readonly (readonly [number, number])[] | undefined): LonLatBox | null {
  if (!ring || ring.length < 3) return null;
  let w = Infinity;
  let s = Infinity;
  let e = -Infinity;
  let n = -Infinity;
  for (const [lon, lat] of ring) {
    w = Math.min(w, lon);
    e = Math.max(e, lon);
    s = Math.min(s, lat);
    n = Math.max(n, lat);
  }
  return [w, s, e, n];
}

/** The Pin of a Resolve_Response: the point, the midpoint of a segment (estimated), or null. */
export function pinOf(r: ResolveResponse): { lon: number; lat: number; estimated: boolean } | null {
  const p = r.map_position;
  if (p?.kind === "point" && Number.isFinite(p.lat) && Number.isFinite(p.lon)) return { lon: p.lon, lat: p.lat, estimated: false };
  if (p?.kind === "segment") {
    const [[lat1, lon1], [lat2, lon2]] = [p.a, p.b];
    if ([lat1, lon1, lat2, lon2].every(Number.isFinite)) return { lon: (lon1 + lon2) / 2, lat: (lat1 + lat2) / 2, estimated: true };
  }
  return null;
}

/** The SearchOverlay of a Resolve_Response (Req 13.4: a district with null geometry draws nothing). */
export function searchOverlay(r: ResolveResponse, address: string, outcome: LookupOutcome | null): SearchOverlay {
  const pin = pinOf(r);
  // A position known only as a block segment is a street that no longer exists: its 1950 block is the Vanished_Segment.
  const seg = r.map_position?.kind === "segment" ? r.map_position : null;
  return {
    districts: r.candidates.map((c) => ({ ed: c.ed, sides: c.sides, geometry: c.geometry })),
    pin: pin ? { ...pin, tag: pinTagText(address.toUpperCase(), outcome, pin.estimated) } : null,
    vanished: seg ? { geometry: { type: "LineString", coordinates: [[seg.a[1], seg.a[0]], [seg.b[1], seg.b[0]]] }, label: "" } : null,
  };
}

/** The Landing_Camera of a Resolve_Response at a viewport, or null when it has neither a position nor a geometry. */
export function searchCamera(r: ResolveResponse, v: Viewport): Camera | null {
  const boxes = r.candidates.map((c) => ringBox(c.geometry?.coordinates?.[0])).filter((b): b is LonLatBox => b !== null);
  const p = pinOf(r);
  const pin: LonLat | null = p ? [p.lon, p.lat] : null;
  if (!pin && boxes.length === 0) return null;
  try {
    // Several districts: 14 to 16, the largest zoom at which their District_Labels fit apart (design section 5.1).
    const labels = r.candidates.flatMap((c) => {
      const ring = c.geometry?.type === "Polygon" ? (c.geometry.coordinates?.[0] as LonLat[] | undefined) : undefined;
      return ring && ring.length >= 4 ? [{ at: labelPoint(ring), width: districtLabelWidth(districtLabelText(c.ed, true, v.width)) }] : [];
    });
    return landingCamera(boxes, pin, v, mapPadding(v, "half"), boxes.length > 1 ? { minZoom: 14, labels } : {});
  } catch {
    return null;
  }
}

/** Metres between two points (equirectangular; ample for 150 m). */
function metres(a: { lon: number; lat: number }, b: { lon: number; lat: number }): number {
  const k = Math.cos(((a.lat + b.lat) / 2) * (Math.PI / 180));
  return Math.hypot((b.lon - a.lon) * k, b.lat - a.lat) * 111_320;
}

/**
 * Req 20.8: the Pin at the Lot_Match centroid when the lot's building stood in 1950 (`year` 1 to 1950) and its centroid
 * lies within 150 m of the resolver's position point; otherwise the overlay unchanged. Only a point position moves: an
 * estimated Pin (a vanished block) keeps its place. Used on the server-rendered Map_Record, which reads the Lot_Index;
 * the Lot_Route a client Search asks answers the year only, with no centroid.
 */
export function pinAtLotCentroid(o: SearchOverlay, lot: { year: number; lat: number; lon: number } | null | undefined): SearchOverlay {
  if (!o.pin || o.pin.estimated || !lot || !(lot.year >= 1 && lot.year <= 1950)) return o;
  if (!Number.isFinite(lot.lat) || !Number.isFinite(lot.lon) || metres(o.pin, lot) > 150) return o;
  return { ...o, pin: { ...o.pin, lon: lot.lon, lat: lot.lat } };
}
