"""Showcase_Selector (page-reader task 15.1; requirements 17.1 to 17.11). Free and offline.

Synthetic NARA metadata with synthetic ED IDs (99-xxx) in a scratch directory. These tests never read or assert
on the real Showcase_EDs list (Requirement 17.11). Scratch files go in tests/results/tmp/.
"""
import json, os, shutil, socket, uuid

import pytest

import select_showcases as S

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SCRATCH = os.path.join(REPO, "tests", "results", "tmp")

BOSTON_PLACE, MANHATTAN_PLACE = "Boston, Suffolk", "New York"

# small West_End_Streets list used by the synthetic runs
STREETS = {"schema_version": 1, "streets": [
    {"name": "Cambridge", "kind": "street", "source": "test"},
    {"name": "Chambers", "kind": "street", "source": "test"},
    {"name": "N. Russell", "kind": "street", "source": "test"},
    {"name": "Poplar", "kind": "street", "source": "test"},
    {"name": "Charles River", "kind": "other", "source": "test"},
]}


def bounded(*names, tail=" This Enumeration District consists of the following block: 1"):
    return "Bounded by " + "; ".join(names) + "." + tail


def boston(ed, text, **extra):
    """A synthetic Boston record. `text` is the description."""
    return dict({"ed": ed, "description": f"Boston city - {text}"}, **extra)


def manhattan(ed, text, **extra):
    return dict({"ed": ed, "description": f"Manhattan borough - {text}"}, **extra)


@pytest.fixture
def work():
    d = os.path.join(SCRATCH, "sel_" + uuid.uuid4().hex[:10])
    os.makedirs(d)
    yield d
    shutil.rmtree(d, ignore_errors=True)


def write_json(path, obj):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w") as fh:
        json.dump(obj, fh)


def read_bytes(path):
    with open(path, "rb") as fh:
        return fh.read()


class Env:
    """Scratch layout: nara/{ma,ny}.json, streets.json, page_index.json and out/showcases.json."""

    def __init__(self, work, boston_recs=(), manhattan_recs=(), index=True):
        self.nara = os.path.join(work, "nara")
        self.streets = os.path.join(work, "streets.json")
        self.page_index = os.path.join(work, "page_index.json")
        self.out = os.path.join(work, "out", "showcases.json")
        self.includes = os.path.join(work, "includes.json")  # absent unless a test writes it
        self.set_records(boston_recs, manhattan_recs)
        write_json(self.streets, STREETS)
        if index:
            self.set_index()

    def set_records(self, boston_recs, manhattan_recs):
        for fname, place, recs in (("ma.json", BOSTON_PLACE, boston_recs), ("ny.json", MANHATTAN_PLACE, manhattan_recs)):
            write_json(os.path.join(self.nara, fname),
                       {"state": "x", "county/city": [{"name": "Elsewhere", "enumeration": [{"ed": "00-0", "description": ""}]},
                                                      {"name": place, "enumeration": list(recs)}]})

    def set_index(self, skip=()):
        recs = {"boston": [], "manhattan": []}
        for fname, city in (("ma.json", "boston"), ("ny.json", "manhattan")):
            data = json.load(open(os.path.join(self.nara, fname)))
            for c in data["county/city"]:
                recs[city] += [r["ed"] for r in c["enumeration"]]
        write_json(self.page_index, {"schema_version": 1, "cities": {
            city: {ed: [{"folder": "f", "prefix": "p-", "files": ["0001.jpg", "0002.jpg"]}] for ed in eds if ed not in skip}
            for city, eds in recs.items()}})

    def args(self):
        return ["--nara", self.nara, "--streets", self.streets, "--page-index", self.page_index, "--out", self.out,
                "--includes", self.includes]

    def run(self, capsys):
        code = S.main(self.args())
        cap = capsys.readouterr()
        return code, cap.out, cap.err

    def selected(self):
        return [(e["city"], e["ed"]) for e in json.load(open(self.out))["eds"]]


