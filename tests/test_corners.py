"""Corner resolution and the offline Corner_Cache (design 1.7, 1.8; Requirement 4). Offline, synthetic data."""
import json, os, socket
import pytest
import corners as C
import migrate_corner_cache as M
import tiger2 as T

NY = ("New York", "NY")


@pytest.fixture
def no_network(monkeypatch):
    """Socket guard: any connection attempt is recorded and fails the call."""
    attempts = []

    def blocked(*a, **k):
        attempts.append(a)
        raise OSError("network blocked by test")

    monkeypatch.setattr(socket.socket, "connect", blocked)
    monkeypatch.setattr(socket, "create_connection", blocked)
    monkeypatch.setattr(socket, "getaddrinfo", blocked)
    return attempts


def side(name, frm=None, to=None):
    return {"name": name, "from": frm, "to": to, "from_kw": frm and "including", "to_kw": to and "including"}


CACHE = C.CornerCache({
    "160 E. 103RD, NEW YORK, NY": {"status": "matched", "lat": 40.790412, "lon": -73.947388,
                                   "matched": "160 E 103RD ST, NEW YORK, NY, 10029"},
    "118 W. 103RD, NEW YORK, NY": {"status": "direction_flip", "matched": "118 E 103RD ST, NEW YORK, NY, 10029"},
    "62 E. 7TH, NEW YORK, NY": {"status": "no_match"},
    "45A W. 9TH, NEW YORK, NY": {"status": "failed", "error": "timeout after 3 retries"},
})
# node id -> (lat, lon); a 3 x 3 grid of avenue/street crossings about 100 m apart
XY = {1: (40.7900, -73.9500), 2: (40.7900, -73.9490), 3: (40.7910, -73.9500),
      4: (40.7910, -73.9490), 5: (40.8000, -73.9400), 6: (40.7800, -73.9600)}


# ---------- key (4.4) ----------
@pytest.mark.parametrize("parts, key", [
    (("160", "E. 103rd", "New York", "NY"), "160 E. 103RD, NEW YORK, NY"),
    ((" 45a ", "  W.   9th ", " New  York ", "ny "), "45A W. 9TH, NEW YORK, NY"),
    ((62, "Saint Marks Pl", "Boston", "MA"), "62 SAINT MARKS PL, BOSTON, MA"),
])
def test_cache_key_format(parts, key):
    assert C.cache_key(*parts) == key


def test_cache_key_equals_prototype_lookup_string():
    hn, name, cityst = "160", "E. 103rd", "New York, NY"
    assert C.cache_key(hn, name, *NY) == C.normalize_key(f"{hn} {name}, {cityst}")


# ---------- cache lookups (4.2, 4.6, 4.7) ----------
@pytest.mark.parametrize("hn, street, point, reason", [
    ("160", "E. 103rd", (40.790412, -73.947388), None),
    ("118", "W. 103rd", None, "direction_flip"),
    ("62", "E. 7th", None, "corner_geocode_failed"),
    ("45A", "W. 9th", None, "corner_geocode_failed"),
])
def test_cache_hits_use_entry_and_make_no_network_calls(no_network, hn, street, point, reason):
    c = C.split_point_corner(CACHE, hn, street, *NY)
    assert (c.point, c.reason) == (point, reason)
    assert no_network == []


def test_offline_miss_is_corner_not_cached(no_network):
    c = C.split_point_corner(CACHE, "200", "E. 103rd", *NY)
    assert c.point is None and c.reason == "corner_not_cached" and c.source == "200 E. 103RD, NEW YORK, NY"
    assert no_network == []


def test_split_point_corners_of_an_ed_come_from_the_cache(no_network):
    # E 103rd from 160 to ...; Lexington meets E 103rd at node 2; Lexington x 3rd Ave at node 4
    sides = [side("E. 103rd", to="160"), side("Lexington Ave"), side("3rd Ave")]
    out = C.resolve_corners(sides, [{1, 2}, {2, 4}, {4, 1}], CACHE, XY, *NY)
    assert [c.point for c in out] == [(40.790412, -73.947388), XY[4], XY[1]]
    assert no_network == []


