"""The Landmark_Validator (nyc-map task 7.1; Requirements 47.1 to 47.4, 47.6, 30.9). Plain Python, no schema library,
offline: `validate(table)` returns a sorted list of `(json_path, rule)` violations, empty for a valid Landmark_Table.

It checks the exact top-level and entry fields with their types and enums, `route` legs `{ along, from, to }`, unique
ids matching ID_RE, sources with `https://` urls and a non-empty title and evidence, Points inside the
Manhattan_Tile_Bounds, the length limits, the `el` and `highway` route rules, `built` (a source string of at most 80
characters, or null) and `built_year` (the first four-digit year `built` states, or null), `built_year` after 1950
only while under construction, the coordinate sources, and the Latin-1 rule for names drawn on the map (Req 42.4: the
builder sets an en or em dash as a hyphen in the drawn label, so a name is checked as it is drawn).

Run on the committed table: `.venv/bin/python pipeline/landmark_table.py` (exit 1 and one line per violation).
"""
import datetime
import json
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
TABLE = os.path.join(HERE, "..", "data", "ref", "landmarks_1950.json")

BOUNDS = (-74.028207, 40.693425, -73.895365, 40.886811)  # Manhattan_Tile_Bounds (app/src/lib/tiles/bounds.ts)
ID_RE = re.compile(r"^[a-z0-9]+(-[a-z0-9]+)*$")
# A four-digit year; "1930s" names a decade, not a year, so a following "s" (or digit) rules it out.
YEAR_RE = re.compile(r"(?<!\d)(\d{4})(?![\ds])")
DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")

TOP_FIELDS = ("version", "compiled", "landmarks", "neighborhoods")
LANDMARK_FIELDS = ("id", "name", "name_today", "kind", "status_1950", "fate", "fate_kind", "built", "built_year",
                   "geometry", "coord_source", "location_text", "route_text", "route", "note", "sources", "confidence",
                   "min_zoom")
NEIGHBOURHOOD_FIELDS = ("id", "name_1950", "name_today", "point", "point_source", "note", "sources", "confidence")
KINDS = ("station", "arena", "stadium", "theatre", "hotel", "market", "el", "highway", "pier", "building", "housing",
         "institution", "park", "island", "other")
STATUS = ("standing", "under_construction", "operating")
FATE_KINDS = ("demolished", "standing", "renamed", "closed", "moved")
CONFIDENCE = ("high", "medium")
LINE_KINDS = ("el", "highway")
LEG_FIELDS = ("along", "from", "to")
SOURCE_FIELDS = ("title", "url", "evidence")


def drawn(text):
    """A name as the map draws it: en and em dashes set as hyphens (Req 42.4)."""
    return text.replace("–", "-").replace("—", "-")


def latin1(text):
    return all(0x20 <= ord(c) <= 0xFF for c in text)


def first_year(built):
    """The first four-digit year a `built` string states, or None."""
    if not isinstance(built, str):
        return None
    m = YEAR_RE.search(built)
    return int(m.group(1)) if m else None


def _is_int(v):
    return isinstance(v, int) and not isinstance(v, bool)


def _is_num(v):
    return isinstance(v, (int, float)) and not isinstance(v, bool)


def _str_or_none(v):
    return v is None or isinstance(v, str)


def _inside(lon, lat):
    return BOUNDS[0] <= lon <= BOUNDS[2] and BOUNDS[1] <= lat <= BOUNDS[3]


def _fields(out, p, entry, allowed):
    """Missing and unknown fields of an object; True when it is an object at all."""
    if not isinstance(entry, dict):
        out.append((p, "an object"))
        return False
    for k in allowed:
        if k not in entry:
            out.append((f"{p}.{k}", "missing"))
    for k in entry:
        if k not in allowed:
            out.append((f"{p}.{k}", "unknown field"))
    return True


