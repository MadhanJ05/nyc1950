"""Outline_Builder: TIGER network index (design 1.3) and preflight (Requirement 3.4). Offline, synthetic data."""
import os, zipfile
import pytest
import shapefile  # pyshp
import build_outlines as B
import tiger2 as T

# Synthetic network near the East Village: (TLID, MTFCC, FULLNAME, TNIDF, TNIDT, [(lon, lat), ...])
X0, Y0 = -73.98, 40.72
P = {n: (round(X0 + n * 0.001, 6), round(Y0 + (n % 3) * 0.001, 6)) for n in range(1, 20)}
EDGES = [
    (101, "S1400", "E 7th St", 1, 2, [P[1], (X0 + 0.0015, Y0 + 0.0015), P[2]]),
    (102, "S1400", "E 7th St", 2, 3, [P[2], P[3]]),
    (103, "S1400", "W 7th St", 4, 1, [P[4], P[1]]),
    (104, "S1400", "Avenue A", 2, 5, [P[2], P[5]]),
    (105, "S1400", "Park Ave S", 6, 7, [P[6], P[7]]),
    (106, "S1400", "", 3, 18, [P[3], P[18]]),                     # unnamed; only a featnames name
    (107, "R1011", "Avenue A", 10, 11, [P[10], P[11]]),           # railroad sharing a street name
    (108, "R1011", "Harlem Line", 8, 9, [P[8], P[9]]),
    (109, "H3010", "East River", 12, 13, [P[12], P[13]]),
    (110, "H3010", "W 7th St", 14, 15, [P[14], P[15]]),           # water sharing a street name
    (111, "P0001", "E 7th St", 16, 17, [P[16], P[17]]),           # boundary edge: neither street, rail nor water
]
FEATNAMES = [
    (101, "E 7th St"),            # featnames repeats the primary name (PAFLAG P)
    (104, "Loisaida Ave"),
    (105, "4th Ave"),
    (106, "Saint Marks Pl"),
    (108, "New York Central RR"),
    (110, "Nonesuch Creek"),
]


def net():
    rows = [({"TLID": t, "MTFCC": m, "FULLNAME": n, "TNIDF": a, "TNIDT": b}, pts) for t, m, n, a, b, pts in EDGES]
    return T.index_network(rows, [{"TLID": t, "FULLNAME": n} for t, n in FEATNAMES])


def test_direction_keeps_e_and_w_apart():
    n = net()
    assert n.street_lookup("E 7th St") == {1, 2, 3}
    assert n.street_lookup("W 7th St") == {4, 1}
    assert n.street_lookup("east 7th street.") == n.street_lookup("E. 7TH ST") == {1, 2, 3}
    assert n.street_lookup("7th St") == set()   # no direction is a different key


def test_alternate_names_index_the_same_edge():
    n = net()
    assert n.street_lookup("Loisaida Avenue") == n.street_lookup("Avenue A") == {2, 5}
    assert n.street_lookup("4th Ave") == n.street_lookup("Park Ave S") == {6, 7}
    assert n.street_lookup("St. Marks Place") == {3, 18}


def test_edges_per_key_and_node_coordinates():
    n = net()
    e7 = n.edges[("e", "7th", "st")]
    assert [(e.tnid_a, e.tnid_b) for e in e7] == [(1, 2), (2, 3)]   # TLID 101 once, despite the featnames repeat
    assert e7[0].polyline == ((P[1][1], P[1][0]), (round(Y0 + 0.0015, 6), round(X0 + 0.0015, 6)), (P[2][1], P[2][0]))
    assert n.node_xy[1] == (P[1][1], P[1][0]) and n.node_xy[18] == (P[18][1], P[18][0])
    assert set(n.node_xy) == {k for e in EDGES for k in e[3:5]}


def test_rail_and_water_are_separate_and_never_street_matches():
    n = net()
    line_nodes = {10, 11, 8, 9, 12, 13, 14, 15}
    street_ids = set().union(*n.street.values())
    assert not street_ids & line_nodes and not street_ids & {16, 17}
    assert n.street_lookup("Avenue A") == {2, 5} and n.street_lookup("W 7th St") == {4, 1}
    assert [e.tnid_a for e in n.rail] == [10, 8] and [e.tnid_a for e in n.water] == [12, 14]
    assert n.rail_nodes("new york central r.r.") == set() and n.rail_nodes("New York Central RR") == {8, 9}
    assert n.rail_nodes("Harlem line") == {8, 9} and n.rail_nodes() == {8, 9, 10, 11}
    assert n.water_nodes("East River") == {12, 13} and n.water_nodes("nonesuch creek") == {14, 15}
    assert n.rail[1].name_norm == "harlem line"


def test_legacy_unpacking_still_works():
    nodes, idx = net()
    assert (P[1][1], P[1][0]) in nodes
    assert (P[10][1], P[10][0]) in idx["__rail__"] and (P[12][1], P[12][0]) in idx["__river__"]
    assert (P[2][1], P[2][0]) in idx[T.nd("E 7th St")]


# ---------- TIGER zips on disk ----------
def write_tiger(d, county, edges=EDGES, featnames=FEATNAMES):
    """Write tl_2024_<county>_edges.zip and _featnames.zip in the real TIGER layout."""
    eb = f"tl_2024_{county}_edges"
    w = shapefile.Writer(os.path.join(d, eb), shapeType=shapefile.POLYLINE)
    for name, typ, size in (("TLID", "N", 10), ("MTFCC", "C", 5), ("FULLNAME", "C", 100), ("TNIDF", "N", 10), ("TNIDT", "N", 10)):
        w.field(name, typ, size)
    for t, m, nm, a, b, pts in edges:
        w.line([[list(p) for p in pts]])
        w.record(t, m, nm, a, b)
    w.close()
    fb = f"tl_2024_{county}_featnames"
    with open(os.path.join(d, fb + ".dbf"), "wb") as f:
        fw = shapefile.Writer(dbf=f)
        fw.field("TLID", "N", 10)
        fw.field("FULLNAME", "C", 100)
        for t, nm in featnames:
            fw.record(t, nm)
        fw.close()
    for base, exts in ((eb, (".shp", ".shx", ".dbf")), (fb, (".dbf",))):
        with zipfile.ZipFile(os.path.join(d, base + ".zip"), "w") as z:
            for ext in exts:
                z.write(os.path.join(d, base + ext), base + ext)
                os.remove(os.path.join(d, base + ext))


@pytest.fixture
def tiger_dir(tmp_path):
    for c in B.COUNTIES:
        write_tiger(str(tmp_path), c)
    return str(tmp_path)


def test_load_reads_tnids_and_featnames_from_zips(tiger_dir):
    n = T.load("36061", tiger_dir)
    assert n.street_lookup("E 7th St") == {1, 2, 3} and n.street_lookup("Loisaida Ave") == {2, 5}
    assert n.rail_nodes("New York Central RR") == {8, 9} and n.node_xy[4] == (P[4][1], P[4][0])


def test_preflight_passes_with_all_four_files(tiger_dir):
    assert B.check_tiger(tiger_dir) == []
    B.preflight(tiger_dir)  # no exit


