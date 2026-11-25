"""Showcase_Selector: choose the Boston West End and Manhattan San Juan Hill districts, free and offline.

page-reader task 15.1; requirements 17.1 to 17.11; design section 12. Criteria: pipeline/showcases_criteria.md.

Reads only data/nara/ma.json, data/nara/ny.json, data/ref/west_end_streets.json, data/ref/page_index.json and
the criteria file. Makes no network request and no model call.

Selection (full text in showcases_criteria.md, printed on every run together with the street lists):
  West End       Boston ED, ward 3, a "Bounded by" clause that names at least one boundary, every boundary on
                 the West_End_Streets list.
  San Juan Hill Manhattan ED, a "Bounded by" clause that names at least one boundary, every boundary in the
                 fixed San Juan Hill set (West 59th to West 65th Street, Amsterdam / Tenth Avenue, West End /
                 Eleventh Avenue, Twelfth Avenue, Hudson River, with spelled-out variants).
Street names are compared after street_key.normalize(canonical_street(name)); house-number split points
(tiger2.parse_sides from/to) are ignored.

Output: data/ref/showcases.json = {"schema_version": 1, "eds": [{ed, city, showcase, district_name,
description}]}, sorted by (city, ed), json.dumps(indent=1, ensure_ascii=False, sort_keys=True) + LF, written to
a temp file and renamed over the old file.

Exit status: 0 on success, also when a count differs from the expected 21 / 19 (a warning is printed).
Exit 1, old output untouched, when a metadata file, the street list, the Page_Index or the criteria file is
missing or unreadable, or when a selected ED has no Page_Index entry (every such ED is listed).

Usage: python pipeline/select_showcases.py [--out PATH] [--nara DIR] [--streets PATH] [--page-index PATH]
                                           [--criteria PATH]
"""
import argparse, json, os, re, sys, textwrap

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import street_key  # noqa: E402
import tiger2  # noqa: E402  (parse_sides; no network at import time)

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
REF = os.path.join(REPO, "data", "ref")
NARA = os.path.join(REPO, "data", "nara")
OUT = os.path.join(REF, "showcases.json")
STREETS = os.path.join(REF, "west_end_streets.json")
PAGE_INDEX = os.path.join(REF, "page_index.json")
CRITERIA = os.path.join(REPO, "pipeline", "showcases_criteria.md")

SCHEMA_VERSION = 1
# city -> (metadata file, exact county/city name in the NARA metadata, showcase name)
CITIES = {
    "boston": ("ma.json", "Boston, Suffolk", "West End"),
    "manhattan": ("ny.json", "New York", "San Juan Hill"),
}
EXPECTED = {"West End": 21, "San Juan Hill": 20}  # San Juan Hill: rule picks plus the hand-reviewed include list
INCLUDES = os.path.join(REF, "showcase_includes.json")
WEST_END_WARD = 3

# Requirement 17.3 / design section 12: "Ward 3" matches, "Ward 13" and "Ward 30" do not (the whole number is read).
WARD_RE = re.compile(r"(?i)\bward\s*(?:no\.?\s*|#\s*)?(\d+)\b", re.ASCII)


class InputError(Exception):
    """A failure that makes the selector exit 1. `lines` holds the cause and the affected IDs or file names."""

    def __init__(self, *lines):
        super().__init__("; ".join(lines))
        self.lines = list(lines)


# ---------- San Juan Hill allowed set (Requirement 17.5; coordinator decision, docs/content/erased-neighborhoods.md) ----------
_ORD_WORDS = {59: "Fifty-ninth", 60: "Sixtieth", 61: "Sixty-first", 62: "Sixty-second", 63: "Sixty-third",
              64: "Sixty-fourth", 65: "Sixty-fifth"}
SJH_FIRST_STREET, SJH_LAST_STREET = 59, 65


def ordinal(n):
    """59 -> '59th', 61 -> '61st', 62 -> '62nd', 63 -> '63rd'."""
    suffix = "th" if 10 <= n % 100 <= 20 else {1: "st", 2: "nd", 3: "rd"}.get(n % 10, "th")
    return f"{n}{suffix}"


def sjh_street_spellings(n):
    """Every spelling of West n Street the criteria file lists: numeric, ordinal and spelled-out."""
    word = _ORD_WORDS[n]
    return [f"W. {ordinal(n)}", f"W. {ordinal(n)} St", f"West {ordinal(n)} Street", f"W {n} St",
            f"West {word}", f"W. {word} St", f"West {word} Street"]


SJH_AVENUES = ["Amsterdam Ave", "Amsterdam Avenue", "10th Ave", "10th Avenue", "Tenth Ave", "Tenth Avenue",
               "West End Ave", "West End Avenue", "11th Ave", "11th Avenue", "Eleventh Ave", "Eleventh Avenue",
               "12th Ave", "12th Avenue", "Twelfth Ave", "Twelfth Avenue"]