def test_missing_cache_file_is_empty(tmp_path):
    assert len(C.CornerCache.load(str(tmp_path / "none.json"))) == 0


@pytest.mark.parametrize("doc", [
    {"schema_version": 2, "entries": {}},
    {"schema_version": 1, "entries": {"1 A ST, BOSTON, MA": {"status": "maybe"}}},
    {"schema_version": 1, "entries": {"1 A ST, BOSTON, MA": {"status": "matched", "lat": None, "lon": 1.0}}},
])
def test_malformed_cache_names_the_file(tmp_path, doc):
    p = tmp_path / "corner_cache.json"
    p.write_text(json.dumps(doc))
    with pytest.raises(C.CornerCacheError, match="corner_cache.json"):
        C.CornerCache.load(str(p))


# ---------- intersections (4.1, 4.9) ----------
def test_single_shared_node_is_the_corner():
    c = C.intersection_corner({1, 2}, {2, 3}, XY)
    assert (c.point, c.tnid, c.reason) == (XY[2], 2, None)


def test_no_shared_node_is_corner_no_intersection_and_the_rest_continue():
    sides = [side("E 7th St"), side("Avenue A"), side("E 8th St"), side("1st Ave")]
    out = C.resolve_corners(sides, [{1, 2}, {5, 6}, {3, 4}, {4, 1}], CACHE, XY, *NY)
    assert [c.reason for c in out] == ["corner_no_intersection", "corner_no_intersection", None, None]
    assert [c.tnid for c in out] == [None, None, 4, 1]


# ---------- near-miss corners (4.12) ----------
M_PER_DEG_LAT = 111194.93  # radians(1) * EARTH_RADIUS_M


def north_of(p, metres):
    """A point `metres` due north of p."""
    return (round(p[0] + metres / M_PER_DEG_LAT, 7), p[1])


def test_near_miss_uses_the_midpoint_of_the_closest_nodes():
    base = (40.7900, -73.9500)
    xy = {1: base, 2: north_of(base, 15.7), 3: north_of(base, 400), 4: north_of(base, 900)}
    c = C.intersection_corner({1, 4}, {2, 3}, xy, "a x b")
    assert c.reason == "corner_near_miss" and c.resolved and c.tnid is None and c.candidates == ()
    assert c.point == pytest.approx(((xy[1][0] + xy[2][0]) / 2, base[1]), abs=1e-9)
    assert c.gap_m == pytest.approx(15.7, abs=0.2) and c.source == "a x b"


def test_near_miss_limit_is_150_m():
    base = (40.7900, -73.9500)
    xy = {1: base, 2: north_of(base, 149.5), 3: north_of(base, 150.5)}
    assert C.NEAR_MISS_M == 150
    near = C.intersection_corner({1}, {2}, xy)
    far = C.intersection_corner({1}, {3}, xy)
    assert (near.reason, near.resolved) == ("corner_near_miss", True)
    assert (far.reason, far.resolved, far.gap_m) == ("corner_no_intersection", False, None)


def test_a_shared_node_beats_a_nearer_pair_and_has_no_reason():
    base = (40.7900, -73.9500)
    xy = {1: base, 2: north_of(base, 5), 3: north_of(base, 60)}
    c = C.intersection_corner({1, 3}, {2, 3}, xy)
    assert (c.point, c.tnid, c.reason) == (xy[3], 3, None)


