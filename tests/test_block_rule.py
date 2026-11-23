"""Block_Rule data (data/ref/manhattan_block_rule.json) and its offline intersection filler.
Spec: design section 2 and Data Models, Requirements 16.2 and 16.9. Offline, free.

The committed-data tests at the end are the quick form of the 16.9 agreement idea: on geocodable Manhattan
numbered E/W street addresses, the rule's avenue block must contain the geocoded point. Fix the data, never the
fixtures, when they disagree."""
import copy, json, math, os, re
import pytest
from hypothesis import given, settings, strategies as st
import block_rule as BR
import tiger2 as T
from street_key import normalize

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
RULE = os.path.join(ROOT, "data", "ref", "manhattan_block_rule.json")
FIXTURES = os.path.join(ROOT, "tests", "fixtures")


# ---------- helpers ----------
def good_doc():
    return {
        "schema_version": 1,
        "source": "test",
        "rules": [
            {"side": "W", "streets": [60, 109], "blocks": [
                {"from": 1, "to": 99, "avenues": ["Central Park W", "Columbus Ave"]},
                {"from": 100, "to": 199, "avenues": ["Columbus Ave", "Amsterdam Ave"]}]},
            {"side": "W", "streets": [110, 155], "blocks": [
                {"from": 1, "to": 99, "avenues": ["5th Ave", "Malcolm X Blvd"]}]},
            {"side": "E", "streets": [14, 95], "blocks": [
                {"from": 1, "to": 49, "avenues": ["5th Ave", "Madison Ave"]}]},
        ],
        "intersections": {},
    }


def write(tmp_path, doc, name="rule.json"):
    p = tmp_path / name
    p.write_text(doc if isinstance(doc, str) else json.dumps(doc, indent=2), encoding="utf-8")
    return str(p)


# Synthetic Manhattan-like network: (TLID, MTFCC, FULLNAME, TNIDF, TNIDT, [(lon, lat), ...]).
# W 103rd St runs east-west and meets Amsterdam Ave at node 2; it stops 30 m short of Columbus Ave
# (nodes 3 and 5, like the cleared block in TIGER). W 104th St meets both avenues at shared nodes.
LAT = 40.80
KX = 111320 * math.cos(math.radians(LAT))


def lon_at(east_m):
    return round(-73.97 + east_m / KX, 6)


def lat_at(north_m):
    return round(LAT + north_m / 110540, 6)


def pt(e, n):
    return (lon_at(e), lat_at(n))


EDGES = [
    (1, "S1400", "W 103rd St", 1, 2, [pt(0, 0), pt(100, 0)]),                 # Amsterdam Ave at node 2 (x=100)
    (2, "S1400", "W 103rd St", 2, 3, [pt(100, 0), pt(220, 0)]),               # stops at x=220
    (3, "S1400", "Amsterdam Ave", 10, 2, [pt(100, -80), pt(100, 0)]),
    (4, "S1400", "Amsterdam Ave", 2, 11, [pt(100, 0), pt(100, 80)]),
    (5, "S1400", "Columbus Ave", 12, 5, [pt(250, -80), pt(250, 0)]),          # node 5 is 30 m east of node 3
    (6, "S1400", "Columbus Ave", 5, 13, [pt(250, 0), pt(250, 80)]),
    (7, "S1400", "W 104th St", 11, 13, [pt(100, 80), pt(250, 80)]),         # shares a node with both avenues
    (9, "S1400", "Park Ave S", 20, 21, [pt(0, 300), pt(0, 400)]),           # also named 4th Ave in featnames
]
FEATNAMES = [(9, "4th Ave")]


def net(edges=EDGES):
    rows = [({"TLID": t, "MTFCC": m, "FULLNAME": n, "TNIDF": a, "TNIDT": b}, pts) for t, m, n, a, b, pts in edges]
    return T.index_network(rows, [{"TLID": t, "FULLNAME": n} for t, n in FEATNAMES])


def key(side, number, avenue):
    return BR.intersection_key(BR.street_key_for(side, number), avenue)


# ---------- schema ----------
def test_committed_file_validates_and_has_the_three_members():
    doc = BR.load(RULE)
    assert set(doc) == {"schema_version", "source", "rules", "intersections"}
    assert doc["schema_version"] == 1 and doc["rules"] and doc["intersections"]


