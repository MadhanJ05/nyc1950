"""Fast checks of the committed Outline_Dataset in data/outlines/ (task 2.15; Requirements 8.1, 9.1-9.4, 9.7).

Reads only the three committed files: manhattan.geojson, boston.geojson and build_report.json. Rebuild them with
.venv/bin/python pipeline/build_outlines.py --city all (offline, free).
"""
import json, math, os, re
import pytest
import build_outlines as B
from lib import DATA

OUT = os.path.join(DATA, "outlines")
# Boston: the NARA metadata has 1,308 records but lists ED 15-346 twice (rolls 3489 and 3490), so the dataset
# holds 1,307 distinct EDs, one Feature each (user decision at task 2.15).
EXPECTED = {"manhattan": 2445, "boston": 1307}
BOSTON_RECORDS = 1308
PROPS = ["ed", "city", "quality", "reason", "sides", "house_number_ranges", "notes"]
FLAGS = ("exact", "approximate", "unresolved")
BBOX = {"manhattan": (-74.05, 40.68, -73.9, 40.89), "boston": (-71.2, 42.22, -70.98, 42.4)}
MAX_BYTES = 5_000_000
ED_ID = re.compile(r"(\d+)-(\d+)(.*)")


def raw(name):
    with open(os.path.join(OUT, name), "rb") as f:
        return f.read()


@pytest.fixture(scope="module")
def docs():
    return {c: json.loads(raw(f"{c}.geojson").decode("utf-8")) for c in EXPECTED}


@pytest.fixture(scope="module")
def report():
    return json.loads(raw("build_report.json").decode("utf-8"))


def ed_key(ed):
    """Requirement 9.6: integer before the hyphen, integer after it, then the rest by code point."""
    m = ED_ID.fullmatch(ed)
    assert m, f"ED id {ed!r} is not <int>-<int><rest>"
    return int(m.group(1)), int(m.group(2)), m.group(3)


@pytest.mark.parametrize("name", ["manhattan.geojson", "boston.geojson", "build_report.json"])
def test_files_are_utf8_lf_and_within_size(name):
    data = raw(name)
    data.decode("utf-8")
    assert b"\r" not in data and data.endswith(b"\n")
    if name.endswith(".geojson"):
        assert len(data) <= MAX_BYTES, f"{name} is {len(data):,} bytes (Requirement 9.7)"


@pytest.mark.parametrize("city", EXPECTED)
def test_one_feature_per_ed_in_order(docs, city):
    fc = docs[city]
    assert fc["type"] == "FeatureCollection"
    ids = [f["properties"]["ed"] for f in fc["features"]]
    assert len(ids) == EXPECTED[city] and len(set(ids)) == len(ids)
    keys = [ed_key(e) for e in ids]
    assert all(a < b for a, b in zip(keys, keys[1:])), "Features not in ascending ED order (9.6)"


@pytest.mark.parametrize("city", EXPECTED)
def test_feature_properties_and_geometry(docs, city):
    x0, y0, x1, y1 = BBOX[city]
    for f in docs[city]["features"]:
        assert f["type"] == "Feature"
        p, g = f["properties"], f["geometry"]
        ed = p["ed"]
        assert list(p) == PROPS, ed
        assert p["city"] == city and p["quality"] in FLAGS, ed
        assert (p["reason"] is None) == (p["quality"] == "exact"), ed
        assert p["reason"] is None or p["reason"] in B.REASON_CODES, ed
        assert isinstance(p["sides"], list) and all(isinstance(s, str) and s for s in p["sides"]), ed
        for r in p["house_number_ranges"]:
            assert list(r) == ["street", "low", "high"] and isinstance(r["street"], str), ed
            assert type(r["low"]) is int and type(r["high"]) is int and r["low"] <= r["high"], ed
        assert isinstance(p["notes"], list) and all(isinstance(n, str) for n in p["notes"]), ed
        if p["quality"] == "unresolved":
            assert g is None, ed
            continue
        assert g["type"] == "Polygon" and len(g["coordinates"]) == 1, ed
        ring = g["coordinates"][0]
        assert len(ring) >= 4 and ring[0] == ring[-1], ed
        for lon, lat in ring:
            assert math.isfinite(lon) and math.isfinite(lat), ed
            assert x0 <= lon <= x1 and y0 <= lat <= y1, f"{ed}: [{lon}, {lat}] is not [lon, lat] in {city}"
            assert round(lon, 6) == lon and round(lat, 6) == lat, ed


