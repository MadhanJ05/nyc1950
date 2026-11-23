"""Slow: the full offline Outline_Builder run twice gives byte-identical files (Property 16; Requirement 9.5).
Run with: RUN_SLOW=1 .venv/bin/pytest -q tests/test_outline_build_slow.py   (free, offline)

Builds Manhattan and Boston from the real local inputs (data/nara, data/tiger, data/ref/corner_cache.json,
tests/fixtures) twice, each into its own temp dir, with every socket call blocked, and compares the bytes of
manhattan.geojson, boston.geojson and build_report.json. Never writes to data/outlines/.

Expected EDs are 2,445 Manhattan and 1,307 Boston: Boston's metadata has 1,308 records but lists ED 15-346
twice (rolls 3489 and 3490), so the builder writes one Feature for it and the report keeps metadata_records
1308 and duplicate_eds. A real build must therefore exit 0; any non-zero exit (2 preflight, 3 ED count, 4 output
check) fails the test.
"""
# Feature: district-resolver, Property 16: Outline file invariants and byte-identical output
# **Validates: Requirements 8.1, 9.1, 9.2, 9.3, 9.5, 9.6**
import io, json, os, socket, time
import pytest
import build_outlines as B
from lib import CENSUS, TIGER_DIR

FILES = ("manhattan.geojson", "boston.geojson", "build_report.json")
NARA_FILES = [os.path.join(CENSUS, B.CITIES[c].nara_file) for c in B.CITY_ORDER]

pytestmark = pytest.mark.skipif(
    os.environ.get("RUN_SLOW") != "1" or B.check_inputs(TIGER_DIR) or not all(map(os.path.isfile, NARA_FILES)),
    reason="slow; set RUN_SLOW=1 and run data/fetch_data.sh (network and landmark TIGER files, NARA metadata)")


@pytest.fixture
def no_network(monkeypatch):
    """Socket guard: any connection or name lookup is recorded and fails the call."""
    attempts = []

    def blocked(*a, **k):
        attempts.append(a)
        raise OSError("network blocked by test")

    monkeypatch.setattr(socket.socket, "connect", blocked)
    monkeypatch.setattr(socket.socket, "connect_ex", blocked)
    monkeypatch.setattr(socket, "create_connection", blocked)
    monkeypatch.setattr(socket, "getaddrinfo", blocked)
    return attempts


def build_once(out_dir):
    out, err = io.StringIO(), io.StringIO()
    t0 = time.monotonic()
    code = B.build(B.CITY_ORDER, str(out_dir), B.LocalSources(), out=out, err=err)
    return code, time.monotonic() - t0, out.getvalue(), err.getvalue()


def test_full_offline_build_twice_is_byte_identical(tmp_path, no_network):
    runs = []
    for name in ("first", "second"):
        code, secs, out, err = build_once(tmp_path / name)
        assert code == 0, f"{name} build exited {code}:\n{err}"
        assert sorted(os.listdir(tmp_path / name)) == sorted(FILES)   # no temp dir or stray file left
        runs.append((code, secs, err))
    assert no_network == [], f"the offline build tried the network: {no_network[:3]}"
    assert runs[0][2] == runs[1][2]                                   # same messages
    for name in FILES:
        a, b = (tmp_path / "first" / name).read_bytes(), (tmp_path / "second" / name).read_bytes()
        assert a == b, f"{name} differs between two offline builds"
        assert b"\r" not in a and a.endswith(b"\n")
        a.decode("utf-8")
    report = json.loads((tmp_path / "first" / "build_report.json").read_bytes())
    counts = {c: (r["expected_eds"], r["actual_eds"]) for c, r in report["cities"].items()}
    assert counts == {"manhattan": (2445, 2445), "boston": (1307, 1307)}, counts
    bos = report["cities"]["boston"]
    assert bos["metadata_records"] == 1308
    assert bos["duplicate_eds"] == [{"ed": "15-346", "records": 2}]
    print(f"\nbuild times: {runs[0][1]:.1f} s, {runs[1][1]:.1f} s; exit {runs[0][0]}; expected/actual EDs {counts}")
