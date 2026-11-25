"""Street_Name_List builder (page-reader task 27.1; requirement 22.9, design 19.8). Free, offline.

The builder tests use tiny synthetic TIGER zips written in the scratch directory. One test reads the committed
data/ref/street_names.json. Scratch files go in tests/results/tmp/.
"""
import io, json, os, shutil, socket, uuid, zipfile

import pytest
import shapefile

import build_street_names as B
from street_key import normalize, format as format_key

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SCRATCH = os.path.join(REPO, "tests", "results", "tmp")
COMMITTED = os.path.join(REPO, "data", "ref", "street_names.json")

# (FULLNAME, MTFCC) rows per (county, kind)
ROWS = {
    ("36061", "featnames"): [("E 7th St", "S1400"), ("Park Ave S", "S1200"), ("Hudson River", "H3010"), ("Penn Central", "R1011")],
    ("36061", "edges"): [("E 7th St", "S1400"), ("W 7th St", "S1400"), ("Broadway", "S1100"), ("", "S1400"), ("Footpath", "S1710")],
    ("25025", "featnames"): [("Blue Hill Ave", "S1400"), ("Hiawatha Rd", "S1400"), ("Blue Hill Avenue", "S1400"), ("Mattapan St", "S1400")],
    ("25025", "edges"): [("Mattapan St", "S1400"), ("Ramp 3", "S1630"), ("Charles River", "H3010")],
}
ALIASES = {"schema_version": 1, "cities": {
    "manhattan": [{"old": "4th Ave", "new": "Park Ave S", "source": "renamed"}],
    "boston": [{"old": "Colon St", "vanished": True, "source": "cleared"}]}}


@pytest.fixture
def work():
    d = os.path.join(SCRATCH, "sn_" + uuid.uuid4().hex[:10])
    os.makedirs(d)
    yield d
    shutil.rmtree(d, ignore_errors=True)


def dbf_bytes(rows):
    buf = io.BytesIO()
    w = shapefile.Writer(dbf=buf)
    w.field("FULLNAME", "C", 100)
    w.field("MTFCC", "C", 5)
    for name, cls in rows:
        w.record(name, cls)
    w.close()
    return buf.getvalue()


def write_zip(path, rows, member):
    with zipfile.ZipFile(path, "w") as z:
        z.writestr(member + ".dbf", dbf_bytes(rows))


def make_tiger(work, rows=None, name="tiger"):
    tiger = os.path.join(work, name)
    os.makedirs(tiger)
    for (county, kind), r in (rows or ROWS).items():
        base = f"tl_2024_{county}_{kind}"
        write_zip(os.path.join(tiger, base + ".zip"), r, base)
    aliases = os.path.join(work, "aliases.json")
    with open(aliases, "w") as fh:
        json.dump(ALIASES, fh)
    return tiger, aliases


def run(work, tiger, aliases, out=None, extra=()):
    out = out or os.path.join(work, "street_names.json")
    code = B.main(["--tiger", tiger, "--aliases", aliases, "--out", out, *extra])
    return code, out


# ---- the build ----

def test_builds_names_of_road_classes_with_aliases_and_dedup(work):
    tiger, aliases = make_tiger(work)
    code, out = run(work, tiger, aliases)
    assert code == 0
    raw = open(out, "rb").read()
    assert raw.endswith(b"}\n") and b"\n" not in raw[:-1]
    assert b": " not in raw and b", " not in raw                               # compact
    doc = json.loads(raw)
    assert list(doc) == ["cities", "in_1950_only", "schema_version", "tiger_vintage"]
    assert doc["schema_version"] == 1 and doc["tiger_vintage"] == 2024
    assert list(doc["cities"]) == ["boston", "manhattan"]
    # rail, water, ramps and footpaths excluded; alt names included; old and new alias names added;
    # "Blue Hill Ave" and "Blue Hill Avenue" share a Street_Key, the lowest name in sort order is kept
    assert doc["cities"]["manhattan"] == ["4th Ave", "Broadway", "E 7th St", "Park Ave S", "W 7th St"]
    assert doc["cities"]["boston"] == ["Blue Hill Ave", "Colon St", "Hiawatha Rd", "Mattapan St"]
    # names that existed in 1950 only: alias `old` names absent from TIGER; `Park Ave S` is current, so not flagged
    assert doc["in_1950_only"] == {"boston": ["Colon St"], "manhattan": ["4th Ave"]}


def test_old_name_still_in_tiger_or_reused_as_new_name_is_not_flagged(work):
    tiger, aliases = make_tiger(work)
    with open(aliases, "w") as fh:
        json.dump({"schema_version": 1, "cities": {
            "manhattan": [{"old": "Broadway", "new": "Park Ave S", "source": "x"},     # old name still in TIGER
                          {"old": "5th Ave", "new": "6th Ave", "source": "x"},
                          {"old": "6th Ave", "new": "Avenue of the Americas", "source": "x"}],  # 6th Ave is a `new` name too
            "boston": [{"old": "Colon St", "vanished": True, "source": "x"}]}}, fh)
    doc = json.loads(B.build(tiger, aliases))
    assert doc["in_1950_only"] == {"boston": ["Colon St"], "manhattan": ["5th Ave"]}
    for city, flagged in doc["in_1950_only"].items():
        assert flagged == sorted(flagged) and set(flagged) <= set(doc["cities"][city])


def test_two_runs_are_byte_identical_and_input_order_free(work):
    tiger, aliases = make_tiger(work)
    _, a = run(work, tiger, aliases, os.path.join(work, "a.json"))
    rev = {k: list(reversed(v)) for k, v in ROWS.items()}
    tiger2, _ = make_tiger(work, rev, name="t2")
    _, b = run(work, tiger2, aliases, os.path.join(work, "b.json"))
    assert open(a, "rb").read() == open(b, "rb").read()
    assert not os.path.exists(a + ".tmp")


