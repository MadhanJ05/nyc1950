"""Street_Name_Table loader and checks (pipeline/street_name_table.py). Offline, free.
nyc-map Requirements 38.1, 38.2, 38.11, 34.8; design section 15.2."""
import json, os
import pytest
import street_name_table as S
from map_data import CheckFailed, MissingInput, EXIT_FAILED, EXIT_MISSING, EXIT_OK

# Small hand-made inputs: TIGER names, 1950 Side names (as NARA writes them) and Alias_Table names.
TIGER = frozenset({"Lenox Ave", "Malcolm X Blvd", "Park Ave S", "E 17th St", "E 32nd St", "6th Ave",
                   "W End Ave", "N End Ave", "Dr Martin Luther King Jr Blvd", "Old Broadway", "5th Ave",
                   "Willis Avenue Brg", "Amsterdam Ave"})
SIDES = ["Lenox Ave", "4th Ave", "Avenue of the Americas", "W. 125th", "E. 125th St", "Amsterdam Ave Extended"]
ALIASES = ["Amsterdan Ave"]
INPUTS = S.Inputs(TIGER, frozenset(S.side_key(s) for s in SIDES), frozenset(S.side_key(a) for a in ALIASES))


def src(url="https://en.wikipedia.org/wiki/Lenox_Avenue"):
    return {"title": "Lenox Avenue — Wikipedia", "url": url, "evidence": "In 1987, it was co-named Malcolm X Boulevard"}


def rename(today, name_1950, today_label=None, extent=None, sources=None):
    return {"today": today, "name_1950": name_1950, "today_label": today_label, "extent": extent,
            "sources": [src()] if sources is None else sources}


def valid_table():
    return {
        "version": 1, "compiled": "2026-11-25",
        "renames": [
            rename("Lenox Ave", "Lenox Ave", "Malcolm X Blvd"),
            rename("Park Ave S", "4th Ave", extent={"from": "E 17th St", "to": "E 32nd St"}),
            rename("6th Ave", "Avenue of the Americas"),
            rename("Dr Martin Luther King Jr Blvd", "W 125th St", extent={"from": "Old Broadway", "to": "5th Ave"}),
            rename("Dr Martin Luther King Jr Blvd", "E 125th St", extent={"from": "5th Ave", "to": "Willis Avenue Brg"}),
            rename("Amsterdam Ave", "Amsterdan Ave"),  # name_1950 matched through the Alias_Table only
        ],
        "display": [{"tiger": "W End Ave", "display": "West End Ave"}],
        "major": ["5th Ave", "Lenox Ave"],
        "exclude": [{"tiger": "N End Ave", "reason": "Battery Park City, landfill of the 1970s"}],
    }


def write(tmp_path, table):
    p = tmp_path / "street_names_1950.json"
    p.write_text(json.dumps(table, ensure_ascii=False), encoding="utf-8")
    return str(p)


def failure(tmp_path, table):
    with pytest.raises(CheckFailed) as ei:
        S.load(write(tmp_path, table), inputs=INPUTS)
    return str(ei.value)


def test_a_valid_table_passes(tmp_path):
    t = valid_table()
    loaded = S.load(write(tmp_path, t), inputs=INPUTS)
    assert loaded.report == [] and loaded.table == t
    assert S.summary(loaded) == "ok: 6 renames, 1 display, 2 major, 1 exclude"


def _set(path, value):
    def mutate(t):
        obj = t
        for k in path[:-1]:
            obj = obj[k]
        obj[path[-1]] = value
    return mutate


def _append(section, entry):
    return lambda t: t[section].append(entry)


