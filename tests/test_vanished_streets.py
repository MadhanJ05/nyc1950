"""Vanished_Street_Builder (pipeline/build_vanished_streets.py): example tests on the committed set, and Property 30.
Offline, free. nyc-map Requirements 41.1 to 41.4, 41.8 (tasks 6.8, 6.9)."""
import json, os
import pytest
from hypothesis import given, settings, strategies as st

import build_vanished_streets as V
import polygon
import map_synth as S

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
MANIFEST = os.path.join(REPO, "app", "src", "lib", "map", "dataManifest.json")
OUTLINES = os.path.join(REPO, "data", "outlines", "manhattan.geojson")


def _committed():
    manifest = json.load(open(MANIFEST, encoding="utf-8"))
    if "vanished" not in manifest:
        pytest.skip("vanished set not built")
    return json.load(open(os.path.join(REPO, "app", "public", "map-data", manifest["vanished"]), encoding="utf-8"))


def test_no_vanished_line_inside_stuyvesant_town():
    """ED 31-949 was already one superblock in 1950 (Req 41.8): no line for the streets it replaced (E 15th to
    E 19th St east of 1st Ave), and none inside its outline where the outline has a geometry."""
    feats = _committed()["features"]
    first_ave = {n: _first_ave_lon(n) for n in range(15, 20)}
    for f in feats:
        name = f["properties"]["n"]
        for n, lon_1st in first_ave.items():
            if name == f"E {n}th St":
                assert all(lon < lon_1st - 1e-4 for lon, _ in f["geometry"]["coordinates"]), f["properties"]
    fc = json.load(open(OUTLINES, encoding="utf-8"))
    rings = []
    for f in fc["features"]:
        g = f["geometry"]
        if f["properties"]["ed"] == V.STUYVESANT_TOWN and g:
            for poly in ([g["coordinates"]] if g["type"] == "Polygon" else g["coordinates"]):
                rings.append([(lat, lon) for lon, lat in poly[0]])
    for f in feats:
        line = f["geometry"]["coordinates"]
        for a, b in zip(line, line[1:]):
            for t in (0.25, 0.5, 0.75):
                lon, lat = a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])
                assert not any(polygon.contains(r[:-1], lat, lon, tol_m=0)[0] for r in rings), f["properties"]


def _first_ave_lon(n):
    import block_rule
    doc = block_rule.load()
    lat_lon = doc["intersections"].get(block_rule.intersection_key(block_rule.street_key_for("E", n), "1st Ave"))
    if lat_lon is None:
        pytest.skip(f"no E {n}th St corner at 1st Ave in the Block_Rule")
    return lat_lon[1]


def test_san_juan_hill_streets_cleared_for_lincoln_center_are_drawn():
    names = {f["properties"]["n"] for f in _committed()["features"]}
    assert {"W 61st St", "W 63rd St", "W 64th St"} <= names


def test_every_line_has_a_name_and_its_eds():
    for f in _committed()["features"]:
        p = f["properties"]
        assert set(p) == {"n", "e"} and p["e"] == sorted(p["e"]) and p["e"]
        assert f["geometry"]["type"] == "LineString" and len(f["geometry"]["coordinates"]) >= 2


# ---------- Property 30: a block is drawn as vanished exactly when the rule says so ----------
BLOCKS = [(n, j) for n in S.STREETS for j in (0, 1)]
RECTS = [(r, j) for r in S.STREETS[:-1] for j in (0, 1)]


def _drawn_blocks(built):
    order = list(S.AVENUES)
    out = set()
    for ln in built.server["lines"]:
        n = int(ln["n"].split()[1][:-2])
        a, b = order.index(ln["from"]), order.index(ln["to"])
        for j in range(min(a, b), max(a, b)):
            out.add((n, j))
    return out


@settings(max_examples=150, deadline=None)
@given(present=st.sets(st.sampled_from(BLOCKS)),
       outlines=st.lists(st.tuples(st.sampled_from(RECTS), st.sets(st.sampled_from(S.STREETS), max_size=3)),
                         max_size=5))
def test_property_30_vanished_rule(present, outlines):
    edges = [S.block_edge(i + 1, n, j) for i, (n, j) in enumerate(sorted(present))]
    outs = [S.rect_outline(f"31-{k + 1}", r, j, [S.side_name(s) for s in sorted(names)])
            for k, ((r, j), names) in enumerate(outlines)]
    built = V.build(S.rule_doc(), edges, {}, outs, [])
    expected = set()
    for (n, j) in BLOCKS:
        if (n, j) in present:
            continue
        # A rect (r, j) runs along blocks (r, j) and (r + 1, j); it counts only when its Sides name the street.
        if any(rj == j and n in (r, r + 1) and n in names for (r, rj), names in outlines):
            expected.add((n, j))
    assert _drawn_blocks(built) == expected
    for f in built.public["features"]:
        # Label provenance for the vanished half (Property 25): each listed ED's Sides name the line's street.
        n = int(f["properties"]["n"].split()[1][:-2])
        for ed in f["properties"]["e"]:
            k = int(ed.split("-")[1]) - 1
            assert n in outlines[k][1]
