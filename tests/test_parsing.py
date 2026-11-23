"""Street-name normalisation and NARA boundary-description parsing (offline, free)."""
import pytest

import tiger2 as T


def side(name, frm=None, to=None, from_kw=None, to_kw=None):
    return {"name": name, "from": frm, "to": to, "from_kw": from_kw, "to_kw": to_kw}


def test_direction_aware_names():
    assert T.nd("W. 103rd") == ("w", "103rd", "")
    assert T.nd("S Huntington Ave") == ("s", "huntington", "ave")
    assert T.nd("Huntington Ave.") == ("", "huntington", "ave")
    assert T.nd("Saint Nicholas Avenue") == ("", "st nicholas", "ave")


def test_house_number_split_points():
    d = ("Bounded by E. 7th from and excluding dwelling at house number 62; 1st Ave.; "
         "E. 6th to and including dwelling at house number 319.; This Enumeration District")
    r = T.parse_sides(d)
    assert r.reason is None
    assert r.sides == [
        side("E. 7th", frm="62", from_kw="excluding"),
        side("1st Ave"),
        side("E. 6th", to="319", to_kw="including"),
    ]


def test_mid_block_district_has_two_sides():
    d = ("Bounded by W. 103rd from and including dwelling at house number 138 to and excluding dwelling at "
         "house number 114; W. 102nd from and excluding dwelling at house number 153 to and including dwelling "
         "at house number 177.; This Enumeration")
    sides = T.parse_sides(d).sides
    assert [s["name"] for s in sides] == ["W. 103rd", "W. 102nd"]
    assert sides[0]["from"] == "138" and sides[0]["to"] == "114"
    # Requirement 1.2: the keyword pair is kept with each number
    assert (sides[0]["from_kw"], sides[0]["to_kw"]) == ("including", "excluding")
    assert (sides[1]["from_kw"], sides[1]["to_kw"]) == ("excluding", "including")


def test_distinct_streets_sharing_a_core_are_kept():
    d = "Bounded by Huntington Ave.; S. Huntington Ave.; Craft; Jamaicaway. This Enumeration"
    assert [s["name"] for s in T.parse_sides(d).sides] == ["Huntington Ave", "S. Huntington Ave", "Craft",
                                                           "Jamaicaway"]


# ---------- Requirement 1.1: order, case-insensitive keywords, text after 'This Enumeration' ignored ----------
def test_bounded_by_is_case_insensitive_and_tail_is_ignored():
    d = "Manhattan borough - BOUNDED   BY Broadway; W. 4th; Mercer. this  enumeration district: Bleecker; Houston"
    r = T.parse_sides(d)
    assert r.reason is None
    assert [s["name"] for s in r.sides] == ["Broadway", "W. 4th", "Mercer"]


# ---------- Requirement 1.2: house numbers as written, keyword case, compass-word strip ----------
def test_house_number_with_letter_and_upper_case_keywords():
    d = "Bounded by Hester FROM AND INCLUDING DWELLING AT HOUSE NUMBER 45A; Mott; Canal; Elizabeth. This Enumeration"
    s = T.parse_sides(d).sides[0]
    assert s == side("Hester", frm="45A", from_kw="including")


def test_trailing_compass_word_before_phrase_is_stripped():
    d = ("Bounded by W. 103rd St. east to and including dwelling at house number 160; Amsterdam Ave.; "
         "W. 102nd west from and excluding dwelling at house number 12; Broadway. This Enumeration")
    sides = T.parse_sides(d).sides
    assert [s["name"] for s in sides] == ["W. 103rd St", "Amsterdam Ave", "W. 102nd", "Broadway"]
    assert sides[0]["to"] == "160" and sides[2]["from"] == "12"


def test_compass_word_kept_without_a_phrase():
    # no Split_Point phrase, so nothing "introduced" the word; the name is left as written
    d = "Bounded by Broadway; Park Row North; Ann; Nassau. This Enumeration"
    assert [s["name"] for s in T.parse_sides(d).sides][1] == "Park Row North"