SJH_OTHER = ["Hudson River"]


def sjh_names():
    """[(name, kind)] of the whole San Juan Hill allowed set, kind 'street' or 'other'."""
    out = []
    for n in range(SJH_FIRST_STREET, SJH_LAST_STREET + 1):
        out += [(s, "street") for s in sjh_street_spellings(n)]
    out += [(s, "street") for s in SJH_AVENUES]
    out += [(s, "other") for s in SJH_OTHER]
    return out


# ---------- street comparison (Requirements 17.4, 17.5) ----------
def canonical_street(name):
    """Remove an ordinal suffix directly after a number ('W 61st St' -> 'W 61 St'), as the reader does (decision D3)."""
    return re.sub(r"\b(\d+)(?:st|nd|rd|th)\b", r"\1", name, flags=re.I)


def key_of(name):
    return street_key.normalize(canonical_street(name)) if isinstance(name, str) else None


def text_of(name):
    """Non-street names are compared as lowercase text with whitespace collapsed."""
    return " ".join(name.lower().split())


def keys_match(a, b):
    """Equal direction and core name, and equal street type or no type on either side."""
    return a.dir == b.dir and a.core == b.core and (not a.type or not b.type or a.type == b.type)


class AllowedSet:
    """Boundaries a showcase accepts: street names (by Street_Key) and non-street names (by text)."""

    def __init__(self, entries):
        self.keys, self.texts = [], set()
        for name, kind in entries:
            if kind == "other":
                self.texts.add(text_of(name))
            else:
                k = key_of(name)
                if k is None or not k.core:
                    raise InputError(f"street list entry has no Street_Key: {name!r}")
                self.keys.append(k)

    def allows(self, name):
        if not isinstance(name, str):
            return False
        if text_of(name) in self.texts:
            return True
        k = key_of(name)
        return k is not None and any(keys_match(k, a) for a in self.keys)


# ---------- inputs ----------
def read_json(path, what):
    try:
        with open(path, encoding="utf-8") as fh:
            return json.load(fh)
    except FileNotFoundError:
        raise InputError(f"{what} is missing: {path}") from None
    except (ValueError, OSError, UnicodeDecodeError) as e:
        raise InputError(f"{what} cannot be parsed: {path} ({type(e).__name__}: {e})") from None


def load_criteria(path):
    try:
        with open(path, encoding="utf-8") as fh:
            return fh.read()
    except FileNotFoundError:
        raise InputError(f"criteria file is missing: {path}") from None
    except (OSError, UnicodeDecodeError) as e:
        raise InputError(f"criteria file cannot be read: {path} ({type(e).__name__}: {e})") from None


def load_west_end_streets(path):
    """[(name, kind, source)] from data/ref/west_end_streets.json."""
    data = read_json(path, "West_End_Streets file")
    try:
        if data["schema_version"] != 1:
            raise ValueError(f"schema_version {data['schema_version']!r}")
        out = []
        for e in data["streets"]:
            name, kind, source = e["name"], e["kind"], e.get("source", "")
            if not (isinstance(name, str) and name.strip() and kind in ("street", "other") and isinstance(source, str)):
                raise ValueError(f"bad entry {e!r}")
            out.append((name, kind, source))
        if not out:
            raise ValueError("no entries")
    except (KeyError, TypeError, ValueError, AttributeError) as e:
        raise InputError(f"West_End_Streets file cannot be parsed: {path} ({type(e).__name__}: {e})") from None
    return out


def load_page_index_eds(path):
    """{city: set(ed)} from data/ref/page_index.json."""
    data = read_json(path, "Page_Index")
    try:
        return {city: set(data["cities"][city]) for city in CITIES}
    except (KeyError, TypeError) as e:
        raise InputError(f"Page_Index cannot be parsed: {path} (missing or bad {e})") from None


def load_city(nara_dir, city):
    """[record] of one city in metadata order, one per ED ID (the first record wins).
    Each record: {ed, name, description, ward_field}. Raises InputError for a missing or corrupt file."""
    fname, place, _ = CITIES[city]
    path = os.path.join(nara_dir, fname)
    data = read_json(path, "NARA metadata file")
    out, seen = [], set()
    try:
        counties = [c for c in data["county/city"] if c["name"] == place]
        if not counties:
            raise InputError(f"NARA metadata file lists no ED under the place '{place}': {path}")
        for c in counties:
            for rec in c["enumeration"]:
                ed = rec["ed"]
                if not (isinstance(ed, str) and ed):
                    raise ValueError(f"bad ED ID {ed!r}")
                if ed in seen:
                    continue
                seen.add(ed)
                name = rec.get("name")
                out.append({"ed": ed, "name": name if isinstance(name, str) else "",
                            "description": rec.get("description"), "ward_field": rec.get("ward")})
    except InputError:
        raise
    except (KeyError, TypeError, ValueError, AttributeError) as e:
        raise InputError(f"NARA metadata file cannot be parsed: {path} ({type(e).__name__}: {e})") from None
    return out