def _sources(out, p, sources):
    if not isinstance(sources, list) or not sources:
        out.append((f"{p}.sources", "at least one source"))
        return
    for j, s in enumerate(sources):
        q = f"{p}.sources[{j}]"
        if not _fields(out, q, s, SOURCE_FIELDS):
            continue
        if not isinstance(s.get("url"), str) or not s["url"].startswith("https://"):
            out.append((f"{q}.url", "an https:// url"))
        for k in ("title", "evidence"):
            if not isinstance(s.get(k), str) or not s[k].strip():
                out.append((f"{q}.{k}", "a non-empty string"))


def _text(out, path, v, limit, required=True):
    if v is None and not required:
        return
    if not isinstance(v, str) or (required and not v.strip()):
        out.append((path, "a non-empty string" if required else "a string or null"))
    elif len(v) > limit:
        out.append((path, f"at most {limit} characters"))


def _ids(out, items, list_path):
    seen = set()
    for i, e in enumerate(items):
        if not isinstance(e, dict):
            continue
        v = e.get("id")
        if not isinstance(v, str) or not ID_RE.match(v):
            out.append((f"{list_path}[{i}].id", "an id matching ^[a-z0-9]+(-[a-z0-9]+)*$"))
        elif v in seen:
            out.append((f"{list_path}[{i}].id", "unique within its list"))
        else:
            seen.add(v)


def _landmark(out, p, e):
    if not _fields(out, p, e, LANDMARK_FIELDS):
        return
    _text(out, f"{p}.name", e.get("name"), 60)
    if isinstance(e.get("name"), str) and not latin1(drawn(e["name"])):
        out.append((f"{p}.name", "Latin-1 as drawn (U+0020 to U+00FF)"))
    if not _str_or_none(e.get("name_today")):
        out.append((f"{p}.name_today", "a string or null"))
    if e.get("kind") not in KINDS:
        out.append((f"{p}.kind", "one of " + ", ".join(KINDS)))
    if e.get("status_1950") not in STATUS:
        out.append((f"{p}.status_1950", "one of " + ", ".join(STATUS)))
    _text(out, f"{p}.fate", e.get("fate"), 60)
    if e.get("fate_kind") not in FATE_KINDS:
        out.append((f"{p}.fate_kind", "one of " + ", ".join(FATE_KINDS)))
    built, year = e.get("built"), e.get("built_year")
    if built is not None and not isinstance(built, str):
        out.append((f"{p}.built", "a string or null"))
    elif isinstance(built, str) and len(built) > 80:
        out.append((f"{p}.built", "at most 80 characters"))
    if year is not None and not _is_int(year):
        out.append((f"{p}.built_year", "an integer or null"))
    elif year != first_year(built):
        out.append((f"{p}.built_year", "the first four-digit year of built, or null"))
    if _is_int(year) and year > 1950 and e.get("status_1950") != "under_construction":
        out.append((f"{p}.built_year", "after 1950 only when under_construction"))
    g = e.get("geometry")
    if g is not None:
        ok = (isinstance(g, dict) and set(g) == {"type", "coordinates"} and g.get("type") == "Point"
              and isinstance(g.get("coordinates"), list) and len(g["coordinates"]) == 2
              and all(_is_num(c) for c in g["coordinates"]))
        if not ok:
            out.append((f"{p}.geometry", "a Point { type, coordinates: [lon, lat] } or null"))
        elif not _inside(*g["coordinates"]):
            out.append((f"{p}.geometry", "inside the Manhattan_Tile_Bounds"))
        if not isinstance(e.get("coord_source"), str) or not e["coord_source"].strip():
            out.append((f"{p}.coord_source", "a non-empty string for a geometry"))
    elif not _str_or_none(e.get("coord_source")):
        out.append((f"{p}.coord_source", "a string or null"))
    for k in ("location_text", "route_text"):
        if not _str_or_none(e.get(k)):
            out.append((f"{p}.{k}", "a string or null"))
    route = e.get("route")
    if route is not None:
        if not isinstance(route, list) or not route:
            out.append((f"{p}.route", "a list of legs or null"))
        else:
            for j, leg in enumerate(route):
                q = f"{p}.route[{j}]"
                if _fields(out, q, leg, LEG_FIELDS):
                    for k in LEG_FIELDS:
                        if not isinstance(leg.get(k), str) or not leg[k].strip():
                            out.append((f"{q}.{k}", "a non-empty string"))
    if e.get("kind") in LINE_KINDS:
        if route is None:
            out.append((f"{p}.route", "el and highway need a route"))
        if g is not None:
            out.append((f"{p}.geometry", "null for el and highway"))
    elif e.get("kind") in KINDS and route is not None:
        out.append((f"{p}.route", "only el and highway have a route"))
    _text(out, f"{p}.note", e.get("note"), 160, required=False)
    _sources(out, p, e.get("sources"))
    if e.get("confidence") not in CONFIDENCE:
        out.append((f"{p}.confidence", "high or medium"))
    z = e.get("min_zoom")
    if not _is_num(z) or not 11 <= z <= 18:
        out.append((f"{p}.min_zoom", "a number from 11 to 18"))