# ---------- ward (Requirement 17.3) ----------
WEST_END_TEXT = "That part of Ward 3 (Tract 1) " + bounded("Cambridge", "Chambers", "Poplar", "Charles River")


def test_ward_from_metadata_field(work, capsys):
    # no "Ward" text at all: only the metadata field says ward 3
    text = "That part of Tract 1 " + bounded("Cambridge", "Chambers")
    env = Env(work, boston_recs=[boston("99-1", text, ward=3), boston("99-2", text, ward="3"),
                                 boston("99-3", text, ward=4), boston("99-4", text)])
    code, out, err = env.run(capsys)
    assert code == 0
    assert env.selected() == [("boston", "99-1"), ("boston", "99-2")]
    assert "99-4" in out        # no ward at all: reported


def test_ward_field_wins_over_text(work, capsys):
    env = Env(work, boston_recs=[boston("99-1", WEST_END_TEXT, ward=5)])
    assert env.run(capsys)[0] == 0
    assert env.selected() == []


def test_ward_from_name_text_before_description(work, capsys):
    text = "That part of Tract 1 " + bounded("Cambridge", "Chambers")
    recs = [boston("99-1", text, name="West End, Ward 3"),
            boston("99-2", "That part of Ward 3 " + bounded("Cambridge"), name="Ward 5 district")]  # the name wins: ward 5
    env = Env(work, boston_recs=recs)
    assert env.run(capsys)[0] == 0
    assert env.selected() == [("boston", "99-1")]


def test_ward_from_description_text(work, capsys):
    env = Env(work, boston_recs=[boston("99-1", WEST_END_TEXT)])
    assert env.run(capsys)[0] == 0
    assert env.selected() == [("boston", "99-1")]


@pytest.mark.parametrize("text,ward", [
    ("Ward 3", 3), ("ward 3", 3), ("WARD 3", 3), ("Ward No. 3", 3), ("Ward no 3", 3), ("Ward #3", 3), ("Ward # 3", 3),
    ("Ward 13", 13), ("Ward 30", 30), ("Ward 3A", None), ("Awarded 3", None), ("Ward 1 and Ward 3", 1), ("", None),
])
def test_ward_of(text, ward):
    assert S.ward_of({"description": text}) == ward


def test_ward_13_does_not_match(work, capsys):
    text13 = "That part of Ward 13 " + bounded("Cambridge", "Chambers")
    text30 = "That part of Ward 30 " + bounded("Cambridge", "Chambers")
    env = Env(work, boston_recs=[boston("99-1", text13), boston("99-2", text30), boston("99-3", WEST_END_TEXT)])
    assert env.run(capsys)[0] == 0
    assert env.selected() == [("boston", "99-3")]


# ---------- boundaries (Requirements 17.4, 17.5) ----------
def test_one_boundary_outside_the_list_blocks_selection(work, capsys):
    text = "That part of Ward 3 " + bounded("Cambridge", "Chambers", "Hancock", "Poplar")
    env = Env(work, boston_recs=[boston("99-1", text), boston("99-2", WEST_END_TEXT)])
    code, out, err = env.run(capsys)
    assert code == 0
    assert env.selected() == [("boston", "99-2")]
    assert "99-1 [Hancock]" in out            # review aid: blocked by exactly one boundary


def test_west_end_names_compare_after_normalization(work, capsys):
    # type words and case differ from the list; N. Russell has a direction; the river is plain text
    text = "That part of Ward 3 " + bounded("CAMBRIDGE ST.", "Chambers Street", "North Russell", "charles   river")
    env = Env(work, boston_recs=[boston("99-1", text)])
    assert env.run(capsys)[0] == 0
    assert env.selected() == [("boston", "99-1")]


def test_west_end_rule_does_not_apply_to_manhattan_or_manhattan_rule_to_boston(work, capsys):
    env = Env(work,
              boston_recs=[boston("99-1", "That part of Ward 3 " + bounded("Amsterdam Ave", "W. 61st"))],
              manhattan_recs=[manhattan("99-2", "That part of Ward 3 " + bounded("Cambridge", "Chambers"))])
    assert env.run(capsys)[0] == 0
    assert env.selected() == []