# ---------- selection ----------
def ward_of(rec):
    """Ward number of a Boston ED (Requirement 17.3), or None.
    A metadata `ward` field that holds a whole number wins. Otherwise the first 'Ward N' in the district name,
    else the first in the description. 'Ward 13' gives 13, so it is not ward 3."""
    f = rec.get("ward_field")
    if isinstance(f, int) and not isinstance(f, bool):
        return f
    if isinstance(f, str) and re.fullmatch(r"\s*\d+\s*", f, re.ASCII):
        return int(f)
    for text in (rec.get("name"), rec.get("description")):
        if isinstance(text, str):
            m = WARD_RE.search(text)
            if m:
                return int(m.group(1))
    return None


def boundaries(description):
    """(boundary names, reason). The names come from tiger2.parse_sides(); house-number split points
    ('to and including dwelling at house number N') are dropped, only the street name is kept.
    `reason` is None, or why there is no boundary (no_boundary_text, institution_only, no_streets_parsed)."""
    r = tiger2.parse_sides(description)
    return [s["name"] for s in r.sides], r.reason


def select(records, city, allowed):
    """Apply the rule of one city. `records` are load_city() records.
    Returns (selected, no_ward, no_clause, one_off):
      selected   records chosen (Boston: ward 3 and every boundary allowed; Manhattan: every boundary allowed);
      no_ward    Boston ED IDs with no determinable ward;
      no_clause  [(ed, reason)] EDs with no Bounded-by clause or no boundary parsed;
      one_off    [(ed, boundary)] EDs that pass every test except for exactly one boundary (review aid)."""
    selected, no_ward, no_clause, one_off = [], [], [], []
    for rec in records:
        ward = ward_of(rec) if city == "boston" else None
        if city == "boston" and ward is None:
            no_ward.append(rec["ed"])
        names, reason = boundaries(rec["description"])
        if reason is not None or not names:
            no_clause.append((rec["ed"], reason or "no_streets_parsed"))
            continue
        if city == "boston" and ward != WEST_END_WARD:
            continue
        outside = [n for n in names if not allowed.allows(n)]
        if not outside:
            selected.append(rec)
        elif len(outside) == 1 and len(names) > 1:
            one_off.append((rec["ed"], outside[0]))
    return selected, no_ward, no_clause, one_off


def entry(rec, city):
    return {"ed": rec["ed"], "city": city, "showcase": CITIES[city][2],
            "district_name": rec["name"], "description": rec["description"]}


def serialize(entries):
    entries = sorted(entries, key=lambda e: (e["city"], e["ed"]))
    return json.dumps({"schema_version": SCHEMA_VERSION, "eds": entries}, indent=1, ensure_ascii=False,
                      sort_keys=True) + "\n"


def write_atomic(path, text):
    """Write through a temp file in the same directory, then rename over `path`. The old file survives a failure."""
    tmp = path + ".tmp"
    os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
    try:
        with open(tmp, "w", encoding="utf-8", newline="\n") as fh:
            fh.write(text)
        os.replace(tmp, path)
    except BaseException:
        if os.path.exists(tmp):
            os.remove(tmp)
        raise


# ---------- printing ----------
def wrap_ids(items, indent="  "):
    """Comma-separated items wrapped at 100 columns; a line break never falls inside one item."""
    nb = "\u00a0"
    text = ", ".join(i.replace(" ", nb) for i in items)
    return textwrap.fill(text, width=100, initial_indent=indent, subsequent_indent=indent,
                         break_long_words=False, break_on_hyphens=False).replace(nb, " ")


def print_criteria(criteria_text, west_end, out=None):
    out = out or sys.stdout
    print("=== Showcase selection criteria (pipeline/showcases_criteria.md) ===", file=out)
    print(criteria_text.rstrip("\n"), file=out)
    print("", file=out)
    print(f"=== West_End_Streets ({len(west_end)} entries, data/ref/west_end_streets.json) ===", file=out)
    for name, kind, source in west_end:
        print(f"  {name}  [{kind}]  {source}", file=out)
    print("", file=out)
    names = sjh_names()
    print(f"=== San Juan Hill allowed boundaries ({len(names)} spellings) ===", file=out)
    print(wrap_ids([n for n, _ in names]), file=out)
    print("", file=out)


