"""Colour_Mask_Data (pipeline/build_colour_masks.py, nyc-map task 6A.2; Requirements 56.3, 56.9, 59.2, 59.6).
Offline, free."""
import json, os, random
import pytest

import build_colour_masks as C
import map_data

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
COMMITTED = os.path.join(REPO, "data", "ref", "colour_masks.json")


def _inside(ring, lon, lat):
    inside = False
    for i in range(len(ring) - 1):
        (x1, y1), (x2, y2) = ring[i], ring[i + 1]
        if (y1 > lat) != (y2 > lat) and lon < x1 + (lat - y1) * (x2 - x1) / (y2 - y1):
            inside = not inside
    return inside


def _covered(polys, lon, lat):
    """Even-odd over the rings of each polygon, union over polygons (as the rasteriser does)."""
    return any(sum(_inside(r, lon, lat) for r in p) % 2 == 1 for p in polys)


@pytest.fixture(scope="module")
def doc():
    if not os.path.exists(COMMITTED):
        pytest.skip("colour_masks.json not built")
    return json.load(open(COMMITTED, encoding="utf-8"))


def test_committed_file_is_within_its_limit_and_its_hash_matches(doc):
    assert os.path.getsize(COMMITTED) <= C.LIMIT_BYTES
    body = {k: v for k, v in doc.items() if k != "sha8"}
    assert doc["sha8"] == map_data.sha8(map_data.data_bytes(body))


def test_islands_stay_land_and_battery_park_city_is_water(doc):
    water = doc["water"]
    assert _covered(water, -73.9620, 40.7700) is False          # the Upper East Side
    assert _covered(water, -73.9496, 40.7618) is False          # Welfare (Roosevelt) Island, a hole in the East River
    assert _covered(water, -73.9220, 40.7930) is False          # Wards and Randalls Islands
    assert _covered(water, -73.9800, 40.7550) is False          # Midtown
    assert _covered(water, -74.0170, 40.7115) is True           # Battery Park City landfill: water in 1950 (Req 59.2)
    assert _covered(water, -73.9560, 40.7600) is True           # the East River beside it


def test_the_land_mask_covers_manhattan_and_not_new_jersey(doc):
    """nyc-map task 20: the Land_Mask (the 1950 Manhattan district outlines) where the Tone_Map draws no No_Data."""
    land = doc["land"]
    assert len(land) >= 2000
    assert _covered(land, -73.9473, 40.7888) is True            # East Harlem: two bright roofs were inked before
    assert _covered(land, -73.9866, 40.7273) is True            # the East Village
    assert _covered(land, -73.9800, 40.7550) is True            # Midtown
    assert _covered(land, -74.0400, 40.7400) is False           # Hoboken, New Jersey: unphotographed in 1951
    assert _covered(land, -73.9560, 40.7600) is False           # the East River


def test_parks_and_streets_have_the_expected_shape(doc):
    assert _covered(doc["park"], -73.9654, 40.7829)             # Central Park
    assert {s["w"] for s in doc["street"]} == {16, 28}
    for s in doc["street"][:200]:
        assert len(s["line"]) >= 2 and all(len(p) == 2 for p in s["line"])


def test_build_is_order_free():
    rnd = random.Random(7)
    sq = lambda x, y: [[[x, y], [x + 0.01, y], [x + 0.01, y + 0.01], [x, y + 0.01], [x, y]]]
    water = [sq(-74.0, 40.70), sq(-73.95, 40.75)]
    parks = [sq(-73.97, 40.78)]
    streets = [{"line": [[-73.99, 40.75], [-73.98, 40.76]], "w": 16}, {"line": [[-73.98, 40.75], [-73.97, 40.76]], "w": 28}]
    corr = {"water": [{"ring": sq(-74.02, 40.71)[0]}]}
    a = map_data.data_bytes(C.build(water, parks, streets, corr))
    for _ in range(5):
        w, s = water[:], streets[:]
        rnd.shuffle(w)
        rnd.shuffle(s)
        assert map_data.data_bytes(C.build(w, parks, s, corr)) == a


def test_clip_ring_keeps_the_part_inside_the_box():
    ring = [(0, 0), (4, 0), (4, 4), (0, 4), (0, 0)]
    out = C.clip_ring(ring, (1, 1, 2, 3))
    xs, ys = [p[0] for p in out], [p[1] for p in out]
    assert (min(xs), max(xs), min(ys), max(ys)) == (1, 2, 1, 3) and out[0] == out[-1]
    assert C.clip_ring(ring, (5, 5, 6, 6)) is None
