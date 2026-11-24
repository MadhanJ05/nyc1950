"""Page_Index builder (page-reader task 13.1; requirements 2.1, 2.2, 2.3, 2.5, 2.6).

Synthetic NARA metadata only: app/tests/reader/fixtures/page_index.small.metadata.json is the shared
input. Its expected output is app/tests/reader/fixtures/page_index.small.json, which the TypeScript loader
test (app/tests/reader/validate.test.ts) expands and compares with the same metadata. Free and offline.
Scratch files go in tests/results/tmp/.
"""
import json, os, shutil, uuid

import pytest

import build_page_index as B

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
FIX = os.path.join(REPO, "app", "tests", "reader", "fixtures")
METADATA = os.path.join(FIX, "page_index.small.metadata.json")
EXPECTED = os.path.join(FIX, "page_index.small.json")
SCRATCH = os.path.join(REPO, "tests", "results", "tmp")

MANHATTAN_EDS = ["31-1450", "31-1451", "31-1452", "31-1453", "31-1454"]
BOSTON_EDS = ["15-1029", "15-346", "15-9000"]    # 15-9000 holds a cover sheet only


@pytest.fixture
def work():
    d = os.path.join(SCRATCH, "pib_" + uuid.uuid4().hex[:10])
    os.makedirs(d)
    yield d
    shutil.rmtree(d, ignore_errors=True)


def read(path, mode="r"):
    with open(path, mode) as fh:
        return fh.read()


def write_json(path, obj):
    with open(path, "w") as fh:
        json.dump(obj, fh)


class Env:
    """A scratch layout: nara/{ny,ma}.json, outlines/{manhattan,boston}.geojson, out/page_index.json."""

    def __init__(self, work):
        self.nara = os.path.join(work, "nara")
        self.outlines = os.path.join(work, "outlines")
        self.out = os.path.join(work, "out", "page_index.json")
        for d in (self.nara, self.outlines, os.path.dirname(self.out)):
            os.makedirs(d)
        meta = json.load(open(METADATA))
        write_json(os.path.join(self.nara, "ny.json"), meta["ny"])
        write_json(os.path.join(self.nara, "ma.json"), meta["ma"])
        self.set_outlines(MANHATTAN_EDS, ["15-1029", "15-346"])

    def set_outlines(self, manhattan, boston):
        for name, eds in (("manhattan", manhattan), ("boston", boston)):
            write_json(os.path.join(self.outlines, name + ".geojson"),
                       {"type": "FeatureCollection",
                        "features": [{"type": "Feature", "geometry": None, "properties": {"ed": e}} for e in eds]})

    def run(self, capsys):
        code = B.main(["--out", self.out, "--outlines", self.outlines, "--nara", self.nara])
        cap = capsys.readouterr()
        return code, cap.out, cap.err

    def leftovers(self):
        return sorted(os.listdir(os.path.dirname(self.out)))


def expand(index, city, ed):
    """[(file, folder, image_index)] for every file of an ED, cover sheet included (index 0)."""
    out, i = [], 0
    for run in index["cities"][city][ed]:
        for suffix in run["files"]:
            out.append((run["prefix"] + suffix, run["folder"], i))
            i += 1
    return out


def from_metadata(meta, city):
    """The same expansion computed straight from the raw NARA records."""
    place = {"manhattan": ("ny", "New York"), "boston": ("ma", "Boston, Suffolk")}[city]
    out = {}
    for c in meta[place[0]]["county/city"]:
        if c["name"] != place[1]:
            continue
        for rec in c["enumeration"]:
            si = rec["schedule_image"]
            files = out.setdefault(rec["ed"], [])
            for f in si["files"]:
                files.append((f, si["folder"], len(files)))
    return out


# ---- content (requirements 2.1, 2.2) ----

def test_output_is_byte_identical_to_the_shared_fixture(work, capsys):
    env = Env(work)
    code, out, err = env.run(capsys)
    assert code == 0, err
    assert read(env.out, "rb") == read(EXPECTED, "rb")


def test_one_entry_per_distinct_ed_of_the_exact_place_only(work, capsys):
    env = Env(work)
    assert env.run(capsys)[0] == 0
    idx = json.load(open(env.out))
    assert sorted(idx["cities"]["manhattan"]) == MANHATTAN_EDS      # no Kings 41-1, no "New Yorkville" 31-9999
    assert sorted(idx["cities"]["boston"]) == BOSTON_EDS            # no plain "Suffolk" 15-8888