# (case id, mutation, the entry the message must name, the problem it must state)
CASES = [
    ("name_1950 matches no Side or alias", _set(("renames", 0, "name_1950"), "Lennox Ave"),
     "renames[0] (today 'Lenox Ave', name_1950 'Lennox Ave')", "matches no Manhattan Side and no Alias_Table name"),
    ("name_1950 direction differs from the Side", _set(("renames", 3, "name_1950"), "E 125th Ave"),
     "renames[3] (today 'Dr Martin Luther King Jr Blvd', name_1950 'E 125th Ave')", "matches no Manhattan Side"),
    ("today not a TIGER name", _set(("renames", 2, "today"), "Sixth Ave"),
     "renames[2] (today 'Sixth Ave'", "'today' 'Sixth Ave' is not a TIGER 2024 Manhattan edge name"),
    ("extent.from not a TIGER name", _set(("renames", 1, "extent", "from"), "E 14 St"),
     "renames[1] (today 'Park Ave S'", "'extent.from' 'E 14 St' is not a TIGER 2024 Manhattan edge name"),
    ("extent.to not a TIGER name", _set(("renames", 1, "extent", "to"), "E 32 St"),
     "renames[1] (today 'Park Ave S'", "'extent.to' 'E 32 St' is not a TIGER 2024 Manhattan edge name"),
    ("display.tiger not a TIGER name", _set(("display", 0, "tiger"), "West End Ave"),
     "display[0] (tiger 'West End Ave')", "'tiger' 'West End Ave' is not a TIGER 2024 Manhattan edge name"),
    ("exclude.tiger not a TIGER name", _set(("exclude", 0, "tiger"), "North End Ave"),
     "exclude[0] (tiger 'North End Ave')", "is not a TIGER 2024 Manhattan edge name"),
    ("today_label equal to today", _set(("renames", 0, "today_label"), "Lenox Ave"),
     "renames[0] (today 'Lenox Ave'", "'today_label' 'Lenox Ave' is the same as 'today'"),
    ("today_label empty", _set(("renames", 0, "today_label"), " "),
     "renames[0] (today 'Lenox Ave'", "is not null or a non-empty string"),
    ("today_label not a string", _set(("renames", 0, "today_label"), 7),
     "renames[0] (today 'Lenox Ave'", "'today_label' 7 is not null or a non-empty string"),
    ("today_label outside U+0020-U+00FF", _set(("renames", 0, "today_label"), "Malcolm X Blvd\u2019"),
     "renames[0] (today 'Lenox Ave'", "outside U+0020 to U+00FF: U+2019"),
    ("only an http source", _set(("renames", 2, "sources"), [src("http://example.org/sixth")]),
     "renames[2] (today '6th Ave'", "no source with an https:// url"),
    ("no source", _set(("renames", 2, "sources"), []),
     "renames[2] (today '6th Ave'", "no source with an https:// url"),
    ("two renames, same name, both whole street", _append("renames", rename("6th Ave", "Avenue of the Americas")),
     "renames[2] (today '6th Ave', name_1950 'Avenue of the Americas') and renames[6]",
     "cover the same TIGER name '6th Ave' and stretch"),
    ("two renames, same extent reversed",
     _append("renames", rename("Park Ave S", "4th Ave", extent={"from": "E 32nd St", "to": "E 17th St"})),
     "renames[1] (today 'Park Ave S', name_1950 '4th Ave') and renames[6]", "cover the same TIGER name 'Park Ave S'"),
    ("a whole-street rename over an extent rename", _append("renames", rename("Park Ave S", "4th Ave")),
     "renames[1] (today 'Park Ave S', name_1950 '4th Ave') and renames[6]", "and stretch"),
    ("display listed twice", _append("display", {"tiger": "W End Ave", "display": "West End Avenue"}),
     "display[0] (tiger 'W End Ave') and display[1] (tiger 'W End Ave')", "cover the same TIGER name"),
    ("exclude listed twice", _append("exclude", {"tiger": "N End Ave", "reason": "again"}),
     "exclude[0] (tiger 'N End Ave') and exclude[1] (tiger 'N End Ave')", "cover the same TIGER name"),
    ("exclude over a renamed street", _append("exclude", {"tiger": "Lenox Ave", "reason": "x"}),
     "renames[0] (today 'Lenox Ave', name_1950 'Lenox Ave') and exclude[1] (tiger 'Lenox Ave')",
     "an exclude covers the whole street"),
    # Form of Requirement 38.1.
    ("today_label field absent", lambda t: t["renames"][0].pop("today_label"),
     "renames[0] (today 'Lenox Ave'", "missing field(s) today_label"),
    ("unknown rename field", _set(("renames", 0, "note"), "x"),
     "renames[0] (today 'Lenox Ave'", "unknown field(s) note"),
    ("extent without to", _set(("renames", 1, "extent"), {"from": "E 17th St"}),
     "renames[1] (today 'Park Ave S'", "'extent' is not null or {from, to}: missing field(s) to"),
    ("source without url", _set(("renames", 0, "sources"), [{"title": "t", "evidence": "e"}]),
     "renames[0] (today 'Lenox Ave'", "sources[0] missing field(s) url"),
    ("display without display name", _set(("display", 0, "display"), ""),
     "display[0] (tiger 'W End Ave')", "tiger and display must be non-empty strings"),
    ("exclude without reason", lambda t: t["exclude"][0].pop("reason"),
     "exclude[0] (tiger 'N End Ave')", "missing field(s) reason"),
    ("major not a name", _set(("major", 1), ""), "major[1] ('')", "not a non-empty street name"),
    ("top-level section missing", lambda t: t.pop("exclude"), "the table", "missing field(s) exclude"),
]