SJH_OK = [
    ("W. 59th", "Amsterdam Ave", "W. 60th", "West End Ave"),
    ("West Fifty-ninth", "Tenth Avenue", "West Sixtieth Street", "Eleventh Avenue"),
    ("W 64 St", "10th Ave", "W. 65th St.", "11th Ave"),
    ("West 61st Street", "12th Ave", "Twelfth Avenue", "Hudson River"),
]


@pytest.mark.parametrize("names", SJH_OK)
def test_san_juan_hill_allowed_names(work, capsys, names):
    env = Env(work, manhattan_recs=[manhattan("99-1", "That part of Assembly District 3 " + bounded(*names))])
    assert env.run(capsys)[0] == 0
    assert env.selected() == [("manhattan", "99-1")]


@pytest.mark.parametrize("bad", ["W. 66th", "W. 58th", "Columbus Ave", "Broadway", "59th", "E. 61st",
                                 "West boundary of play ground"])
def test_san_juan_hill_one_outside_boundary_blocks(work, capsys, bad):
    env = Env(work, manhattan_recs=[manhattan("99-1", "That part of Assembly District 3 "
                                              + bounded("W. 62nd", "Amsterdam Ave", bad, "West End Ave"))])
    assert env.run(capsys)[0] == 0
    assert env.selected() == []


def test_every_spelled_out_street_59_to_65_is_allowed():
    allowed = S.AllowedSet(S.sjh_names())
    for n in range(59, 66):
        for spelling in S.sjh_street_spellings(n):
            assert allowed.allows(spelling), spelling
    assert not allowed.allows("W. 58th") and not allowed.allows("W. 66th") and not allowed.allows("West Sixty-sixth")


def test_house_number_split_points_are_ignored(work, capsys):
    text = ("That part of Assembly District 3 Bounded by W. 61st from and including dwelling at house number 100; "
            "Amsterdam Ave.; W. 60th to and including dwelling at house number 99; West End Ave.; "
            "This Enumeration District consists of the following block: 3 - part")
    env = Env(work, manhattan_recs=[manhattan("99-1", text)])
    assert env.run(capsys)[0] == 0
    assert env.selected() == [("manhattan", "99-1")]


def test_criteria_file_lists_every_san_juan_hill_spelling():
    text = open(S.CRITERIA, encoding="utf-8").read()
    for name, _ in S.sjh_names():
        assert f"`{name}`" in text, name


def test_committed_west_end_list_is_valid():
    entries = S.load_west_end_streets(S.STREETS)
    assert entries and all(source for _, _, source in entries)
    S.AllowedSet([(n, k) for n, k, _ in entries])        # every street entry has a Street_Key


# ---------- reported, not selected (Requirement 17.6) ----------
def test_na_and_missing_descriptions_are_reported_not_selected(work, capsys):
    env = Env(work,
              boston_recs=[{"ed": "99-1", "description": "N/A", "ward": 3}, {"ed": "99-2", "ward": 3},
                           boston("99-3", "That part of Ward 3, comprising Some Hospital in block 4"),
                           boston("99-4", WEST_END_TEXT)],
              manhattan_recs=[{"ed": "99-5", "description": "N/A"}, {"ed": "99-6", "description": None}])
    code, out, err = env.run(capsys)
    assert code == 0
    assert env.selected() == [("boston", "99-4")]
    for ed in ("99-1", "99-2", "99-3", "99-5", "99-6"):
        assert ed in out
    assert "99-1 (no_boundary_text)" in out and "99-3 (institution_only)" in out and "99-5 (no_boundary_text)" in out


def test_boston_eds_with_no_ward_are_reported(work, capsys):
    env = Env(work, boston_recs=[boston("99-1", "That part of Tract 7 " + bounded("Cambridge", "Chambers")),
                                 boston("99-2", WEST_END_TEXT)])
    code, out, err = env.run(capsys)
    assert code == 0 and env.selected() == [("boston", "99-2")]
    assert "ward could not be determined: 1 ED(s)" in out and "99-1" in out


