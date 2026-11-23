"""The scorer must reproduce the measured feasibility results from the stored baselines (offline, free)."""
import json, os
from lib import FIXTURES, BASELINES
import score as S
import run_households as RH

KEY = json.load(open(os.path.join(FIXTURES, "house_numbers_key.json")))
HKEY = json.load(open(os.path.join(FIXTURES, "households_key.json")))


def load(name):
    return json.load(open(os.path.join(BASELINES, name)))


def test_answer_key_size():
    assert len(KEY) == 29
    assert sum(1 for p in KEY.values() for e in p["entries"] if e["house"]) == 371


def test_sonnet_house_numbers_baseline():
    st, _ = S.score(KEY, load("pages_sonnet_strip.json"), list(KEY))
    assert (st["house_ok"], st["house_entries"]) == (367, 369)


def test_haiku_house_numbers_baseline():
    st, _ = S.score(KEY, load("pages_haiku_strip.json"), list(KEY))
    assert (st["house_ok"], st["house_entries"]) == (357, 367)


def test_sonnet_households_baseline():
    tot, _ = RH.score(HKEY, load("households_sonnet.json"))
    assert tot["surname_close"] == [67, 70]
    assert tot["given_close"] == [72, 75]
    assert tot["age"] == [81, 81]