def test_near_miss_closest_pair_is_deterministic_and_ties_take_lowest_ids():
    base = (40.7900, -73.9500)
    east = (base[0], base[1] + 0.0002)
    xy = {5: base, 6: base, 9: north_of(base, 30), 7: north_of(east, 30)}
    assert C.closest_pair({5, 6}, {7, 9}, xy, 150) == C.closest_pair({6, 5}, {9, 7}, xy, 150)
    d, a, b = C.closest_pair({5, 6}, {9}, xy, 150)
    assert (a, b) == (5, 9) and d == pytest.approx(30, abs=0.1)
    assert C.closest_pair(set(), {9}, xy, 150) is None and C.closest_pair({5}, set(), xy, 150) is None


def test_near_miss_found_across_grid_cells():
    """Nodes on either side of a grid-cell border (and far from the first node of the set) are still paired."""
    base = (40.7900, -73.9500)
    xy = {n: north_of(base, 1000 * n) for n in range(1, 40)}
    xy[100], xy[101] = north_of(base, 20500), north_of(base, 20600)
    assert C.closest_pair(set(range(1, 40)) | {100}, {101}, xy, 150)[1:] == (100, 101)


def test_near_miss_in_resolve_corners_and_not_a_centroid_input():
    base = (40.7900, -73.9500)
    xy = {1: base, 2: north_of(base, 40), 3: (40.7910, -73.9490), 4: (40.7910, -73.9480)}
    sides = [side("E 7th St"), side("Avenue A")]
    out = C.resolve_corners(sides, [{1}, {2}], CACHE, xy, *NY)   # two Sides meet at one corner only
    assert [c.reason for c in out] == ["corner_near_miss"]
    # a near-miss midpoint is not an unambiguous corner (4.8), so a multi-node corner next to it stays ambiguous
    out = C.choose_nodes([out[0], C.Corner(candidates=(3, 4))], xy)
    assert out[1].reason == "corner_ambiguous" and out[1].point is None


# ---------- node choice (4.8, 4.11) ----------
def test_multi_node_corner_takes_node_nearest_the_centroid():
    # corners: {1} and {2} are unambiguous; the third has nodes 5 (far) and 3 (near)
    out = C.choose_nodes([C.Corner(XY[1], 1), C.Corner(XY[2], 2), C.Corner(candidates=(3, 5))], XY)
    assert out[2].tnid == 3 and out[2].point == XY[3]


def test_equal_distance_tie_takes_lowest_tnid():
    xy = {10: (40.0, -73.0), 7: (40.0, -73.5), 9: (40.0, -72.5)}  # 7 and 9 mirror each other exactly
    out = C.choose_nodes([C.Corner(xy[10], 10), C.Corner(candidates=(9, 7))], xy)
    assert out[1].tnid == 7


def test_no_unambiguous_corner_is_corner_ambiguous():
    out = C.choose_nodes([C.Corner(candidates=(1, 2)), C.Corner(candidates=(3, 4)),
                          C.Corner(reason="corner_not_cached")], XY)
    assert [c.reason for c in out] == ["corner_ambiguous", "corner_ambiguous", "corner_not_cached"]
    assert all(c.point is None and c.tnid is None for c in out)


# ---------- migration ----------
OLD = {
    "160 E. 103rd, New York, NY": [{"lat": 40.79, "lon": -73.94, "matched": "160 E 103RD ST, NEW YORK, NY, 10029",
                                    "pre": "e"}],
    "118 W. 103rd, New York, NY": [{"lat": 40.79, "lon": -73.95, "matched": "118 E 103RD ST, NEW YORK, NY, 10029",
                                    "pre": "e"}],
    "62 E. 7th, New York, NY": [],
    "211 W. 111th, New York, NY": [  # first match flips; the second is kept
        {"lat": 40.80, "lon": -73.95, "matched": "211 E 111TH ST, NEW YORK, NY, 10029", "pre": "e"},
        {"lat": 40.81, "lon": -73.96, "matched": "211 W 111TH ST, NEW YORK, NY, 10026", "pre": "w"}],
    "38 N. 10th, New York, NY": [  # N is not an E/W request: no flip check
        {"lat": 40.74, "lon": -74.00, "matched": "38 10TH AVE, NEW YORK, NY, 10011", "pre": ""}],
    "5 Bad St, Boston, MA": {"lat": 1},
}


