"""Colour_Mask builder (nyc-map task 6A.2; Requirements 56.3, 56.9, 59.6; design section 23.2).

`.venv/bin/python pipeline/build_colour_masks.py`, offline, no network. Writes `data/ref/colour_masks.json`, the
server-only vector data the Tile_Proxy rasterises into Class_Masks:

- `water`: Shoreline_1950 (`data/ref/shoreline_1950.json`, which holds the sourced corrections) when it exists, else
  TIGER 2024 AREAWATER of the six counties the Manhattan_Tile_Bounds reach plus the sourced water polygons of
  `data/ref/shoreline_corrections.json`.
- `park`: TIGER 2024 AREALM (NY), MTFCC K2180 to K2189.
- `street`: TIGER 2024 Manhattan edges of MTFCC S1100, S1200 and S1400 with a name that the Street_Name_Table does not
  exclude, plus the Vanished_Streets (1950 streets TIGER no longer has); `w` is 28 m for an Avenue_Class line, else 16.
- `land` (amended 29 Nov 2026, nyc-map task 20): the Land_Mask, the polygons of the 1950 Manhattan enumeration
  districts (`data/outlines/manhattan.geojson`). The 1951 survey photographed all of Manhattan, so the Tone_Map draws
  no No_Data inside it (a flat bright roof cut by a tile edge was drawn as ink).

Every polygon is a list of rings (even-odd), clipped to the Manhattan_Tile_Bounds grown by 500 m and simplified at
1 m on the ground; lines are simplified at 1 m; coordinates have 6 decimals; keys are sorted; `sha8` is the hash of the
file without that field. Limit: 3 MB. Exit codes as map_data.run.

The whole city (amended 1 Dec 2026, nyc-map task 25): the 1951 aerial now covers all five boroughs, so `water` also
holds the TIGER 2024 AREAWATER of the four outer boroughs (36005, 36047, 36081, 36085) outside the Manhattan box (the
city's box cut into four strips around it, so Shoreline_1950 alone decides inside it), simplified at 3 m, and `park`
reaches the city's box (CITY_TILE_BOUNDS grown by 500 m). Streets and `land` stay Manhattan's: no 1950 street is drawn
outside Manhattan, and the 1951 survey has real gaps in the outer boroughs (a Staten Island shore, the island's
south-west tip), so No_Data is not overruled there.
"""
import argparse, json, math, os, sys

import map_data
import street_key
import street_name_table as SNT
import tiger_test
from build_street_labels import AVENUE_NAMES, AVENUE_TYPES
from landmarks import zip_problem
from lib import DATA, TIGER_DIR
from map_data import CheckFailed, MissingInput

TILE_BOUNDS = (-74.028207, 40.693425, -73.895365, 40.886811)   # app/src/lib/tiles/bounds.ts MANHATTAN_TILE_BOUNDS
CITY_TILE_BOUNDS = (-74.270691, 40.467595, -73.688321, 40.926688)   # app/src/lib/tiles/bounds.ts CITY_TILE_BOUNDS
OUTER_WATER_COUNTIES = ("36005", "36047", "36081", "36085")
OUTER_SIMPLIFY_M = 3.0
GROW_M = 500.0
SIMPLIFY_M = 1.0
PLACES = 6
LIMIT_BYTES = 3 * 1000 * 1000
WATER_COUNTIES = ("36061", "36047", "36081", "36005", "34017", "34003")
STREET_MTFCC = ("S1100", "S1200", "S1400")
PARK_MTFCC = tuple(f"K218{i}" for i in range(10))
WIDTH_M = {"avenue": 28, "street": 16}
OUT = os.path.join(DATA, "ref", "colour_masks.json")
SHORELINE = os.path.join(DATA, "ref", "shoreline_1950.json")
CORRECTIONS = os.path.join(DATA, "ref", "shoreline_corrections.json")
VANISHED = os.path.join(DATA, "ref", "vanished_streets.json")
OUTLINES = os.path.join(DATA, "outlines", "manhattan.geojson")


def grown_bounds(b=TILE_BOUNDS, m=GROW_M):
    lat0 = (b[1] + b[3]) / 2
    dlat = m / 110540.0
    dlon = m / (111320.0 * math.cos(math.radians(lat0)))
    return (b[0] - dlon, b[1] - dlat, b[2] + dlon, b[3] + dlat)


# ---------- geometry ----------
def clip_ring(ring, box):
    """Sutherland-Hodgman clip of a closed ring of (lon, lat) to an axis-aligned box. Returns a closed ring or None."""
    x0, y0, x1, y1 = box
    pts = list(ring[:-1]) if len(ring) > 1 and ring[0] == ring[-1] else list(ring)

    def clip(points, inside, cross):
        out = []
        for i, cur in enumerate(points):
            prev = points[i - 1]
            if inside(cur):
                if not inside(prev):
                    out.append(cross(prev, cur))
                out.append(cur)
            elif inside(prev):
                out.append(cross(prev, cur))
        return out

    def at_x(x):
        return lambda a, b: (x, a[1] + (b[1] - a[1]) * (x - a[0]) / (b[0] - a[0]))

    def at_y(y):
        return lambda a, b: (a[0] + (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1]), y)

    for inside, cross in ((lambda p: p[0] >= x0, at_x(x0)), (lambda p: p[0] <= x1, at_x(x1)),
                          (lambda p: p[1] >= y0, at_y(y0)), (lambda p: p[1] <= y1, at_y(y1))):
        if not pts:
            return None
        pts = clip(pts, inside, cross)
    if len(pts) < 3:
        return None
    return pts + [pts[0]]


