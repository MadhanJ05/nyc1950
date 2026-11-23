"""Requirement 1.9: run the Boundary_Parser over every Manhattan and Boston ED in the local NARA metadata.

Offline and free. Skipped when data/nara/ny.json or data/nara/ma.json is absent (run data/fetch_data.sh).
"""
import json
import os

import pytest

NARA = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "data", "nara")
FILES = {"manhattan": os.path.join(NARA, "ny.json"), "boston": os.path.join(NARA, "ma.json")}

pytestmark = pytest.mark.skipif(not all(os.path.exists(p) for p in FILES.values()),
                                reason="data/nara/ny.json or ma.json missing; run data/fetch_data.sh")

# city -> (county/city entry name in the state file, ED count, EDs whose Boundary_Text contains 'Bounded by')
CITIES = {
    "manhattan": ("New York", 2445, 2297),
    "boston": ("Boston, Suffolk", 1308, 1215),
}
PARSER_REASONS = {"no_boundary_text", "institution_only", "no_streets_parsed"}


def _has_bounded_by(desc):
    return isinstance(desc, str) and "bounded by" in desc.lower()


@pytest.fixture(scope="module", params=sorted(CITIES))
def parsed(request):
    """(city, [(ed_id, description, ParseResult)]) for every ED of the city; parser exceptions fail the test."""
    import tiger2 as T
    city = request.param
    county, _, _ = CITIES[city]
    with open(FILES[city]) as fh:
        meta = json.load(fh)
    eds = [e for c in meta["county/city"] if c["name"] == county for e in c["enumeration"]]
    out, errors = [], []
    for e in eds:
        try:
            out.append((e["ed"], e.get("description"), T.parse_sides(e.get("description"))))
        except Exception as exc:  # Requirement 1.9: the parser completes without raising
            errors.append(f"{e['ed']}: {exc!r}")
    assert not errors, f"{city}: parse_sides raised on {len(errors)} EDs: {errors[:5]}"
    return city, out


def test_every_ed_is_parsed(parsed):
    city, rows = parsed
    # counts are metadata records; Boston lists ED 15-346 twice (two microfilm folders), so 1,307 distinct ids
    assert len(rows) == CITIES[city][1]


def test_bounded_by_texts_yield_sides(parsed):
    city, rows = parsed
    _, _, n_bounded = CITIES[city]
    bounded = [(ed, r) for ed, desc, r in rows if _has_bounded_by(desc)]
    assert len(bounded) >= n_bounded
    no_streets = [ed for ed, r in bounded if r.reason == "no_streets_parsed"]  # the criterion 1.8 cases
    missing = [ed for ed, r in bounded if not r.sides and r.reason != "no_streets_parsed"]
    assert not missing, f"{city}: 'Bounded by' text without Sides or no_streets_parsed: {missing[:10]}"
    with_sides = [ed for ed, r in bounded if r.sides]
    assert len(with_sides) >= n_bounded - len(no_streets)
    for ed, r in bounded:
        if r.sides:
            assert r.reason is None, ed
            assert all(isinstance(s["name"], str) and s["name"].strip() for s in r.sides), ed


def test_zero_side_eds_have_a_reason_code(parsed):
    city, rows = parsed
    for ed, desc, r in rows:
        if not r.sides:
            assert r.reason in PARSER_REASONS, f"{city} {ed}: zero Sides with reason {r.reason!r}"
            if not _has_bounded_by(desc):  # 1.6/1.7 apply only to texts without 'Bounded by'
                assert r.reason in ("no_boundary_text", "institution_only"), f"{city} {ed}: {r.reason!r}"