def test_migration_of_a_small_sample():
    entries, counts, skipped = M.migrate(OLD)
    assert entries["160 E. 103RD, NEW YORK, NY"] == {"status": "matched", "lat": 40.79, "lon": -73.94,
                                                     "matched": "160 E 103RD ST, NEW YORK, NY, 10029"}
    assert entries["118 W. 103RD, NEW YORK, NY"] == {"status": "direction_flip",
                                                     "matched": "118 E 103RD ST, NEW YORK, NY, 10029"}
    assert entries["62 E. 7TH, NEW YORK, NY"] == {"status": "no_match"}
    assert entries["211 W. 111TH, NEW YORK, NY"]["matched"] == "211 W 111TH ST, NEW YORK, NY, 10026"
    assert entries["38 N. 10TH, NEW YORK, NY"]["status"] == "matched"
    assert dict(counts) == {"matched": 3, "direction_flip": 1, "no_match": 1}
    assert [k for k, _ in skipped] == ["5 Bad St, Boston, MA"]


def test_migration_writes_sorted_lf_file_and_keeps_existing_entries(tmp_path):
    src, out = tmp_path / "old.json", tmp_path / "corner_cache.json"
    src.write_text(json.dumps(OLD))
    keep = {"status": "failed", "error": "x"}
    C.write_cache(str(out), {"62 E. 7TH, NEW YORK, NY": keep})
    assert M.main(["--src", str(src), "--out", str(out)]) == 0
    raw = out.read_bytes()
    assert b"\r" not in raw and raw.endswith(b"}\n")
    doc = json.loads(raw)
    assert doc["schema_version"] == 1 and list(doc["entries"]) == sorted(doc["entries"])
    assert doc["entries"]["62 E. 7TH, NEW YORK, NY"] == keep
    assert raw.decode() == C.dumps(doc["entries"])
    M.main(["--src", str(src), "--out", str(out)])
    assert out.read_bytes() == raw  # a second run changes nothing


def test_migration_refuses_the_new_geocode_cache_shape():
    with pytest.raises(ValueError):
        M.migrate({"schema_version": 2, "entries": {}})


# ---------- prototype adapter ----------
def test_tiger2_reads_corner_lookups_from_the_corner_cache(no_network):
    assert T.GCACHE_PATH == C.CACHE_PATH and os.path.exists(C.CACHE_PATH)
    key, e = next((k, e) for k, e in C.CornerCache.load().items() if e["status"] == "matched")
    ms = T.geocode_ok(key.lower())  # lookups are case and whitespace insensitive
    assert (ms[0]["lat"], ms[0]["lon"]) == (e["lat"], e["lon"])
    assert no_network == []


def test_adapter_keeps_every_candidate_for_fixture_addresses(tmp_path):
    corner = tmp_path / "corner_cache.json"
    C.write_cache(str(corner), {"26 GREEN ST, BOSTON, MA": {"status": "matched", "lat": 1.0, "lon": 2.0}})
    geo = tmp_path / "geocode_cache.json"
    two = [{"lat": 3.0, "lon": 4.0, "matched": "26 GREEN ST, BOSTON, MA, 02129", "pre": ""},
           {"lat": 5.0, "lon": 6.0, "matched": "26 GREEN ST, BOSTON, MA, 02130", "pre": ""}]
    geo.write_text(json.dumps({"26 Green St, Boston, MA": two, "1 Other St, Boston, MA": two}))
    view = C.legacy_view(str(corner), str(geo), ["26 Green St, Boston, MA"])
    assert view["26 GREEN ST, BOSTON, MA"] == two
    assert "1 OTHER ST, BOSTON, MA" not in view  # non-fixture lookups come only from the Corner_Cache
