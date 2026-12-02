"""Property 24, builder half (nyc-map task 7.13; Requirements 48.5, 48.7, 30.9): every Landmark the Landmark_Builder
writes comes from a valid, sourced table entry and carries only the allowed fields, with the entry's own values; the
server copy holds only the card's fields. Generated valid tables (Property 23's strategy); offline.
"""
import json
import os

import pytest
from hypothesis import given, settings

import build_landmarks as BL
from test_landmark_table import table

MAP_FIELDS = {"id", "title", "name", "kind", "fate_kind", "min_zoom", "rank", "today", "status_1950", "fate", "built",
              "note", "confidence", "sources", "from_route", "photo"}
NB_FIELDS = {"id", "name_1950", "name_today", "nb"}


@settings(max_examples=100, deadline=None)
@given(table())
def test_property_24_every_landmark_shown_is_a_sourced_table_entry_with_only_allowed_fields(t):
    fc, server, _report = BL.build(t, [], {}, {})
    by_id = {e["id"]: e for e in t["landmarks"]}
    for f in fc["features"]:
        p = f["properties"]
        if p.get("nb"):
            assert set(p) == NB_FIELDS
            continue
        assert set(p) <= MAP_FIELDS, set(p) - MAP_FIELDS
        e = by_id[p["id"]]
        assert e["sources"] and all(s["url"].startswith("https://") and s["title"].strip() for s in e["sources"])
        shown = json.loads(p["sources"])
        assert [s["url"] for s in shown] == list(dict.fromkeys(s["url"] for s in e["sources"]))
        assert all(s in [{"title": x["title"], "url": x["url"]} for x in e["sources"]] for s in shown)
        assert (p["name"], p["title"], p["kind"]) == (e["name"], BL._latin(e["name"]), e["kind"])
        for k_map, k_table in (("today", "name_today"), ("status_1950", "status_1950"), ("fate", "fate"),
                               ("built", "built"), ("note", "note"), ("confidence", "confidence")):
            assert p[k_map] == e.get(k_table), k_map
        assert p.get("from_route", False) == bool(e.get("route"))
    drawn = sorted(f["properties"]["id"] for f in fc["features"] if not f["properties"].get("nb"))
    assert drawn == sorted(c["id"] for c in server["landmarks"])
    for c in server["landmarks"]:
        assert set(c) == set(BL.CARD_FIELDS) | {"coord_source", "from_route", "geometry", "photo"}
        assert all(c[k] == by_id[c["id"]].get(k) for k in BL.CARD_FIELDS)


def test_card_sources_lists_each_url_once_under_its_shortest_title():
    a, b = "https://en.wikipedia.org/wiki/Hotel_Astor", "https://x.org/b"
    srcs = [{"title": "Hotel Astor — Wikipedia (infobox)", "url": a, "evidence": "built 1905"},
            {"title": "B", "url": b, "evidence": "x"},
            {"title": "Hotel Astor — Wikipedia", "url": a, "evidence": "razed 1967"}]
    assert BL.card_sources(srcs) == [{"title": "Hotel Astor — Wikipedia", "url": a}, {"title": "B", "url": b}]
    assert BL.card_sources([]) == []


def test_committed_landmarks_list_each_source_once():
    app = os.path.join(BL.REPO, "app")
    with open(os.path.join(app, "src", "lib", "map", "dataManifest.json")) as f:
        name = json.load(f)["landmarks"]
    with open(os.path.join(app, "public", "map-data", name)) as f:
        fc = json.load(f)
    for feat in fc["features"]:
        if feat["properties"].get("nb"):
            continue
        urls = [s["url"] for s in json.loads(feat["properties"]["sources"])]
        assert len(urls) == len(set(urls)), feat["properties"]["id"]


# The Landmark_Photo_Table (nyc-map task 28): a listed Landmark carries `photo` on both copies; an entry the build
# cannot trust stops it; the committed table is valid against the committed Landmark_Table.
def _t(*ids):
    return {"landmarks": [{"id": i, "name": i, "kind": "hotel", "sources": [{"title": "s", "url": "https://x.org"}],
                           "geometry": {"type": "Point", "coordinates": [-73.98, 40.75]}} for i in ids]}


def test_photo_bbls_reads_a_valid_entry_with_or_without_a_letter():
    photos = {"photos": [{"id": "astor", "bbl": "1010160036", "file": "nynyma_rec0040_1_01016_0036"},
                         {"id": "esb", "bbl": "1008350041", "file": "nynyma_rec0040_1_00835_0041a"}]}
    assert BL.photo_bbls(photos, _t("astor", "esb", "penn")) == {"astor": "1010160036", "esb": "1008350041"}
    assert BL.photo_bbls(None, _t("astor")) == {}


@pytest.mark.parametrize("entry", [
    {"id": "nope", "bbl": "1010160036", "file": "nynyma_rec0040_1_01016_0036"},
    {"id": "astor", "bbl": "3010160036", "file": "nynyma_rec0040_3_01016_0036"},
    {"id": "astor", "bbl": "101016003", "file": "nynyma_rec0040_1_01016_003"},
    {"id": "astor", "bbl": "1010160036", "file": "nynyma_rec0040_1_01016_0037"},
    {"id": "astor", "bbl": "1010160036", "file": "nynyma_rec0040_1_01016_0036ab"},
])
def test_photo_bbls_stops_on_an_entry_it_cannot_trust(entry):
    with pytest.raises(BL.CheckFailed):
        BL.photo_bbls({"photos": [entry]}, _t("astor"))


def test_photo_bbls_stops_on_a_landmark_listed_twice():
    e = {"id": "astor", "bbl": "1010160036", "file": "nynyma_rec0040_1_01016_0036"}
    with pytest.raises(BL.CheckFailed):
        BL.photo_bbls({"photos": [e, e]}, _t("astor"))


def test_build_puts_the_photo_on_the_map_feature_and_the_server_copy_only_for_listed_landmarks():
    fc, server, _ = BL.build(_t("astor", "penn"), [], {}, {}, {"astor": "1010160036"})
    props = {f["properties"]["id"]: f["properties"] for f in fc["features"]}
    assert props["astor"]["photo"] == "1010160036" and "photo" not in props["penn"]
    assert {c["id"]: c["photo"] for c in server["landmarks"]} == {"astor": "1010160036", "penn": None}


def test_the_committed_landmark_photo_table_is_valid():
    with open(BL.PHOTOS, encoding="utf-8") as fh:
        photos = json.load(fh)
    with open(BL.TABLE, encoding="utf-8") as fh:
        table = json.load(fh)
    got = BL.photo_bbls(photos, table)
    assert len(got) == len(photos["photos"]) > 0
    assert os.path.isfile(BL.PHOTOS)
