"""Corner resolution and the offline Corner_Cache (design 1.7, 1.8; Requirement 4). Offline, synthetic data."""
import json, os, socket
import pytest
from hypothesis import given, settings, strategies as st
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


# ---------- batch geocoding (task 11.1; Requirements 4.3, 4.4, 4.5, 4.10) ----------
# A mocked `post` stands in for the Census endpoint and the socket guard proves nothing else connects.
import csv, io
import build_outlines as B
import test_outline_builder as TB


@pytest.fixture
def fast(monkeypatch):
    """No real waiting: the backoff `sleep` is recorded, and time.sleep itself is patched out as a second guard."""
    waits = []
    monkeypatch.setattr(C.time, "sleep", lambda s: waits.append(("time.sleep", s)))
    return waits


def reply(*rows):
    """Canned response CSV from row lists, quoted like the Census batch output."""
    buf = io.StringIO()
    csv.writer(buf, quoting=csv.QUOTE_ALL, lineterminator="\n").writerows(rows)
    return buf.getvalue()


def match_row(i, matched, lon, lat):
    return [i, "input", "Match", "Exact", matched, f"{lon},{lat}", "123", "L"]


def keys(n, street="E. {}TH"):
    return [f"{100 + i} {street.format(i + 10)}, NEW YORK, NY" for i in range(n)]


class FakePost:
    """Mocked HTTP client: `script` is a list of callables or exceptions, one per request; records every request."""

    def __init__(self, *script):
        self.script, self.calls = list(script), []

    def __call__(self, csv_text, timeout):
        self.calls.append((csv_text, timeout))
        step = self.script[min(len(self.calls), len(self.script)) - 1]
        if isinstance(step, BaseException):
            raise step
        return step(csv_text) if callable(step) else step


def answer_all(csv_text):
    """Reply `Match` to every row of a request, with the street as written (no pre-direction flip)."""
    rows = list(csv.reader(io.StringIO(csv_text)))
    return reply(*(match_row(r[0], f"{r[1]}, {r[2]}, {r[3]}, 10001", -73.98, 40.72) for r in rows))


# -- planner (4.3, 4.6) --
def test_plan_is_sorted_deduplicated_and_in_chunks_of_1000():
    ks = [f"{n} E. 7TH, NEW YORK, NY" for n in range(2500)]
    plan = C.plan_batches(reversed(ks + ks[:50] + [k.lower() for k in ks[:10]]))
    assert [len(c) for c in plan] == [1000, 1000, 500]
    flat = [it.key for c in plan for it in c]
    assert flat == sorted(set(ks)) and len(flat) == 2500
    assert C.CHUNK_SIZE == 1000 and C.plan_batches([]) == []


@pytest.mark.parametrize("n", [0, -1, 10001, True, 1.5])
def test_plan_rejects_a_chunk_size_outside_1_to_10000(n):
    with pytest.raises(ValueError):
        C.plan_batches(["1 A ST, NEW YORK, NY"], chunk_size=n)
    assert [len(c) for c in C.plan_batches(keys(3), chunk_size=10000)] == [3]


def test_plan_skips_every_cached_status_and_retry_failed_adds_only_failed():
    cache = C.CornerCache({
        "1 E. 7TH, NEW YORK, NY": {"status": "matched", "lat": 1.0, "lon": 2.0},
        "2 E. 7TH, NEW YORK, NY": {"status": "no_match"},
        "3 E. 7TH, NEW YORK, NY": {"status": "direction_flip", "matched": "3 W 7TH ST"},
        "4 E. 7TH, NEW YORK, NY": {"status": "failed", "error": "x"},
    })
    ks = [f"{n} E. 7TH, NEW YORK, NY" for n in range(1, 6)]
    assert [it.key for c in C.plan_batches(ks, cache) for it in c] == ["5 E. 7TH, NEW YORK, NY"]
    assert [it.key for c in C.plan_batches(ks, cache, retry_failed=True) for it in c] == \
        ["4 E. 7TH, NEW YORK, NY", "5 E. 7TH, NEW YORK, NY"]


def test_split_key_and_request_csv():
    it = C.split_key("45a  w. 9th , new york, ny".replace(" ,", ","))
    assert it == C.BatchItem("45A W. 9TH, NEW YORK, NY", "45A W. 9TH", "NEW YORK", "NY")
    assert C.batch_csv([it, C.split_key("1 ARDEN ST, BOSTON, MA")]) == \
        "1,45A W. 9TH,NEW YORK,NY,\n2,1 ARDEN ST,BOSTON,MA,\n"
    with pytest.raises(ValueError):
        C.split_key("no state here")


