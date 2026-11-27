"""Property 24, builder half (nyc-map task 7.13; Requirements 48.5, 48.7, 30.9): every Landmark the Landmark_Builder
writes comes from a valid, sourced table entry and carries only the allowed fields, with the entry's own values; the
server copy holds only the card's fields. Generated valid tables (Property 23's strategy); offline.
"""
import json

from hypothesis import given, settings

import build_landmarks as BL
from test_landmark_table import table

MAP_FIELDS = {"id", "title", "name", "kind", "fate_kind", "min_zoom", "rank", "today", "status_1950", "fate", "built",
              "note", "confidence", "sources", "from_route"}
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
        assert json.loads(p["sources"]) == [{"title": s["title"], "url": s["url"]} for s in e["sources"]]
        assert (p["name"], p["title"], p["kind"]) == (e["name"], BL._latin(e["name"]), e["kind"])
        for k_map, k_table in (("today", "name_today"), ("status_1950", "status_1950"), ("fate", "fate"),
                               ("built", "built"), ("note", "note"), ("confidence", "confidence")):
            assert p[k_map] == e.get(k_table), k_map
        assert p.get("from_route", False) == bool(e.get("route"))
    drawn = sorted(f["properties"]["id"] for f in fc["features"] if not f["properties"].get("nb"))
    assert drawn == sorted(c["id"] for c in server["landmarks"])
    for c in server["landmarks"]:
        assert set(c) == set(BL.CARD_FIELDS) | {"coord_source", "from_route", "geometry"}
        assert all(c[k] == by_id[c["id"]].get(k) for k in BL.CARD_FIELDS)
