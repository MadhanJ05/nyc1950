"""City_Coverage builder (nyc-map task 25, 1 Dec 2026; Requirement 63).

`.venv/bin/python pipeline/build_city_coverage.py`, offline, no network. The owner asked for the whole city ("it doesn't
load the full map. even if I zoom out"): the 1951 aerial is drawn for all five boroughs, on the `--ink` ground, with a
soft edge at the city's line; the 1924 aerial stays Manhattan-only. This builder writes:

- `data/ref/nyc_boroughs.json`: the five boroughs (TIGER/Line 2024 county subdivisions of New York State, COUNTYFP 005,
  047, 061, 081, 085; public domain). Each polygon runs to the legal line, water included (mid-river against New Jersey,
  the 3-mile line at sea), simplified at 10 m. The Here_Route names the borough of a tap from it, the tile bounds
  (`CITY_TILE_BOUNDS`) are its bbox grown by 1 km, and the Colour_Mask_Data takes its four outer boroughs as land.
- `app/public/map-data/coverage.<sha8>.json` (Map_Data set `coverage`): the City_Coverage the client draws over both
  Bases. Features carry `k` and `y`:
  - `k: "outside"`, `y: "1951"`: a box around the city with the city's outline as holes (the five boroughs dissolved by
    cancelling the borders they share), plus the open water the 1951 survey only partly photographed (TIGER AREAWATER
    "Atlantic Ocean", "Lower New York Bay" and "Long Island Sound" of the city's counties), so the city ends at its
    shore there instead of at the survey's straight flight-line edges;
  - `k: "outside"`, `y: "1924"`: the box with Manhattan's outline as holes (the 1924 survey stays Manhattan-only);
  - `k: "edge"`, `y`: the same rings as lines; the client draws them blurred in `--ink` for the soft edge.
  Rings are simplified at 8 m (the edge is blurred anyway), coordinates have 5 decimals. Limit: 40 KB gzip.
"""
import argparse, json, os, sys

import build_colour_masks as C
import map_data
from lib import DATA, TIGER_DIR
from map_data import CheckFailed

BOROUGHS = {"005": "Bronx", "047": "Brooklyn", "061": "Manhattan", "081": "Queens", "085": "Staten Island"}
OPEN_WATER = {"36081": ("Atlantic Ocean",), "36047": ("Lower New York Bay",), "36085": ("Lower New York Bay",),
              "36005": ("Long Island Sound",)}
BOROUGH_TOL_M = 10.0
COVERAGE_TOL_M = 8.0
# The `outside` box: the city's bbox and 1.5 degrees more each way, far past any view the camera allows.
BOX_PAD_DEG = 1.5
OUT_BOROUGHS = os.path.join(DATA, "ref", "nyc_boroughs.json")
SOURCE = ("US Census Bureau TIGER/Line 2024: county subdivisions of New York (tl_2024_36_cousub; the five boroughs "
          "are COUNTYFP 005, 047, 061, 081, 085) and AREAWATER of 36005, 36047, 36081, 36085. Public domain.")


def read_boroughs(tiger_dir):
    """{fips: [ring, ...]} of the five boroughs, exact TIGER coordinates (closed rings of (lon, lat))."""
    base = "tl_2024_36_cousub"
    r = C._reader(os.path.join(tiger_dir, base + ".zip"), base)
    fields = [f[0] for f in r.fields[1:]]
    out = {}
    for sr in r.iterShapeRecords():
        fips = dict(zip(fields, sr.record)).get("COUNTYFP")
        if fips in BOROUGHS:
            out.setdefault(fips, []).extend([[tuple(p) for p in ring] for ring in C.shape_rings(sr.shape)])
    missing = sorted(set(BOROUGHS) - set(out))
    if missing:
        raise CheckFailed(f"tl_2024_36_cousub has no borough {', '.join(missing)}")
    return out


def signed_area(ring):
    return sum(ring[i][0] * ring[i + 1][1] - ring[i + 1][0] * ring[i][1] for i in range(len(ring) - 1)) / 2


def point_in_ring(p, ring):
    x, y = p
    inside = False
    for i in range(len(ring) - 1):
        (x1, y1), (x2, y2) = ring[i], ring[i + 1]
        if (y1 > y) != (y2 > y) and x < x1 + (y - y1) * (x2 - x1) / (y2 - y1):
            inside = not inside
    return inside


def group_rings(rings):
    """Shapefile rings as polygons: an outer ring is clockwise (negative signed area in lon/lat), a hole counter-
    clockwise; each hole goes to the smallest outer ring holding its first vertex. Returns [[outer, *holes], ...]."""
    outers = [r for r in rings if signed_area(r) < 0]
    holes = [r for r in rings if signed_area(r) >= 0]
    polys = [[o] for o in outers]
    for h in holes:
        best = None
        for i, o in enumerate(outers):
            if point_in_ring(h[0], o) and (best is None or abs(signed_area(o)) < abs(signed_area(outers[best]))):
                best = i
        if best is not None:
            polys[best].append(h)
    return polys


def read_open_water(tiger_dir):
    """The open-water polygons the City_Coverage leaves out (OPEN_WATER), exact TIGER coordinates, holes (islands
    such as Hoffman and Swinburne in the Lower Bay) kept as holes."""
    polys = []
    for county, names in sorted(OPEN_WATER.items()):
        base = f"tl_2024_{county}_areawater"
        r = C._reader(os.path.join(tiger_dir, base + ".zip"), base)
        fields = [f[0] for f in r.fields[1:]]
        for sr in r.iterShapeRecords():
            if dict(zip(fields, sr.record)).get("FULLNAME") in names:
                polys.extend(group_rings([[tuple(p) for p in ring] for ring in C.shape_rings(sr.shape)]))
    if not polys:
        raise CheckFailed("no open-water polygon found in the AREAWATER files")
    return polys


