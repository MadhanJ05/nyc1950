"""Label_Hierarchy builder (nyc-map task 26, 1 Dec 2026; Requirement 64).

`.venv/bin/python pipeline/build_place_names.py`, offline, no network. Reads the committed Place_Name_Table
(`data/ref/place_names_1950.json`, written by `pipeline/fetch_place_names.py`) and the Lot_Index, and writes three
Map_Data sets under `app/public/map-data/` (merged into dataManifest.json by `map_data.write_sets`):

- `names`: the whole-city and neighbourhood names (tiers 1 and 2). Every feature is a Point with `c` (class: `b`
  borough, `w` water, `p` big place, `n` neighbourhood), `n` (the 1950 name, U+0020-U+00FF only), `z` (the first zoom
  it is drawn at; the layers filter on it), `r` (rank, the collision order: lower wins), and `s` (a second line: the
  Borough of Richmond is "Staten Island").
- `places`: the places of 1950 (tier 4): stations, churches, synagogues, theatres, hospitals, museums, libraries,
  schools. `n`, `k` (kind), `r`.
- `numbers`: the house numbers of Manhattan lots whose building stood in 1950 (tier 5: Lot_Index year 1 to 1950, no
  conflict; one number per lot, its first address), as one MultiPoint per number (`n`), so the file stays small.

Limits (gzip): names 24 KB, places 40 KB, numbers 320 KB. Exit codes as `map_data.run`.
"""
import json, os, re, sys, unicodedata

import map_data
from lib import REPO
from map_data import CheckFailed, MissingInput

TABLE = os.path.join(REPO, "data", "ref", "place_names_1950.json")
LOT_INDEX = os.path.join(REPO, "data", "ref", "lot_index.json")

# First zoom of each class and rank (design section 26). Boroughs from the whole city; water and big places by rank;
# neighbourhoods from 11.5 (Manhattan's 35 of the Landmark_Set keep 11).
BOROUGH_Z = 0
WATER_Z = {1: 9, 2: 11.5, 3: 13}
BIG_Z = {1: 10, 2: 11.5, 3: 13}
NB_Z = 12
SQUARE = re.compile(r"\b(Square|Circle|Center)$")
PLACE_R = {"station": 1, "rail": 1, "hospital": 2, "museum": 2, "theatre": 2, "school": 3, "library": 3, "church": 3, "synagogue": 3}


def latin(s):
    """A drawn label holds only U+0020-U+00FF (Req 42.4): dashes become hyphens, other marks are dropped."""
    s = s.replace("–", "-").replace("—", "-").replace("’", "'").replace("‘", "'")
    out = []
    for ch in s:
        if 0x20 <= ord(ch) <= 0xFF:
            out.append(ch)
        else:
            base = unicodedata.normalize("NFKD", ch)[0]
            if 0x20 <= ord(base) <= 0xFF:
                out.append(base)
    return "".join(out)


def pt(p):
    return {"type": "Point", "coordinates": map_data.round_coords(list(p))}


def names_set(t):
    feats = []
    for b in t["boroughs"]:
        props = {"c": "b", "n": latin(b["name"]), "z": BOROUGH_Z, "r": 0}
        if b.get("second"):
            props["s"] = latin(b["second"])
        feats.append({"type": "Feature", "properties": props, "geometry": pt(b["point"])})
    for w in t["water"]:
        feats.append({"type": "Feature", "properties": {"c": "w", "n": latin(w["name"]), "z": WATER_Z[w["rank"]], "r": w["rank"]},
                      "geometry": pt(w["point"])})
    for p in t["big_places"]:
        feats.append({"type": "Feature", "properties": {"c": "p", "n": latin(p["name"]), "z": BIG_Z[p["rank"]], "r": p["rank"]},
                      "geometry": pt(p["point"])})
    for n in t["neighbourhoods"]:
        # A square, a circle or a center is a place, set like the big places (sentence case), not a neighbourhood.
        place = SQUARE.search(n["name"]) is not None
        feats.append({"type": "Feature", "properties": {"c": "p" if place else "n", "n": latin(n["name"]),
                      "z": BIG_Z[3] if place else NB_Z, "r": 3 if place else 5}, "geometry": pt(n["point"])})
    feats.sort(key=lambda f: (f["properties"]["c"], f["properties"]["n"], f["geometry"]["coordinates"]))
    return {"type": "FeatureCollection", "features": feats}


def places_set(t):
    feats = [{"type": "Feature", "properties": {"n": latin(p["name"]), "k": p["kind"], "r": PLACE_R.get(p["kind"], 3)},
              "geometry": pt(p["point"])} for p in t["places"]]
    feats.sort(key=lambda f: (f["properties"]["n"], f["geometry"]["coordinates"]))
    return {"type": "FeatureCollection", "features": feats}


def numbers_set(index):
    by_lot = {}
    for key in sorted(index):
        bbl, year, _approx, conflict, lat, lon = index[key][:6]
        if conflict or not (1 <= int(year) <= 1950) or bbl in by_lot:
            continue
        num = key.split("|", 1)[0].strip()
        if not num or len(num) > 12:
            continue
        by_lot[bbl] = (num, lon, lat)
    groups = {}
    for num, lon, lat in by_lot.values():
        groups.setdefault(num, []).append(map_data.round_coords([lon, lat]))
    feats = [{"type": "Feature", "properties": {"n": num}, "geometry": {"type": "MultiPoint", "coordinates": sorted(cs)}}
             for num, cs in sorted(groups.items())]
    return {"type": "FeatureCollection", "features": feats}, len(by_lot)


def run_build(argv=None):
    for f in (TABLE, LOT_INDEX):
        if not os.path.isfile(f):
            raise MissingInput(f)
    t = json.load(open(TABLE, encoding="utf-8"))
    index = json.load(open(LOT_INDEX, encoding="utf-8"))
    names, places = names_set(t), places_set(t)
    numbers, lots = numbers_set(index)
    for fc in (names, places):
        for f in fc["features"]:
            if not f["properties"]["n"]:
                raise CheckFailed("an empty name")
    data = {"names": map_data.data_bytes(names), "places": map_data.data_bytes(places), "numbers": map_data.data_bytes(numbers)}
    map_data.check_gzip_limits(data)
    written = map_data.write_sets(data)
    for k, b in data.items():
        print(f"{k}: {written[k]} {len(b)} B, {map_data.gzip_size(b)} B gzip")
    print(f"names {len(names['features'])}, places {len(places['features'])}, numbers {lots} lots in {len(numbers['features'])} groups")


def main(argv=None):
    return map_data.run(run_build, argv)


if __name__ == "__main__":
    sys.exit(main())