# ---------- output (Requirements 17.7, 17.8) ----------
def test_output_is_sorted_unique_and_complete(work, capsys):
    recs_b = [boston("99-30", WEST_END_TEXT, name="West End 30"), boston("99-10", WEST_END_TEXT),
              boston("99-20", WEST_END_TEXT), boston("99-10", "That part of Ward 9 " + bounded("Elm"))]  # duplicate ED ID
    recs_m = [manhattan("99-9", "That part of AD 3 " + bounded("W. 62nd", "Amsterdam Ave")),
              manhattan("99-1", "That part of AD 3 " + bounded("W. 62nd", "Amsterdam Ave"))]
    env = Env(work, boston_recs=recs_b, manhattan_recs=recs_m)
    code, out, err = env.run(capsys)
    assert code == 0
    data = json.load(open(env.out))
    assert data["schema_version"] == 1
    assert [(e["city"], e["ed"]) for e in data["eds"]] == [
        ("boston", "99-10"), ("boston", "99-20"), ("boston", "99-30"), ("manhattan", "99-1"), ("manhattan", "99-9")]
    first = data["eds"][0]
    assert set(first) == {"ed", "city", "showcase", "district_name", "description"}
    assert first["showcase"] == "West End" and first["description"] == "Boston city - " + WEST_END_TEXT
    assert data["eds"][2]["district_name"] == "West End 30" and first["district_name"] == ""
    assert data["eds"][3]["showcase"] == "San Juan Hill"
    text = read_bytes(env.out).decode("utf-8")
    assert text.endswith("}\n") and text.count("\n") > 5 and "\r" not in text


def test_two_runs_give_identical_bytes_and_no_temp_file(work, capsys):
    env = Env(work, boston_recs=[boston(f"99-{i}", WEST_END_TEXT) for i in (3, 1, 2)],
              manhattan_recs=[manhattan("99-8", "AD 3 " + bounded("W. 63rd", "West End Ave"))])
    assert env.run(capsys)[0] == 0
    first = read_bytes(env.out)
    assert env.run(capsys)[0] == 0
    assert read_bytes(env.out) == first
    assert os.listdir(os.path.dirname(env.out)) == ["showcases.json"]


def test_non_ascii_text_is_kept(work, capsys):
    text = "That part of Ward 3 " + bounded("Cambridge") + " Café ½"
    env = Env(work, boston_recs=[boston("99-1", text)])
    assert env.run(capsys)[0] == 0
    assert "Café ½" in read_bytes(env.out).decode("utf-8")


# ---------- counts (Requirement 17.9) ----------
def test_count_mismatch_warns_and_exits_zero(work, capsys):
    env = Env(work, boston_recs=[boston("99-1", WEST_END_TEXT)])
    code, out, err = env.run(capsys)
    assert code == 0
    assert "West End: selected 1, expected 21" in out and "San Juan Hill: selected 0, expected 20" in out
    assert "warning: West End: selected 1 ED(s), expected 21" in err
    assert "warning: San Juan Hill: selected 0 ED(s), expected 20" in err


def test_matching_counts_print_no_warning(work, capsys):
    boston_recs = [boston(f"99-{i}", WEST_END_TEXT) for i in range(21)]
    manhattan_recs = [manhattan(f"98-{i}", "AD 3 " + bounded("W. 63rd", "West End Ave")) for i in range(20)]
    env = Env(work, boston_recs=boston_recs, manhattan_recs=manhattan_recs)
    code, out, err = env.run(capsys)
    assert code == 0 and "warning" not in err
    assert "West End: selected 21, expected 21" in out and "San Juan Hill: selected 20, expected 20" in out


# ---------- errors (Requirement 17.10) ----------
def old_output(env):
    os.makedirs(os.path.dirname(env.out), exist_ok=True)
    with open(env.out, "wb") as fh:
        fh.write(b'{"old": true}\n')
    return b'{"old": true}\n'


