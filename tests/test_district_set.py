"""District_Set (pipeline/build_district_set.py, nyc-map task 6.12; Requirements 13.14, 54.1). Offline, free."""
import json, os
import pytest

import build_district_set as D
import map_data

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUTLINES = os.path.join(REPO, "data", "outlines", "manhattan.geojson")
MANIFEST = os.path.join(REPO, "app", "src", "lib", "map", "dataManifest.json")


def _committed():
    manifest = json.load(open(MANIFEST, encoding="utf-8"))
    if "districts" not in manifest:
        pytest.skip("districts set not built")
    return json.load(open(os.path.join(REPO, "app", "public", "map-data", manifest["districts"]), encoding="utf-8"))


def test_one_feature_per_outline_with_a_geometry():
    fc = json.load(open(OUTLINES, encoding="utf-8"))
    with_geometry = {f["properties"]["ed"] for f in fc["features"] if f["geometry"]}
    committed = _committed()
    assert [f["properties"]["ed"] for f in committed["features"]] == sorted(with_geometry)
    for f in committed["features"]:
        assert set(f["properties"]) == {"ed"}


def test_rebuild_is_byte_identical_and_under_its_limit():
    fc = json.load(open(OUTLINES, encoding="utf-8"))
    data = map_data.data_bytes(D.build(fc))
    assert map_data.hashed_name("districts", data) == json.load(open(MANIFEST, encoding="utf-8"))["districts"]
    assert map_data.gzip_size(data) <= map_data.GZIP_LIMITS["districts"]


def test_rings_are_closed_and_rounded():
    tiny = {"type": "FeatureCollection", "features": [
        {"type": "Feature", "properties": {"ed": "31-2", "sides": ["W. 1st"]},
         "geometry": {"type": "Polygon", "coordinates": [[[-73.9912345, 40.7512345], [-73.98, 40.7512345],
                                                          [-73.98, 40.76], [-73.9912345, 40.76],
                                                          [-73.9912345, 40.7512345]]]}},
        {"type": "Feature", "properties": {"ed": "31-1"}, "geometry": None}]}
    out = D.build(tiny)
    assert [f["properties"] for f in out["features"]] == [{"ed": "31-2"}]
    ring = out["features"][0]["geometry"]["coordinates"][0]
    assert ring[0] == ring[-1] == [-73.99123, 40.75123]
