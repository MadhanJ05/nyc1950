"""District_Set builder (nyc-map task 6.12; Requirements 13.14, 54.1; design section 15.4).

`.venv/bin/python pipeline/build_district_set.py`, offline. Writes `app/public/map-data/districts.<sha8>.json`: every
Manhattan outline with a geometry, the single property `ed`, rings simplified at 2 m with coordinates at 5 decimals.
Label points are computed in the client (`camera.ts labelPoint()`), so the file holds nothing else. Limit: 60 KB gzip.
"""
import argparse, json, os, sys

import map_data
import street_name_table as SNT
from map_data import MissingInput

SIMPLIFY_M = 2.0


def _ring(ring):
    """A closed ring simplified at SIMPLIFY_M. Douglas-Peucker needs two distinct ends, so the ring is split at its
    vertex farthest from the first one and each half is simplified on its own (a triangle stays a triangle)."""
    pts = [tuple(p) for p in ring]
    if len(pts) > 1 and pts[0] == pts[-1]:
        pts = pts[:-1]
    if len(pts) < 3:
        return None
    k = max(range(1, len(pts)), key=lambda i: (map_data.ground_m(pts[0], pts[i]), -i))
    a = map_data.simplify_line(pts[: k + 1], SIMPLIFY_M)
    b = map_data.simplify_line(pts[k:] + [pts[0]], SIMPLIFY_M)
    out = a + b[1:]
    if len(out) >= 4 and out[0] == out[-1]:
        return out
    # A sliver that simplification collapses to a line (six 1950 outlines are near-zero-area triangles): kept as
    # it is, only rounded, so every outline with a geometry is in the set.
    out = [p for i, p in enumerate(map_data.round_coords(pts + [pts[0]])) if i == 0 or p != map_data.round_coords(
        (pts + [pts[0]])[i - 1])]
    return out if len(out) >= 4 else None


def build(fc):
    """FeatureCollection of the District_Set from the outlines FeatureCollection. Sorted by ED id."""
    feats = []
    for f in fc.get("features", ()):
        g = f.get("geometry")
        if not g or g.get("type") not in ("Polygon", "MultiPolygon"):
            continue
        polys = [g["coordinates"]] if g["type"] == "Polygon" else g["coordinates"]
        out = []
        for poly in polys:
            rings = [r for r in (_ring(r) for r in poly) if r]
            if rings and rings[0] == _ring(poly[0]):
                out.append(rings)
        if not out:
            continue
        geom = {"type": "Polygon", "coordinates": out[0]} if len(out) == 1 else {"type": "MultiPolygon",
                                                                                  "coordinates": out}
        feats.append({"type": "Feature", "properties": {"ed": str(f["properties"]["ed"])}, "geometry": geom})
    feats.sort(key=lambda f: (f["properties"]["ed"], json.dumps(f["geometry"]["coordinates"])))
    return {"type": "FeatureCollection", "features": feats}


def run_build(argv=None):
    ap = argparse.ArgumentParser(description="Build the District_Set (Req 13.14).")
    ap.add_argument("--outlines", default=SNT.OUTLINES_PATH)
    ap.add_argument("--out-dir", default=map_data.OUT_DIR)
    ap.add_argument("--manifest", default=map_data.MANIFEST)
    args = ap.parse_args(argv)
    if not os.path.isfile(args.outlines):
        raise MissingInput(f"missing: {args.outlines} (the committed Manhattan outlines)")
    with open(args.outlines, encoding="utf-8") as fh:
        fc = build(json.load(fh))
    data = {"districts": map_data.data_bytes(fc)}
    map_data.check_gzip_limits(data)
    names = map_data.write_sets(data, args.out_dir, args.manifest)
    print(f"districts: {len(fc['features'])} outlines; {names['districts']} {len(data['districts'])} B, "
          f"{map_data.gzip_size(data['districts'])} B gzip (limit {map_data.GZIP_LIMITS['districts']})")


def main(argv=None):
    return map_data.run(run_build, argv)


if __name__ == "__main__":
    sys.exit(main())
