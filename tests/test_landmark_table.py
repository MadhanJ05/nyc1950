"""Property 23: The Landmark_Validator accepts exactly the valid tables (nyc-map task 7.2; Validates: Requirements 47.1 to
47.5), and the committed table check of Req 47.6. Generated tables only: no invalid table is committed. Offline.
"""
import copy
import json
import os

from hypothesis import HealthCheck, given, settings
from hypothesis import strategies as st

import landmark_table as lt

QUICK = os.environ.get("PROPERTY_QUICK") == "1"
SETTINGS = settings(max_examples=40 if QUICK else 200, deadline=None, suppress_health_check=[HealthCheck.too_slow])

ident = st.from_regex(r"\A[a-z0-9]{1,6}(-[a-z0-9]{1,6}){0,2}\Z")
latin = st.text(alphabet=st.characters(min_codepoint=0x41, max_codepoint=0x7A, blacklist_characters="[\\]^_`"), min_size=1, max_size=40)
lon = st.floats(min_value=lt.BOUNDS[0], max_value=lt.BOUNDS[2], allow_nan=False)
lat = st.floats(min_value=lt.BOUNDS[1], max_value=lt.BOUNDS[3], allow_nan=False)
source = st.fixed_dictionaries({"title": latin, "url": latin.map(lambda s: "https://example.org/" + s), "evidence": latin})
# `built` as a source states it: a year, a range with an en dash, a year with a clause, or null.
year = st.integers(min_value=1650, max_value=1950)
built = st.one_of(
    st.none(),
    year.map(str),
    st.tuples(year, year).map(lambda t: f"{t[0]}–{t[1]}"),
    year.map(lambda y: f"{y}; rebuilt after a fire"),
)


@st.composite
def landmark(draw, i):
    kind = draw(st.sampled_from(lt.KINDS))
    line = kind in lt.LINE_KINDS
    b = draw(built)
    leg = st.fixed_dictionaries({"along": latin, "from": latin, "to": latin})
    return {
        "id": f"lm{i}-" + draw(ident),
        "name": draw(latin),
        "name_today": draw(st.one_of(st.none(), latin)),
        "kind": kind,
        "status_1950": draw(st.sampled_from(lt.STATUS)),
        "fate": draw(latin),
        "fate_kind": draw(st.sampled_from(lt.FATE_KINDS)),
        "built": b,
        "built_year": lt.first_year(b),
        "geometry": None if line else draw(st.one_of(st.none(), st.tuples(lon, lat).map(lambda c: {"type": "Point", "coordinates": list(c)}))),
        "coord_source": draw(latin),
        "location_text": draw(st.one_of(st.none(), latin)),
        "route_text": draw(st.one_of(st.none(), latin)),
        "route": draw(st.lists(leg, min_size=1, max_size=3)) if line else None,
        "note": draw(st.one_of(st.none(), latin)),
        "sources": draw(st.lists(source, min_size=1, max_size=2)),
        "confidence": draw(st.sampled_from(lt.CONFIDENCE)),
        "min_zoom": draw(st.integers(min_value=11, max_value=18)),
    }


@st.composite
def neighbourhood(draw, i):
    return {
        "id": f"nb{i}-" + draw(ident),
        "name_1950": draw(latin),
        "name_today": draw(st.one_of(st.none(), latin)),
        "point": draw(st.one_of(st.none(), st.tuples(lon, lat).map(list))),
        "point_source": draw(latin),
        "note": draw(st.one_of(st.none(), latin)),
        "sources": draw(st.lists(source, min_size=1, max_size=2)),
        "confidence": draw(st.sampled_from(lt.CONFIDENCE)),
    }


@st.composite
def table(draw):
    n = draw(st.integers(min_value=1, max_value=4))
    m = draw(st.integers(min_value=0, max_value=3))
    return {"version": 1, "compiled": "2026-11-25",
            "landmarks": [draw(landmark(i)) for i in range(n)],
            "neighborhoods": [draw(neighbourhood(i)) for i in range(m)]}


@SETTINGS
@given(table())
def test_every_generated_valid_table_passes(t):
    assert lt.validate(t) == []


# One violation each: (mutation, the path it must be reported at). The mutation edits landmarks[0] unless it says not.
def _set(path_key, value):
    def f(t):
        t["landmarks"][0][path_key] = value
        return f"$.landmarks[0].{path_key}"
    return f


def _del(key):
    def f(t):
        del t["landmarks"][0][key]
        return f"$.landmarks[0].{key}"
    return f


def _dup_id(t):
    t["landmarks"].append(copy.deepcopy(t["landmarks"][0]))
    return f"$.landmarks[{len(t['landmarks']) - 1}].id"


def _built_long(t):
    e = t["landmarks"][0]
    e["built"], e["built_year"] = "1901 " + "x" * 80, 1901
    return "$.landmarks[0].built"