def test_committed_file_is_lf_utf8_with_sorted_six_dp_intersections():
    raw = open(RULE, "rb").read()
    assert b"\r" not in raw and raw.endswith(b"}\n")
    doc = json.loads(raw.decode("utf-8"))
    keys = list(doc["intersections"])
    assert keys == sorted(keys)
    for lat, lon in doc["intersections"].values():
        assert lat == round(lat, 6) and lon == round(lon, 6)


def test_good_doc_validates():
    BR.validate(good_doc())


def test_a_file_of_only_hand_written_rules_is_valid():
    d = good_doc()
    del d["intersections"]
    BR.validate(d)


@pytest.mark.parametrize("mutate,problem", [
    (lambda d: d.update(schema_version=2), "schema_version"),
    (lambda d: d.update(source=" "), "source"),
    (lambda d: d.update(rules=[]), "rules"),
    (lambda d: d["rules"][0].update(side="N"), "side"),
    (lambda d: d["rules"][0].update(streets=[60]), "streets"),
    (lambda d: d["rules"][0].update(streets=[109, 60]), "streets"),
    (lambda d: d["rules"][0].update(streets=[0, 60]), "streets"),
    (lambda d: d["rules"][0].update(blocks=[]), "blocks"),
    (lambda d: d["rules"][0]["blocks"][0].update(**{"from": 0}), "from"),
    (lambda d: d["rules"][0]["blocks"][0].update(to=0), "from"),
    (lambda d: d["rules"][0]["blocks"][0].update(avenues=["Columbus Ave"]), "avenues"),
    (lambda d: d["rules"][0]["blocks"][0].update(avenues=["Columbus Ave", ""]), "avenues"),
    (lambda d: d["rules"][0]["blocks"][0].update(avenues=["Columbus Ave", "..."]), "invalid street name"),
    (lambda d: d["rules"][0]["blocks"][0].update(avenues=["Columbus Ave", "columbus ave"]), "same street"),
    (lambda d: d["rules"][0]["blocks"][1].update(**{"from": 50}), "overlap"),
    (lambda d: d["rules"][1].update(streets=[100, 155]), "overlaps"),                 # W 60-109 vs W 100-155
    (lambda d: d.update(intersections=[]), "intersections"),
    (lambda d: d["intersections"].update({"w 103rd st": [40.79, -73.96]}), "key must be"),
    (lambda d: d["intersections"].update({"W 103RD ST|Columbus Ave": [40.79, -73.96]}), "formatted Street_Key"),
    (lambda d: d["intersections"].update({"w 103rd st|columbus ave": [40.79]}), "[lat, lon]"),
    (lambda d: d["intersections"].update({"w 103rd st|columbus ave": [41.5, -73.96]}), "outside Manhattan"),
])
def test_validate_rejects(mutate, problem):
    d = good_doc()
    mutate(d)
    with pytest.raises(BR.BlockRuleError, match=re.escape(problem)):
        BR.validate(d)


def test_same_street_range_on_the_other_side_is_not_an_overlap():
    d = good_doc()
    d["rules"][2]["streets"] = [60, 109]       # E rule over the same numbers as the first W rule
    BR.validate(d)


def test_load_names_the_file_for_missing_bad_json_and_bad_schema(tmp_path):
    for path, what in ((str(tmp_path / "nope.json"), "cannot read"), (write(tmp_path, "{not json"), "invalid JSON"),
                       (write(tmp_path, {"schema_version": 9}, "v9.json"), "schema_version")):
        with pytest.raises(BR.BlockRuleError, match=re.escape(os.path.basename(path))) as e:
            BR.load(path)
        assert what in str(e.value)


@given(st.lists(st.tuples(st.sampled_from("EW"), st.integers(1, 200), st.integers(0, 60)), min_size=1, max_size=6))
@settings(max_examples=100, deadline=None)
def test_rules_overlap_on_one_side_iff_their_street_ranges_intersect(specs):
    """Property: validate() accepts a rule set exactly when no two rules of one side share a street number."""
    rules = [{"side": s, "streets": [lo, lo + span],
              "blocks": [{"from": 1, "to": 99, "avenues": ["5th Ave", "Madison Ave"]}]} for s, lo, span in specs]
    d = {"schema_version": 1, "source": "t", "rules": rules, "intersections": {}}
    overlap = any(a["side"] == b["side"] and a["streets"][0] <= b["streets"][1] and b["streets"][0] <= a["streets"][1]
                  for i, a in enumerate(rules) for b in rules[i + 1:])
    if overlap:
        with pytest.raises(BR.BlockRuleError):
            BR.validate(d)
    else:
        BR.validate(d)