def assert_failed_cleanly(env, old, code, err, *needles):
    assert code == 1
    for n in needles:
        assert n in err, (n, err)
    assert read_bytes(env.out) == old
    assert os.listdir(os.path.dirname(env.out)) == ["showcases.json"]


def test_selected_ed_missing_from_page_index_exits_one(work, capsys):
    env = Env(work, boston_recs=[boston("99-1", WEST_END_TEXT), boston("99-2", WEST_END_TEXT)],
              manhattan_recs=[manhattan("99-3", "AD 3 " + bounded("W. 63rd", "West End Ave"))], index=False)
    env.set_index(skip=("99-2", "99-3"))
    old = old_output(env)
    code, out, err = env.run(capsys)
    assert_failed_cleanly(env, old, code, err, "99-2", "99-3", "Page_Index")
    assert "99-1" not in err


def test_ed_missing_from_page_index_is_ignored_when_not_selected(work, capsys):
    env = Env(work, boston_recs=[boston("99-1", WEST_END_TEXT), boston("99-2", "Ward 9 " + bounded("Elm"))], index=False)
    env.set_index(skip=("99-2",))
    assert env.run(capsys)[0] == 0


@pytest.mark.parametrize("which", ["ma.json", "ny.json"])
def test_missing_metadata_file_exits_one(work, capsys, which):
    env = Env(work, boston_recs=[boston("99-1", WEST_END_TEXT)])
    old = old_output(env)
    os.remove(os.path.join(env.nara, which))
    code, out, err = env.run(capsys)
    assert_failed_cleanly(env, old, code, err, "missing", which)


@pytest.mark.parametrize("content", ["{not json", "[]", '{"county/city": 5}', '{"county/city": [{"name": "Boston, Suffolk"}]}'])
def test_corrupt_metadata_file_exits_one(work, capsys, content):
    env = Env(work, boston_recs=[boston("99-1", WEST_END_TEXT)])
    old = old_output(env)
    with open(os.path.join(env.nara, "ma.json"), "w") as fh:
        fh.write(content)
    code, out, err = env.run(capsys)
    assert_failed_cleanly(env, old, code, err, "cannot be parsed", "ma.json")


def test_metadata_without_the_place_exits_one(work, capsys):
    env = Env(work, boston_recs=[boston("99-1", WEST_END_TEXT)])
    old = old_output(env)
    write_json(os.path.join(env.nara, "ny.json"), {"county/city": [{"name": "Kings", "enumeration": []}]})
    code, out, err = env.run(capsys)
    assert_failed_cleanly(env, old, code, err, "New York", "ny.json")


def test_missing_or_corrupt_page_index_or_street_list_exits_one(work, capsys):
    env = Env(work, boston_recs=[boston("99-1", WEST_END_TEXT)])
    old = old_output(env)
    os.remove(env.page_index)
    assert_failed_cleanly(env, old, *env.run(capsys)[::2], "Page_Index", "missing")
    env.set_index()
    with open(env.page_index, "w") as fh:
        fh.write("{")
    assert_failed_cleanly(env, old, *env.run(capsys)[::2], "Page_Index", "cannot be parsed")
    env.set_index()
    write_json(env.streets, {"schema_version": 1, "streets": [{"name": "X", "kind": "river"}]})
    assert_failed_cleanly(env, old, *env.run(capsys)[::2], "West_End_Streets", "cannot be parsed")
    os.remove(env.streets)
    assert_failed_cleanly(env, old, *env.run(capsys)[::2], "West_End_Streets", "missing")


def test_failed_rename_leaves_old_file_and_no_temp(work, capsys, monkeypatch):
    env = Env(work, boston_recs=[boston("99-1", WEST_END_TEXT)])
    old = old_output(env)

    def boom(src, dst):
        raise PermissionError("denied")

    monkeypatch.setattr(S.os, "replace", boom)
    code, out, err = env.run(capsys)
    assert_failed_cleanly(env, old, code, err, "cannot write")


