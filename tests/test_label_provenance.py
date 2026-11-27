"""Property 25: a label never shows a name the data does not hold (nyc-map task 6.10; Requirements 38.4, 38.5, 38.7,
38.9, 41.6, 42.4). Offline, free. This file covers the Street_Label_Builder; the Vanished_Street_Builder half runs
inside Property 30 (tests/test_vanished_streets.py), and task 7.4 adds the Neighbourhood_Label half here."""
import pytest
from hypothesis import given, settings, strategies as st

import build_street_labels as L
import map_synth as S
from map_data import CheckFailed

NAMES = ("W 60th St", "W End Ave", "Lenox Ave", "Park Ave S", "Mott St", "Old Rd")
MTFCC = ("S1100", "S1200", "S1400", "S1630", "S1710")
SRC = [{"title": "t", "url": "https://example.org/t", "evidence": "e"}]


def _edges(choices):
    """One edge per block (n, j) of the grid, named and classed by `choices`."""
    edges = []
    for i, (n, j) in enumerate((n, j) for n in S.STREETS for j in (0, 1)):
        name, mtfcc = choices[i]
        e = S.block_edge(i + 1, n, j, mtfcc)
        edges.append(e._replace(fullname=name))
    return edges


def _table(renamed, labels, display, exclude):
    return {"version": 1, "compiled": "2026-11-26",
            "renames": [{"today": t, "name_1950": f"Old {t}", "today_label": labels.get(t), "extent": None,
                         "sources": SRC} for t in sorted(renamed)],
            "display": [{"tiger": "W End Ave", "display": "West End Ave"}] if display else [],
            "major": ["Lenox Ave"],
            "exclude": [{"tiger": x, "reason": "test"} for x in sorted(exclude)]}


inputs = st.fixed_dictionaries({
    "choices": st.lists(st.tuples(st.sampled_from(NAMES), st.sampled_from(MTFCC)), min_size=8, max_size=8),
    "renamed": st.sets(st.sampled_from(NAMES), max_size=3),
    "labels": st.dictionaries(st.sampled_from(NAMES), st.sampled_from(["Malcolm X Blvd", "Old Rd"]), max_size=2),
    "display": st.booleans(),
    "exclude": st.sets(st.sampled_from(NAMES), max_size=2),
    "outlines": st.lists(st.tuples(st.sampled_from([(r, j) for r in S.STREETS[:-1] for j in (0, 1)]),
                                   st.sets(st.sampled_from(NAMES), max_size=2)), max_size=3),
})


def _allowed(edges, table):
    """{(n, t)} a label may show: per eligible input edge, its Name_1950 and its Today_Name when different."""
    display = {d["tiger"]: d["display"] for d in table["display"]}
    renames = {r["today"]: r for r in table["renames"]}
    excluded = {x["tiger"] for x in table["exclude"]}
    out = set()
    for e in edges:
        if e.mtfcc not in L.LABEL_MTFCC or e.fullname in excluded:
            continue
        disp = display.get(e.fullname, e.fullname)
        r = renames.get(e.fullname)
        n = r["name_1950"] if r else disp
        today = r["today_label"] if r and r["today_label"] is not None else disp
        out.add((n, today if today != n else None))
    return out


@settings(max_examples=150, deadline=None)
@given(inputs)
def test_property_25_street_labels_show_only_names_the_data_holds(d):
    edges = _edges(d["choices"])
    table = _table(d["renamed"], d["labels"], d["display"], d["exclude"])
    outlines = [S.rect_outline(f"31-{k + 1}", r, j, sorted(names)) for k, ((r, j), names) in enumerate(d["outlines"])]
    built = L.build(edges, {}, outlines, [], table)
    allowed = _allowed(edges, table)
    for set_name, fc in built.sets.items():
        for f in fc["features"]:
            p = f["properties"]
            assert set(p) <= {"n", "t", "c"}
            assert (p["n"], p.get("t")) in allowed, (set_name, p)
            assert p.get("t") != p["n"]


def test_a_label_character_outside_latin_1_fails():
    edges = _edges([("W End Ave", "S1400")] * 8)
    table = _table(set(), {}, True, set())
    table["display"] = [{"tiger": "W End Ave", "display": "Wŵst End Ave"}]
    outlines = [S.rect_outline("31-1", 60, 0, ["Wŵst End Ave"])]
    with pytest.raises(CheckFailed, match="U\\+0020"):
        L.build(edges, {}, outlines, [], table)


# ---------- Neighbourhood_Label half (nyc-map task 7.4; Requirement 46.4) ----------
# Every Neighbourhood_Label the Landmark_Builder writes shows the `name_1950` and `name_today` of a table Neighbourhood
# with the same id, as drawn (an en or em dash set as a hyphen, Req 42.4), and nothing else; a Neighbourhood without a
# point draws no label.
import build_landmarks as BL  # noqa: E402
from test_landmark_table import table as landmark_tables  # noqa: E402


@settings(max_examples=100, deadline=None)
@given(landmark_tables())
def test_property_25_neighbourhood_labels_show_only_table_names(t):
    fc, _server, report = BL.build(t, [], {}, {})
    by_id = {n["id"]: n for n in t["neighborhoods"]}
    shown = [f["properties"] for f in fc["features"] if f["properties"].get("nb")]
    for p in shown:
        n = by_id[p["id"]]
        assert set(p) == {"id", "name_1950", "name_today", "nb"}
        assert p["name_1950"] == BL._latin(n["name_1950"])
        assert p["name_today"] == BL._latin(n.get("name_today"))
    assert sorted(p["id"] for p in shown) == sorted(n["id"] for n in t["neighborhoods"] if n.get("point"))
    assert sorted(report["no_point"]) == sorted(n["id"] for n in t["neighborhoods"] if not n.get("point"))


def test_property_25_a_dash_in_a_neighbourhood_name_is_drawn_as_a_hyphen():
    t = {"version": 1, "compiled": "2026-11-26", "landmarks": [], "neighborhoods": [
        {"id": "nb", "name_1950": "Hell’s Kitchen – West", "name_today": "Clinton — West", "point": [-73.99, 40.76],
         "point_source": "s", "note": None, "sources": SRC, "confidence": "high"}]}
    fc, _s, _r = BL.build(t, [], {}, {})
    (p,) = [f["properties"] for f in fc["features"]]
    assert (p["name_1950"], p["name_today"]) == ("Hell’s Kitchen - West", "Clinton - West")