def test_committed_rules_never_give_two_blocks_for_one_address():
    doc = BR.load(RULE)
    for side in BR.SIDES:
        for street in range(1, 240):
            for hn in range(1, 800, 7):
                hits = [b for r in doc["rules"] if r["side"] == side and r["streets"][0] <= street <= r["streets"][1]
                        for b in r["blocks"] if b["from"] <= hn <= b["to"]]
                assert len(hits) <= 1, (side, street, hn)


def test_street_key_for_ordinals():
    got = [BR.format_key(BR.street_key_for("W", n)) for n in (1, 2, 3, 4, 11, 12, 13, 21, 22, 103, 111, 112, 113)]
    assert got == ["w 1st st", "w 2nd st", "w 3rd st", "w 4th st", "w 11th st", "w 12th st", "w 13th st", "w 21st st",
                   "w 22nd st", "w 103rd st", "w 111th st", "w 112th st", "w 113th st"]


def test_lookup_picks_the_covering_block_or_none():
    doc = good_doc()
    assert BR.lookup(doc, "W", 103, 118) == ("Columbus Ave", "Amsterdam Ave")
    assert BR.lookup(doc, "w", 103, 99) == ("Central Park W", "Columbus Ave")
    assert BR.lookup(doc, "W", 103, 200) is None          # no block for that house number
    assert BR.lookup(doc, "W", 13, 10) is None            # street below every rule
    assert BR.lookup(doc, "E", 96, 10) is None            # the E rule stops at 95
    assert BR.lookup(doc, "E", 70, 10) == ("5th Ave", "Madison Ave")
    assert BR.lookup(doc, "E", 110, 10) is None           # a W rule never applies to E


# ---------- filler on a synthetic network ----------
def test_shared_node_is_the_corner():
    n = net()
    assert BR.intersection(n, BR.street_key_for("W", 103), "Amsterdam Ave") == [lat_at(0), lon_at(100)]
    assert BR.locate(n, BR.street_key_for("W", 104), "Columbus Ave")[2] == 0.0


def test_stub_street_uses_the_midpoint_of_the_closest_nodes_when_within_60_m():
    r = BR.locate(net(), BR.street_key_for("W", 103), "Columbus Ave")
    assert r is not None
    lat, lon, gap = r
    assert 29 < gap < 31                                   # street ends at x=220, avenue starts at x=250
    assert (lat, lon) == (lat_at(0), pytest.approx(lon_at(235), abs=2e-6))


def test_no_corner_when_the_street_stops_more_than_60_m_short():
    far = list(EDGES)
    far[1] = (2, "S1400", "W 103rd St", 2, 3, [pt(100, 0), pt(180, 0)])    # ends 70 m short of Columbus Ave
    assert BR.intersection(net(far), BR.street_key_for("W", 103), "Columbus Ave") is None


def test_unknown_street_or_avenue_has_no_corner():
    n = net()
    assert BR.intersection(n, BR.street_key_for("W", 77), "Amsterdam Ave") is None
    assert BR.intersection(n, BR.street_key_for("W", 103), "Nonesuch Ave") is None


def test_plain_avenue_name_matches_its_directional_tiger_variant():
    n = net()
    assert BR.avenue_keys("Park Ave")[:2] == [normalize("Park Ave"), normalize("Park Ave S")]
    assert BR.avenue_keys("Park Ave S") == [normalize("Park Ave S")]
    assert BR.avenue_keys("...") == []
    # the synthetic Park Ave S (also named 4th Ave in featnames) is found under "Park Ave" and under "4th Ave"
    assert BR.street_nodes(n, BR.avenue_keys("Park Ave")) == BR.street_nodes(n, [normalize("Park Ave S")])
    assert BR.street_nodes(n, BR.avenue_keys("4th Ave")) == {20, 21}