def _built_year_off(t):
    e = t["landmarks"][0]
    e["built"], e["built_year"] = "1906–1908", 1908
    return "$.landmarks[0].built_year"


def _post_1950(t):
    e = t["landmarks"][0]
    e["built"], e["built_year"], e["status_1950"] = "1952", 1952, "standing"
    return "$.landmarks[0].built_year"


def _outside(t):
    e = t["landmarks"][0]
    if e["kind"] in lt.LINE_KINDS:
        e["kind"], e["route"] = "building", None
    e["geometry"] = {"type": "Point", "coordinates": [-74.2, 40.6]}
    return "$.landmarks[0].geometry"


def _http(t):
    t["landmarks"][0]["sources"][0]["url"] = "http://example.org/x"
    return "$.landmarks[0].sources[0].url"


def _empty_evidence(t):
    t["landmarks"][0]["sources"][0]["evidence"] = " "
    return "$.landmarks[0].sources[0].evidence"


def _el_without_route(t):
    e = t["landmarks"][0]
    e["kind"], e["route"], e["geometry"] = "el", None, None
    return "$.landmarks[0].route"


def _route_on_building(t):
    e = t["landmarks"][0]
    e["kind"], e["geometry"], e["route"] = "building", None, [{"along": "A St", "from": "B St", "to": "C St"}]
    return "$.landmarks[0].route"


def _no_coord_source(t):
    e = t["landmarks"][0]
    if e["kind"] in lt.LINE_KINDS:
        e["kind"], e["route"] = "building", None
    e["geometry"], e["coord_source"] = {"type": "Point", "coordinates": [-73.99, 40.75]}, ""
    return "$.landmarks[0].coord_source"


def _nb_unknown(t):
    t["neighborhoods"].append({"id": "nb-x", "name_1950": "Chelsea", "name_today": None, "point": None, "point_source": None,
                               "note": None, "sources": [{"title": "t", "url": "https://e.org", "evidence": "e"}],
                               "confidence": "high", "extra": 1})
    return f"$.neighborhoods[{len(t['neighborhoods']) - 1}].extra"


MUTATIONS = [
    _set("id", "Bad Id"), _dup_id, _set("name", "x" * 61), _set("name", "Cafā"), _set("fate", "x" * 61),
    _set("note", "x" * 161), _set("kind", "castle"), _set("status_1950", "gone"), _set("fate_kind", "lost"),
    _set("confidence", "low"), _set("min_zoom", 10), _set("min_zoom", 19), _set("sources", []), _set("extra", 1),
    _del("note"), _built_long, _built_year_off, _post_1950, _outside, _http, _empty_evidence, _el_without_route,
    _route_on_building, _no_coord_source, _nb_unknown,
]


@SETTINGS
@given(table(), st.sampled_from(range(len(MUTATIONS))))
def test_each_single_violation_is_reported_at_the_changed_field(t, k):
    bad = copy.deepcopy(t)
    path = MUTATIONS[k](bad)
    found = lt.validate(bad)
    assert found, MUTATIONS[k]
    assert any(p == path for p, _ in found), (path, found)


def test_top_level_rules():
    assert ("$.version", "the integer 1") in lt.validate({"version": True, "compiled": "2026-11-25", "landmarks": [], "neighborhoods": []})
    assert ("$.compiled", "an ISO date") in lt.validate({"version": 1, "compiled": "2026-02-30", "landmarks": [], "neighborhoods": []})
    assert ("$.landmarks", "missing") in lt.validate({"version": 1, "compiled": "2026-11-25", "neighborhoods": []})


def test_first_year_reads_years_not_decades():
    assert lt.first_year("1906–1908") == 1906
    assert lt.first_year("1890; rebuilt after a 1911 fire") == 1890
    assert lt.first_year("1930s (Piers 88–92 built 1935–1937)") == 1935
    assert lt.first_year("about 1812") == 1812
    assert lt.first_year("early in the century") is None
    assert lt.first_year(None) is None


# Req 47.6: the validator on the committed table. Its open violations are table content, which only the coordinator
# writes (Req 47.7); they are listed here so that any new one fails this test.
KNOWN_TABLE_VIOLATIONS = [
    ("$.landmarks[11].fate", "at most 60 characters"),
    ("$.landmarks[12].fate", "at most 60 characters"),
    ("$.landmarks[15].fate", "at most 60 characters"),
    ("$.landmarks[41].fate", "at most 60 characters"),
    ("$.landmarks[41].geometry", "inside the Manhattan_Tile_Bounds"),
    ("$.landmarks[42].fate", "at most 60 characters"),
    ("$.landmarks[43].fate", "at most 60 characters"),
    ("$.landmarks[7].fate", "at most 60 characters"),
]


def test_the_committed_table_has_only_the_known_open_violations():
    with open(lt.TABLE, encoding="utf-8") as f:
        assert lt.validate(json.load(f)) == KNOWN_TABLE_VIOLATIONS