@pytest.mark.parametrize("mutate,entry,problem", [c[1:] for c in CASES], ids=[c[0] for c in CASES])
def test_each_failure_names_its_entry(tmp_path, mutate, entry, problem):
    t = valid_table()
    mutate(t)
    msg = failure(tmp_path, t)
    lines = [ln.strip() for ln in msg.splitlines()[1:]]
    assert len(lines) == 1, msg
    assert entry in lines[0] and problem in lines[0], msg


def test_every_failing_entry_is_named_in_one_run(tmp_path):
    t = valid_table()
    t["renames"][0]["today_label"] = "Lenox Ave"
    t["renames"][2]["today"] = "Sixth Ave"
    t["display"][0]["tiger"] = "West End Ave"
    msg = failure(tmp_path, t)
    assert msg.splitlines()[0].endswith("3 problem(s)")
    assert "renames[0]" in msg and "renames[2]" in msg and "display[0]" in msg


def test_two_extents_of_one_street_are_different_stretches():
    # The two 125th St entries share 5th Ave as an end street; they are not the same stretch.
    assert S.validate(valid_table(), INPUTS) == []


def test_extended_side_and_alias_names_match_like_the_outline_builder():
    assert S.matches_side_or_alias("Amsterdam Ave", INPUTS.side_keys, frozenset())   # "Amsterdam Ave Extended"
    assert S.matches_side_or_alias("W 125th St", INPUTS.side_keys, frozenset())      # NARA "W. 125th"
    assert not S.matches_side_or_alias("Amsterdan Ave", INPUTS.side_keys, frozenset())
    assert S.matches_side_or_alias("Amsterdan Ave", INPUTS.side_keys, INPUTS.alias_keys)


def test_invalid_json_fails(tmp_path):
    p = tmp_path / "street_names_1950.json"
    p.write_text("{ not json", encoding="utf-8")
    with pytest.raises(CheckFailed, match="not valid JSON"):
        S.load(str(p), inputs=INPUTS)


def test_missing_table_gives_the_empty_table_and_reports_it(tmp_path, capsys):
    absent = str(tmp_path / "street_names_1950.json")
    # No input is read when the table is missing: a missing TIGER dir does not matter.
    loaded = S.load(absent, tiger_dir=str(tmp_path / "no-tiger"))
    assert loaded.report == [S.MISSING_CODE]
    assert loaded.table == {"version": None, "compiled": None, "renames": [], "display": [], "major": [],
                            "exclude": []}
    assert S.main(["--table", absent, "--tiger-dir", str(tmp_path / "no-tiger")]) == EXIT_OK
    assert capsys.readouterr().out.startswith("street_name_table_missing")


def test_missing_tiger_input_is_exit_2(tmp_path, capsys):
    table = write(tmp_path, valid_table())
    with pytest.raises(MissingInput, match="tl_2024_36061_edges.zip"):
        S.load(table, tiger_dir=str(tmp_path))
    assert S.main(["--table", table, "--tiger-dir", str(tmp_path)]) == EXIT_MISSING
    err = capsys.readouterr().err
    assert "tl_2024_36061_edges.zip" in err and "tl_2024_36061_featnames.zip" in err and "fetch_data.sh" in err


def test_failed_check_is_exit_1(tmp_path, capsys):
    # A form failure is found before any input is read, so no TIGER file is needed here.
    t = valid_table()
    t["renames"][0].pop("sources")
    table = write(tmp_path, t)
    assert S.main(["--table", table, "--tiger-dir", str(tmp_path)]) == EXIT_FAILED
    assert "renames[0] (today 'Lenox Ave'" in capsys.readouterr().err


TIGER_PRESENT = all(os.path.isfile(os.path.join(S.TIGER_DIR, f"tl_2024_36061_{k}.zip")) for k in ("edges", "featnames"))


@pytest.mark.skipif(not (TIGER_PRESENT and os.path.isfile(S.TABLE_PATH)),
                    reason="TIGER Manhattan files (data/fetch_data.sh) or the committed table absent")
def test_the_committed_table_passes_the_checks():
    loaded = S.load()
    assert loaded.report == []
    lenox = [e for e in loaded.table["renames"] if e["today"] == "Lenox Ave"]
    assert [(e["name_1950"], e["today_label"]) for e in lenox] == [("Lenox Ave", "Malcolm X Blvd")]