def test_preflight_names_each_missing_or_corrupt_file(tiger_dir, capsys):
    missing = os.path.join(tiger_dir, "tl_2024_36061_featnames.zip")
    corrupt = os.path.join(tiger_dir, "tl_2024_25025_edges.zip")
    os.remove(missing)
    with open(corrupt, "wb") as f:
        f.write(b"<html>404 Not Found</html>")
    with pytest.raises(SystemExit) as ex:
        B.preflight(tiger_dir)
    assert ex.value.code == 2
    err = capsys.readouterr().err
    assert f"missing: {missing}" in err and f"unreadable: {corrupt}" in err
    assert "data/fetch_data.sh" in err
    assert "tl_2024_36061_edges.zip" not in err and "tl_2024_25025_featnames.zip" not in err


def test_preflight_rejects_an_archive_without_the_shapefile(tiger_dir, capsys):
    path = os.path.join(tiger_dir, "tl_2024_36061_edges.zip")
    with zipfile.ZipFile(path, "w") as z:
        z.writestr("readme.txt", "truncated download")
    with pytest.raises(SystemExit) as ex:
        B.preflight(tiger_dir)
    assert ex.value.code == 2
    err = capsys.readouterr().err
    assert f"unreadable: {path}" in err and "tl_2024_36061_edges.shp" in err and "data/fetch_data.sh" in err


def test_preflight_on_an_empty_dir_names_all_four(tmp_path, capsys):
    with pytest.raises(SystemExit):
        B.preflight(str(tmp_path / "nope"))
    err = capsys.readouterr().err
    assert all(f in err for f, _ in B.required_tiger_files())


def test_builder_sources_never_call_overpass():
    """Requirement 3.5: the builder modules never use resolver.overpass / OVERPASS."""
    here = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "pipeline")
    for f in ("build_outlines.py", "tiger2.py", "street_key.py"):
        src = open(os.path.join(here, f)).read()
        assert "overpass(" not in src and "OVERPASS" not in src, f


# ---------- outline assembly, quality and geometry validation (design 1.9; Requirements 8.2-8.7, 9.6) ----------
# A block in the East Village as (lat, lon) corners, in Boundary_Text order (clockwise on the map).
SQ = [(40.727981, -73.986012), (40.727207, -73.984171), (40.726124, -73.984964), (40.726898, -73.986803)]
INSIDE = (40.72705, -73.98548)  # a point inside SQ
BOS = [(42.3601, -71.0589), (42.3610, -71.0570), (42.3595, -71.0560)]


def outer(o):
    return o.geometry["coordinates"][0]


def check_reason_rule(o):
    """Requirement 8.7 and 9.2: exactly one valid Reason_Code iff not exact; Polygon iff not unresolved."""
    assert (o.reason is None) == (o.quality == "exact")
    assert o.reason is None or o.reason in B.REASON_CODES
    assert (o.geometry is None) == (o.quality == "unresolved")
    if o.geometry is not None:
        assert o.geometry["type"] == "Polygon"
        assert any(B.validate_ring(outer(o), c).problem is None for c in B.CITY_BBOX)


def signed_area(ring):
    return sum(ring[i][0] * ring[i + 1][1] - ring[i + 1][0] * ring[i][1] for i in range(len(ring) - 1))


@pytest.mark.parametrize("reason", ["no_boundary_text", "institution_only"])
def test_boundary_text_reason_wins_over_any_corners(reason):
    """8.5: unresolved with that reason and null geometry, whatever corners were found."""
    o = B.classify(reason, ["corner_not_cached"], SQ, "manhattan")
    assert o == B.Outline("unresolved", reason, None)
    check_reason_rule(o)


def test_exact_when_every_side_resolves():
    """8.2: a closed ring in Boundary_Text corner order, counter-clockwise, first corner first."""
    o = B.classify(None, [], SQ, "manhattan")
    check_reason_rule(o)
    assert o.quality == "exact" and o.reason is None and o.notes == ()
    ring = outer(o)
    assert ring[0] == ring[-1] == [SQ[0][1], SQ[0][0]] and len(ring) == 5
    assert ring[1:4] == [[lon, lat] for lat, lon in reversed(SQ[1:])]  # same cycle, reversed to CCW
    assert signed_area(ring) > 0


def test_exact_ring_is_rounded_to_6_dp_before_the_checks():
    """9.6: coordinates are rounded first; corners that differ only past 6 dp are the same corner."""
    raw = [(lat + 4e-7, lon - 4e-7) for lat, lon in SQ] + [(SQ[0][0] + 3e-7, SQ[0][1])]
    o = B.classify(None, [], raw, "manhattan")
    assert o.quality == "exact" and len(outer(o)) == 5
    assert all(round(v, 6) == v for p in outer(o) for v in p)
    assert outer(o) == outer(B.classify(None, [], SQ, "manhattan"))


def test_corners_within_1_m_are_not_distinct():
    """8.2: corners 1 m apart or less count once. Four corners with two 0.5 m apart are 3 distinct ones."""
    near = (SQ[1][0] + 0.0000045, SQ[1][1])  # ~0.5 m north of SQ[1]
    o = B.classify(None, [], [SQ[0], SQ[1], near, SQ[2]], "manhattan")
    assert o.quality == "exact" and len(outer(o)) == 4
    two = B.classify(None, [], [SQ[0], SQ[1], near], "manhattan")
    assert two == B.Outline("unresolved", "too_few_corners", None)
    assert len(B.distinct_corners([SQ[0], (SQ[0][0] + 0.0000089, SQ[0][1])])) == 1       # ~0.99 m: same
    assert len(B.distinct_corners([SQ[0], (SQ[0][0] + 0.0000091, SQ[0][1])])) == 2       # ~1.01 m: distinct


def test_approximate_is_the_convex_hull_with_the_first_code():
    """8.3: some Side unresolved, >= 3 distinct corners -> convex hull, first code in Boundary_Text order."""
    o = B.classify(None, ["corner_not_cached", "street_vanished"], [SQ[0], INSIDE, SQ[1], SQ[2], SQ[3]], "manhattan")
    check_reason_rule(o)
    assert o.quality == "approximate" and o.reason == "corner_not_cached"
    ring = outer(o)
    assert sorted(map(tuple, ring[:-1])) == sorted((lon, lat) for lat, lon in SQ)  # the inside point is dropped
    assert ring[0] == ring[-1] and signed_area(ring) > 0


@pytest.mark.parametrize("code", ["non_street_boundary_unresolved", "city_limits_unresolved"])
def test_non_street_boundary_codes(code):
    """7.5, 7.6: the omitted Side's code; approximate with >= 3 corners, unresolved with fewer."""
    o = B.classify(None, [code], BOS, "boston")
    assert o.quality == "approximate" and o.reason == code
    check_reason_rule(o)
    assert B.classify(None, [code], BOS[:2], "boston") == B.Outline("unresolved", code, None)


def test_too_few_corners_keeps_the_first_recorded_code():
    """8.4: unresolved with the first recorded code, else too_few_corners."""
    assert B.classify(None, ["corner_no_intersection", "direction_flip"], SQ[:2], "manhattan") == \
        B.Outline("unresolved", "corner_no_intersection", None)
    assert B.classify(None, [], SQ[:2], "manhattan") == B.Outline("unresolved", "too_few_corners", None)
    assert B.classify(None, [], [], "manhattan") == B.Outline("unresolved", "too_few_corners", None)
    assert B.classify("no_streets_parsed", [], [], "manhattan") == B.Outline("unresolved", "no_streets_parsed", None)


