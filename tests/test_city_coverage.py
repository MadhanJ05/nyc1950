"""City_Coverage (pipeline/build_city_coverage.py, nyc-map task 25; Requirement 63). Offline, free."""
import glob, gzip, json, os
import pytest

import build_city_coverage as B
import build_colour_masks as C
import map_data

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BOROUGHS = os.path.join(REPO, "data", "ref", "nyc_boroughs.json")
COVERAGE = sorted(glob.glob(os.path.join(REPO, "app", "public", "map-data", "coverage.*.json")))
MASKS = os.path.join(REPO, "data", "ref", "colour_masks.json")


def _inside(ring, lon, lat):
    inside = False
    for i in range(len(ring) - 1):
        (x1, y1), (x2, y2) = ring[i], ring[i + 1]
        if (y1 > lat) != (y2 > lat) and lon < x1 + (lat - y1) * (x2 - x1) / (y2 - y1):
            inside = not inside
    return inside


def _in_poly(rings, lon, lat):
    return sum(_inside(r, lon, lat) for r in rings) % 2 == 1


def test_dissolve_cancels_a_shared_border():
    a = [(0, 0), (0, 1), (1, 1), (1, 0), (0, 0)]   # clockwise, as shapefile outer rings are
    b = [(1, 0), (1, 1), (2, 1), (2, 0), (1, 0)]
    rings = B.dissolve([a, b])
    assert len(rings) == 1
    assert sorted(set(rings[0])) == [(0, 0), (0, 1), (1, 0), (1, 1), (2, 0), (2, 1)]
    assert rings[0][0] == rings[0][-1]


def test_group_rings_keeps_an_island_as_a_hole():
    outer = [(0, 0), (0, 10), (10, 10), (10, 0), (0, 0)]           # clockwise
    island = [(4, 4), (6, 4), (6, 6), (4, 6), (4, 4)]              # counter-clockwise
    assert B.group_rings([island, outer]) == [[outer, island]]


@pytest.fixture(scope="module")
def coverage():
    if not COVERAGE:
        pytest.skip("coverage map-data file not built")
    assert len(COVERAGE) == 1, "one coverage file at a time"
    data = open(COVERAGE[0], "rb").read()
    assert os.path.basename(COVERAGE[0]) == f"coverage.{map_data.sha8(data)}.json"
    assert len(gzip.compress(data, 9, mtime=0)) <= map_data.GZIP_LIMITS["coverage"]
    return json.loads(data)


def _outside(fc, year, lon, lat):
    return any(_in_poly(f["geometry"]["coordinates"], lon, lat)
               for f in fc["features"] if f["properties"] == {"k": "outside", "y": year})


@pytest.mark.parametrize("lon,lat,name", [
    (-73.9874, 40.7272, "74 E 7th St"), (-73.98, 40.672, "Park Slope"), (-73.883, 40.752, "Jackson Heights"),
    (-73.917, 40.835, "the Grand Concourse"), (-74.077, 40.643, "St. George"), (-73.83, 40.62, "Jamaica Bay"),
    (-74.025, 40.675, "Upper New York Bay south of Governors Island"), (-73.99, 40.705, "the East River"),
])
def test_1951_covers_the_whole_city_and_its_inner_waters(coverage, lon, lat, name):
    assert not _outside(coverage, "1951", lon, lat), name


@pytest.mark.parametrize("lon,lat,name", [
    (-74.03, 40.745, "Hoboken"), (-73.89, 40.935, "Yonkers"), (-73.70, 40.70, "Elmont"),
    (-73.85, 40.56, "the Atlantic off the Rockaways"), (-74.08, 40.53, "the Lower Bay"),
])
def test_1951_leaves_out_new_jersey_long_island_and_the_open_sea(coverage, lon, lat, name):
    assert _outside(coverage, "1951", lon, lat), name


def test_1924_is_manhattan_only(coverage):
    assert not _outside(coverage, "1924", -73.9874, 40.7272)
    for lon, lat in [(-73.98, 40.672), (-73.883, 40.752), (-74.03, 40.745)]:
        assert _outside(coverage, "1924", lon, lat)


def test_every_outside_polygon_has_its_edge_line(coverage):
    for year in ("1951", "1924"):
        edges = {json.dumps(f["geometry"]["coordinates"]) for f in coverage["features"] if f["properties"] == {"k": "edge", "y": year}}
        for f in coverage["features"]:
            if f["properties"] == {"k": "outside", "y": year}:
                rings = f["geometry"]["coordinates"]
                holes = rings[1:] if len(rings[0]) == 5 and rings[0][0][0] < -74.5 else rings
                for r in holes:
                    assert json.dumps(r) in edges


def test_boroughs_file_names_all_five_and_its_bbox_is_the_city_tile_bounds_less_1_km():
    doc = json.load(open(BOROUGHS))
    assert sorted(b["name"] for b in doc["boroughs"]) == ["Bronx", "Brooklyn", "Manhattan", "Queens", "Staten Island"]
    xs = [p[0] for b in doc["boroughs"] for r in b["rings"] for p in r]
    ys = [p[1] for b in doc["boroughs"] for r in b["rings"] for p in r]
    w, s, e, n = C.CITY_TILE_BOUNDS
    assert w < min(xs) < w + 0.02 and e - 0.02 < max(xs) < e and s < min(ys) < s + 0.02 and n - 0.02 < max(ys) < n


def test_colour_masks_reach_the_outer_boroughs():
    doc = json.load(open(MASKS))
    any_in = lambda polys, lon, lat: any(_in_poly(p, lon, lat) for p in polys)
    assert any_in(doc["water"], -73.83, 40.62)        # Jamaica Bay
    assert any_in(doc["water"], -73.80, 40.80)        # the East River off College Point
    assert any_in(doc["park"], -73.969, 40.662)       # Prospect Park
    assert any_in(doc["park"], -73.845, 40.745)       # Flushing Meadows
    assert not any_in(doc["water"], -73.98, 40.672)   # Park Slope is land
