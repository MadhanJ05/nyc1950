"""Street_Name_Table loader and checks. Spec: .kiro/specs/nyc-map/design.md section 15.2; Requirements 38.1, 38.2,
38.11, 34.8.

usage: .venv/bin/python pipeline/street_name_table.py [--table data/ref/street_names_1950.json]

`load()` reads `data/ref/street_names_1950.json` (compiled by the coordinator; never written here) and runs the
checks of Requirement 38.2 and 38.11 before any build, naming each failing entry:

- the form of Requirement 38.1 (`{ version, compiled, renames, display, major, exclude }` and the fields of each
  entry);
- a `renames.name_1950` that matches no Side of a Manhattan outline under the outline builder's Side matcher
  (`build_outlines._compatible` on Street_Keys, a trailing "Extended" dropped) and no Alias_Table name;
- a `renames.today`, `display.tiger`, `exclude.tiger` or `extent.from` / `extent.to` that is not a TIGER 2024
  Manhattan edge name (edges FULLNAME or featnames FULLNAME of county 36061);
- a `today_label` that is not null or a non-empty string different from `today`, or that holds a character outside
  U+0020 to U+00FF;
- a `renames` entry with no source whose `url` starts with `https://` (only `renames` entries carry `sources` in the
  form of Requirement 38.1);
- two entries over the same TIGER name and stretch: two `renames` entries with the same `today` whose extents are
  equal or of which one is null (the whole street), an `exclude` name that is also a `renames.today` (an exclude
  covers the whole name), or a `display` or `exclude` name listed twice. Two different extents of one street are
  told apart here by their end streets; whether their walked stretches overlap is the Street_Label_Builder's
  concern, since only it walks the stretches on TIGER.

Until the coordinator commits the file, `load()` returns an empty table and the report code
`street_name_table_missing`, so labels show Display_Names with no renames.

Exit codes follow `map_data.py`: 0 ok (or the table missing, reported); 1 a failed check, every problem named; 2 a
missing input (TIGER Manhattan files, the committed outlines or the Alias_Table). Offline, no network.
"""
import argparse, io, json, os, sys, zipfile
from typing import NamedTuple

import ref_data
import street_key
from build_outlines import _compatible, strip_extended, FETCH_HINT
from landmarks import zip_problem
from lib import DATA, TIGER_DIR
from map_data import CheckFailed, MissingInput, EXIT_OK, EXIT_FAILED, EXIT_MISSING

TABLE_PATH = os.path.join(DATA, "ref", "street_names_1950.json")
ALIASES_PATH = os.path.join(DATA, "ref", "aliases.json")
OUTLINES_PATH = os.path.join(DATA, "outlines", "manhattan.geojson")
COUNTY = "36061"  # New York County (Manhattan)
MISSING_CODE = "street_name_table_missing"

TOP_KEYS = ("version", "compiled", "renames", "display", "major", "exclude")
RENAME_KEYS = ("today", "name_1950", "today_label", "extent", "sources")
DISPLAY_KEYS = ("tiger", "display")
EXCLUDE_KEYS = ("tiger", "reason")
EXTENT_KEYS = ("from", "to")
SOURCE_KEYS = ("title", "url", "evidence")
LABEL_CHARS = (0x20, 0xFF)  # Requirement 38.11: U+0020 to U+00FF


class Loaded(NamedTuple):
    table: dict     # the validated Street_Name_Table, or the empty table
    report: list    # report codes: [] or [MISSING_CODE]


class Inputs(NamedTuple):
    tiger_names: frozenset   # TIGER 2024 Manhattan FULLNAMEs (edges and featnames)
    side_keys: frozenset     # Street_Keys of every Side of a Manhattan outline
    alias_keys: frozenset    # Street_Keys of the Manhattan Alias_Table names (old and new)


def empty_table():
    return {"version": None, "compiled": None, "renames": [], "display": [], "major": [], "exclude": []}


# ---------- entry names ----------
def _label(section, i, entry):
    if section == "renames" and isinstance(entry, dict):
        return f"renames[{i}] (today {entry.get('today')!r}, name_1950 {entry.get('name_1950')!r})"
    if section in ("display", "exclude") and isinstance(entry, dict):
        return f"{section}[{i}] (tiger {entry.get('tiger')!r})"
    return f"{section}[{i}] ({entry!r})"