def test_one_name_per_street_key(work):
    tiger, aliases = make_tiger(work)
    _, out = run(work, tiger, aliases)
    for names in json.load(open(out))["cities"].values():
        keys = [format_key(normalize(n)) for n in names]
        assert len(keys) == len(set(keys)) and names == sorted(names)


# ---- failures: exit 1, naming the cause, old file untouched ----

OLD = b'{"old":"file"}\n'


def fail_case(work, tiger, aliases, capsys, extra=()):
    out = os.path.join(work, "street_names.json")
    with open(out, "wb") as fh:
        fh.write(OLD)
    code, _ = run(work, tiger, aliases, out, extra)
    err = capsys.readouterr().err
    assert code == 1
    assert open(out, "rb").read() == OLD
    assert not os.path.exists(out + ".tmp")
    return err


def test_missing_zip_exits_1_and_keeps_old_file(work, capsys):
    tiger, aliases = make_tiger(work)
    os.remove(os.path.join(tiger, "tl_2024_25025_edges.zip"))
    err = fail_case(work, tiger, aliases, capsys)
    assert "tl_2024_25025_edges.zip" in err and "missing" in err


def test_missing_member_exits_1_and_keeps_old_file(work, capsys):
    tiger, aliases = make_tiger(work)
    write_zip(os.path.join(tiger, "tl_2024_36061_featnames.zip"), ROWS[("36061", "featnames")], "other")
    err = fail_case(work, tiger, aliases, capsys)
    assert "tl_2024_36061_featnames" in err


def test_unparseable_zip_exits_1_and_keeps_old_file(work, capsys):
    tiger, aliases = make_tiger(work)
    with open(os.path.join(tiger, "tl_2024_36061_edges.zip"), "wb") as fh:
        fh.write(b"not a zip")
    err = fail_case(work, tiger, aliases, capsys)
    assert "tl_2024_36061_edges.zip" in err and "cannot be parsed" in err


def test_unparseable_dbf_exits_1_and_keeps_old_file(work, capsys):
    tiger, aliases = make_tiger(work)
    base = "tl_2024_25025_featnames"
    with zipfile.ZipFile(os.path.join(tiger, base + ".zip"), "w") as z:
        z.writestr(base + ".dbf", b"garbage")
    err = fail_case(work, tiger, aliases, capsys)
    assert base in err


def test_city_without_names_exits_1_and_keeps_old_file(work, capsys):
    rows = dict(ROWS)
    rows[("25025", "featnames")] = [("Charles River", "H3010")]
    rows[("25025", "edges")] = [("Ramp 3", "S1630")]
    tiger, aliases = make_tiger(work, rows)
    with open(aliases, "w") as fh:
        json.dump({"schema_version": 1, "cities": {"manhattan": ALIASES["cities"]["manhattan"], "boston": []}}, fh)
    err = fail_case(work, tiger, aliases, capsys)
    assert "no street names for boston" in err


def test_missing_alias_table_exits_1_and_keeps_old_file(work, capsys):
    tiger, aliases = make_tiger(work)
    os.remove(aliases)
    err = fail_case(work, tiger, aliases, capsys)
    assert "Alias_Table" in err


def test_size_limit_exits_1_and_keeps_old_file(work, capsys):
    tiger, aliases = make_tiger(work)
    err = fail_case(work, tiger, aliases, capsys, extra=("--max-bytes", "50"))
    assert "byte limit" in err
    # exactly at the limit is accepted, one byte less is not
    _, out = run(work, tiger, aliases, os.path.join(work, "ok.json"))
    size = os.path.getsize(out)
    assert B.build(tiger, aliases, max_bytes=size)
    with pytest.raises(B.BuildError):
        B.build(tiger, aliases, max_bytes=size - 1)


def test_limit_constant_is_1_500_000():
    assert B.MAX_BYTES == 1_500_000


def test_build_makes_no_network_request(work, monkeypatch):
    def blocked(*a, **k):
        raise AssertionError("network access attempted")
    monkeypatch.setattr(socket, "getaddrinfo", blocked)
    monkeypatch.setattr(socket, "create_connection", blocked)
    monkeypatch.setattr(socket.socket, "connect", blocked)
    tiger, aliases = make_tiger(work)
    code, _ = run(work, tiger, aliases)
    assert code == 0


# ---- the committed list ----

def test_committed_list_holds_required_names_and_is_within_the_limit():
    raw = open(COMMITTED, "rb").read()
    assert len(raw) <= 1_500_000 and raw.endswith(b"}\n")
    doc = json.loads(raw)
    assert doc["schema_version"] == 1 and doc["tiger_vintage"] == 2024
    assert set(doc["cities"]) == {"boston", "manhattan"}
    assert {"Blue Hill Ave", "Hiawatha Rd", "Mattapan St"} <= set(doc["cities"]["boston"])
    assert "E 7th St" in doc["cities"]["manhattan"]
    assert set(doc["in_1950_only"]) == {"boston", "manhattan"}
    for city, names in doc["cities"].items():
        assert names and names == sorted(names)
        keys = [format_key(normalize(n)) for n in names]
        assert len(keys) == len(set(keys))
        flagged = doc["in_1950_only"][city]
        assert flagged == sorted(flagged) and set(flagged) <= set(names)
    assert "Colon St" in doc["in_1950_only"]["boston"]
    assert "Blue Hill Ave" not in doc["in_1950_only"]["boston"] and "E 7th St" not in doc["in_1950_only"]["manhattan"]
