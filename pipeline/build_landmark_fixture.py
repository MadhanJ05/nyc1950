"""The Landmark_Fixture (nyc-map task 7.6; Requirements 47.6, 47.7, 11.9): `app/tests/fixtures/map/landmarks_fixture.json`,
a valid Landmark_Table holding entries copied unchanged from the committed Landmark_Table for the two Demo_Areas.

`.venv/bin/python pipeline/build_landmark_fixture.py`, offline. It writes nothing of its own into an entry (Req 47.7):
the entries are the table's own, chosen by id, in table order; `version` and `compiled` are the table's. It refuses to
write while the table fails the Landmark_Validator or lacks one of the ids.

The ids: near the East Village Demo_Area, Stuyvesant Town (the Landmark whose Compare_Action camera the E2E_Suite uses,
`COMPARE_ID`; the Tile_Recorder plans its tiles), the Hotel Brevoort and the Third Avenue El (a Landmark_Line); near
San Juan Hill, the Hudson River liner piers and the West Side Elevated Highway (a Landmark_Line); and the
Neighbourhoods Lower East Side (its East Village point) and Hell's Kitchen.
"""
import json
import os
import sys

import landmark_table as lt

HERE = os.path.dirname(os.path.abspath(__file__))
FIXTURE = os.path.join(HERE, "..", "app", "tests", "fixtures", "map", "landmarks_fixture.json")

COMPARE_ID = "stuyvesant-town"
LANDMARK_IDS = ("stuyvesant-town", "hotel-brevoort", "third-avenue-el", "hudson-liner-piers", "west-side-elevated-highway")
NEIGHBOURHOOD_IDS = ("lower-east-side-north", "hells-kitchen")


def fixture_of(table):
    """The Landmark_Fixture of a valid table: its entries with the fixture ids, unchanged, in table order."""
    bad = lt.validate(table)
    if bad:
        raise ValueError(f"the Landmark_Table fails the validator ({len(bad)} violation(s)); no fixture written")
    out = {"version": table["version"], "compiled": table["compiled"]}
    for key, ids in (("landmarks", LANDMARK_IDS), ("neighborhoods", NEIGHBOURHOOD_IDS)):
        have = {e["id"] for e in table[key]}
        missing = [i for i in ids if i not in have]
        if missing:
            raise ValueError(f"the Landmark_Table has no {key} entry {', '.join(missing)}; no fixture written")
        out[key] = [e for e in table[key] if e["id"] in ids]
    return out


def main(table_path=lt.TABLE, out_path=FIXTURE):
    with open(table_path, encoding="utf-8") as f:
        table = json.load(f)
    try:
        fx = fixture_of(table)
    except ValueError as e:
        print(f"landmark_fixture: {e}", file=sys.stderr)
        return 1
    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    with open(out_path, "w", encoding="utf-8") as f:
        f.write(json.dumps(fx, indent=2, ensure_ascii=False) + "\n")
    print(f"landmark_fixture: {len(fx['landmarks'])} landmarks, {len(fx['neighborhoods'])} neighbourhoods -> "
          f"{os.path.relpath(out_path)}")
    return 0


if __name__ == "__main__":
    sys.exit(main(*sys.argv[1:]))