def _round(p):
    return [round(float(p[0]), PLACES) + 0.0, round(float(p[1]), PLACES) + 0.0]


def simplify_ring(ring, tol=SIMPLIFY_M):
    """A closed ring simplified on the ground, split at the vertex farthest from the first (Douglas-Peucker needs two
    distinct ends); 6 decimals, consecutive duplicates dropped. None when fewer than 3 distinct points remain."""
    pts = [tuple(p) for p in ring]
    if len(pts) > 1 and pts[0] == pts[-1]:
        pts = pts[:-1]
    if len(pts) < 3:
        return None
    k = max(range(1, len(pts)), key=lambda i: (map_data.ground_m(pts[0], pts[i]), -i))
    a = map_data.simplify_ground(pts[: k + 1], tol)
    b = map_data.simplify_ground(pts[k:] + [pts[0]], tol)
    out = []
    for p in [_round(q) for q in a + b[1:]]:
        if not out or out[-1] != p:
            out.append(p)
    if len(out) < 4 or out[0] != out[-1]:
        return None
    return out


def simplify_open(line, tol=SIMPLIFY_M):
    out = []
    for p in [_round(q) for q in map_data.simplify_ground([tuple(p) for p in line], tol)]:
        if not out or out[-1] != p:
            out.append(p)
    return out if len(out) >= 2 else None


def bbox_meets(bb, box):
    return not (bb[2] < box[0] or bb[0] > box[2] or bb[3] < box[1] or bb[1] > box[3])


def shape_rings(shape):
    parts = list(shape.parts) + [len(shape.points)]
    return [shape.points[parts[i]:parts[i + 1]] for i in range(len(parts) - 1)]


def polygon_from_rings(rings, box):
    out = []
    for r in rings:
        c = clip_ring(r, box)
        s = simplify_ring(c) if c else None
        if s:
            out.append(s)
    return out or None


# ---------- inputs ----------
def _reader(path, base):
    p = zip_problem(path, base, (".shp", ".shx", ".dbf"))
    if p:
        raise MissingInput(f"{p}. Run data/fetch_data.sh")
    return tiger_test.read_shp(path, base)


def read_water(tiger_dir, box):
    polys = []
    for c in WATER_COUNTIES:
        base = f"tl_2024_{c}_areawater"
        r = _reader(os.path.join(tiger_dir, base + ".zip"), base)
        for sh in r.iterShapes():
            if bbox_meets(sh.bbox, box):
                p = polygon_from_rings(shape_rings(sh), box)
                if p:
                    polys.append(p)
    return polys


def outer_strips(city_box, inner_box):
    """The city's box minus the Manhattan box, as four boxes (west, east, south, north): a polygon clipped to each of
    them by Sutherland-Hodgman, which needs a convex clip region, covers the city box outside the Manhattan box once."""
    cw, cs, ce, cn = city_box
    iw, is_, ie, in_ = inner_box
    return [(cw, cs, iw, cn), (ie, cs, ce, cn), (iw, cs, ie, is_), (iw, in_, ie, cn)]


def read_outer_water(tiger_dir, city_box, inner_box):
    """TIGER 2024 AREAWATER of the outer boroughs, outside the Manhattan box (Shoreline_1950 holds the water inside it)."""
    polys = []
    strips = outer_strips(city_box, inner_box)
    for c in OUTER_WATER_COUNTIES:
        base = f"tl_2024_{c}_areawater"
        r = _reader(os.path.join(tiger_dir, base + ".zip"), base)
        for sh in r.iterShapes():
            for strip in strips:
                if not bbox_meets(sh.bbox, strip):
                    continue
                out = []
                for ring in shape_rings(sh):
                    cl = clip_ring(ring, strip)
                    sr = simplify_ring(cl, OUTER_SIMPLIFY_M) if cl else None
                    if sr:
                        out.append(sr)
                if out:
                    polys.append(out)
    return polys


def read_parks(tiger_dir, box):
    base = "tl_2024_36_arealm"
    r = _reader(os.path.join(tiger_dir, base + ".zip"), base)
    fields = [f[0] for f in r.fields[1:]]
    polys = []
    for sr in r.iterShapeRecords():
        if dict(zip(fields, sr.record)).get("MTFCC") in PARK_MTFCC and bbox_meets(sr.shape.bbox, box):
            p = polygon_from_rings(shape_rings(sr.shape), box)
            if p:
                polys.append(p)
    return polys


def is_avenue(name, major_keys):
    k = street_key.normalize(name)
    return k is not None and (k.type in AVENUE_TYPES or k in AVENUE_NAMES or k in major_keys)