def test_ambiguous_street_is_unresolved_even_with_corners():
    """6.2: an ambiguous duplicate street never yields an outline."""
    o = B.classify(None, ["corner_not_cached", "ambiguous_street"], SQ, "manhattan")
    assert o == B.Outline("unresolved", "ambiguous_street", None)


def test_self_intersecting_exact_ring_becomes_approximate_hull():
    """Design 1.9: a bow-tie (wrong corner order) is not exact; its convex hull is approximate/invalid_geometry."""
    bow = [SQ[0], SQ[2], SQ[1], SQ[3]]
    o = B.classify(None, [], bow, "manhattan")
    check_reason_rule(o)
    assert o.quality == "approximate" and o.reason == "invalid_geometry"
    assert sorted(map(tuple, outer(o)[:-1])) == sorted((lon, lat) for lat, lon in SQ)
    assert o.notes == ("invalid_geometry: exact ring self-intersects; convex hull used",)


def test_collinear_corners_are_invalid_geometry():
    """8.6: three distinct corners on one line give no area: unresolved, invalid_geometry, null geometry."""
    line = [(40.72, -73.98), (40.721, -73.98), (40.722, -73.98)]
    for codes in ([], ["corner_not_cached"]):
        o = B.classify(None, codes, line, "manhattan")
        assert (o.quality, o.reason, o.geometry) == ("unresolved", "invalid_geometry", None)


def test_ring_outside_the_city_bbox_is_invalid_geometry():
    """8.6: a Boston outline filed under Manhattan (wrong-city corners) is rejected."""
    o = B.classify(None, [], BOS, "manhattan")
    assert (o.quality, o.reason, o.geometry) == ("unresolved", "invalid_geometry", None)
    assert "outside the manhattan bounding box" in o.notes[0]
    assert B.classify(None, [], BOS, "boston").quality == "exact"


def test_tiny_exact_ring_is_invalid_geometry():
    """8.6: three corners more than 1 m apart but enclosing under 1 m^2."""
    thin = [(40.72, -73.98), (40.72002, -73.98), (40.72001, -73.97999)]
    assert len(B.distinct_corners(thin)) == 3
    o = B.classify(None, [], thin, "manhattan")
    assert (o.quality, o.reason, o.geometry) == ("unresolved", "invalid_geometry", None)
    assert "area" in o.notes[0]


def test_non_finite_corner_is_invalid_geometry():
    o = B.classify(None, [], SQ[:3] + [(float("nan"), -73.98)], "manhattan")
    assert (o.quality, o.reason, o.geometry) == ("unresolved", "invalid_geometry", None)


def test_unknown_codes_and_cities_are_bugs():
    with pytest.raises(ValueError):
        B.classify(None, ["no_such_code"], SQ, "manhattan")
    with pytest.raises(ValueError):
        B.classify(None, [], SQ, "chicago")
    with pytest.raises(ValueError):
        B.validate_ring([[-73.98, 40.72]] * 4, "chicago")


def test_reason_codes_match_the_glossary():
    assert len(B.REASON_CODES) == len(set(B.REASON_CODES)) == 17
    assert "corner_near_miss" in B.REASON_CODES


# validate_ring on hand-made rings: [lon, lat]
GOOD = [[-73.986012, 40.727981], [-73.986803, 40.726898], [-73.984964, 40.726124],
        [-73.984171, 40.727207], [-73.986012, 40.727981]]


@pytest.mark.parametrize("ring,problem", [
    (GOOD[:-1], "ring not closed"),
    ([GOOD[0], GOOD[1], GOOD[0]], "fewer than 4"),
    (GOOD[:2] + [[float("inf"), 40.72]] + GOOD[3:], "non-finite"),
    (GOOD[:2] + [[-73.98, float("nan")]] + GOOD[3:], "non-finite"),
    ([[-73.98, 40.72], [-73.98, 40.72001], [-73.979999, 40.72], [-73.98, 40.72]], "under 1 m^2"),
    ([[-74.06, 40.72]] + GOOD[1:-1] + [[-74.06, 40.72]], "outside the manhattan bounding box"),
    ([], "empty ring"),
    ([[-73.98, 40.72, 0.0]] * 4, "pair"),
    ([[True, 40.72]] * 4, "non-finite"),
])
def test_validate_ring_rejects(ring, problem):
    chk = B.validate_ring(ring, "manhattan")
    assert chk.ring is None and problem in chk.problem


def test_validate_ring_accepts_and_rounds():
    """9.6: an almost-closed ring that closes once rounded to 6 dp is accepted, and the rounded ring returned."""
    ring = [[p[0] + 2e-7, p[1] - 3e-7] for p in GOOD]
    ring[-1] = [GOOD[0][0] - 4e-7, GOOD[0][1] + 1e-7]
    chk = B.validate_ring(ring, "manhattan")
    assert chk == B.RingCheck(GOOD, None)
    assert B.validate_ring(GOOD, "manhattan") == B.RingCheck(GOOD, None)
    assert 15000 < B.ring_area_m2(GOOD) < 25000  # the block is about 150 m x 120 m


def test_city_bbox_edges_are_inside():
    x0, y0, x1, y1 = B.CITY_BBOX["boston"]
    box = [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]]
    assert B.validate_ring(box, "boston").problem is None
    assert B.validate_ring(box, "manhattan").problem is not None


def test_classify_is_deterministic():
    args = (None, ["street_not_found"], [SQ[2], SQ[0], INSIDE, SQ[3], SQ[1]], "manhattan")
    assert B.classify(*args) == B.classify(*args)
    assert B.classify(*args).geometry == B.classify(None, ["street_not_found"], SQ, "manhattan").geometry


# house_number_ranges: Side dicts as returned by tiger2.parse_sides()
def side(name, frm=None, to=None):
    return {"name": name, "from": frm, "to": to,
            "from_kw": "including" if frm else None, "to_kw": "including" if to else None}


def test_house_number_ranges_need_both_split_points():
    assert B.house_number_ranges([side("W. 103rd", frm="114")]) == []
    assert B.house_number_ranges([side("W. 103rd", to="138")]) == []
    assert B.house_number_ranges([side("Amsterdam Ave"), side("W. 104th")]) == []
    assert B.house_number_ranges([]) == []


def test_house_number_ranges_with_two_split_points():
    sides = [side("W. 103rd", frm="114", to="138"), side("Amsterdam Ave"),
             side("W. 104th", frm="161A", to="45A"), side("Broadway", to="2700")]
    assert B.house_number_ranges(sides) == [
        {"street": "W. 103rd", "low": 114, "high": 138},
        {"street": "W. 104th", "low": 45, "high": 161},   # suffixes dropped, written high-to-low
    ]


def test_house_number_ranges_from_parsed_text():
    desc = ("Bounded by W. 103rd from and including dwelling at house number 114 to and excluding dwelling "
            "at house number 138; Amsterdam Ave; W. 104th")
    assert B.house_number_ranges(T.parse_sides(desc).sides) == [{"street": "W. 103rd", "low": 114, "high": 138}]


# ---------- GeoJSON files, build report and the build (Requirements 8.1, 8.8, 8.9, 9.1-9.4, 9.6, 9.7, 9.9) ----------
import json
import corners as C

# A 3 x 3 grid per city: streets E 7th/8th/9th St (rows i) x Avenue A/B/C (columns j); node id 100 + 10 i + j.
ORIGIN = {"manhattan": (-73.985, 40.725), "boston": (-71.06, 42.35)}
DX, DY = 0.002, 0.001


