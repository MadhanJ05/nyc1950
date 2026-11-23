"""Street_Normalizer (Python) against the shared golden file. Offline, free.
Requirements 2.1-2.6, 3.2."""
import json, os
import pytest
import street_key as SK

GOLDEN = json.load(open(os.path.join(os.path.dirname(__file__), "fixtures", "street_keys_golden.json")))
ENTRIES = GOLDEN["entries"]
VALID = [e for e in ENTRIES if e["key"] is not None]
INVALID = [e for e in ENTRIES if e["key"] is None]


def test_golden_file_shape():
    assert GOLDEN["schema_version"] == 1
    assert len(ENTRIES) >= 40
    assert len(INVALID) >= 4
    assert any(len(e["in"]) == 201 for e in INVALID)
    ins = [e["in"] for e in ENTRIES]
    assert "" in ins and any(i and not i.strip() for i in ins) and any(i and not any(c.isalnum() for c in i) for i in ins)


def test_types_table_equals_golden():
    assert SK.TYPES == GOLDEN["types"]


@pytest.mark.parametrize("entry", VALID, ids=[repr(e["in"][:30]) for e in VALID])
def test_golden_valid_entry(entry):
    assert tuple(SK.normalize(entry["in"])) == tuple(entry["key"])


@pytest.mark.parametrize("entry", INVALID, ids=[repr(e["in"][:30]) for e in INVALID])
def test_golden_invalid_entry(entry):
    assert SK.normalize(entry["in"]) is None


@pytest.mark.parametrize("entry", VALID, ids=[repr(e["in"][:30]) for e in VALID])
def test_round_trip(entry):
    k = SK.normalize(entry["in"])
    assert SK.normalize(SK.format(k)) == k


def test_non_string_is_invalid_without_raising():
    for bad in (None, 7, b"Main St", ["Main St"]):
        assert SK.normalize(bad) is None


def test_valid_keys_never_have_empty_core():
    assert all(e["key"][1] for e in VALID)


def test_direction_differences_give_different_keys():
    names = ["E 7th St", "W 7th St", "7th St"]
    assert len({SK.normalize(n) for n in names}) == 3
    assert SK.normalize("S Huntington Ave") != SK.normalize("Huntington Ave")


def test_tiger2_nd_delegates():
    import tiger2
    assert tiger2.nd("Huntington Ave S") == ("s", "huntington", "ave")
    assert tiger2.nd("") == ("", "", "")


def test_mt_and_mount_are_the_same_core_word():
    k = SK.StreetKey("w", "mount morris park", "")
    for n in ("Mt. Morris Park West", "Mt Morris Park W", "Mount Morris Park W", "MT. MORRIS PARK W."):
        assert SK.normalize(n) == k
    assert SK.normalize("Mt. Eden Ave") == SK.normalize("Mount Eden Avenue") == SK.StreetKey("", "mount eden", "ave")
    assert SK.normalize("Mt") == SK.normalize("Mount")