# ---------- Requirement 1.3: commas, empty and compass-only segments ----------
def test_commas_give_one_side_each_and_noise_is_discarded():
    d = "Bounded by Tremont, , north, Boylston; s e; N. W.; Charles, Beacon; West. This Enumeration"
    assert [s["name"] for s in T.parse_sides(d).sides] == ["Tremont", "Boylston", "Charles", "Beacon"]


# ---------- Requirement 1.4: merge consecutive equal Street_Keys without Split_Points ----------
def test_consecutive_equal_streets_are_merged_keeping_the_first_name():
    d = "Bounded by Broadway; Broadway.; W. 4th St.; West 4th Street; Mercer; Houston. This Enumeration"
    assert [s["name"] for s in T.parse_sides(d).sides] == ["Broadway", "W. 4th St", "Mercer", "Houston"]


def test_streets_with_split_points_are_not_merged():
    d = ("Bounded by E. 7th from and excluding dwelling at house number 62; E. 7th; 1st Ave.; E. 6th. "
         "This Enumeration")
    assert [s["name"] for s in T.parse_sides(d).sides] == ["E. 7th", "E. 7th", "1st Ave", "E. 6th"]


def test_direction_differences_are_not_merged():
    d = "Bounded by E. 7th; W. 7th; Broadway; Houston. This Enumeration"
    assert len(T.parse_sides(d).sides) == 4


# ---------- Requirement 1.5: closing side that repeats the first ----------
def test_closing_side_is_dropped():
    d = "Bounded by Broadway; W. 4th; Mercer; Broadway. This Enumeration"
    assert [s["name"] for s in T.parse_sides(d).sides] == ["Broadway", "W. 4th", "Mercer"]


def test_closing_side_kept_when_it_carries_a_split_point():
    d = ("Bounded by Broadway; W. 4th; Mercer; Broadway to and including dwelling at house number 700. "
         "This Enumeration")
    sides = T.parse_sides(d).sides
    assert len(sides) == 4 and sides[-1]["to"] == "700" and sides[-1]["to_kw"] == "including"


def test_closing_side_kept_when_first_has_from():
    d = ("Bounded by Broadway from and including dwelling at house number 650; W. 4th; Mercer; Broadway. "
         "This Enumeration")
    assert len(T.parse_sides(d).sides) == 4


def test_two_sides_with_split_points_are_both_kept():
    d = ("Bounded by Broadway to and including dwelling at house number 600; "
         "Broadway from and excluding dwelling at house number 700. This Enumeration")
    # same Street_Key first and last, but the closing-side rule needs more than 2 Sides
    sides = T.parse_sides(d).sides
    assert [(s["to"], s["from"]) for s in sides] == [("600", None), (None, "700")]


# ---------- Requirements 1.6, 1.7, 1.8: Reason_Codes ----------
@pytest.mark.parametrize("desc", ["N/A", "n/a", " N/A ", "VOID", "void", "", "   \n\t", None, 42, ["Bounded by X"],
                                  "Manhattan borough - That part of Assembly District 4 (Tract 14 - part) "
                                  "Bounded Rivington; Suffolk; Delancey"])
def test_no_boundary_text(desc):
    r = T.parse_sides(desc)
    assert r == T.ParseResult([], "no_boundary_text")


@pytest.mark.parametrize("desc", ["comprising Ritz-Carlton Hotel in Block 27",
                                  "Manhattan borough - That part of Assembly District 1 (Tract 72 - part), "
                                  "COMPRISING St. Anthony Home",
                                  "Boston city - Ward 5, Tract K-3 (part) - Institution comprises Charles St. Jail"])
def test_institution_only(desc):
    assert T.parse_sides(desc) == T.ParseResult([], "institution_only")


def test_bounded_by_takes_precedence_over_comprising():
    r = T.parse_sides("comprising Block 27, Bounded by Broadway; Mercer; Houston. This Enumeration")
    assert r.reason is None and len(r.sides) == 3


@pytest.mark.parametrize("desc", ["Bounded by", "Bounded by ; , ;. This Enumeration District",
                                  "Bounded by north; s w; East. This Enumeration"])
def test_no_streets_parsed(desc):
    assert T.parse_sides(desc) == T.ParseResult([], "no_streets_parsed")
