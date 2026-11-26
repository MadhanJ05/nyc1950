"""Shoreline_Builder (pipeline/build_shoreline_1950.py, nyc-map task 6B.2; Requirements 59.2, 59.3, 59.5).
Offline, free."""
import json, os, random

import build_shoreline_1950 as B
import map_data

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
COMMITTED = os.path.join(REPO, "data", "ref", "shoreline_1950.json")
CORRECTIONS = os.path.join(REPO, "data", "ref", "shoreline_corrections.json")


def _inside(ring, lon, lat):
    inside = False
    for (x1, y1), (x2, y2) in zip(ring, ring[1:]):
        if (y1 > lat) != (y2 > lat) and lon < x1 + (lat - y1) * (x2 - x1) / (y2 - y1):
            inside = not inside
    return inside


def _water(doc, lon, lat):
    return any(sum(_inside(r, lon, lat) for r in p) % 2 == 1 for p in doc["water"])


def test_committed_shoreline_makes_battery_park_city_water_and_keeps_manhattan_land():
    doc = json.load(open(COMMITTED, encoding="utf-8"))
    assert _water(doc, -74.0170, 40.7115)        # Battery Park City landfill (Req 59.2)
    assert not _water(doc, -74.0090, 40.7100)    # the Financial District
    assert not _water(doc, -73.9496, 40.7618)    # Welfare (Roosevelt) Island
    body = {k: v for k, v in doc.items() if k != "sha8"}
    assert doc["sha8"] == map_data.sha8(map_data.data_bytes(body))


def test_without_the_tile_set_it_falls_back_and_says_so():
    sq = [[[-74.0, 40.7], [-73.99, 40.7], [-73.99, 40.71], [-74.0, 40.71], [-74.0, 40.7]]]
    corr = json.load(open(CORRECTIONS, encoding="utf-8"))
    doc, report = B.build([sq], corr, tiles=0)
    assert report["notes"] == ["shoreline_tiles_missing"] and doc["piers"] == []
    assert report["corrections"][0]["id"] == "battery-park-city" and report["corrections"][0]["area_m2"] > 100_000


def test_build_is_order_free():
    rnd = random.Random(3)
    polys = [[[[-74.0 + i / 100, 40.7], [-73.99 + i / 100, 40.7], [-73.99 + i / 100, 40.71], [-74.0 + i / 100, 40.7]]]
             for i in range(6)]
    corr = json.load(open(CORRECTIONS, encoding="utf-8"))
    a = B.build(polys, corr)
    for _ in range(5):
        p = polys[:]
        rnd.shuffle(p)
        b = B.build(p, corr)
        assert map_data.data_bytes(b[0]) == map_data.data_bytes(a[0]) and b[1] == a[1]
