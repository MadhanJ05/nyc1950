// Planar geometry for the candidate search.
// Spec: .kiro/specs/district-resolver/design.md sections 3.5 and "geometry.ts"
// (requirements 13.1, 13.2, 13.3, 13.9).
//
// Distances use a local equirectangular projection centred on the query point (metres),
// as `tiger2.inside()` does. The latitude scale is the same 111,320 m/deg that dataset.ts
// uses to expand the Flatbush boxes, so every Outline within the search tolerance is in the
// index result (a smaller scale would make the index boxes too small).
//
// Only the outer ring (coordinates[0]) of a polygon is used: the builder emits no holes.

export interface LatLon {
  lat: number;
  lon: number;
}

/** A GeoJSON ring: [lon, lat] positions, first equal to last. */
export type Ring = ReadonlyArray<readonly [number, number] | readonly number[]>;

/** Metres per degree of latitude. Must match dataset.ts (index expansion). */
export const M_PER_DEG_LAT = 111_320;
/** Mean Earth radius in metres, as pipeline/corners.py uses for its haversine. */
export const EARTH_RADIUS_M = 6_371_008.8;
/**
 * Slack in metres for "on the boundary" and for inclusive tolerance edges. Float error of the
 * projection is about 1e-9 m; 6-dp coordinates resolve about 0.1 m. 1e-6 m sits between.
 */
export const EPS_M = 1e-6;

export interface LocalFrame {
  /** Metres per degree of longitude at the origin latitude. */
  kx: number;
  /** Metres per degree of latitude. */
  ky: number;
  lat0: number;
  lon0: number;
}

export function localFrame(origin: LatLon): LocalFrame {
  return {
    kx: M_PER_DEG_LAT * Math.cos((origin.lat * Math.PI) / 180),
    ky: M_PER_DEG_LAT,
    lat0: origin.lat,
    lon0: origin.lon,
  };
}

/** Projects a [lon, lat] position to metres east/north of the frame origin. */
export function project(f: LocalFrame, lon: number, lat: number): [number, number] {
  return [(lon - f.lon0) * f.kx, (lat - f.lat0) * f.ky];
}

