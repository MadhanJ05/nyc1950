"""Street-name normalisation and NARA boundary-description parsing (offline, free)."""
import tiger2 as T


def test_direction_aware_names():
    assert T.nd("W. 103rd") == ("w", "103rd", "")
    assert T.nd("S Huntington Ave") == ("s", "huntington", "ave")
    assert T.nd("Huntington Ave.") == ("", "huntington", "ave")
    assert T.nd("Saint Nicholas Avenue") == ("", "st nicholas", "ave")


def test_house_number_split_points():
    d = ("Bounded by E. 7th from and excluding dwelling at house number 62; 1st Ave.; "
         "E. 6th to and including dwelling at house number 319.; This Enumeration District")
    assert T.parse_sides(d) == [
        {"name": "E. 7th", "from": "62", "to": None},
        {"name": "1st Ave", "from": None, "to": None},
        {"name": "E. 6th", "from": None, "to": "319"},
    ]


def test_mid_block_district_has_two_sides():
    d = ("Bounded by W. 103rd from and including dwelling at house number 138 to and excluding dwelling at "
         "house number 114; W. 102nd from and excluding dwelling at house number 153 to and including dwelling "
         "at house number 177.; This Enumeration")
    sides = T.parse_sides(d)
    assert [s["name"] for s in sides] == ["W. 103rd", "W. 102nd"]
    assert sides[0]["from"] == "138" and sides[0]["to"] == "114"


def test_distinct_streets_sharing_a_core_are_kept():
    d = "Bounded by Huntington Ave.; S. Huntington Ave.; Craft; Jamaicaway. This Enumeration"
    assert [s["name"] for s in T.parse_sides(d)] == ["Huntington Ave", "S. Huntington Ave", "Craft", "Jamaicaway"]
