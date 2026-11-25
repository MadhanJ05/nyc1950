"""The committed Street_Similarity / Street_Snap golden table equals a fresh run (page-reader task 27.3).

The test only reads the fixture. It never writes it.
"""
import json

import street_similarity_golden as golden


def test_committed_table_equals_fresh_run():
    with open(golden.OUT, "rb") as fh:
        committed = fh.read()
    assert committed == golden.render(golden.build()).encode("utf-8")
    assert committed.endswith(b"\n") and not committed.endswith(b"\n\n") and b"\r" not in committed


def test_table_shape_and_limits():
    table = json.loads(open(golden.OUT, encoding="utf-8").read())
    pairs, snaps = table["pairs"], table["snaps"]
    assert len(pairs) >= 100 and len(snaps) >= 20
    assert sum(1 for r in pairs if 200 * r["m"] < 88 * r["t"]) >= 10
    assert sum(1 for r in pairs if 200 * r["m"] >= 88 * r["t"]) >= 10
    assert all(set(r) == {"a", "b", "m", "t", "ratio"} and r["t"] == len(r["a"]) + len(r["b"]) for r in pairs)
    assert any(r["a"] == "" for r in pairs) and any(r["b"] == "" for r in pairs)
    assert any(any(ch.isdigit() for ch in r["a"]) for r in pairs)
    assert any(r["a"].startswith(("n ", "s ", "e ", "w ")) for r in pairs)
    blue = [r for r in pairs if (r["a"], r["b"]) == ("blue quill ave", "blue hill ave")]
    assert len(blue) == 1 and round(blue[0]["ratio"], 4) == 0.8889 and (blue[0]["m"], blue[0]["t"]) == (12, 27)
    assert all(set(r) == {"effective", "known", "expected"} for r in snaps)
    assert all(r["expected"] == "" or r["expected"] in r["known"] for r in snaps)
    assert any(r["expected"] for r in snaps) and any(not r["expected"] for r in snaps)
