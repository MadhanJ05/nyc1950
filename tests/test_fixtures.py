"""Fixture integrity: 64 resolver test addresses, each with a real 1950 district (needs data/fetch_data.sh)."""
import json, os
import pytest
from lib import FIXTURES, CENSUS, find_ed

ROUNDS = ["resolver_addresses_round1.json", "resolver_addresses_nyc_boston.json"]
ADDRS = [a for f in ROUNDS for a in json.load(open(os.path.join(FIXTURES, f)))]


def test_address_count_and_unique_ids():
    assert len(ADDRS) == 64
    assert len({a[0] for a in ADDRS}) == 64


@pytest.mark.skipif(not os.path.exists(os.path.join(CENSUS, "ny.json")), reason="run data/fetch_data.sh first")
def test_every_truth_district_exists():
    for tid, state, city, truth, addr, cityst in ADDRS:
        assert find_ed(state, truth)[1]["schedule_image"]["files"], tid