def test_multipart_body_has_benchmark_and_the_address_file():
    body, ctype = C.encode_multipart({"benchmark": C.BENCHMARK}, "addressFile", "a.csv", "1,A,B,NY,\n", boundary="XX")
    assert ctype == "multipart/form-data; boundary=XX"
    text = body.decode()
    assert 'name="benchmark"\r\n\r\nPublic_AR_Current\r\n' in text
    assert 'name="addressFile"; filename="a.csv"' in text and "1,A,B,NY,\n" in text
    assert text.endswith("--XX--\r\n")


def test_http_post_sends_one_multipart_post_with_the_300_s_timeout():
    seen = {}

    class Resp:
        status = 200
        def __enter__(self): return self
        def __exit__(self, *a): return False
        def read(self): return b"ok"

    def fake_urlopen(req, timeout):
        seen.update(url=req.full_url, method=req.get_method(), timeout=timeout,
                    ctype=req.get_header("Content-type"), body=req.data)
        return Resp()

    assert C.http_post("1,A,B,NY,\n", urlopen=fake_urlopen) == "ok"
    assert seen["url"] == "https://geocoding.geo.census.gov/geocoder/locations/addressbatch"
    assert seen["method"] == "POST" and seen["timeout"] == 300 and seen["ctype"].startswith("multipart/form-data")
    assert b"1,A,B,NY," in seen["body"]


def test_http_post_raises_on_a_non_200_status():
    class Bad:
        status = 503
        def __enter__(self): return self
        def __exit__(self, *a): return False

    with pytest.raises(OSError):
        C.http_post("x", urlopen=lambda req, timeout: Bad())


# -- CSV rows (4.4, 4.5) --
def one(request_key, row):
    it = C.split_key(request_key)
    return C.parse_response(reply(row), [it])[it.key]


def test_match_row_becomes_a_matched_entry():
    e = one("160 E. 103RD, NEW YORK, NY", match_row(1, "160 E 103RD ST, NEW YORK, NY, 10029", -73.947388, 40.790412))
    assert e == {"status": "matched", "lat": 40.790412, "lon": -73.947388, "matched": "160 E 103RD ST, NEW YORK, NY, 10029"}


def test_match_with_a_different_east_west_direction_is_a_direction_flip():
    e = one("118 W. 103RD, NEW YORK, NY", match_row(1, "118 E 103RD ST, NEW YORK, NY, 10029", -73.94, 40.79))
    assert e == {"status": "direction_flip", "matched": "118 E 103RD ST, NEW YORK, NY, 10029"}


def test_flip_check_applies_to_east_west_requests_only():
    n = one("38 N. 10TH, NEW YORK, NY", match_row(1, "38 10TH AVE, NEW YORK, NY, 10011", -74.0, 40.74))
    assert n["status"] == "matched"
    same = one("10 E. 108TH, NEW YORK, NY", match_row(1, "10 E 108TH ST, NEW YORK, NY, 10029", -73.94, 40.79))
    assert same["status"] == "matched"


@pytest.mark.parametrize("kind", ["No_Match", "Tie"])
def test_no_match_and_tie_rows_become_no_match(kind):
    assert one("62 E. 7TH, NEW YORK, NY", [1, "input", kind]) == {"status": "no_match"}


def test_unusable_rows_are_failed_per_row_and_a_missing_row_is_failed():
    a, b, c = C.split_key("1 E. 1ST, NEW YORK, NY"), C.split_key("2 E. 2ND, NEW YORK, NY"), C.split_key("3 E. 3RD, NEW YORK, NY")
    out = C.parse_response(reply([1, "i", "Match", "Exact", "1 E 1ST ST", "not,numbers"], [2, "i", "Odd"]), [a, b, c])
    assert [out[k.key]["status"] for k in (a, b, c)] == ["failed", "failed", "failed"]
    assert out[c.key]["error"] == "no row in the batch response"


@pytest.mark.parametrize("text", ["", "<html>Service Unavailable</html>", "99,x,Match\n"])
def test_a_response_with_no_row_for_any_address_is_a_chunk_error(text):
    with pytest.raises(C.ChunkError):
        C.parse_response(text, [C.split_key("1 E. 1ST, NEW YORK, NY")])


