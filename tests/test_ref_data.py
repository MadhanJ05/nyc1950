"""Alias_Table and Coverage_Table committed data and the Alias_Table loader. Offline, free.
Requirements 5.1, 5.2, 5.6, 10.3."""
import copy, json, os
import pytest
import ref_data
from ref_data import AliasTableError, load_aliases
from street_key import normalize

REF = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "data", "ref")
ALIASES = os.path.join(REF, "aliases.json")
COVERAGE = os.path.join(REF, "coverage.json")


def _write(tmp_path, obj, name="aliases.json"):
    p = tmp_path / name
    p.write_text(obj if isinstance(obj, str) else json.dumps(obj), encoding="utf-8")
    return str(p)


def _table(entry):
    return {"schema_version": 1, "cities": {"manhattan": [entry]}}


GOOD = {"old": "4th Ave", "new": "Park Ave S", "source": "renamed"}


# ---- committed files ----

def test_committed_aliases_have_required_entries():
    a = load_aliases(ALIASES)
    by_old = {e.old_key: e for e in a["manhattan"]}
    e4 = by_old[normalize("4th Ave")]
    assert e4.new_key == normalize("Park Ave S") and not e4.vanished
    e6 = by_old[normalize("6th Ave")]
    assert e6.new_key == normalize("Avenue of the Americas")
    am = by_old[normalize("Amsterdan Ave")]       # typo in the NARA text
    assert am.new_key == normalize("Amsterdam Ave") and am.source == "Typo in NARA description; same avenue"
    assert all(e.source and len(e.source) <= 500 for c in a.values() for e in c)
    assert all(e.vanished == (e.new is None) for c in a.values() for e in c)


def test_committed_coverage_has_required_aliases_and_zips():
    cov = json.load(open(COVERAGE))
    assert cov["schema_version"] == 1
    m, b = cov["cities"]["manhattan"], cov["cities"]["boston"]
    assert m["state"] == "NY" and b["state"] == "MA"
    assert m["aliases"] == ["Manhattan", "New York", "New York City", "NYC", "NY"]
    assert m["zips"] == [[10001, 10282]]
    # district-resolver Req 10.19: the Census geocoder finds no match under "Manhattan, NY".
    assert m["geocoder_names"] == {"Manhattan": "New York"}
    assert "geocoder_names" not in b
    assert set(b["aliases"]) == {
        "Boston", "Allston", "Brighton", "Charlestown", "Dorchester", "East Boston", "Hyde Park",
        "Jamaica Plain", "Mattapan", "Roslindale", "Roxbury", "South Boston", "West Roxbury", "Back Bay",
        "Beacon Hill", "South End", "North End", "West End", "Mission Hill", "Fenway"}
    assert b["zips"] == [[2108, 2137], 2163, 2199, 2203, 2210, 2215]


# ---- loader: valid input ----

def test_loads_valid_new_and_vanished(tmp_path):
    p = _write(tmp_path, {"schema_version": 1, "cities": {
        "manhattan": [GOOD], "boston": [{"old": "Colon St", "vanished": True, "source": "cleared"}]}})
    a = load_aliases(p)
    assert a["manhattan"][0].new_key == normalize("Park Ave S")
    assert a["boston"][0].vanished and a["boston"][0].new is None and a["boston"][0].new_key is None


def test_source_of_exactly_500_characters_is_accepted(tmp_path):
    assert load_aliases(_write(tmp_path, _table({**GOOD, "source": "x" * 500})))


# ---- loader: error cases (5.6) ----

def test_missing_file_names_file(tmp_path):
    p = str(tmp_path / "nope.json")
    with pytest.raises(AliasTableError) as ei:
        load_aliases(p)
    assert p in str(ei.value)


def test_invalid_json_names_file(tmp_path):
    p = _write(tmp_path, "{not json")
    with pytest.raises(AliasTableError) as ei:
        load_aliases(p)
    assert p in str(ei.value)


BAD_ENTRIES = {
    "missing old": {"new": "Park Ave S", "source": "s"},
    "empty old": {"old": "", "new": "Park Ave S", "source": "s"},
    "invalid old": {"old": "...", "new": "Park Ave S", "source": "s"},
    "old over 200 chars": {"old": "a" * 201, "new": "Park Ave S", "source": "s"},
    "neither new nor vanished": {"old": "4th Ave", "source": "s"},
    "both new and vanished": {"old": "4th Ave", "new": "Park Ave S", "vanished": True, "source": "s"},
    "empty new": {"old": "4th Ave", "new": "", "source": "s"},
    "invalid new": {"old": "4th Ave", "new": "!!", "source": "s"},
    "vanished false": {"old": "4th Ave", "vanished": False, "source": "s"},
    "missing source": {"old": "4th Ave", "new": "Park Ave S"},
    "empty source": {"old": "4th Ave", "new": "Park Ave S", "source": ""},
    "source over 500 chars": {"old": "4th Ave", "new": "Park Ave S", "source": "x" * 501},
    "non-string source": {"old": "4th Ave", "new": "Park Ave S", "source": 5},
}


@pytest.mark.parametrize("entry", BAD_ENTRIES.values(), ids=BAD_ENTRIES.keys())
def test_invalid_entry_names_file_city_and_old(tmp_path, entry):
    p = _write(tmp_path, _table(entry))
    with pytest.raises(AliasTableError) as ei:
        load_aliases(p)
    msg = str(ei.value)
    assert p in msg and "manhattan" in msg
    if isinstance(entry.get("old"), str) and entry["old"] and len(entry["old"]) <= 200:
        assert entry["old"] in msg


@pytest.mark.parametrize("doc", [
    [], {"cities": {}}, {"schema_version": 2, "cities": {}}, {"schema_version": 1},
    {"schema_version": 1, "cities": []}, {"schema_version": 1, "cities": {"boston": {}}},
], ids=["not-object", "no-version", "bad-version", "no-cities", "cities-list", "city-not-list"])
def test_invalid_structure_names_file(tmp_path, doc):
    p = _write(tmp_path, doc)
    with pytest.raises(AliasTableError) as ei:
        load_aliases(p)
    assert p in str(ei.value)
