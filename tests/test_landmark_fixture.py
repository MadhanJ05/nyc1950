"""The committed Landmark_Fixture (nyc-map task 7.6; Requirements 47.6, 47.7, 52.8): it passes the Landmark_Validator,
every entry is an unchanged copy of the committed Landmark_Table's entry, and it is what the builder writes now.
Offline.
"""
import copy
import json

import pytest

import build_landmark_fixture as blf
import landmark_table as lt


def _load(p):
    with open(p, encoding="utf-8") as f:
        return json.load(f)


def test_the_committed_fixture_passes_the_validator():
    assert lt.validate(_load(blf.FIXTURE)) == []


def test_every_entry_is_the_table_entry_unchanged():
    table, fx = _load(lt.TABLE), _load(blf.FIXTURE)
    for key in ("landmarks", "neighborhoods"):
        by_id = {e["id"]: e for e in table[key]}
        assert fx[key], key
        for e in fx[key]:
            assert e == by_id[e["id"]], e["id"]
    assert [fx["version"], fx["compiled"]] == [table["version"], table["compiled"]]


def test_it_is_current_and_holds_the_compare_landmark_with_a_point():
    assert blf.fixture_of(_load(lt.TABLE)) == _load(blf.FIXTURE)
    compare = next(e for e in _load(blf.FIXTURE)["landmarks"] if e["id"] == blf.COMPARE_ID)
    assert compare["geometry"]["type"] == "Point"


def test_it_refuses_an_invalid_table_or_a_missing_id():
    table = _load(lt.TABLE)
    bad = copy.deepcopy(table)
    bad["landmarks"][0]["fate"] = "x" * 61
    with pytest.raises(ValueError, match="validator"):
        blf.fixture_of(bad)
    short = copy.deepcopy(table)
    short["landmarks"] = [e for e in short["landmarks"] if e["id"] != blf.COMPARE_ID]
    with pytest.raises(ValueError, match=blf.COMPARE_ID):
        blf.fixture_of(short)