def node_ll(city, i, j):
    lon0, lat0 = ORIGIN[city]
    return (round(lat0 + i * DY, 6), round(lon0 + j * DX, 6))


def grid_net(city):
    rows, tlid = [], 1
    xy = lambda i, j: (node_ll(city, i, j)[1], node_ll(city, i, j)[0])
    for i, st in enumerate(("E 7th St", "E 8th St", "E 9th St")):
        for j in range(2):
            rows.append(({"TLID": tlid, "MTFCC": "S1400", "FULLNAME": st, "TNIDF": 100 + 10 * i + j,
                          "TNIDT": 100 + 10 * i + j + 1}, [xy(i, j), xy(i, j + 1)]))
            tlid += 1
    for j, av in enumerate(("Avenue A", "Avenue B", "Avenue C")):
        for i in range(2):
            rows.append(({"TLID": tlid, "MTFCC": "S1400", "FULLNAME": av, "TNIDF": 100 + 10 * i + j,
                          "TNIDT": 100 + 10 * (i + 1) + j}, [xy(i, j), xy(i + 1, j)]))
            tlid += 1
    return T.index_network(rows, [])


SPLIT = ("Bounded by E. 8th from and including dwelling at house number 100 to and including dwelling at house "
         "number {to}; Avenue B; E. 9th; Avenue A")
RECORDS = {
    "manhattan": [  # deliberately not in ED order; 31-9 is listed twice, as Boston lists 15-346
        {"ed": "31-10", "description": "Bounded by E. 7th; Avenue A; E. 8th; Avenue B", "roll": "1"},
        {"ed": "31-239B", "description": SPLIT.format(to=140), "roll": "1"},
        {"ed": "31-9", "description": "Bounded by E. 7th; Avenue B; E. 9th; Avenue C; Nowhere St", "roll": "1"},
        {"ed": "31-100", "description": "N/A", "roll": "2"},
        {"ed": "31-2", "description": "That part of Ward 1 comprising The Grand Hotel in Block 3", "roll": "2"},
        {"ed": "31-239A", "description": SPLIT.format(to=120), "roll": "2"},
        {"ed": "31-5", "description": "Bounded by Hudson River; E. 7th; Avenue A; E. 8th; Avenue B", "roll": "2"},
        {"ed": "31-9", "description": "Bounded by E. 7th; Avenue B; E. 9th; Avenue C; Nowhere St", "roll": "3"},
    ],
    "boston": [
        {"ed": "15-2", "description": "Bounded by City limits; E. 8th; Avenue A", "roll": "9"},
        {"ed": "15-1", "description": "Bounded by E. 7th; Avenue A; E. 8th; Avenue B", "roll": "9"},
    ],
}
EXPECTED = {"manhattan": 7, "boston": 2}   # distinct EDs of the synthetic metadata
ORDER = ["31-2", "31-5", "31-9", "31-10", "31-100", "31-239A", "31-239B"]
OUTCOME = {
    "31-2": ("unresolved", "institution_only"), "31-5": ("approximate", "non_street_boundary_unresolved"),
    "31-9": ("approximate", "street_not_found"), "31-10": ("exact", None),
    "31-100": ("unresolved", "no_boundary_text"), "31-239A": ("exact", None),
    "31-239B": ("approximate", "corner_not_cached"),
    "15-1": ("exact", None), "15-2": ("unresolved", "city_limits_unresolved"),
}


def _corner(city, i, j, d=0.00002):
    lat, lon = node_ll(city, i, j)
    return {"status": "matched", "lat": lat, "lon": lon + d, "matched": "x"}


CACHE = {"100 E. 8TH, NEW YORK, NY": _corner("manhattan", 1, 0), "120 E. 8TH, NEW YORK, NY": _corner("manhattan", 1, 1)}
FIXTURES = [
    ["man01", "NY", "Manhattan", "31-10", "5 E 7th St", "New York, NY"],
    ["bos01", "MA", "Boston", "15-1", "5 E 7th St", "Boston, MA"],
    ["bos02", "MA", "Boston", "15-1", "9 E 7th St", "Boston, MA"],
    ["bos03", "MA", "Boston", "15-2", "1 Avenue A", "Boston, MA"],
]
_IN_15_1 = {"lat": 42.3505, "lon": -71.059}
LEGACY_GEOCODES = {
    "5 E 7th St, Boston, MA": [dict(_IN_15_1, matched="5 E 7TH ST, BOSTON, MA, 02118", pre="e")],
    "9 E 7th St, Boston, MA": [dict(_IN_15_1, matched="9 W 7TH ST, BOSTON, MA, 02118", pre="w")],  # flip only
    "1 Avenue A, Boston, MA": [dict(_IN_15_1, matched="1 AVENUE A, BOSTON, MA", pre="")],
}


class GridSources:
    """The five inputs of build_outlines.build(), from the synthetic grid instead of the local files."""

    def __init__(self, records=RECORDS, geocode_doc=LEGACY_GEOCODES):
        self._records, self._doc = records, geocode_doc

    def records(self, city):
        return [dict(r) for r in self._records[city]]

    def network(self, city):
        return grid_net(city)

    def corner_cache(self):
        return C.CornerCache(CACHE)

    def fixtures(self):
        return [list(r) for r in FIXTURES]

    def geocode_doc(self):
        return self._doc


def run_build(out, cities=("manhattan", "boston"), sources=None, **kw):
    import io
    o, e = io.StringIO(), io.StringIO()
    code = B.build(cities, str(out), sources or GridSources(), kw.pop("expected", EXPECTED), out=o, err=e, **kw)
    return code, o.getvalue(), e.getvalue()


def read(path):
    with open(path, "rb") as f:
        return f.read()


def test_build_writes_one_feature_per_ed_with_the_seven_properties(tmp_path):
    code, _, err = run_build(tmp_path)
    assert code == 0, err
    assert sorted(os.listdir(tmp_path)) == ["boston.geojson", "build_report.json", "manhattan.geojson"]  # no temp dir
    raw = read(tmp_path / "manhattan.geojson")
    fc = json.loads(raw)
    assert [k for k in fc if k != "features"] == ["type", "schema_version", "city", "tiger_vintage",
                                                  "builder_version", "quality_counts"]
    assert (fc["type"], fc["schema_version"], fc["city"], fc["tiger_vintage"]) == ("FeatureCollection", 1, "manhattan", 2024)
    assert fc["builder_version"]
    ids = [f["properties"]["ed"] for f in fc["features"]]
    assert ids == ORDER                               # 8.1: one per distinct ED (31-9 once); 9.6 order
    assert fc["quality_counts"] == {"exact": 2, "approximate": 3, "unresolved": 2}
    for f in fc["features"]:
        p = f["properties"]
        assert tuple(p) == B.PROPERTY_KEYS and p["city"] == "manhattan"
        assert (p["quality"], p["reason"]) == OUTCOME[p["ed"]], p
        assert (f["geometry"] is None) == (p["quality"] == "unresolved")      # the null geometry rule (9.2)
        if f["geometry"]:
            ring = f["geometry"]["coordinates"][0]
            assert f["geometry"]["type"] == "Polygon" and ring[0] == ring[-1] and len(ring) >= 4
            assert all(-74.05 <= lon <= -73.9 and 40.68 <= lat <= 40.89 for lon, lat in ring)  # [lon, lat]
    by = {f["properties"]["ed"]: f["properties"] for f in fc["features"]}
    assert by["31-10"]["sides"] == ["E. 7th", "Avenue A", "E. 8th", "Avenue B"] and by["31-10"]["notes"] == []
    assert by["31-100"]["sides"] == [] and by["31-2"]["house_number_ranges"] == []
    assert by["31-239A"]["house_number_ranges"] == [{"street": "E. 8th", "low": 100, "high": 120}]
    assert "corner 140 E. 8TH, NEW YORK, NY: corner_not_cached" in by["31-239B"]["notes"]
    assert by["31-9"]["notes"][0] == "NARA metadata lists this ED 2 times (rolls 1, 3)"
    assert "side 'Hudson River': non_street_boundary_unresolved" in by["31-5"]["notes"]
    # compact, one Feature per line, UTF-8, LF
    lines = raw.decode("utf-8").split("\n")
    assert b"\r" not in raw and raw.endswith(b"\n]}\n") and len(lines) == len(ids) + 3
    assert lines[0].endswith('"features":[') and all(json.loads(l.rstrip(","))["type"] == "Feature" for l in lines[1:-2])
    assert ": " not in lines[1] and ", " not in lines[0]