def _nonblank(v):
    return isinstance(v, str) and v.strip() != ""


def _keys_problem(obj, keys):
    """None when `obj` is a dict with exactly `keys`, else a short description of what differs."""
    if not isinstance(obj, dict):
        return "is not an object"
    missing = [k for k in keys if k not in obj]
    extra = sorted(k for k in obj if k not in keys)
    parts = []
    if missing:
        parts.append("missing field(s) " + ", ".join(missing))
    if extra:
        parts.append("unknown field(s) " + ", ".join(extra))
    return "; ".join(parts) or None


# ---------- form (Requirement 38.1) ----------
def schema_problems(table):
    """One problem string per departure from the form of Requirement 38.1, naming the entry."""
    p = _keys_problem(table, TOP_KEYS)
    if p == "is not an object":
        return ["the table is not a JSON object"]
    out = [f"the table: {p}"] if p else []
    if not isinstance(table, dict):
        return out
    if "version" in table and not isinstance(table["version"], int):
        out.append("the table: 'version' is not an integer")
    if "compiled" in table and not _nonblank(table["compiled"]):
        out.append("the table: 'compiled' is not a non-empty string")
    for section in ("renames", "display", "major", "exclude"):
        if section in table and not isinstance(table[section], list):
            out.append(f"the table: '{section}' is not a list")

    for i, e in enumerate(_list(table, "renames")):
        name = _label("renames", i, e)
        p = _keys_problem(e, RENAME_KEYS)
        if p:
            out.append(f"{name}: {p}")
        if not isinstance(e, dict):
            continue
        for k in ("today", "name_1950"):
            if k in e and not _nonblank(e[k]):
                out.append(f"{name}: '{k}' is not a non-empty string")
        ext = e.get("extent")
        if ext is not None:
            p = _keys_problem(ext, EXTENT_KEYS)
            if p:
                out.append(f"{name}: 'extent' is not null or {{from, to}}: {p}")
            elif not (_nonblank(ext["from"]) and _nonblank(ext["to"])):
                out.append(f"{name}: 'extent.from' and 'extent.to' must be non-empty strings")
        srcs = e.get("sources")
        if "sources" in e and not isinstance(srcs, list):
            out.append(f"{name}: 'sources' is not a list")
        for j, s in enumerate(srcs if isinstance(srcs, list) else ()):
            p = _keys_problem(s, SOURCE_KEYS)
            if p:
                out.append(f"{name}: sources[{j}] {p}")
            elif not all(isinstance(s[k], str) for k in SOURCE_KEYS):
                out.append(f"{name}: sources[{j}] title, url and evidence must be strings")

    for section, keys in (("display", DISPLAY_KEYS), ("exclude", EXCLUDE_KEYS)):
        for i, e in enumerate(_list(table, section)):
            name = _label(section, i, e)
            p = _keys_problem(e, keys)
            if p:
                out.append(f"{name}: {p}")
            elif not all(_nonblank(e[k]) for k in keys):
                out.append(f"{name}: {' and '.join(keys)} must be non-empty strings")

    for i, m in enumerate(_list(table, "major")):
        if not _nonblank(m):
            out.append(f"{_label('major', i, m)}: not a non-empty street name")
    return out


def _list(table, section):
    v = table.get(section) if isinstance(table, dict) else None
    return v if isinstance(v, list) else []


# ---------- content checks (Requirements 38.2, 38.11) ----------
def side_key(name):
    """The Street_Key the outline builder's Side matcher uses for a name (a trailing 'Extended' dropped)."""
    return street_key.normalize(strip_extended(name))


def matches_side_or_alias(name, side_keys, alias_keys):
    k = side_key(name)
    if k is None:
        return False
    return any(_compatible(k, s) for s in side_keys) or any(_compatible(k, a) for a in alias_keys)


def label_chars_ok(text):
    lo, hi = LABEL_CHARS
    return all(lo <= ord(c) <= hi for c in text)