/** Great-circle distance in metres. */
export function haversine(a: LatLon, b: LatLon): number {
  const la1 = (a.lat * Math.PI) / 180;
  const la2 = (b.lat * Math.PI) / 180;
  const dLa = la2 - la1;
  const dLo = ((b.lon - a.lon) * Math.PI) / 180;
  const h = Math.sin(dLa / 2) ** 2 + Math.cos(la1) * Math.cos(la2) * Math.sin(dLo / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Distance from the origin (0,0) to the segment a-b, in the projected plane. */
function originToSegment(ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  let t = len2 === 0 ? 0 : -(ax * dx + ay * dy) / len2;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  return Math.hypot(ax + t * dx, ay + t * dy);
}

export interface PointVsRing {
  /** True when the point is strictly inside or on the boundary (within EPS_M). */
  contains: boolean;
  /** Metres to the nearest boundary point; exactly 0 when `contains`. */
  distance: number;
}

/**
 * Point-in-polygon with the boundary counted as inside, plus the distance to the boundary.
 * A point inside or on the boundary has distance exactly 0 (13.9). Rings with fewer than
 * 2 positions contain nothing and are infinitely far away.
 */
export function pointVsRing(p: LatLon, ring: Ring): PointVsRing {
  const n = ring.length;
  if (n < 2) return { contains: false, distance: Infinity };
  const f = localFrame(p);
  let minD = Infinity;
  let inside = false;
  let [px, py] = project(f, ring[0][0], ring[0][1]);
  for (let i = 1; i < n; i++) {
    const [qx, qy] = project(f, ring[i][0], ring[i][1]);
    const d = originToSegment(px, py, qx, qy);
    if (d < minD) minD = d;
    // Ray towards +x from the origin; the half-open rule counts each crossing once.
    if (py > 0 !== qy > 0) {
      const xAt = px + ((0 - py) * (qx - px)) / (qy - py);
      if (xAt > 0) inside = !inside;
    }
    px = qx;
    py = qy;
  }
  if (inside || minD <= EPS_M) return { contains: true, distance: 0 };
  return { contains: false, distance: minD };
}

type XY = readonly [number, number];

function orient(o: XY, a: XY, b: XY): number {
  return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
}

/** True when the segments p-q and a-b cross at a point interior to both. */
function properCross(p: XY, q: XY, a: XY, b: XY): boolean {
  const d1 = orient(p, q, a);
  const d2 = orient(p, q, b);
  const d3 = orient(a, b, p);
  const d4 = orient(a, b, q);
  return d1 * d2 < 0 && d3 * d4 < 0;
}

/** Distance from point c to segment a-b in the plane. */
function pointToSegment(c: XY, a: XY, b: XY): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy;
  let t = len2 === 0 ? 0 : ((c[0] - a[0]) * dx + (c[1] - a[1]) * dy) / len2;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  return Math.hypot(a[0] + t * dx - c[0], a[1] + t * dy - c[1]);
}

/**
 * Metres from the segment a-b to a polygon (outer ring `ring`): 0 when the segment crosses or touches
 * the boundary or lies inside the polygon, otherwise the smallest distance between the two. Used by
 * the vanished-address block rule (16.3), where "intersects" is read as "within a small tolerance".
 */
export function segmentToRingDistance(a: LatLon, b: LatLon, ring: Ring): number {
  const n = ring.length;
  if (n < 2) return Infinity;
  const f = localFrame({ lat: (a.lat + b.lat) / 2, lon: (a.lon + b.lon) / 2 });
  const pa = project(f, a.lon, a.lat);
  const pb = project(f, b.lon, b.lat);
  if (pointVsRing({ lat: a.lat, lon: a.lon }, ring).contains) return 0;
  let best = Infinity;
  let prev = project(f, ring[0][0], ring[0][1]);
  for (let i = 1; i < n; i++) {
    const cur = project(f, ring[i][0], ring[i][1]);
    if (properCross(pa, pb, prev, cur)) return 0;
    const d = Math.min(
      pointToSegment(pa, prev, cur),
      pointToSegment(pb, prev, cur),
      pointToSegment(prev, pa, pb),
      pointToSegment(cur, pa, pb),
    );
    if (d < best) best = d;
    prev = cur;
  }
  return best;
}

/** True when the closed segments p-q and a-b share at least one point (touching and overlap count). */
function segmentsMeet(p: XY, q: XY, a: XY, b: XY): boolean {
  const d1 = orient(p, q, a);
  const d2 = orient(p, q, b);
  const d3 = orient(a, b, p);
  const d4 = orient(a, b, q);
  if (d1 * d2 < 0 && d3 * d4 < 0) return true;
  const within = (o: XY, e: XY, c: XY): boolean =>
    Math.min(o[0], e[0]) <= c[0] && c[0] <= Math.max(o[0], e[0]) && Math.min(o[1], e[1]) <= c[1] && c[1] <= Math.max(o[1], e[1]);
  return (
    (d1 === 0 && within(p, q, a)) || (d2 === 0 && within(p, q, b)) || (d3 === 0 && within(a, b, p)) || (d4 === 0 && within(a, b, q))
  );
}

/**
 * True when `ring` is a closed ring with at least 4 positions whose edges meet only at the shared end points
 * of consecutive edges (a simple ring: no crossing, no touching, no repeated vertex). Used by the response
 * shaper to accept or reject a simplified outline (18.3). Checked in the local metric plane.
 */
export function isSimpleRing(ring: Ring): boolean {
  const n = ring.length;
  if (n < 4) return false;
  if (ring[0][0] !== ring[n - 1][0] || ring[0][1] !== ring[n - 1][1]) return false;
  const f = localFrame({ lat: ring[0][1], lon: ring[0][0] });
  const pts: XY[] = ring.map((c) => project(f, c[0], c[1]));
  const m = n - 1; // edges i: pts[i] -> pts[i + 1]
  for (let i = 0; i < m; i++) {
    if (pts[i][0] === pts[i + 1][0] && pts[i][1] === pts[i + 1][1]) return false;
    for (let j = i + 1; j < m; j++) {
      const adjacent = j === i + 1 || (i === 0 && j === m - 1);
      if (adjacent) {
        // Neighbouring edges share one end point; they must not also overlap along a line.
        const [s, t, u] = j === i + 1 ? [pts[i], pts[i + 1], pts[j + 1]] : [pts[j], pts[0], pts[1]];
        if (orient(s, t, u) === 0 && (t[0] - s[0]) * (u[0] - t[0]) + (t[1] - s[1]) * (u[1] - t[1]) < 0) return false;
        continue;
      }
      if (segmentsMeet(pts[i], pts[i + 1], pts[j], pts[j + 1])) return false;
    }
  }
  return true;
}

/** Point-in-polygon, boundary counted as inside. */
export function pointInPolygon(p: LatLon, ring: Ring): boolean {
  return pointVsRing(p, ring).contains;
}

/** Metres from the point to the ring boundary (0 when inside or on it). */
export function distanceToBoundary(p: LatLon, ring: Ring): number {
  return pointVsRing(p, ring).distance;
}