def report_unplaced(city, no_ward, no_clause, one_off):
    print(f"--- {city}: reported, not selected ---")
    if city == "boston":
        print(f"ward could not be determined: {len(no_ward)} ED(s)")
        if no_ward:
            print(wrap_ids(no_ward))
    print(f"no 'Bounded by' clause or no boundary parsed (including N/A): {len(no_clause)} ED(s)")
    if no_clause:
        print(wrap_ids([f"{ed} ({reason})" for ed, reason in no_clause]))
    print(f"blocked by exactly one boundary outside the allowed list (review aid): {len(one_off)} ED(s)")
    if one_off:
        print(wrap_ids([f"{ed} [{b}]" for ed, b in one_off]))


def load_includes(path):
    """Hand-reviewed EDs added to a showcase (coordinator decision, 24 Nov 2026): EDs the boundary rule cannot place,
    such as the Amsterdam Houses districts whose description has no Bounded-by clause, and the blocks cleared for
    Lincoln Center. A missing file means no includes. Returns [(city, ed, showcase, reason)]."""
    if not path or not os.path.exists(path):
        return []
    data = read_json(path, "include list")
    out = []
    for i, e in enumerate(data.get("include", []) if isinstance(data, dict) else []):
        if not (isinstance(e, dict) and e.get("city") in CITIES and isinstance(e.get("ed"), str)
                and e.get("showcase") == CITIES[e["city"]][2] and isinstance(e.get("reason"), str) and e["reason"]):
            raise InputError(f"include list {path}: entry {i} needs city, ed, showcase (matching the city) and reason")
        out.append((e["city"], e["ed"], e["showcase"], e["reason"]))
    return out


def run(args):
    """Returns the exit status."""
    criteria = load_criteria(args.criteria)
    west_end = load_west_end_streets(args.streets)
    print_criteria(criteria, west_end)

    allowed = {"boston": AllowedSet([(n, k) for n, k, _ in west_end]), "manhattan": AllowedSet(sjh_names())}
    page_eds = load_page_index_eds(args.page_index)
    records = {city: load_city(args.nara, city) for city in CITIES}

    includes = load_includes(getattr(args, "includes", None))
    entries, per_showcase = [], {}
    for city in CITIES:
        selected, no_ward, no_clause, one_off = select(records[city], city, allowed[city])
        report_unplaced(city, no_ward, no_clause, one_off)
        by_ed = {r["ed"]: r for r in records[city]}
        chosen = {r["ed"] for r in selected}
        extra = [(ed, reason) for c, ed, _, reason in includes if c == city]
        unknown = sorted(ed for ed, _ in extra if ed not in by_ed)
        if unknown:
            raise InputError(f"include list names ED(s) absent from the {city} metadata: " + ", ".join(unknown))
        if extra:
            print(f"--- {city}: hand-reviewed includes ({len(extra)}) ---")
            for ed, reason in sorted(extra):
                note = " (already selected by the rule)" if ed in chosen else ""
                print(f"  {ed}: {reason}{note}")
        selected = selected + [by_ed[ed] for ed, _ in sorted(extra) if ed not in chosen]
        entries += [entry(r, city) for r in selected]
        per_showcase[CITIES[city][2]] = len(selected)

    missing = sorted(e["ed"] for e in entries if e["ed"] not in page_eds[e["city"]])
    if missing:
        raise InputError(f"{len(missing)} selected ED(s) are absent from the Page_Index ({args.page_index}): "
                         + ", ".join(missing))

    try:
        write_atomic(args.out, serialize(entries))
    except OSError as e:
        raise InputError(f"cannot write {args.out} ({type(e).__name__}: {e}); the old file is unchanged") from None

    print("--- selected ---")
    for e in sorted(entries, key=lambda e: (e["city"], e["ed"])):
        print(f"  {e['city']} {e['ed']} {e['showcase']}")
    print(f"wrote {args.out}")
    for showcase, expected in EXPECTED.items():
        got = per_showcase[showcase]
        print(f"{showcase}: selected {got}, expected {expected}")
    for showcase, expected in EXPECTED.items():
        got = per_showcase[showcase]
        if got != expected:
            print(f"select_showcases: warning: {showcase}: selected {got} ED(s), expected {expected}", file=sys.stderr)
    return 0


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--out", default=OUT)
    ap.add_argument("--nara", default=NARA, help="directory with ma.json and ny.json (default data/nara)")
    ap.add_argument("--streets", default=STREETS)
    ap.add_argument("--page-index", default=PAGE_INDEX)
    ap.add_argument("--criteria", default=CRITERIA)
    ap.add_argument("--includes", default=INCLUDES, help="hand-reviewed include list (default data/ref/showcase_includes.json)")
    args = ap.parse_args(argv)
    try:
        return run(args)
    except InputError as e:
        for line in e.lines:
            print(f"select_showcases: error: {line}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
