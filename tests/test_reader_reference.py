"""The committed Python reference counts must equal a fresh run (page-reader task 12.1; offline, free).

The TypeScript scorer is compared against this file, so it must never drift from the Python scorers.
Regenerate with `.venv/bin/python pipeline/reader_reference.py` only when a recording or scorer changes on purpose.
"""
import json, os
from lib import BASELINES
import reader_reference as RR


def test_committed_reference_equals_fresh_run():
    with open(RR.REFERENCE, newline="") as f:
        committed_text = f.read()
    assert committed_text == RR.render(RR.build_reference())


def test_reference_is_lf_sorted_and_has_measured_numbers():
    text = open(RR.REFERENCE, "rb").read().decode()
    assert "\r" not in text and text.endswith("\n")
    ref = json.loads(text)
    assert text == json.dumps(ref, indent=2, sort_keys=True) + "\n"
    s = ref["scans"]
    assert (s["sonnet_strip"]["counts"]["house_ok"], s["sonnet_strip"]["counts"]["house_entries"]) == (367, 369)
    assert (s["haiku_strip"]["counts"]["house_ok"], s["haiku_strip"]["counts"]["house_entries"]) == (357, 367)
    h = ref["households"]["sonnet"]["fields"]
    assert h["surname_close"] == [67, 70] and h["given_close"] == [72, 75]