def test_build_report_counts_reasons_and_the_boston_fixture_check(tmp_path):
    assert run_build(tmp_path)[0] == 0
    rep = json.loads(read(tmp_path / "build_report.json"))
    man, bos = rep["cities"]["manhattan"], rep["cities"]["boston"]
    assert list(rep["cities"]) == ["manhattan", "boston"]
    assert (man["expected_eds"], man["actual_eds"], man["metadata_records"]) == (7, 7, 8)
    assert man["duplicate_eds"] == [{"ed": "31-9", "records": 2}]
    assert man["quality"] == {"exact": 2, "approximate": 3, "unresolved": 2}
    assert list(man["reasons"]) == list(B.REASON_CODES)                       # all 17, 0 when none
    assert man["reasons"]["corner_not_cached"] == 1 and man["reasons"]["street_vanished"] == 0
    assert sum(man["reasons"].values()) == 5 and man["street_misses"] == [] == bos["street_misses"]
    assert bos["quality"] == {"exact": 1, "approximate": 0, "unresolved": 1}
    assert rep["boston_fixture_check"] == {"count": 1, "of": 3, "summary": "1 of 3",
                                           "not_counted": ["bos02", "bos03"], "no_geocode": ["bos02"]}


def test_report_and_files_have_no_run_dependent_values(tmp_path):
    """9.4 and 9.5: two builds into different dirs, from metadata in a different order, give the same bytes."""
    shuffled = {c: list(reversed(rs)) for c, rs in RECORDS.items()}
    assert run_build(tmp_path / "a")[0] == 0
    assert run_build(tmp_path / "b", sources=GridSources(records=shuffled))[0] == 0
    for name in ("manhattan.geojson", "boston.geojson", "build_report.json"):
        assert read(tmp_path / "a" / name) == read(tmp_path / "b" / name), name
    text = read(tmp_path / "a" / "build_report.json").decode("utf-8")
    assert str(tmp_path) not in text and os.path.expanduser("~") not in text
    assert list(B._run_dependent(json.loads(text), [str(tmp_path)])) == []
    # the check itself catches a timestamp or a path
    assert list(B._run_dependent({"built": "2026-11-23T10:00:00Z"}, []))
    assert list(B._run_dependent({"x": [str(tmp_path / "a")]}, [str(tmp_path)]))
    assert list(B._run_dependent({"build_time": 3}, []))


def test_failed_output_check_leaves_the_old_files_unchanged(tmp_path):
    """9.9: a 9.7 failure (size limit forced down) exits 4, names file and criterion, and replaces nothing."""
    old = {n: f"old {n}\n".encode() for n in ("manhattan.geojson", "boston.geojson", "build_report.json")}
    for n, b in old.items():
        (tmp_path / n).write_bytes(b)
    code, _, err = run_build(tmp_path, max_bytes=500)
    assert code == B.INVALID_EXIT == 4
    assert "manhattan.geojson: violates Requirement 9.7" in err and "boston.geojson: violates Requirement 9.7" in err
    assert {n: read(tmp_path / n) for n in old} == old
    assert sorted(os.listdir(tmp_path)) == sorted(old)  # temp dir removed


def test_ed_count_mismatch_still_writes_everything_and_exits_3(tmp_path):
    """8.9: e.g. Boston's metadata has 1,307 distinct EDs for the expected 1,308."""
    code, _, err = run_build(tmp_path, expected={"manhattan": 8, "boston": 2})
    assert code == B.COUNT_EXIT == 3
    assert "manhattan expected 8 EDs, the NARA metadata has 7 distinct EDs" in err
    rep = json.loads(read(tmp_path / "build_report.json"))
    assert (rep["cities"]["manhattan"]["expected_eds"], rep["cities"]["manhattan"]["actual_eds"]) == (8, 7)
    assert len(json.loads(read(tmp_path / "manhattan.geojson"))["features"]) == 7


def test_single_city_build_has_no_fixture_check(tmp_path):
    assert run_build(tmp_path, cities=("manhattan",))[0] == 0
    assert sorted(os.listdir(tmp_path)) == ["build_report.json", "manhattan.geojson"]
    rep = json.loads(read(tmp_path / "build_report.json"))
    assert list(rep["cities"]) == ["manhattan"] and rep["boston_fixture_check"] is None


def _mutate(fc, how):
    f = fc["features"][3]  # 31-10, exact
    if how == "swap":
        f["geometry"]["coordinates"][0] = [[lat, lon] for lon, lat in f["geometry"]["coordinates"][0]]
    elif how == "order":
        fc["features"][0], fc["features"][1] = fc["features"][1], fc["features"][0]
    elif how == "property":
        del f["properties"]["notes"]
    elif how == "counts":
        fc["quality_counts"]["exact"] += 1
    elif how == "duplicate":
        fc["features"].append(f)
    elif how == "decimals":
        f["geometry"]["coordinates"][0][1][0] += 1e-7
    elif how == "null_geometry":
        f["geometry"] = None
    return fc


@pytest.mark.parametrize("how,criterion", [("swap", "9.1"), ("order", "9.6"), ("property", "9.2"), ("counts", "9.3"),
                                           ("duplicate", "9.1"), ("decimals", "9.6"), ("null_geometry", "9.2")])
def test_validate_city_file_names_the_violated_criterion(tmp_path, how, criterion):
    assert run_build(tmp_path, cities=("manhattan",))[0] == 0
    path = tmp_path / "manhattan.geojson"
    assert B.validate_city_file(str(path), "manhattan", ORDER) == []
    path.write_text(B.dumps_collection(_mutate(json.loads(read(path)), how)), encoding="utf-8")
    probs = B.validate_city_file(str(path), "manhattan", ORDER)
    assert probs and criterion in {p.criterion for p in probs}, probs
    assert str(probs[0]).startswith("manhattan.geojson: violates Requirement ")