# -- retries (4.10) --
def items(n):
    return [it for c in C.plan_batches(keys(n)) for it in c]


def test_chunk_succeeds_on_the_first_request_without_waiting(no_network, fast):
    waits, post = [], FakePost(answer_all)
    got, made = C.geocode_chunk(items(3), post, sleep=waits.append)
    assert made == 1 and waits == [] and {e["status"] for e in got.values()} == {"matched"}
    assert post.calls[0][1] == 300           # the request timeout
    assert no_network == []


def test_chunk_retries_after_an_error_and_then_succeeds():
    waits, post = [], FakePost(OSError("timed out"), "<html>busy</html>", answer_all)
    got, made = C.geocode_chunk(items(2), post, sleep=waits.append)
    assert made == 3 and len(post.calls) == 3 and waits == [10, 10]
    assert {e["status"] for e in got.values()} == {"matched"}


def test_chunk_fails_after_three_retries_and_marks_every_key_failed():
    waits, post = [], FakePost(TimeoutError("timed out"))
    its = items(4)
    got, made = C.geocode_chunk(its, post, sleep=waits.append)
    assert made == 4 and len(post.calls) == 4         # the first request plus 3 retries
    assert waits == [10, 10, 10]                      # no wait after the last attempt
    assert set(got) == {i.key for i in its}
    assert all(e["status"] == "failed" and e["error"].startswith("batch request failed after 3 retries")
               for e in got.values())


# -- whole runs (4.4, 4.10) --
def test_a_failed_chunk_does_not_stop_the_other_chunks_and_every_outcome_is_stored(no_network, fast):
    ks = keys(5)                                   # chunk_size 2 -> chunks [0,1] [2,3] [4]
    entries = {"999 E. 9TH, NEW YORK, NY": {"status": "no_match"}}
    answer = lambda t: answer_all(t)
    post = FakePost(answer, OSError("down"), OSError("down"), OSError("down"), OSError("down"), answer)
    saves, said, waits = [], [], []
    stats = C.geocode_missing(ks + ["999 E. 9TH, NEW YORK, NY"], entries, post, chunk_size=2,
                              sleep=waits.append, save=lambda e: saves.append(dict(e)), progress=said.append, label="x ")
    assert (stats.chunks, stats.failed_chunks, stats.requests) == (3, 1, 6)
    assert len(post.calls) == 6 and waits == [10, 10, 10]
    status = {k: entries[k]["status"] for k in ks}
    assert [status[k] for k in sorted(ks)] == ["matched", "matched", "failed", "failed", "matched"]
    assert stats.counts == {"matched": 3, "direction_flip": 0, "no_match": 0, "failed": 2}
    assert entries["999 E. 9TH, NEW YORK, NY"] == {"status": "no_match"}        # untouched
    assert len(saves) == 3 and len(saves[0]) == 3 and len(saves[2]) == 6       # saved after every chunk
    assert len(said) == 3 and said[1].startswith("x chunk 2/3: 2 addresses, 4 request(s): 2 failed")
    assert no_network == []


def test_cached_entries_are_never_sent_again_and_retry_failed_resends_only_failed(fast):
    ks = keys(3)
    entries = {ks[0]: {"status": "matched", "lat": 1.0, "lon": 2.0}, ks[1]: {"status": "failed", "error": "x"}}
    post = FakePost(answer_all)
    C.geocode_missing(ks, entries, post, sleep=lambda s: None)
    assert len(post.calls) == 1 and next(csv.reader(io.StringIO(post.calls[0][0])))[1] == ks[2].split(",")[0]
    assert entries[ks[1]]["status"] == "failed" and entries[ks[0]]["lat"] == 1.0
    post2 = FakePost(answer_all)
    stats = C.geocode_missing(ks, entries, post2, retry_failed=True, sleep=lambda s: None)
    assert (len(post2.calls), stats.counts["matched"]) == (1, 1) and entries[ks[1]]["status"] == "matched"
    post3 = FakePost(answer_all)
    assert C.geocode_missing(ks, entries, post3, retry_failed=True).chunks == 0 and post3.calls == []