def test_needed_pairs_cover_every_street_and_avenue_of_every_rule():
    pairs = BR.needed_pairs(good_doc())
    assert key("W", 103, "Columbus Ave") in pairs and key("W", 60, "Central Park W") in pairs
    assert key("W", 155, "Malcolm X Blvd") in pairs and key("E", 14, "5th Ave") in pairs
    assert key("E", 96, "5th Ave") not in pairs and key("W", 156, "5th Ave") not in pairs
    assert list(pairs) == sorted(pairs)
    # 50 W streets x 3 avenues + 46 W streets x 2 + 82 E streets x 2
    assert len(pairs) == 50 * 3 + 46 * 2 + 82 * 2


HAND_WRITTEN = """{
  "schema_version": 1,
  "source": "test   (odd   spacing is kept)",
  "rules": [
    { "side": "W", "streets": [103, 104], "blocks": [
      { "from": 100, "to": 199,   "avenues": ["Columbus Ave", "Amsterdam Ave"] } ] }
  ],
  "intersections": {
    "w 999th st|nowhere ave": [40.7, -73.9]
  }
}
"""


def test_fill_rewrites_only_the_intersections_member(tmp_path):
    path = write(tmp_path, HAND_WRITTEN)
    written, needed = BR.fill(path, net())
    assert (written, needed) == (4, 4)
    new = open(path, encoding="utf-8").read()
    cut = HAND_WRITTEN.index('  "intersections"')
    assert new[:cut] == HAND_WRITTEN[:cut]                  # every byte before the member is unchanged
    assert new.endswith("}\n") and "\r" not in new
    old_doc, new_doc = json.loads(HAND_WRITTEN), json.loads(new)
    assert {k: v for k, v in new_doc.items() if k != "intersections"} == {k: v for k, v in old_doc.items() if k != "intersections"}
    assert "w 999th st|nowhere ave" not in new_doc["intersections"]          # stale entries go
    assert sorted(new_doc["intersections"]) == [key("W", 103, "Amsterdam Ave"), key("W", 103, "Columbus Ave"),
                                                 key("W", 104, "Amsterdam Ave"), key("W", 104, "Columbus Ave")]
    assert new_doc["intersections"][key("W", 103, "Amsterdam Ave")] == [lat_at(0), lon_at(100)]
    BR.load(path)                                            # still valid


def test_fill_is_idempotent_and_leaves_an_unchanged_file_alone(tmp_path):
    path = write(tmp_path, HAND_WRITTEN)
    BR.fill(path, net())
    first = open(path, "rb").read()
    mtime = os.stat(path).st_mtime_ns
    BR.fill(path, net())
    assert open(path, "rb").read() == first and os.stat(path).st_mtime_ns == mtime


def test_fill_omits_pairs_with_no_corner_and_adds_a_missing_member(tmp_path):
    d = json.loads(HAND_WRITTEN)
    del d["intersections"]
    d["rules"][0]["streets"] = [77, 77]                      # no such street in the synthetic network
    text = json.dumps(d, indent=2) + "\n"
    path = write(tmp_path, text)
    assert BR.fill(path, net()) == (0, 2)
    new = open(path, encoding="utf-8").read()
    assert json.loads(new)["intersections"] == {}
    assert new.startswith(text[:text.rindex("}")].rstrip())  # the hand-written part is untouched
    BR.fill(path, net())


def test_fill_refuses_an_invalid_file_and_writes_nothing(tmp_path):
    d = good_doc()
    d["rules"][1]["streets"] = [100, 155]                    # overlaps rules[0]
    path = write(tmp_path, d)
    before = open(path, "rb").read()
    with pytest.raises(BR.BlockRuleError):
        BR.fill(path, net())
    assert open(path, "rb").read() == before and not os.path.exists(path + ".tmp")


def test_main_without_tiger_files_exits_2_and_names_the_fetch_script(tmp_path, capsys):
    path = write(tmp_path, HAND_WRITTEN)
    rc = BR.main(["--rule", path, "--tiger-dir", str(tmp_path / "no_tiger")])
    err = capsys.readouterr().err
    assert rc == 2 and "tl_2024_36061_edges.zip" in err and "data/fetch_data.sh" in err
    assert open(path, encoding="utf-8").read() == HAND_WRITTEN


def test_copy_data_ships_the_block_rule_file():
    text = open(os.path.join(ROOT, "app", "scripts", "copy-data.mjs"), encoding="utf-8").read()
    assert "data/ref/manhattan_block_rule.json" in text