def read_streets(tiger_dir, table, box, vanished):
    base = "tl_2024_36061_edges"
    r = _reader(os.path.join(tiger_dir, base + ".zip"), base)
    fields = [f[0] for f in r.fields[1:]]
    excluded = {e["tiger"] for e in table.get("exclude", ())}
    major = {k for k in (street_key.normalize(m) for m in table.get("major", ())) if k is not None}
    out = []
    for sr in r.iterShapeRecords():
        d = dict(zip(fields, sr.record))
        name = d.get("FULLNAME") if isinstance(d.get("FULLNAME"), str) else ""
        if d.get("MTFCC") not in STREET_MTFCC or not name.strip() or name in excluded:
            continue
        if not bbox_meets(sr.shape.bbox, box):
            continue
        line = simplify_open(sr.shape.points)
        if line:
            out.append({"line": line, "w": WIDTH_M["avenue" if is_avenue(name, major) else "street"]})
    for v in vanished:
        line = simplify_open(v["coordinates"])
        if line:
            out.append({"line": line, "w": WIDTH_M["street"]})
    return out


def read_json(path, default=None):
    if not os.path.isfile(path):
        return default
    with open(path, encoding="utf-8") as fh:
        return json.load(fh)


def read_land(path, box):
    """The Land_Mask: every Polygon or MultiPolygon part of the 1950 Manhattan district outlines, clipped and simplified
    like the other polygons. Features with no geometry are skipped."""
    doc = read_json(path)
    if doc is None:
        raise MissingInput(f"{path} (the 1950 Manhattan district outlines)")
    out = []
    for f in doc.get("features", ()):
        g = f.get("geometry")
        if not g:
            continue
        parts = [g["coordinates"]] if g["type"] == "Polygon" else g["coordinates"] if g["type"] == "MultiPolygon" else []
        for part in parts:
            p = polygon_from_rings([[tuple(q[:2]) for q in r] for r in part], box)
            if p:
                out.append(p)
    return out


# ---------- build ----------
def build(water, parks, streets, corrections, piers=(), land=()):
    """The Colour_Mask_Data object from in-memory inputs (sorted, so any input order gives the same bytes). `pier`
    polygons (Shoreline_1950) are land over the water: the rasteriser subtracts them from the water coverage."""
    water = list(water) + [[c["ring"]] for c in corrections.get("water", ())]
    key = lambda p: json.dumps(p, separators=(",", ":"))
    doc = {
        "land": sorted(land, key=key),
        "park": sorted(parks, key=key),
        "pier": sorted(piers, key=key),
        "street": sorted(streets, key=lambda s: (s["w"], key(s["line"]))),
        "version": 1,
        "water": sorted(water, key=key),
    }
    doc["sha8"] = map_data.sha8(map_data.data_bytes(doc))
    return doc


def run_build(argv=None):
    ap = argparse.ArgumentParser(description="Build the Colour_Mask_Data (nyc-map Req 56.3).")
    ap.add_argument("--tiger-dir", default=TIGER_DIR)
    ap.add_argument("--table", default=SNT.TABLE_PATH)
    ap.add_argument("--out", default=OUT)
    ap.add_argument("--outlines", default=OUTLINES)
    args = ap.parse_args(argv)
    box = grown_bounds()
    table = read_json(args.table, SNT.empty_table())
    corrections = read_json(CORRECTIONS, {"water": []})
    shoreline = read_json(SHORELINE)
    if shoreline is not None:
        # Shoreline_1950 already holds the sourced corrections (pipeline/build_shoreline_1950.py).
        water = [p for p in shoreline.get("water", ())]
        piers = [p for p in shoreline.get("piers", ())]
        corrections = {"water": []}
        water_source = "shoreline_1950"
    else:
        water = read_water(args.tiger_dir, box)
        piers = []
        water_source = "tiger_areawater (shoreline_1950.json not built yet)"
    city_box = grown_bounds(CITY_TILE_BOUNDS)
    water = water + read_outer_water(args.tiger_dir, city_box, box)
    parks = read_parks(args.tiger_dir, city_box)
    vanished = (read_json(VANISHED, {"lines": []}) or {"lines": []})["lines"]
    streets = read_streets(args.tiger_dir, table, box, vanished)
    land = read_land(args.outlines, box)
    doc = build(water, parks, streets, corrections, piers, land)
    data = map_data.data_bytes(doc) + b"\n"
    if len(data) > LIMIT_BYTES:
        raise CheckFailed(f"colour_masks.json is {len(data)} bytes, limit {LIMIT_BYTES}")
    map_data._write_atomic(args.out, data)
    print(f"colour masks: {len(doc['water'])} water, {sum(len(p) for p in doc['pier'])} pier rings, {len(doc['park'])} park, {len(doc['street'])} street, {len(doc['land'])} land features "
          f"(water from {water_source}); {len(data)} B, sha8 {doc['sha8']}")


def main(argv=None):
    return map_data.run(run_build, argv)


if __name__ == "__main__":
    sys.exit(main())
