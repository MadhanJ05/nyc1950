"""The Place_Name_Table and the Label_Hierarchy sets (pipeline/fetch_place_names.py, pipeline/build_place_names.py;
nyc-map task 26, Requirement 64). Offline, free: reads the committed table, the Lot_Index and the Map_Data files."""
import gzip, json, os

import build_place_names as B
import fetch_place_names as F
import map_data

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TABLE = json.load(open(os.path.join(REPO, "data", "ref", "place_names_1950.json"), encoding="utf-8"))
MANIFEST = json.load(open(os.path.join(REPO, "app", "src", "lib", "map", "dataManifest.json")))
BOROUGHS = F.load_boroughs()


def _drawn():
    names = B.names_set(TABLE)
    places = B.places_set(TABLE)
    return [f["properties"]["n"] for f in names["features"]] + [f["properties"]["n"] for f in places["features"]]


def test_every_name_has_a_source_and_a_1950_basis():
    for key in ("boroughs", "water", "big_places", "neighbourhoods", "places"):
        assert TABLE[key], key
        for e in TABLE[key]:
            assert e["sources"] and all(s["url"].startswith("https://") and s["title"] for s in e["sources"]), e["id"]
    for n in TABLE["neighbourhoods"]:
        assert n["attested_1939"] or n["basis"], n["name"]
        if n["attested_1939"]:
            assert n["attested_1939"]["found"] in n["attested_1939"]["passage"]


def test_neighbourhoods_and_places_lie_in_their_borough():
    for n in TABLE["neighbourhoods"] + TABLE["places"]:
        assert F.borough_of(n["point"][0], n["point"][1], BOROUGHS) == n["borough"], n["name"]


def test_places_were_open_on_census_day():
    for p in TABLE["places"]:
        assert p["opened"] <= F.CENSUS_DAY, p["name"]
        assert p["closed"] is None or p["closed"] >= F.CENSUS_DAY, p["name"]
        if p["kind"] != "station":
            assert p.get("attested_1939"), p["name"]


def test_no_later_name_is_drawn_and_every_label_is_latin1():
    drawn = _drawn()
    later = {r["name"].lower() for r in TABLE["rejected"]}
    for n in drawn:
        assert n.lower() not in later, n
        assert all(0x20 <= ord(c) <= 0xFF for c in n), n
    # The 1950 names of the places that were renamed later.
    assert {"Richmond", "Welfare Island", "Bedloe's Island", "Idlewild Airport"} <= set(drawn)
    assert not {"Staten Island Borough", "Roosevelt Island", "Liberty Island", "JFK Airport", "SoHo", "Tribeca"} & set(drawn)


def test_house_numbers_only_for_buildings_that_stood_in_1950():
    index = json.load(open(B.LOT_INDEX, encoding="utf-8"))
    numbers, lots = B.numbers_set(index)
    kept = {v[0] for v in index.values() if not v[3] and 1 <= int(v[1]) <= 1950}
    assert lots == len(kept)
    assert sum(len(f["geometry"]["coordinates"]) for f in numbers["features"]) == lots


def test_the_committed_sets_are_the_builder_output():
    index = json.load(open(B.LOT_INDEX, encoding="utf-8"))
    for key, fc in (("names", B.names_set(TABLE)), ("places", B.places_set(TABLE)), ("numbers", B.numbers_set(index)[0])):
        data = map_data.data_bytes(fc)
        assert MANIFEST[key] == f"{key}.{map_data.sha8(data)}.json"
        on_disk = open(os.path.join(REPO, "app", "public", "map-data", MANIFEST[key]), "rb").read()
        assert on_disk == data
        assert len(gzip.compress(data, 9)) <= map_data.GZIP_LIMITS[key]