def today_label_problem(today, label):
    """None when `today_label` is null, or a non-empty string different from `today` in U+0020 to U+00FF."""
    if label is None:
        return None
    if not isinstance(label, str) or label.strip() == "":
        return f"'today_label' {label!r} is not null or a non-empty string"
    if label == today:
        return f"'today_label' {label!r} is the same as 'today'"
    if not label_chars_ok(label):
        bad = sorted({f"U+{ord(c):04X}" for c in label if not label_chars_ok(c)})
        return f"'today_label' {label!r} holds character(s) outside U+0020 to U+00FF: {', '.join(bad)}"
    return None


def _stretch(e):
    ext = e.get("extent")
    return None if ext is None else frozenset((ext.get("from"), ext.get("to")))


def check(table, inputs):
    """One problem string per failing entry of a well-formed table (schema_problems() returned nothing)."""
    out = []
    tiger = inputs.tiger_names
    renames = _list(table, "renames")

    def not_tiger(name, field, value):
        if value not in tiger:
            out.append(f"{name}: '{field}' {value!r} is not a TIGER 2024 Manhattan edge name")

    for i, e in enumerate(renames):
        name = _label("renames", i, e)
        if not matches_side_or_alias(e["name_1950"], inputs.side_keys, inputs.alias_keys):
            out.append(f"{name}: 'name_1950' {e['name_1950']!r} matches no Manhattan Side and no Alias_Table name")
        not_tiger(name, "today", e["today"])
        if e["extent"] is not None:
            not_tiger(name, "extent.from", e["extent"]["from"])
            not_tiger(name, "extent.to", e["extent"]["to"])
            if e["extent"]["from"] == e["extent"]["to"]:
                out.append(f"{name}: 'extent' has the same street {e['extent']['from']!r} at both ends")
        p = today_label_problem(e["today"], e["today_label"])
        if p:
            out.append(f"{name}: {p}")
        if not any(isinstance(s.get("url"), str) and s["url"].startswith("https://") for s in e["sources"]):
            out.append(f"{name}: no source with an https:// url")

    for section in ("display", "exclude"):
        for i, e in enumerate(_list(table, section)):
            not_tiger(_label(section, i, e), "tiger", e["tiger"])

    # Two entries over the same TIGER name and stretch.
    for i, a in enumerate(renames):
        for j in range(i + 1, len(renames)):
            b = renames[j]
            if a["today"] != b["today"]:
                continue
            sa, sb = _stretch(a), _stretch(b)
            if sa is None or sb is None or sa == sb:
                out.append(f"{_label('renames', i, a)} and {_label('renames', j, b)} cover the same TIGER name "
                           f"{a['today']!r} and stretch")
    for section in ("display", "exclude"):
        seen = {}
        for i, e in enumerate(_list(table, section)):
            if e["tiger"] in seen:
                k = seen[e["tiger"]]
                out.append(f"{_label(section, k, _list(table, section)[k])} and {_label(section, i, e)} cover the "
                           f"same TIGER name {e['tiger']!r}")
            else:
                seen[e["tiger"]] = i
    renamed = {}
    for i, e in enumerate(renames):
        renamed.setdefault(e["today"], i)
    for i, e in enumerate(_list(table, "exclude")):
        if e["tiger"] in renamed:
            k = renamed[e["tiger"]]
            out.append(f"{_label('renames', k, renames[k])} and {_label('exclude', i, e)} cover the same TIGER "
                       f"name {e['tiger']!r} (an exclude covers the whole street)")
    return out


def validate(table, inputs):
    """Every problem of `table`: its form first; the content checks only when the form holds."""
    return schema_problems(table) or check(table, inputs)


