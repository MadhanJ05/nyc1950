"""Committed street label examples (nyc-map task 6.7). Offline, free.

Reads the committed Street_Name_Table and the committed Avenue_Label_Set and Street_Label_Set named in
app/src/lib/map/dataManifest.json. nyc-map Requirements 38.3, 38.10.
"""
import json, math, os
import pytest

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TABLE = os.path.join(REPO, "data", "ref", "street_names_1950.json")
MANIFEST = os.path.join(REPO, "app", "src", "lib", "map", "dataManifest.json")
MAP_DATA = os.path.join(REPO, "app", "public", "map-data")

pytestmark = pytest.mark.skipif(not os.path.exists(TABLE), reason="street_name_table_missing")


def _load_set(key):
    manifest = json.load(open(MANIFEST, encoding="utf-8"))
    if key not in manifest:
        pytest.skip(f"{key} not built")
    return json.load(open(os.path.join(MAP_DATA, manifest[key]), encoding="utf-8"))["features"]


@pytest.fixture(scope="module")
def table():
    return json.load(open(TABLE, encoding="utf-8"))


@pytest.fixture(scope="module", params=["avenues", "streets"])
def features(request):
    return _load_set(request.param)


def _lines(f):
    g = f["geometry"]
    return [g["coordinates"]] if g["type"] == "LineString" else g["coordinates"]


def _ground_m(a, b):
    k = math.cos(math.radians((a[1] + b[1]) / 2))
    return math.hypot((a[0] - b[0]) * 111320 * k, (a[1] - b[1]) * 110540)


def _segment_m(p, a, b):
    """Ground distance (m) from p to the segment a-b, in a local equirectangular frame at p."""
    k = math.cos(math.radians(p[1]))
    ax, ay = (a[0] - p[0]) * 111320 * k, (a[1] - p[1]) * 110540
    bx, by = (b[0] - p[0]) * 111320 * k, (b[1] - p[1]) * 110540
    dx, dy = bx - ax, by - ay
    t = 0.0 if dx == dy == 0 else max(0.0, min(1.0, -(ax * dx + ay * dy) / (dx * dx + dy * dy)))
    return math.hypot(ax + t * dx, ay + t * dy)


def _near(features, point, radius_m):
    out = []
    for f in features:
        for line in _lines(f):
            if any(_segment_m(point, a, b) <= radius_m for a, b in zip(line, line[1:])):
                out.append(f["properties"])
                break
    return out


def _label(props):
    return props["n"] + (f" · today {props['t']}" if "t" in props else "")


# ---- Req 38.3: the entries the table must hold

def _rename(table, today):
    return [r for r in table["renames"] if r["today"] == today]


def test_table_holds_the_required_renames(table):
    (lenox,) = _rename(table, "Lenox Ave")
    assert (lenox["name_1950"], lenox["today_label"]) == ("Lenox Ave", "Malcolm X Blvd")
    assert [r["name_1950"] for r in _rename(table, "Adam Clayton Powell Jr Blvd")] == ["7th Ave"]
    assert [r["name_1950"] for r in _rename(table, "Frederick Douglass Blvd")] == ["8th Ave"]
    (park_s,) = _rename(table, "Park Ave S")
    assert park_s["name_1950"] == "4th Ave"
    for today in ("6th Ave", "Ave of the Americas"):
        (r,) = _rename(table, today)
        assert (r["name_1950"], r["today_label"]) == ("Avenue of the Americas", None)
    for r in table["renames"]:
        assert r["sources"] and all(s["url"].startswith("https://") for s in r["sources"]), r["today"]


def test_table_holds_the_required_display_names(table):
    display = {d["tiger"]: d["display"] for d in table["display"]}
    assert display["W End Ave"] == "West End Ave"
    assert display["E End Ave"] == "East End Ave"
    assert display["Central Park W"] == "Central Park West"
    assert display["Ave of the Americas"] == "Avenue of the Americas"


# ---- Req 38.10: the committed label sets

def test_lenox_ave_shows_its_today_name(features):
    lenox = [f["properties"] for f in features if f["properties"]["n"] == "Lenox Ave"]
    assert lenox
    assert {_label(p) for p in lenox} == {"Lenox Ave · today Malcolm X Blvd"}


def test_west_end_ave_has_its_display_name_and_no_today_part(features):
    names = {f["properties"]["n"] for f in features}
    assert "W End Ave" not in names
    west_end = [f["properties"] for f in features if f["properties"]["n"] == "West End Ave"]
    assert west_end and all("t" not in p for p in west_end)


def test_sixth_avenue_is_avenue_of_the_americas_with_no_today_part(features):
    names = {f["properties"]["n"] for f in features}
    assert not names & {"6th Ave", "Ave of the Americas"}
    # Herald Square, 6th Ave at W 34th St, and 6th Ave at W 14th St
    for point in ((-73.98810, 40.74980), (-73.99650, 40.73780)):
        props = [p for p in _near(features, point, 40) if p["c"] == "avenue"]
        assert any(p["n"] == "Avenue of the Americas" and "t" not in p for p in props), point
    assert all("t" not in f["properties"] for f in features if f["properties"]["n"] == "Avenue of the Americas")


def test_park_ave_south_at_e_20th_st_is_4th_ave(features):
    # Park Ave S at E 20th St
    props = _near(features, (-73.98780, 40.73830), 40)
    assert "4th Ave · today Park Ave S" in {_label(p) for p in props}
    assert not any(p["n"] == "Park Ave S" for p in props)


def test_no_label_for_battery_park_city_streets(features):
    names = {f["properties"]["n"] for f in features}
    assert not names & {"N End Ave", "S End Ave", "North End Ave", "South End Ave"}