def test_split_roll_ed_gets_one_run_per_record_each_with_its_own_folder(work, capsys):
    env = Env(work)
    assert env.run(capsys)[0] == 0
    runs = json.load(open(env.out))["cities"]["boston"]["15-346"]
    assert [r["folder"][-6:] for r in runs] == ["100002", "100003"]     # metadata order, not folder order
    assert [len(r["files"]) for r in runs] == [3, 2]


def test_expanding_the_runs_reproduces_every_metadata_file_list_in_order(work, capsys):
    env = Env(work)
    assert env.run(capsys)[0] == 0
    idx, meta = json.load(open(env.out)), json.load(open(METADATA))
    for city in ("manhattan", "boston"):
        want = from_metadata(meta, city)
        assert sorted(idx["cities"][city]) == sorted(want)
        for ed, rows in want.items():
            got = expand(idx, city, ed)
            assert got == rows
            assert got[0][2] == 0 and got[0][0].endswith("-0001.jpg")      # cover sheet stays at index 0


def test_prefix_is_lossless_for_odd_names():
    # no "-" in the names, one name, empty list, names that share only part of the number
    assert B.split_prefix([]) == ("", [])
    assert B.split_prefix(["a.jpg", "b.jpg"]) == ("", ["a.jpg", "b.jpg"])
    assert B.split_prefix(["x-0001.jpg"]) == ("x-", ["0001.jpg"])
    p, s = B.split_prefix(["x-y-0009.jpg", "x-y-0010.jpg"])
    assert p == "x-y-" and [p + t for t in s] == ["x-y-0009.jpg", "x-y-0010.jpg"]


# ---- format and determinism (requirement 2.3) ----

def test_file_is_sorted_compact_json_with_one_lf_and_no_temp_file(work, capsys):
    env = Env(work)
    assert env.run(capsys)[0] == 0
    raw = read(env.out, "rb")
    assert raw.endswith(b"}\n") and not raw.endswith(b"\n\n") and b"\r" not in raw
    text = raw.decode()
    assert text == json.dumps(json.loads(text), sort_keys=True, separators=(",", ":")) + "\n"
    assert env.leftovers() == ["page_index.json"]


def test_two_runs_on_the_same_metadata_are_byte_identical(work, capsys):
    env = Env(work)
    assert env.run(capsys)[0] == 0
    first = read(env.out, "rb")
    os.remove(env.out)
    assert env.run(capsys)[0] == 0
    assert read(env.out, "rb") == first


def test_success_replaces_the_old_file_and_prints_the_summary(work, capsys):
    env = Env(work)
    with open(env.out, "w") as fh:
        fh.write("old")
    code, out, err = env.run(capsys)
    assert code == 0
    assert read(env.out, "rb") == read(EXPECTED, "rb")
    assert "manhattan: 5 EDs, 9 pages" in out and "boston: 3 EDs, 10 pages" in out and "9 runs" in out


# ---- error exits: exit 1, named cause, old file unchanged (requirements 2.5, 2.6) ----

def assert_failed_cleanly(env, code, err, *needles):
    assert code == 1
    for n in needles:
        assert n in err, err
    assert read(env.out) == "old"
    assert env.leftovers() == ["page_index.json"]                    # no temp file left behind


def with_old_file(env):
    with open(env.out, "w") as fh:
        fh.write("old")


def test_missing_metadata_file_exits_1(work, capsys):
    env = Env(work)
    with_old_file(env)
    os.remove(os.path.join(env.nara, "ma.json"))
    code, _, err = env.run(capsys)
    assert_failed_cleanly(env, code, err, "missing", "ma.json")


@pytest.mark.parametrize("name,content,word", [
    ("ny.json", "{not json", "corrupt"),
    ("ny.json", "", "corrupt"),
    ("ma.json", "[]", "corrupt"),                                    # valid JSON, wrong shape
    ("ma.json", json.dumps({"county/city": [{"name": "Boston, Suffolk", "enumeration": [{"ed": "15-1"}]}]}), "corrupt"),
    ("ma.json", json.dumps({"county/city": [{"name": "Boston, Suffolk", "enumeration": [
        {"ed": "15-1", "schedule_image": {"folder": "f", "files": [1]}}]}]}), "corrupt"),
    ("ny.json", json.dumps({"county/city": [{"name": "Kings", "enumeration": []}]}), "no ED"),   # place absent
])
def test_corrupt_metadata_exits_1(work, capsys, name, content, word):
    env = Env(work)
    with_old_file(env)
    with open(os.path.join(env.nara, name), "w") as fh:
        fh.write(content)
    code, _, err = env.run(capsys)
    assert_failed_cleanly(env, code, err, word, name)