def test_boston_fixture_check_reads_the_new_geocode_cache_shape():
    feats = [B.make_feature("15-1", "boston", T.parse_sides(RECORDS["boston"][1]["description"]),
                            B.classify(None, [], [node_ll("boston", 0, 0), node_ll("boston", 1, 0),
                                                  node_ll("boston", 1, 1), node_ll("boston", 0, 1)], "boston"))]
    entry = lambda street, pre: {"kind": "geographies", "v": 1,
                                 "request": {"street": street, "city": "Boston", "state": "MA", "zip": None},
                                 "matches": [dict(_IN_15_1, matched="", zip="02118", pre=pre, side_point=None)]}
    doc = {"schema_version": 2, "entries": {"5 E 7TH ST|BOSTON|MA|": entry("5 E 7th St", "e"),
                                            "9 E 7TH ST|BOSTON|MA|": entry("9 E 7th St", "")}}
    got = B.boston_fixture_check(feats, FIXTURES, doc)
    assert got == {"count": 2, "of": 3, "summary": "2 of 3", "not_counted": ["bos03"], "no_geocode": ["bos03"]}
    assert B.boston_fixture_check(feats, FIXTURES, None)["no_geocode"] == ["bos01", "bos02", "bos03"]


def test_side_kinds_and_type_tolerant_street_lookup():
    assert [B.side_kind(n) for n in ("City limits", "Borough limit", "New York New Haven & Hartford Railroad",
                                     "Hudson River", "Ward line", "Franklin Park boundary line", "River St",
                                     "Railroad Ave", "Rivington", "W. 103rd")] == \
        ["city_limits", "city_limits", "rail", "water", "landmark", "landmark", "street", "street", "street", "street"]
    n = grid_net("manhattan")
    nodes, keys = B.street_nodes(n, "E. 7th")
    assert nodes == {100, 101, 102} and keys == [("e", "7th", "st")]
    assert B.street_nodes(n, "W. 7th")[0] == set() and B.street_nodes(n, "E. 7th Ave")[0] == set()


def test_ed_sort_key():
    ids = ["31-239B", "31-1450", "31-239A", "31-239", "15-346", "31-2", "x"]
    assert sorted(ids, key=B.ed_sort_key) == ["15-346", "31-2", "31-239", "31-239A", "31-239B", "31-1450", "x"]


# ---------- Property 16: outline file invariants and byte-identical output ----------
# Feature: district-resolver, Property 16: Outline file invariants and byte-identical output
# **Validates: Requirements 8.1, 9.1, 9.2, 9.3, 9.5, 9.6**
import copy, re, tempfile
from collections import Counter
from types import SimpleNamespace
from hypothesis import given, settings, strategies as st

SEVEN = ("ed", "city", "quality", "reason", "sides", "house_number_ranges", "notes")  # Requirement 9.2, literally
# ED IDs shaped like the NARA metadata (31-1450, 15-346, 31-239B; no leading zeros in ny.json or ma.json).
# Small ranges are drawn often so that IDs share a prefix and number and differ only in the suffix
# (31-239 < 31-239A < 31-239B) or compare differently as text and as integers (31-9 < 31-10).
ED_IDS = st.builds("{}-{}{}".format, st.one_of(st.sampled_from([15, 31]), st.integers(1, 99)),
                   st.one_of(st.integers(1, 4), st.integers(1, 3000)),
                   st.sampled_from(["", "", "A", "B", "C", "F", "AB"]))
# Free text with non-ASCII, quotes, backslashes, control characters and newlines (U+FFFD occurs in real metadata)
TEXT = st.text(st.characters(exclude_categories=("Cs",)), min_size=1, max_size=12)
HOUSE = st.one_of(st.none(), st.from_regex(r"[1-9][0-9]{0,3}[A-C]?", fullmatch=True))
SIDES = st.lists(st.fixed_dictionaries({"name": TEXT, "from": HOUSE, "to": HOUSE}), max_size=4)
SIDE_CODES = [c for c in B.REASON_CODES if c not in B.BOUNDARY_TEXT_REASONS]


def independent_ed_key(ed):
    """Requirement 9.6 restated: integer before the hyphen, integer after it, then the rest by code point."""
    a, b, rest = re.fullmatch(r"(\d+)-(\d+)(.*)", ed).groups()
    return int(a), int(b), rest


@st.composite
def city_outcomes(draw):
    """A city and Features for 1 to 20 distinct EDs, each from a generated classify() outcome: every
    Quality_Flag, every Reason_Code path, corners anywhere in (or just outside) the city bbox."""
    city = draw(st.sampled_from(B.CITY_ORDER))
    x0, y0, x1, y1 = B.CITY_BBOX[city]
    inside = st.tuples(st.floats(y0, y1), st.floats(x0, x1))
    outside = st.tuples(st.floats(y0 - 0.01, y1 + 0.01), st.floats(x0 - 0.01, x1 + 0.01))
    corner = st.one_of(inside, inside, inside, outside)

    @st.composite
    def block(draw):  # a city block's 4 corners in either winding, from any start corner: the `exact` path
        lat, lon = draw(st.floats(y0 + 0.01, y1 - 0.01)), draw(st.floats(x0 + 0.01, x1 - 0.01))
        dy, dx = draw(st.floats(0.0003, 0.003)), draw(st.floats(0.0003, 0.003))
        ring = [(lat + dy, lon - dx), (lat + dy, lon + dx), (lat - dy, lon + dx), (lat - dy, lon - dx)]
        k = draw(st.integers(0, 3))
        ring = ring[k:] + ring[:k]
        return ring[::-1] if draw(st.booleans()) else ring

    corner_lists = st.one_of(block(), block(), st.lists(corner, max_size=2),
                             st.lists(corner, min_size=3, max_size=6), st.lists(inside, min_size=3, max_size=6))
    codes = st.one_of(st.just([]), st.lists(st.sampled_from(SIDE_CODES), min_size=1, max_size=2))
    feats = []
    for ed in draw(st.lists(ED_IDS, min_size=1, max_size=20, unique=True)):
        parse_reason = draw(st.sampled_from([None] * 6 + ["no_boundary_text", "institution_only",
                                                          "no_streets_parsed"]))
        outline = B.classify(parse_reason, draw(codes), draw(corner_lists), city)
        feats.append(B.make_feature(ed, city, SimpleNamespace(sides=draw(SIDES)), outline,
                                    draw(st.lists(TEXT, max_size=2))))
    return city, feats