def _neighbourhood(out, p, n):
    if not _fields(out, p, n, NEIGHBOURHOOD_FIELDS):
        return
    _text(out, f"{p}.name_1950", n.get("name_1950"), 60)
    for k in ("name_1950", "name_today"):
        if isinstance(n.get(k), str) and not latin1(drawn(n[k])):
            out.append((f"{p}.{k}", "Latin-1 as drawn (U+0020 to U+00FF)"))
    if not _str_or_none(n.get("name_today")):
        out.append((f"{p}.name_today", "a string or null"))
    pt = n.get("point")
    if pt is not None:
        if not (isinstance(pt, list) and len(pt) == 2 and all(_is_num(c) for c in pt)):
            out.append((f"{p}.point", "[lon, lat] or null"))
        elif not _inside(*pt):
            out.append((f"{p}.point", "inside the Manhattan_Tile_Bounds"))
        if not isinstance(n.get("point_source"), str) or not n["point_source"].strip():
            out.append((f"{p}.point_source", "a non-empty string for a point"))
    elif not _str_or_none(n.get("point_source")):
        out.append((f"{p}.point_source", "a string or null"))
    _text(out, f"{p}.note", n.get("note"), 160, required=False)
    _sources(out, p, n.get("sources"))
    if n.get("confidence") not in CONFIDENCE:
        out.append((f"{p}.confidence", "high or medium"))


def validate(table):
    """Every violation of Req 47.1 to 47.4 as a sorted list of (json_path, rule); [] for a valid Landmark_Table."""
    out = []
    if not _fields(out, "$", table, TOP_FIELDS):
        return sorted(out)
    if not _is_int(table.get("version")) or table.get("version") != 1:
        out.append(("$.version", "the integer 1"))
    c = table.get("compiled")
    try:
        ok = isinstance(c, str) and bool(DATE_RE.match(c)) and bool(datetime.date.fromisoformat(c))
    except ValueError:
        ok = False
    if not ok:
        out.append(("$.compiled", "an ISO date"))
    for key, check in (("landmarks", _landmark), ("neighborhoods", _neighbourhood)):
        items = table.get(key)
        if not isinstance(items, list):
            out.append((f"$.{key}", "a list"))
            continue
        _ids(out, items, f"$.{key}")
        for i, e in enumerate(items):
            check(out, f"$.{key}[{i}]", e)
    return sorted(out)


def main(path=TABLE):
    with open(path, encoding="utf-8") as f:
        bad = validate(json.load(f))
    for p, rule in bad:
        print(f"{p}: {rule}")
    print(f"landmark_table: {len(bad)} violation(s) in {os.path.relpath(path)}")
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main(*sys.argv[1:]))
