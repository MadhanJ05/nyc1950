"""Basemap builder (nyc-map task 6B.4; Requirements 58.2, 58.5; design section 24.3).

`.venv/bin/python pipeline/build_basemap.py`, offline. Writes `app/public/map-data/basemap.<sha8>.json` for the Drawn_Map:
a FeatureCollection whose features carry one property `k`:

- `land`: Manhattan (TIGER 2024 cousub, COUNTYFP 061). Its legal boundary runs to mid-river, which the water drawn
  above it hides; other land is the style's background colour;
- `pier`: the 1950 piers of Shoreline_1950 (drawn in the Manhattan land colour above the water);
- `water`: Shoreline_1950 water (TIGER water with the sourced corrections until the Shoreline_Tile_Set is recorded);
- `park`: TIGER 2024 AREALM, MTFCC K2180 to K2189;
- `rail`: TIGER 2024 Manhattan edges of MTFCC R1xxx.

Polygons are clipped to the Manhattan_Tile_Bounds grown by 500 m and simplified at 4 m, lines at 2 m, coordinates at
5 decimals, written with map_data (sorted keys, content hash, manifest). Limit: 120 KB gzip.

The whole city (amended 1 Dec 2026, nyc-map task 25): `water` also holds the TIGER 2024 AREAWATER of the four outer
boroughs outside the Manhattan box (build_colour_masks.read_outer_water) and `park` reaches the city's box, so the
Drawn_Map shows the land shape of all five boroughs; outside the city the City_Coverage draws the `--ink` ground. No
streets or rail are drawn outside Manhattan (none is known to have stood in 1950).
"""
import argparse, json, os, sys

import build_colour_masks as C
import map_data
import tiger_test
from lib import DATA, TIGER_DIR
from map_data import MissingInput

POLY_TOL_M = 4.0
LINE_TOL_M = 2.0
SHORELINE = os.path.join(DATA, "ref", "shoreline_1950.json")


def _round5(p):
    return [round(float(p[0]), 5) + 0.0, round(float(p[1]), 5) + 0.0]


OUTER_TOL_M = 8.0   # the outer boroughs' water and parks (nyc-map task 25): seen mostly zoomed out; keeps the gzip limit


def poly_feature(k, rings, tol=POLY_TOL_M):
    out = []
    for r in rings:
        s = C.simplify_ring(r, tol)
        if s:
            ring = []
            for p in (_round5(q) for q in s):
                if not ring or ring[-1] != p:
                    ring.append(p)
            if len(ring) >= 4 and ring[0] == ring[-1]:
                out.append(ring)
    if not out:
        return None
    return {"type": "Feature", "properties": {"k": k}, "geometry": {"type": "Polygon", "coordinates": out}}


def line_feature(k, line):
    s = map_data.simplify_line([tuple(p) for p in line], LINE_TOL_M)
    if len(s) < 2:
        return None
    return {"type": "Feature", "properties": {"k": k}, "geometry": {"type": "LineString", "coordinates": s}}


def read_land(tiger_dir, box):
    base = "tl_2024_36_cousub"
    r = C._reader(os.path.join(tiger_dir, base + ".zip"), base)
    fields = [f[0] for f in r.fields[1:]]
    out = []
    for sr in r.iterShapeRecords():
        if dict(zip(fields, sr.record)).get("COUNTYFP") == "061":
            p = C.polygon_from_rings(C.shape_rings(sr.shape), box)
            if p:
                out.append(p)
    return out


def read_rail(tiger_dir, box):
    base = "tl_2024_36061_edges"
    r = C._reader(os.path.join(tiger_dir, base + ".zip"), base)
    fields = [f[0] for f in r.fields[1:]]
    out = []
    for sr in r.iterShapeRecords():
        if str(dict(zip(fields, sr.record)).get("MTFCC") or "").startswith("R1") and C.bbox_meets(sr.shape.bbox, box):
            out.append(sr.shape.points)
    return out


def build(land, water, piers, parks, rail, outer_water=(), outer_parks=()):
    """The Basemap_Set FeatureCollection; features sorted by kind then geometry, so input order does not matter. The
    outer boroughs' water and parks (outside the Manhattan box) are simplified at OUTER_TOL_M."""
    feats = []
    for k, polys, tol in (("land", land, POLY_TOL_M), ("water", water, POLY_TOL_M), ("pier", piers, POLY_TOL_M),
                          ("park", parks, POLY_TOL_M), ("water", outer_water, OUTER_TOL_M), ("park", outer_parks, OUTER_TOL_M)):
        for p in polys:
            f = poly_feature(k, p, tol)
            if f:
                feats.append(f)
    for line in rail:
        f = line_feature("rail", line)
        if f:
            feats.append(f)
    order = {"land": 0, "water": 1, "pier": 2, "park": 3, "rail": 4}
    feats.sort(key=lambda f: (order[f["properties"]["k"]], json.dumps(f["geometry"]["coordinates"])))
    return {"type": "FeatureCollection", "features": feats}


def run_build(argv=None):
    ap = argparse.ArgumentParser(description="Build the Basemap_Set (nyc-map Req 58).")
    ap.add_argument("--tiger-dir", default=TIGER_DIR)
    ap.add_argument("--out-dir", default=map_data.OUT_DIR)
    ap.add_argument("--manifest", default=map_data.MANIFEST)
    args = ap.parse_args(argv)
    if not os.path.isfile(SHORELINE):
        raise MissingInput(f"missing: {SHORELINE} (run pipeline/build_shoreline_1950.py first)")
    box = C.grown_bounds()
    city_box = C.grown_bounds(C.CITY_TILE_BOUNDS)
    shore = C.read_json(SHORELINE)
    outer_water = C.read_outer_water(args.tiger_dir, city_box, box)
    outer_parks = [p for strip in C.outer_strips(city_box, box) for p in C.read_parks(args.tiger_dir, strip)]
    fc = build(read_land(args.tiger_dir, box), shore["water"], shore.get("piers", []), C.read_parks(args.tiger_dir, box),
               read_rail(args.tiger_dir, box), outer_water, outer_parks)
    data = {"basemap": map_data.data_bytes(fc)}
    map_data.check_gzip_limits(data)
    names = map_data.write_sets(data, args.out_dir, args.manifest)
    counts = {}
    for f in fc["features"]:
        counts[f["properties"]["k"]] = counts.get(f["properties"]["k"], 0) + 1
    print(f"basemap: {counts}; {names['basemap']} {len(data['basemap'])} B, {map_data.gzip_size(data['basemap'])} B gzip "
          f"(limit {map_data.GZIP_LIMITS['basemap']})")


def main(argv=None):
    return map_data.run(run_build, argv)


if __name__ == "__main__":
    sys.exit(main())