# ---------- criteria printed, no network (Requirements 17.1, 17.2) ----------
def test_criteria_and_street_list_are_printed_on_every_run(work, capsys):
    env = Env(work, boston_recs=[boston("99-1", WEST_END_TEXT)])
    criteria = open(S.CRITERIA, encoding="utf-8").read().rstrip("\n")
    for _ in range(2):
        code, out, err = env.run(capsys)
        assert code == 0
        assert criteria in out
        assert "West_End_Streets (5 entries" in out
        for name in ("Cambridge", "Chambers", "N. Russell", "Poplar", "Charles River"):
            assert name in out
        assert "West Fifty-ninth Street" in out and "Hudson River" in out      # San Juan Hill set


def test_criteria_are_printed_even_when_a_later_input_fails(work, capsys):
    env = Env(work, boston_recs=[boston("99-1", WEST_END_TEXT)])
    os.remove(os.path.join(env.nara, "ma.json"))
    code, out, err = env.run(capsys)
    assert code == 1 and "Showcase selection criteria" in out and "West_End_Streets" in out


def test_missing_criteria_file_exits_one(work, capsys):
    env = Env(work, boston_recs=[boston("99-1", WEST_END_TEXT)])
    code = S.main(env.args() + ["--criteria", os.path.join(work, "nope.md")])
    assert code == 1 and "criteria file is missing" in capsys.readouterr().err
    assert not os.path.exists(env.out)


def test_selector_never_touches_the_network(work, capsys, monkeypatch):
    calls = []

    def record(name):
        def fn(*a, **k):
            calls.append(name)
            raise AssertionError(f"network access: {name}")
        return fn

    monkeypatch.setattr(socket, "socket", record("socket.socket"))
    monkeypatch.setattr(socket, "create_connection", record("create_connection"))
    monkeypatch.setattr(socket, "getaddrinfo", record("getaddrinfo"))
    monkeypatch.setattr(socket, "gethostbyname", record("gethostbyname"))
    env = Env(work, boston_recs=[boston("99-1", WEST_END_TEXT)],
              manhattan_recs=[manhattan("99-2", "AD 3 " + bounded("W. 63rd", "West End Ave"))])
    code, out, err = env.run(capsys)
    assert code == 0 and calls == []
    assert env.selected() == [("boston", "99-1"), ("manhattan", "99-2")]


def test_script_imports_no_model_client():
    src = open(S.__file__, encoding="utf-8").read()
    for word in ("anthropic", "urllib", "requests", "http.client"):
        assert f"import {word}" not in src


# ---------- hand-reviewed include list (coordinator decision, 24 Nov 2026) ----------
def test_include_list_adds_an_ed_the_rule_cannot_place(work, capsys):
    comprising = "That part of Assembly District 3 (Tract 151 - part), comprising part of Amsterdam Housing Project."
    env = Env(work, manhattan_recs=[{"ed": "98-1", "description": comprising}])
    write_json(env.includes, {"schema_version": 1, "include": [
        {"city": "manhattan", "ed": "98-1", "showcase": "San Juan Hill", "reason": "Amsterdam Houses (no Bounded-by clause)"}]})
    code, out, err = env.run(capsys)
    assert code == 0
    assert ("manhattan", "98-1") in env.selected()
    assert "hand-reviewed includes (1)" in out and "Amsterdam Houses" in out


def test_include_list_rejects_unknown_ed_and_bad_entry(work, capsys):
    env = Env(work)
    write_json(env.includes, {"schema_version": 1, "include": [
        {"city": "manhattan", "ed": "98-404", "showcase": "San Juan Hill", "reason": "x"}]})
    assert env.run(capsys)[0] == 1
    write_json(env.includes, {"schema_version": 1, "include": [
        {"city": "manhattan", "ed": "98-1", "showcase": "West End", "reason": "x"}]})
    assert env.run(capsys)[0] == 1