def test_every_status_is_stored_once_in_the_cache_file(tmp_path, fast):
    its = ["10 E. 108TH, NEW YORK, NY", "118 W. 103RD, NEW YORK, NY", "62 E. 7TH, NEW YORK, NY", "5 E. 5TH, NEW YORK, NY"]
    text = reply(match_row(1, "10 E 108TH ST, NEW YORK, NY, 10029", -73.9, 40.8),
                 match_row(2, "118 E 103RD ST, NEW YORK, NY, 10029", -73.9, 40.8),
                 [3, "i", "No_Match"], [4, "i", "Tie"])
    entries, path = {}, str(tmp_path / "corner_cache.json")
    C.geocode_missing(sorted(its), entries, FakePost(text), save=lambda e: C.write_cache(path, e))
    loaded = C.CornerCache.load(path)
    # sorted order is 10 E. 108TH, 118 W. 103RD, 5 E. 5TH, 62 E. 7TH, so ids 1 to 4 follow it
    assert {k: loaded.get(k)["status"] for k in its} == {
        "10 E. 108TH, NEW YORK, NY": "matched", "118 W. 103RD, NEW YORK, NY": "direction_flip",
        "5 E. 5TH, NEW YORK, NY": "no_match", "62 E. 7TH, NEW YORK, NY": "no_match"}
    assert loaded.get("118 W. 103RD, NEW YORK, NY")["matched"] == "118 E 103RD ST, NEW YORK, NY, 10029"


# ---------- build integration (--geocode, --retry-failed) ----------
class GeoSources(TB.GridSources):
    """The synthetic grid with a writable Corner_Cache; ED 31-239B needs the uncached '140 E. 8TH, NEW YORK, NY'."""

    def __init__(self, cache=None):
        super().__init__()
        self.cache = dict(cache if cache is not None else TB.CACHE)
        self.saved = []

    def corner_cache(self):
        return C.CornerCache(self.cache)

    def save_corner_cache(self, entries):
        self.saved.append(dict(entries))
        self.cache = dict(entries)


KEY_140 = "140 E. 8TH, NEW YORK, NY"
LAT_140, LON_140 = TB.node_ll("manhattan", 1, 1)   # the corner of E 8th and Avenue B


def post_140(csv_text, timeout):
    rows = [r for r in csv.reader(io.StringIO(csv_text))]
    assert [r[1:4] for r in rows] == [["140 E. 8TH", "NEW YORK", "NY"]]
    return reply(match_row(1, "140 E 8TH ST, NEW YORK, NY, 10009", LON_140 + 0.00002, LAT_140))


def outcome(out_dir, ed):
    with open(os.path.join(out_dir, "manhattan.geojson"), encoding="utf-8") as f:
        feats = {x["properties"]["ed"]: x["properties"] for x in json.load(f)["features"]}
    return feats[ed]["quality"], feats[ed]["reason"]


def test_default_build_makes_no_request_and_leaves_the_corner_uncached(tmp_path, no_network):
    code, _, err = TB.run_build(tmp_path, sources=GeoSources())
    assert code == 0, err
    assert outcome(tmp_path, "31-239B") == ("approximate", "corner_not_cached")
    assert no_network == []


def test_geocode_fills_the_cache_and_the_ed_becomes_exact(tmp_path, no_network, fast):
    src = GeoSources()
    out_text = io.StringIO()
    code = B.build(("manhattan", "boston"), str(tmp_path), src, TB.EXPECTED, out=out_text, err=io.StringIO(),
                   geocode=B.GeocodeOptions(post=post_140, sleep=lambda s: None))
    assert code == 0
    assert outcome(tmp_path, "31-239B") == ("exact", None) and outcome(tmp_path, "31-239A") == ("exact", None)
    assert src.cache[KEY_140]["status"] == "matched" and len(src.saved) == 1
    assert set(src.cache) == set(TB.CACHE) | {KEY_140}      # only the corner the build needed was sent
    assert "manhattan: 1 Split_Point address(es) to geocode; 1 chunk(s), 1 request(s)" in out_text.getvalue()
    assert "boston: 0 Split_Point address(es) to geocode; 0 chunk(s)" in out_text.getvalue()
    assert no_network == []


def test_build_continues_after_a_failed_chunk_and_records_corner_geocode_failed(tmp_path, no_network):
    src, waits = GeoSources(), []
    code = B.build(("manhattan", "boston"), str(tmp_path), src, TB.EXPECTED, out=io.StringIO(), err=io.StringIO(),
                   geocode=B.GeocodeOptions(post=FakePost(OSError("down")), sleep=waits.append))
    assert code == 0                                              # the build still finishes and writes the outlines
    assert sorted(os.listdir(tmp_path)) == ["boston.geojson", "build_report.json", "manhattan.geojson"]
    assert outcome(tmp_path, "31-239B") == ("approximate", "corner_geocode_failed")
    assert outcome(tmp_path, "31-10") == ("exact", None) and outcome(tmp_path, "31-239A") == ("exact", None)
    assert src.cache[KEY_140]["status"] == "failed" and waits == [10, 10, 10]
    assert no_network == []