# ---------- committed data against the real TIGER-derived points (Requirement 16.9 idea) ----------
ADDR = re.compile(r"^(\d+)\s+([EW])\s+(\d+)(?:ST|ND|RD|TH)\s+ST,", re.I)
DOC = None


def doc():
    global DOC
    DOC = DOC or BR.load(RULE)
    return DOC


def block_contains(lat, lon, a, b, tol_m=60.0):
    """The geocoded point projects inside the block segment and lies within tol_m of it."""
    kx, ky = 111320 * math.cos(math.radians(lat)), 110540
    ax, ay, bx, by = (a[1] - lon) * kx, (a[0] - lat) * ky, (b[1] - lon) * kx, (b[0] - lat) * ky
    dx, dy = bx - ax, by - ay
    t = -(ax * dx + ay * dy) / (dx * dx + dy * dy)
    return 0 <= t <= 1 and math.hypot(ax + t * dx, ay + t * dy) <= tol_m


def agreement(matched, lat, lon):
    """'agree' / 'disagree' / 'excluded' (no rule or no intersection) for one geocoded address."""
    m = ADDR.match(matched)
    if not m:
        return None
    hn, side, sn = int(m[1]), m[2].upper(), int(m[3])
    avenues = BR.lookup(doc(), side, sn, hn)
    if not avenues:
        return "excluded"
    street = BR.street_key_for(side, sn)
    ends = [doc()["intersections"].get(BR.intersection_key(street, a)) for a in avenues]
    if not all(ends):
        return "excluded"
    return "agree" if block_contains(lat, lon, *ends) else "disagree"


def test_fixture_addresses_agree_with_the_block_rule():
    """Every geocodable Manhattan numbered E/W street fixture that has a rule lands in the rule's block."""
    rows = json.load(open(os.path.join(FIXTURES, "resolver_addresses_nyc_boston.json"), encoding="utf-8"))
    cache = json.load(open(os.path.join(FIXTURES, "geocode_cache.json"), encoding="utf-8"))["entries"]
    results = {}
    for fid, _state, city, _ed, addr, _cityst in rows:
        m = re.match(r"^\d+\s+([EW])\s+\d+(?:st|nd|rd|th)\s+St$", addr, re.I)
        if city != "Manhattan" or not m:
            continue
        entry = cache.get(f"{addr.upper()}|NEW YORK|NY|") or {}
        match = next((x for x in entry.get("matches", []) if x["pre"].lower() == m[1].lower()), None)
        if match:                                            # vanished addresses (man10, man19) have no usable match
            results[fid] = agreement(match["matched"], match["lat"], match["lon"])
    assert {f for f, r in results.items() if r == "agree"} == {"man01", "man04", "man07", "man14", "man15", "man16", "man17"}
    assert {f for f, r in results.items() if r == "disagree"} == set()
    assert {f for f, r in results.items() if r == "excluded"} == {"man00", "man02", "man03"}   # below 14th St, Washington Heights


def test_vanished_fixtures_have_a_block_and_both_corners():
    d = doc()
    for side, sn, hn, avenues in (("W", 103, 118, ("Columbus Ave", "Amsterdam Ave")),   # man10, no geocode today
                                  ("E", 100, 233, ("3rd Ave", "2nd Ave"))):             # man19, no geocode today
        assert BR.lookup(d, side, sn, hn) == avenues
        street = BR.street_key_for(side, sn)
        assert all(BR.intersection_key(street, a) in d["intersections"] for a in avenues)


def test_committed_rules_agree_with_geocoded_points_on_the_corner_cache():
    """Quick form of 16.9 on the ~850 geocoded Manhattan addresses of data/ref/corner_cache.json (offline)."""
    entries = json.load(open(os.path.join(ROOT, "data", "ref", "corner_cache.json"), encoding="utf-8"))["entries"]
    counts = {"agree": 0, "disagree": 0, "excluded": 0}
    for e in entries.values():
        if e.get("status") == "matched" and e.get("matched"):
            r = agreement(e["matched"], e["lat"], e["lon"])
            if r:
                counts[r] += 1
    evaluated = counts["agree"] + counts["disagree"]
    assert evaluated >= 500
    assert counts["agree"] / evaluated >= 0.98, counts