@settings(max_examples=60, deadline=None)
@given(case=city_outcomes(), data=st.data())
def test_property16_writer_invariants_and_byte_identical_output(case, data):
    city, feats = case
    first = copy.deepcopy(data.draw(st.permutations(feats), label="first order"))
    second = copy.deepcopy(data.draw(st.permutations(feats), label="second order"))
    text = B.dumps_collection(B.feature_collection(city, first))
    assert text == B.dumps_collection(B.feature_collection(city, second))           # 9.5, any input order
    ids_in = [f["properties"]["ed"] for f in feats]
    with tempfile.TemporaryDirectory() as d:
        pa, pb = os.path.join(d, B.city_file(city)), os.path.join(d, "again.geojson")
        B._write(pa, text)
        B._write(pb, B.dumps_collection(B.feature_collection(city, second)))
        raw = read(pa)
        assert raw == read(pb) == text.encode("utf-8")                              # 9.5: bytes, UTF-8
        assert b"\r" not in raw and raw.endswith(b"\n]}\n")                          # 9.5: LF
        assert B.validate_city_file(pa, city, ids_in) == []                         # the builder's own 9.9 check
    doc = json.loads(raw.decode("utf-8"))
    want = sorted(feats, key=lambda f: independent_ed_key(f["properties"]["ed"]))
    assert doc["features"] == json.loads(json.dumps(want))                          # 8.1 one per ED, 9.6 order
    assert len(doc["features"]) == len(set(ids_in)) == len(ids_in)
    assert (doc["type"], doc["city"], doc["tiger_vintage"]) == ("FeatureCollection", city, 2024)     # 9.3
    assert isinstance(doc["schema_version"], int) and doc["schema_version"] > 0
    assert isinstance(doc["builder_version"], str) and doc["builder_version"].strip()
    assert doc["quality_counts"] == {q: Counter(f["properties"]["quality"] for f in doc["features"])[q]
                                     for q in ("exact", "approximate", "unresolved")}
    x0, y0, x1, y1 = B.CITY_BBOX[city]
    for f in doc["features"]:
        p, g = f["properties"], f["geometry"]
        assert f["type"] == "Feature" and tuple(p) == SEVEN and p["city"] == city   # 9.2
        assert (g is None) == (p["quality"] == "unresolved")
        if g is not None:
            assert g["type"] == "Polygon" and len(g["coordinates"]) == 1
            for lon, lat in g["coordinates"][0]:                                     # 9.1 [lon, lat]
                assert x0 <= lon <= x1 and y0 <= lat <= y1
                for v in (lon, lat):                                                 # 9.6: at most 6 decimals
                    assert round(v, 6) == v and re.fullmatch(r"-?\d+(\.\d{1,6})?", json.dumps(v)), v
    lines = raw.decode("utf-8").split("\n")                                          # one Feature per line
    assert len(lines) == len(feats) + 3 and lines[-2:] == ["]}", ""]
    assert [json.loads(l.rstrip(",")) for l in lines[1:-2]] == doc["features"]


@settings(max_examples=10, deadline=None)
@given(records=st.fixed_dictionaries({c: st.permutations(rs) for c, rs in RECORDS.items()}),
       geocodes=st.permutations(list(LEGACY_GEOCODES.items())))
def test_property16_build_is_byte_identical_for_any_metadata_order(records, geocodes):
    """9.5 end to end: the whole build (both cities, the duplicate 31-9 record, the fixture check) from the
    metadata and Geocode_Cache in any order, into differently named dirs, gives the same three files."""
    with tempfile.TemporaryDirectory() as d:
        a, b = os.path.join(d, "a"), os.path.join(d, "second", "b")
        assert run_build(a)[0] == 0
        code, _, err = run_build(b, sources=GridSources(records=records, geocode_doc=dict(geocodes)))
        assert code == 0, err
        for name in ("manhattan.geojson", "boston.geojson", "build_report.json"):
            assert read(os.path.join(a, name)) == read(os.path.join(b, name)), name


# ---------- street-named rail and water, near-miss corners, aliases in street lookups (3.3, 4.12, 5.3, 5.4) ----------
import ref_data
import corners as CR

BLK = {"c00": (40.7250, -73.9850), "c01": (40.7250, -73.9830), "c11": (40.7265, -73.9830),
       "c10": (40.7265, -73.9850)}   # one block, about 170 m x 165 m
M_PER_DEG_LAT = 111194.93


def north_of(p, metres):
    return (round(p[0] + metres / M_PER_DEG_LAT, 6), p[1])


def lonlat(p):
    return (p[1], p[0])


def make_net(rows):
    """rows: (TLID, MTFCC, FULLNAME, TNIDF, TNIDT, [(lat, lon), ...])."""
    return T.index_network([({"TLID": t, "MTFCC": m, "FULLNAME": n, "TNIDF": a, "TNIDT": b},
                             [lonlat(p) for p in pts]) for t, m, n, a, b, pts in rows], [])


def test_street_named_rail_and_water_edges_join_street_lookups():
    """TIGER codes the uptown Park Ave viaduct R1011 with FULLNAME 'Park Ave'; 'E 106th x Park Ave' needs it."""
    n = make_net([
        (1, "S1400", "E 106th St", 10, 11, [BLK["c00"], BLK["c01"]]),
        (2, "S1400", "Park Ave", 20, 21, [north_of(BLK["c11"], 900), north_of(BLK["c11"], 800)]),   # S-class stops short
        (3, "R1011", "Park Ave", 11, 30, [BLK["c01"], BLK["c11"]]),                                  # the viaduct
        (4, "R1011", "New York Central R.R.", 31, 32, [BLK["c10"], BLK["c11"]]),
        (5, "H3010", "East River", 33, 34, [BLK["c10"], BLK["c00"]]),
        (6, "H3010", "Harlem River Dr", 35, 36, [BLK["c00"], BLK["c11"]]),
    ])
    nodes, keys = B.street_nodes(n, "Park Ave")
    assert nodes == {20, 21, 11, 30} and keys == [("", "park", "ave")]
    assert n.street_lookup("Park Ave") == {20, 21}                      # the S-class index itself is unchanged
    c = CR.intersection_corner(B.street_nodes(n, "E. 106th")[0], nodes, n.node_xy)
    assert (c.reason, c.tnid) == (None, 11)                             # exact, not a near miss
    assert B.street_nodes(n, "Park")[0] == nodes                        # NARA omits the type
    assert B.street_nodes(n, "Harlem River Dr")[0] == {35, 36}          # a street-named H edge, by the same rule


def test_railroads_and_water_named_as_such_stay_out_of_street_lookups():
    n = make_net([
        (3, "R1011", "Park Ave", 11, 30, [BLK["c01"], BLK["c11"]]),
        (4, "R1011", "New York Central R.R.", 31, 32, [BLK["c10"], BLK["c11"]]),
        (5, "H3010", "East River", 33, 34, [BLK["c10"], BLK["c00"]]),
    ])
    for name, kind in (("New York Central R.R.", "rail"), ("East River", "water")):
        assert B.side_kind(name) == kind and B.street_nodes(n, name)[0] == set()
    assert n.rail_nodes("New York Central R.R.") == {31, 32} and n.water_nodes("East River") == {33, 34}
    assert {e.tnid_a for e in n.rail} == {11, 31}                       # Park Ave is still in the rail collection
    assert set(n.street_line) == {("", "park", "ave")}


def test_street_named_line_edges_do_not_cross_directions():
    n = make_net([(3, "R1011", "Park Ave", 11, 30, [BLK["c01"], BLK["c11"]])])
    assert B.street_nodes(n, "Park Ave S")[0] == set() and B.street_nodes(n, "E. Park Ave")[0] == set()


def square_net(gap_m):
    """E 7th St, Avenue B, E 8th St and Avenue A around BLK. Avenue A ends gap_m short of E 7th St (node 5 is
    gap_m north of node 1; with no gap it ends at node 1), so its corner with E 7th St is the only one that is not a shared node."""
    return make_net([
        (1, "S1400", "E 7th St", 1, 2, [BLK["c00"], BLK["c01"]]),
        (2, "S1400", "Avenue B", 2, 3, [BLK["c01"], BLK["c11"]]),
        (3, "S1400", "E 8th St", 3, 4, [BLK["c11"], BLK["c10"]]),
        (4, "S1400", "Avenue A", 4, 5 if gap_m else 1, [BLK["c10"], north_of(BLK["c00"], gap_m)]),
    ])


BLOCK = "Bounded by E. 7th; Avenue B; E. 8th; Avenue A"
NOCACHE = CR.CornerCache({})