def test_output_over_the_size_limit_exits_1(work, capsys, monkeypatch):
    env = Env(work)
    with_old_file(env)
    monkeypatch.setattr(B, "MAX_BYTES", 100)
    code, _, err = env.run(capsys)
    assert_failed_cleanly(env, code, err, "bytes", "limit")


def test_limit_is_5_000_000_bytes_and_a_file_at_the_limit_passes(work, capsys, monkeypatch):
    assert B.MAX_BYTES == 5_000_000
    env = Env(work)
    size = len(read(EXPECTED, "rb"))
    monkeypatch.setattr(B, "MAX_BYTES", size)
    assert env.run(capsys)[0] == 0
    monkeypatch.setattr(B, "MAX_BYTES", size - 1)
    os.remove(env.out)
    assert env.run(capsys)[0] == 1
    assert env.leftovers() == []


def test_outline_eds_without_entry_or_with_cover_sheet_only_are_all_listed(work, capsys):
    env = Env(work)
    with_old_file(env)
    env.set_outlines(MANHATTAN_EDS + ["31-7777", "31-8888"], ["15-1029", "15-346", "15-9000", "15-6666", "15-6667"])
    code, _, err = env.run(capsys)
    assert_failed_cleanly(env, code, err, "31-7777", "31-8888", "15-9000", "15-6666", "15-6667")
    assert "15-1029" not in err and "31-1450" not in err


def test_outline_ed_that_only_exists_in_the_other_city_has_no_entry(work, capsys):
    env = Env(work)
    with_old_file(env)
    env.set_outlines(MANHATTAN_EDS, ["15-1029", "31-1450"])         # a Manhattan ED in the Boston outline
    code, _, err = env.run(capsys)
    assert_failed_cleanly(env, code, err, "31-1450")


@pytest.mark.parametrize("breakage", ["missing", "corrupt"])
def test_missing_or_corrupt_outline_file_exits_1(work, capsys, breakage):
    env = Env(work)
    with_old_file(env)
    path = os.path.join(env.outlines, "boston.geojson")
    if breakage == "missing":
        os.remove(path)
    else:
        with open(path, "w") as fh:
            fh.write('{"features": [{"properties": {}}]}')
    code, _, err = env.run(capsys)
    assert_failed_cleanly(env, code, err, breakage, "boston.geojson")


def test_a_failed_first_run_creates_no_file(work, capsys):
    env = Env(work)
    env.set_outlines(MANHATTAN_EDS + ["31-7777"], [])
    code, _, err = env.run(capsys)
    assert code == 1 and "31-7777" in err
    assert env.leftovers() == []


def test_default_paths_point_at_the_committed_locations():
    assert B.OUT == os.path.join(REPO, "data", "ref", "page_index.json")
    assert B.OUTLINES == os.path.join(REPO, "data", "outlines")


# ---- --allow-cover-only (explicit opt-in; the default stays strict) ----

def test_allow_cover_only_writes_the_index_and_warns_for_each_cover_only_ed(work, capsys):
    env = Env(work)
    env.set_outlines(MANHATTAN_EDS, ["15-1029", "15-9000"])
    code = B.main(["--out", env.out, "--outlines", env.outlines, "--nara", env.nara, "--allow-cover-only"])
    cap = capsys.readouterr()
    assert code == 0
    assert "warning" in cap.err and "15-9000" in cap.err and "15-1029" not in cap.err
    assert read(env.out, "rb") == read(EXPECTED, "rb")


def test_allow_cover_only_still_fails_for_an_ed_with_no_entry(work, capsys):
    env = Env(work)
    with_old_file(env)
    env.set_outlines(MANHATTAN_EDS + ["31-7777"], ["15-9000"])
    code = B.main(["--out", env.out, "--outlines", env.outlines, "--nara", env.nara, "--allow-cover-only"])
    err = capsys.readouterr().err
    assert_failed_cleanly(env, code, err, "31-7777")
    assert "15-9000" not in err