# ---------- inputs ----------
def tiger_manhattan_names(tiger_dir=TIGER_DIR):
    """FULLNAMEs of the Manhattan edges and featnames DBFs. MissingInput names each absent or unreadable file."""
    import shapefile  # pyshp

    problems, readers = [], []
    for kind in ("edges", "featnames"):
        base = f"tl_2024_{COUNTY}_{kind}"
        path = os.path.join(tiger_dir, base + ".zip")
        p = zip_problem(path, base, (".dbf",))
        if p:
            problems.append(p)
        else:
            readers.append((path, base))
    if problems:
        raise MissingInput("; ".join(problems) + ". " + FETCH_HINT)
    names = set()
    for path, base in readers:
        with zipfile.ZipFile(path) as z:
            r = shapefile.Reader(dbf=io.BytesIO(z.read(base + ".dbf")))
            for (full,) in r.iterRecords(fields=["FULLNAME"]):
                if isinstance(full, str) and full.strip():
                    names.add(full)
    return frozenset(names)


def outline_side_keys(path=OUTLINES_PATH):
    if not os.path.isfile(path):
        raise MissingInput(f"missing: {path} (the committed Manhattan outlines)")
    with open(path, encoding="utf-8") as fh:
        fc = json.load(fh)
    keys = set()
    for f in fc.get("features", ()):
        for side in (f.get("properties") or {}).get("sides") or ():
            k = side_key(side)
            if k is not None:
                keys.add(k)
    return frozenset(keys)


def alias_keys(path=ALIASES_PATH, city="manhattan"):
    if not os.path.isfile(path):
        raise MissingInput(f"missing: {path} (the Alias_Table)")
    try:
        entries = ref_data.load_aliases(path).get(city, [])
    except ref_data.AliasTableError as e:
        raise CheckFailed(str(e))
    return frozenset(k for e in entries for k in (e.old_key, e.new_key) if k is not None)


def load_inputs(tiger_dir=TIGER_DIR, outlines_path=OUTLINES_PATH, aliases_path=ALIASES_PATH):
    return Inputs(tiger_manhattan_names(tiger_dir), outline_side_keys(outlines_path), alias_keys(aliases_path))


# ---------- loader ----------
def read_table(path=TABLE_PATH):
    """The parsed table, or None when the file does not exist. Invalid JSON is a CheckFailed."""
    if not os.path.isfile(path):
        return None
    try:
        with open(path, encoding="utf-8") as fh:
            return json.load(fh)
    except (json.JSONDecodeError, UnicodeDecodeError) as e:
        raise CheckFailed(f"{path}: not valid JSON ({e})")


def load(path=TABLE_PATH, inputs=None, tiger_dir=TIGER_DIR, outlines_path=OUTLINES_PATH,
         aliases_path=ALIASES_PATH):
    """Loaded(table, report). The table missing gives the empty table and [MISSING_CODE]; a failed check raises
    CheckFailed naming every failing entry; a missing input raises MissingInput. `inputs` may be passed in (tests,
    or a builder that has read them already)."""
    table = read_table(path)
    if table is None:
        return Loaded(empty_table(), [MISSING_CODE])
    problems = schema_problems(table)
    if not problems:
        if inputs is None:
            inputs = load_inputs(tiger_dir, outlines_path, aliases_path)
        problems = check(table, inputs)
    if problems:
        raise CheckFailed(f"{path}: {len(problems)} problem(s)\n  " + "\n  ".join(problems))
    return Loaded(table, [])


def summary(loaded):
    if MISSING_CODE in loaded.report:
        return f"{MISSING_CODE}: no Street_Name_Table; labels use Display_Names with no renames"
    t = loaded.table
    return (f"ok: {len(t['renames'])} renames, {len(t['display'])} display, {len(t['major'])} major, "
            f"{len(t['exclude'])} exclude")


def main(argv=None):
    ap = argparse.ArgumentParser(description="Check the Street_Name_Table (Requirement 38.2).")
    ap.add_argument("--table", default=TABLE_PATH)
    ap.add_argument("--tiger-dir", default=TIGER_DIR)
    args = ap.parse_args(argv)
    try:
        loaded = load(args.table, tiger_dir=args.tiger_dir)
    except MissingInput as e:
        print(f"missing input: {e}", file=sys.stderr)
        return EXIT_MISSING
    except CheckFailed as e:
        print(f"Street_Name_Table check failed: {e}", file=sys.stderr)
        return EXIT_FAILED
    print(summary(loaded))
    return EXIT_OK


if __name__ == "__main__":
    sys.exit(main())
