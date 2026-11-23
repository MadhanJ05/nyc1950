"""Slow regression: offline TIGER resolver on the 35 Manhattan/Boston addresses (Census geocoder, cached).
Run with: RUN_SLOW=1 .venv/bin/pytest -q tests/test_resolver_regression.py   (free; takes a few minutes)
Lookups go through tiger2.GCACHE: corners from data/ref/corner_cache.json (tiger2.GCACHE_PATH), the fixture
addresses from tests/fixtures/geocode_cache.json. An address in neither is fetched from the Census geocoder."""
import json, os
import pytest
from lib import FIXTURES, TIGER_DIR

pytestmark = pytest.mark.skipif(os.environ.get("RUN_SLOW") != "1" or not os.path.isdir(TIGER_DIR),
                                reason="slow; set RUN_SLOW=1 and run data/fetch_data.sh")


def test_manhattan_and_boston_floor():
    import tiger2 as T
    from tiger_test import COUNTY
    targets = json.load(open(os.path.join(FIXTURES, "resolver_addresses_nyc_boston.json")))
    nets, hits = {}, {"Manhattan": 0, "Boston": 0}
    for tid, state, city, truth, addr, cityst in targets:
        nets.setdefault(city, T.load(COUNTY[city]))
        nodes, idx = nets[city]
        for m in T.geocode_ok(f"{addr}, {cityst}")[:3]:
            lidx = T.local(nodes, idx, m["lat"], m["lon"], T.RADIUS.get(city, 1500))
            ex, ap, _ = T.resolve(state, city, cityst, m["lat"], m["lon"], lidx, truth)
            if truth in (ex or ap):
                hits[city] += 1
                break
    assert hits["Manhattan"] >= 15   # measured 21 Nov: 15/17
    assert hits["Boston"] >= 7       # measured 21 Nov: 7/18; target >= 13 by build day 3