def dissolve(rings):
    """The union outline of polygons that share borders exactly (TIGER topology): every directed edge whose reverse is
    also present is a shared border and cancels; the rest are stitched into closed rings. Returns rings, largest first."""
    edges = {}
    for ring in rings:
        pts = ring[:-1] if ring[0] == ring[-1] else ring
        for i in range(len(pts)):
            a, b = pts[i], pts[(i + 1) % len(pts)]
            if a != b:
                edges[(a, b)] = edges.get((a, b), 0) + 1
    kept = []
    for (a, b), n in edges.items():
        back = edges.get((b, a), 0)
        kept.extend([(a, b)] * max(0, n - back))
    nxt = {}
    for a, b in kept:
        nxt.setdefault(a, []).append(b)
    out = []
    while nxt:
        start = min(nxt)
        ring = [start]
        cur = start
        while True:
            succ = nxt[cur]
            b = succ.pop()
            if not succ:
                del nxt[cur]
            ring.append(b)
            cur = b
            if cur == start or cur not in nxt:
                break
        if ring[0] == ring[-1] and len(ring) >= 4:
            out.append(ring)
    out.sort(key=lambda r: -len(r))
    return out


def _r5(ring):
    out = []
    for p in ring:
        q = [round(float(p[0]), 5) + 0.0, round(float(p[1]), 5) + 0.0]
        if not out or out[-1] != q:
            out.append(q)
    return out if len(out) >= 4 and out[0] == out[-1] else None


def simplified(rings, tol, places=5):
    out = []
    for r in rings:
        s = C.simplify_ring(list(r), tol)
        if s:
            s = _r5(s) if places == 5 else s
            if s:
                out.append(s)
    return out


def bbox(rings):
    xs = [p[0] for r in rings for p in r]
    ys = [p[1] for r in rings for p in r]
    return [min(xs), min(ys), max(xs), max(ys)]


def box_ring(b, pad=BOX_PAD_DEG):
    w, s, e, n = b[0] - pad, b[1] - pad, b[2] + pad, b[3] + pad
    return [[w, s], [e, s], [e, n], [w, n], [w, s]]


def build(boroughs, open_water):
    """(nyc_boroughs object, coverage FeatureCollection) from exact rings."""
    boro_doc = {
        "boroughs": [
            {"fips": f, "name": BOROUGHS[f], "rings": simplified(boroughs[f], BOROUGH_TOL_M, places=6)}
            for f in sorted(boroughs)
        ],
        "source": SOURCE,
        "version": 1,
    }
    city = simplified(dissolve([r for f in sorted(boroughs) for r in boroughs[f]]), COVERAGE_TOL_M)
    manhattan = simplified(boroughs["061"], COVERAGE_TOL_M)
    water = [w for w in (simplified(p, COVERAGE_TOL_M) for p in open_water) if w]
    if not city or not manhattan or not water:
        raise CheckFailed("an empty City_Coverage ring set")
    outer = box_ring(bbox(city))
    feats = []

    def poly(y, rings):
        feats.append({"type": "Feature", "properties": {"k": "outside", "y": y}, "geometry": {"type": "Polygon", "coordinates": rings}})

    def lines(y, rings):
        for r in rings:
            feats.append({"type": "Feature", "properties": {"k": "edge", "y": y}, "geometry": {"type": "LineString", "coordinates": r}})

    poly("1951", [outer] + city)
    for p in water:
        poly("1951", p)
    lines("1951", city + [r for p in water for r in p])
    poly("1924", [outer] + manhattan)
    lines("1924", manhattan)
    feats.sort(key=lambda f: (f["properties"]["y"], f["properties"]["k"], json.dumps(f["geometry"]["coordinates"])))
    return boro_doc, {"type": "FeatureCollection", "features": feats}, {"city": len(city), "water": sum(len(p) for p in water), "manhattan": len(manhattan)}


def run_build(argv=None):
    ap = argparse.ArgumentParser(description="Build the City_Coverage (nyc-map Req 63).")
    ap.add_argument("--tiger-dir", default=TIGER_DIR)
    ap.add_argument("--out-dir", default=map_data.OUT_DIR)
    ap.add_argument("--manifest", default=map_data.MANIFEST)
    ap.add_argument("--boroughs-out", default=OUT_BOROUGHS)
    args = ap.parse_args(argv)
    boro_doc, fc, counts = build(read_boroughs(args.tiger_dir), read_open_water(args.tiger_dir))
    data = {"coverage": map_data.data_bytes(fc)}
    map_data.check_gzip_limits(data)
    boro_bytes = map_data.data_bytes(boro_doc) + b"\n"
    map_data._write_atomic(args.boroughs_out, boro_bytes)
    names = map_data.write_sets(data, args.out_dir, args.manifest)
    b = bbox([r for x in boro_doc["boroughs"] for r in x["rings"]])
    print(f"city coverage: {counts['city']} city rings, {counts['water']} open-water rings, {counts['manhattan']} Manhattan rings; "
          f"{names['coverage']} {len(data['coverage'])} B, {map_data.gzip_size(data['coverage'])} B gzip "
          f"(limit {map_data.GZIP_LIMITS['coverage']}); nyc_boroughs.json {len(boro_bytes)} B, bbox {b}")


def main(argv=None):
    return map_data.run(run_build, argv)


if __name__ == "__main__":
    sys.exit(main())