def test_retry_failed_resends_failed_corners_only(tmp_path, no_network):
    cache = dict(TB.CACHE)
    cache[KEY_140] = {"status": "failed", "error": "batch request failed after 3 retries (OSError: down)"}
    plain, never = GeoSources(cache), FakePost(answer_all)
    B.build(("manhattan",), str(tmp_path / "a"), plain, {"manhattan": 7}, out=io.StringIO(), err=io.StringIO(),
            geocode=B.GeocodeOptions(post=never))
    assert plain.cache[KEY_140]["status"] == "failed" and plain.saved == [] and never.calls == []   # present: 0 requests
    again = GeoSources(cache)
    B.build(("manhattan",), str(tmp_path / "b"), again, {"manhattan": 7}, out=io.StringIO(), err=io.StringIO(),
            geocode=B.GeocodeOptions(post=post_140, retry_failed=True))
    assert again.cache[KEY_140]["status"] == "matched"
    assert outcome(tmp_path / "b", "31-239B") == ("exact", None)


def test_cli_retry_failed_needs_geocode(no_network, capsys):
    with pytest.raises(SystemExit) as ex:
        B.main(["--retry-failed"])
    assert ex.value.code == 2 and "--retry-failed needs --geocode" in capsys.readouterr().err
    assert no_network == []


# ---------- Property 20: Direction-flip filter ----------
# Feature: district-resolver, Property 20: Direction-flip filter
# **Validates: Requirements 4.5, 11.8**
# Same rule as flipFilter in app/src/lib/resolver/geocoder.ts (property test in app/tests/resolver/geocoder.test.ts).
PRES = ["", "e", "w", "n", "s", "ne", "nw", "se", "sw", "E", "W", "N", None]  # None: legacy cache rows
REQS = ["", "e", "w", "n", "s", "ne", "nw", "se", "sw", "E", "W"]
# The id is the index, so order and identity can be checked.
match_lists = st.lists(st.sampled_from(PRES), max_size=30).map(
    lambda pres: [{"id": i, "pre": p} for i, p in enumerate(pres)])


def _pre(m):
    return (m["pre"] or "").lower()


@settings(max_examples=200, deadline=None)
@given(matches=match_lists, req=st.sampled_from(REQS))
def test_property20_flip_filter_keeps_an_in_order_subsequence_by_the_rule(matches, req):
    out = C.flip_filter(matches, req)
    kept = {m["id"] for m in out}
    # order-preserving subsequence of the input, same objects, nothing added or repeated
    assert [m["id"] for m in out] == [m["id"] for m in matches if m["id"] in kept]
    assert all(any(o is m for m in matches) for o in out)
    want = req.lower()
    for m in matches:
        if want not in ("e", "w"):
            assert m["id"] in kept                      # any other request: everything is kept
        elif _pre(m) in ("", want):
            assert m["id"] in kept                      # same or empty pre-direction: kept
        else:
            assert m["id"] not in kept                  # a differing pre-direction: dropped
    if want in ("e", "w"):
        assert all(_pre(m) in ("", want) for m in out)  # nothing of the opposite direction survives
    else:
        assert out == matches and out is not matches    # a new list with the same content


@settings(max_examples=200, deadline=None)
@given(matches=match_lists, req=st.sampled_from(REQS))
def test_property20_flip_filter_is_idempotent_and_does_not_touch_its_input(matches, req):
    before = [dict(m) for m in matches]
    once = C.flip_filter(matches, req)
    assert C.flip_filter(once, req) == once
    assert matches == before


def test_flip_filter_examples():
    row = lambda i, pre: {"id": i, "pre": pre}
    rows = [row("a", "w"), row("b", "e"), row("c", ""), row("d", "e"), row("e", "w")]
    ids = lambda ms: [m["id"] for m in ms]
    assert ids(C.flip_filter(rows, "e")) == ["b", "c", "d"]
    assert ids(C.flip_filter(rows, "W")) == ["a", "c", "e"]
    assert ids(C.flip_filter(rows, "n")) == ids(C.flip_filter(rows, "")) == ["a", "b", "c", "d", "e"]
    assert C.flip_filter([], "e") == []