def test_duplicate_boston_ed_has_one_feature_with_a_note(docs):
    f = [f for f in docs["boston"]["features"] if f["properties"]["ed"] == "15-346"]
    assert len(f) == 1
    assert any("rolls 3489, 3490" in n for n in f[0]["properties"]["notes"])


@pytest.mark.parametrize("city", EXPECTED)
def test_top_level_metadata(docs, city):
    fc = docs[city]
    assert fc["city"] == city
    assert type(fc["schema_version"]) is int and fc["schema_version"] > 0
    assert fc["tiger_vintage"] == 2024
    assert isinstance(fc["builder_version"], str) and fc["builder_version"].strip()
    feats = fc["features"]
    assert fc["quality_counts"] == {q: sum(f["properties"]["quality"] == q for f in feats) for q in FLAGS}


def test_build_report_shape(docs, report):
    assert len(B.REASON_CODES) == 17
    assert list(report["cities"]) == ["manhattan", "boston"]
    for city, r in report["cities"].items():
        feats = docs[city]["features"]
        assert (r["expected_eds"], r["actual_eds"]) == (EXPECTED[city], EXPECTED[city])
        assert r["quality"] == docs[city]["quality_counts"]
        assert set(r["reasons"]) == set(B.REASON_CODES)
        assert r["reasons"] == {c: sum(f["properties"]["reason"] == c for f in feats) for c in B.REASON_CODES}
        assert isinstance(r["street_misses"], list)
        for m in r["street_misses"]:
            assert isinstance(m["name"], str) and type(m["ed_count"]) is int and 1 <= m["ed_count"] <= len(feats)
        # Requirement 5.5: each name once, sorted by ed_count descending then name (an empty list until rebuilt)
        assert len({m["name"] for m in r["street_misses"]}) == len(r["street_misses"])
        assert r["street_misses"] == sorted(r["street_misses"], key=lambda m: (-m["ed_count"], m["name"]))
    assert report["cities"]["manhattan"]["duplicate_eds"] == []
    assert report["cities"]["boston"]["metadata_records"] == BOSTON_RECORDS
    assert report["cities"]["boston"]["duplicate_eds"] == [{"ed": "15-346", "records": 2}]
    fx = report["boston_fixture_check"]
    assert fx["of"] == 18 and type(fx["count"]) is int and 0 <= fx["count"] <= 18
    assert fx["summary"] == f"{fx['count']} of 18"
    assert len(fx["not_counted"]) == 18 - fx["count"] and set(fx["no_geocode"]) <= set(fx["not_counted"])


def test_build_report_has_no_run_dependent_values():
    text = raw("build_report.json").decode("utf-8")
    assert not re.search(r"\d{4}-\d{2}-\d{2}|\d{2}:\d{2}:\d{2}", text), "timestamp in build_report.json (9.4)"
    assert '"/' not in text and not re.search(r'"[A-Za-z]:\\\\', text), "absolute path in build_report.json"
    assert os.path.expanduser("~") not in text


@pytest.mark.parametrize("city", EXPECTED)
def test_near_miss_corners_are_never_exact(docs, city):
    """Requirement 4.12: an ED with a corner_near_miss corner is approximate (or unresolved), never exact."""
    for f in docs[city]["features"]:
        p = f["properties"]
        if any("corner_near_miss" in n for n in p["notes"]):
            assert p["quality"] != "exact" and p["reason"] is not None, p["ed"]