def test_near_miss_corner_makes_the_ed_approximate_never_exact():
    o = B.build_ed(T.parse_sides(BLOCK), square_net(20), NOCACHE, "manhattan")
    assert (o.quality, o.reason) == ("approximate", "corner_near_miss") and o.geometry is not None
    assert any("corner_near_miss (20.0 m)" in n and "E. 7th" in n and "Avenue A" in n for n in o.notes)
    ring = o.geometry["coordinates"][0]
    mid = north_of(BLK["c00"], 10)                                      # the midpoint of nodes 1 and 5
    assert [round(mid[1], 6), round(mid[0], 5)] in [[x, round(y, 5)] for x, y in ring]


def test_no_gap_is_exact_and_a_gap_over_150_m_is_corner_no_intersection():
    exact = B.build_ed(T.parse_sides(BLOCK), square_net(0.0), NOCACHE, "manhattan")
    assert (exact.quality, exact.reason) == ("exact", None)
    far = B.build_ed(T.parse_sides(BLOCK), square_net(160), NOCACHE, "manhattan")
    assert (far.quality, far.reason) == ("approximate", "corner_no_intersection")
    assert not any("corner_near_miss" in n for n in far.notes)


def test_near_miss_keeps_an_earlier_reason():
    o = B.build_ed(T.parse_sides("Bounded by Nowhere St; E. 7th; Avenue B; E. 8th; Avenue A"), square_net(20),
                   NOCACHE, "manhattan")
    assert (o.quality, o.reason) == ("approximate", "street_not_found")
    assert any("corner_near_miss" in n for n in o.notes)


def test_near_miss_with_too_few_corners_is_unresolved_with_that_reason():
    n = make_net([(1, "S1400", "E 7th St", 1, 2, [BLK["c00"], BLK["c01"]]),
                  (2, "S1400", "Avenue B", 3, 4, [north_of(BLK["c01"], 30), BLK["c11"]])])
    o = B.build_ed(T.parse_sides("Bounded by E. 7th; Avenue B"), n, NOCACHE, "manhattan")
    assert (o.quality, o.reason, o.geometry) == ("unresolved", "corner_near_miss", None)


def write_aliases(tmp_path, doc):
    p = tmp_path / "aliases.json"
    p.write_text(json.dumps({"schema_version": 1, "cities": doc}), encoding="utf-8")
    return ref_data.load_aliases(str(p))


ALIAS_DOC = {
    "manhattan": [{"old": "4th Ave", "new": "Park Ave S", "source": "renamed 1959"}],
    "boston": [{"old": "Colon St", "vanished": True, "source": "not in TIGER"}],
}


def test_alias_lookup_is_the_union_of_the_old_and_the_modern_key(tmp_path):
    al = write_aliases(tmp_path, ALIAS_DOC)["manhattan"]
    n = make_net([
        (1, "S1400", "Park Ave S", 1, 2, [BLK["c00"], BLK["c01"]]),
        (2, "S1400", "4th Ave", 2, 3, [BLK["c01"], BLK["c11"]]),         # node 2 is under both keys
        (3, "S1400", "Park Ave", 7, 8, [BLK["c10"], BLK["c11"]]),         # another street: no direction
    ])
    for name in ("4th Ave", "4th", "Park Ave S", "S. Park Ave"):
        nodes, keys = B.street_nodes(n, name, al)
        assert nodes == {1, 2, 3} and keys == [("", "4th", "ave"), ("s", "park", "ave")], name
    assert B.street_nodes(n, "4th Ave")[0] == {2, 3} and B.street_nodes(n, "Park Ave S")[0] == {1, 2}
    assert B.street_nodes(n, "Park Ave", al)[0] == {7, 8}               # unrelated key, no alias applies


def test_alias_finds_a_street_that_only_has_its_modern_name(tmp_path):
    al = write_aliases(tmp_path, ALIAS_DOC)["manhattan"]
    n = make_net([(1, "S1400", "Park Ave S", 1, 2, [BLK["c00"], BLK["c01"]])])
    assert B.street_nodes(n, "4th Ave")[0] == set()
    assert B.street_nodes(n, "4th Ave", al)[0] == {1, 2}


def test_alias_lookup_includes_the_street_named_line_edges(tmp_path):
    al = write_aliases(tmp_path, {"manhattan": [{"old": "4th Ave", "new": "Park Ave", "source": "x"}]})["manhattan"]
    n = make_net([(1, "S1400", "4th Ave", 1, 2, [BLK["c00"], BLK["c01"]]),
                  (2, "R1011", "Park Ave", 2, 3, [BLK["c01"], BLK["c11"]])])
    assert B.street_nodes(n, "4th Ave", al)[0] == {1, 2, 3}


def test_aliases_apply_per_city_and_are_optional(tmp_path):
    table = write_aliases(tmp_path, ALIAS_DOC)
    n = make_net([(1, "S1400", "Park Ave S", 1, 2, [BLK["c00"], BLK["c01"]])])
    assert B.street_nodes(n, "4th Ave", table["boston"])[0] == set()
    assert B.alias_entries(table["manhattan"], "Park Ave N") == []        # direction must be equal
    assert B.alias_entries(table["manhattan"], "4th St") == []            # so must a given street type
    assert B.alias_entries(None, "4th Ave") == [] and B.street_nodes(n, "4th Ave", None)[0] == set()


def test_vanished_alias_gives_street_vanished_once_and_the_ed_continues(tmp_path):
    al = write_aliases(tmp_path, ALIAS_DOC)["boston"]
    n = square_net(0.0)
    assert B.vanished_alias(al, "Colon St").vanished and B.vanished_alias(al, "Colon").old == "Colon St"
    assert B.vanished_alias(al, "E. 7th") is None
    desc = "Bounded by Colon St; E. 7th; Avenue B; E. 8th; Avenue A; Colon"
    parse = T.parse_sides(desc)
    o = B.build_ed(parse, n, NOCACHE, "manhattan", al)
    assert o.reason == "street_vanished" and o.quality == "approximate"    # built from the 4 remaining Sides
    assert sum("street_vanished" in x for x in o.notes) == 1
    assert not any("street_not_found" in x for x in o.notes)
    nv = B.build_ed(parse, n, NOCACHE, "manhattan")                        # without the table it is a plain miss
    assert nv.reason == "street_not_found"


class AliasSources(GridSources):
    def __init__(self, table=None, error=None):
        super().__init__()
        self._table, self._error = table or {}, error

    def aliases(self):
        if self._error:
            raise self._error
        return self._table


def test_build_passes_the_city_aliases_and_aborts_on_a_bad_table(tmp_path):
    bad = ref_data.AliasTableError("data/ref/aliases.json: file is missing")
    out = tmp_path / "out"
    with pytest.raises(ref_data.AliasTableError):
        run_build(out, sources=AliasSources(error=bad))
    assert not out.exists() or os.listdir(out) == []                      # nothing written (5.6)
    al = write_aliases(tmp_path, {"manhattan": [{"old": "Nowhere St", "vanished": True, "source": "x"}]})
    code, _, err = run_build(out, sources=AliasSources(al))
    assert code == 0, err
    feats = {f["properties"]["ed"]: f["properties"] for f in json.loads(read(out / "manhattan.geojson"))["features"]}
    assert feats["31-9"]["reason"] == "street_vanished"                  # was street_not_found without the table


def test_committed_alias_table_loads_for_the_real_sources():
    table = B.LocalSources().aliases()
    assert {"manhattan", "boston"} <= set(table)
    assert any(e.old == "4th Ave" and e.new == "Park Ave S" for e in table["manhattan"])
