"""Street_Name_List builder (page-reader task 27.1; requirement 22.9, design 19.8). Free, offline, no model call.

Reads data/tiger/tl_2024_{36061,25025}_{featnames,edges}.zip with the .dbf reader of pipeline/tiger2.py, keeps the
named-road classes (MTFCC S1100, S1200, S1400, S1640), takes FULLNAME of both files (alternate names included)
and adds the `old` and `new` names of the Alias_Table of the city. Names are de-duplicated by Street_Key text;
the lowest FULLNAME in sort order is the display name. Output: data/ref/street_names.json

    {"cities":{"boston":[...],"manhattan":[...]},
     "in_1950_only":{"boston":[...],"manhattan":[...]},
     "schema_version":1,"tiger_vintage":2024}

`cities.<city>` is the sorted list of display names (the shape of design 19.8, and the one the Known_Street_Set
loader reads). `in_1950_only.<city>` is a sorted sub-list of that same list, for the UI autocomplete: the names
that existed in 1950 only. A name is flagged when its Street_Key text is an `old` name of the city's Alias_Table
and is neither in the current TIGER names (featnames or edges, named-road MTFCC) nor a `new` name of any alias
entry of the city. Flagged names stay in `cities.<city>`, so a consumer that ignores `in_1950_only` is unaffected.
Display names are written as TIGER writes them ("Blue Hill Ave", "E 7th St"), not as Street_Key text; compare
names through Street_Key (street_key.py / app/src/lib/resolver/streetKey.ts), never by raw string.

County 36061 is Manhattan; 25025 is Suffolk (Boston, Chelsea, Revere, Winthrop). Output is deterministic,
compact, sorted and ends with one LF. It is written through a temp file and renamed only after every check
passed. Exit 1, naming the cause and leaving the old file untouched, when a zip or member is missing or
unparseable, the Alias_Table is invalid, a city has no names, or the output exceeds 1,500,000 bytes.
"""
import argparse, json, os, sys

from lib import TIGER_DIR, REPO
from ref_data import AliasTableError, load_aliases
from street_key import normalize, format as format_key
from tiger2 import read_dbf

SCHEMA_VERSION = 1
TIGER_VINTAGE = 2024
MAX_BYTES = 1_500_000
ROAD_MTFCC = frozenset({"S1100", "S1200", "S1400", "S1640"})   # rail, water, walkways, ramps are excluded
COUNTIES = {"manhattan": "36061", "boston": "25025"}
KINDS = ("featnames", "edges")
OUT = os.path.join(REPO, "data", "ref", "street_names.json")
ALIASES = os.path.join(REPO, "data", "ref", "aliases.json")


class BuildError(Exception):
    """A cause the script reports on stderr before it exits 1 without writing."""


def read_names(zpath, base):
    """FULLNAMEs of the named-road rows of one TIGER .dbf member. Raises BuildError on any read problem."""
    if not os.path.isfile(zpath):
        raise BuildError(f"TIGER file is missing: {zpath}")
    try:
        r = read_dbf(zpath, base)
        fields = [f[0] for f in r.fields[1:]]
        if "FULLNAME" not in fields or "MTFCC" not in fields:
            raise BuildError(f"{zpath}: member {base}.dbf has no FULLNAME and MTFCC fields")
        i_name, i_class = fields.index("FULLNAME"), fields.index("MTFCC")
        names = set()
        for rec in r.iterRecords():
            name, cls = rec[i_name], rec[i_class]
            if isinstance(name, str) and name.strip() and cls in ROAD_MTFCC:
                names.add(name.strip())
        return names
    except BuildError:
        raise
    except KeyError:
        raise BuildError(f"{zpath}: member {base}.dbf is missing") from None
    except Exception as e:     # BadZipFile, struct.error, shapefile errors, decode errors: all mean unparseable
        raise BuildError(f"{zpath} cannot be parsed ({type(e).__name__}: {e})") from None


def key_text(name):
    k = normalize(name)
    return None if k is None else format_key(k)


def dedupe(names):
    """Sorted display names, one per Street_Key text, the lowest name in sort order kept. Unnormalizable names are skipped."""
    return sorted(display_by_key(names).values())


def display_by_key(names):
    best = {}
    for n in names:
        t = key_text(n)
        if t is not None and (t not in best or n < best[t]):
            best[t] = n
    return best


def only_1950(display, tiger_names, aliases, city):
    """Display names (sorted) whose Street_Key text is an alias `old` name and in neither the TIGER names nor an alias `new` name."""
    current = {t for t in map(key_text, tiger_names) if t is not None}
    for e in aliases.get(city, []):
        if e.new:
            current.add(key_text(e.new))
    old = {key_text(e.old) for e in aliases.get(city, [])}
    return sorted(display[t] for t in old if t in display and t not in current)


def alias_names(aliases, city):
    names = set()
    for e in aliases.get(city, []):
        names.add(e.old)
        if e.new:
            names.add(e.new)
    return names


def build(tiger_dir=TIGER_DIR, aliases_path=ALIASES, max_bytes=MAX_BYTES):
    """Return the serialized text. Raises BuildError; writes nothing."""
    try:
        aliases = load_aliases(aliases_path)
    except (AliasTableError, OSError) as e:
        raise BuildError(f"Alias_Table cannot be loaded: {e}") from None
    cities, flagged = {}, {}
    for city in sorted(COUNTIES):
        tiger_names = set()
        for kind in KINDS:
            base = f"tl_{TIGER_VINTAGE}_{COUNTIES[city]}_{kind}"
            tiger_names |= read_names(os.path.join(tiger_dir, base + ".zip"), base)
        display = display_by_key(tiger_names | alias_names(aliases, city))
        cities[city] = sorted(display.values())
        if not cities[city]:
            raise BuildError(f"no street names for {city}")
        flagged[city] = only_1950(display, tiger_names, aliases, city)
    doc = {"schema_version": SCHEMA_VERSION, "tiger_vintage": TIGER_VINTAGE, "cities": cities, "in_1950_only": flagged}
    text = json.dumps(doc, sort_keys=True, separators=(",", ":"), ensure_ascii=False) + "\n"
    size = len(text.encode("utf-8"))
    if size > max_bytes:
        raise BuildError(f"output would be {size} bytes, over the {max_bytes} byte limit")
    return text


def write_atomic(path, text):
    """Write through a temp file in the same directory, then rename over `path`."""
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


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--out", default=OUT)
    ap.add_argument("--tiger", default=TIGER_DIR, help="directory with the TIGER zips (default data/tiger)")
    ap.add_argument("--aliases", default=ALIASES)
    ap.add_argument("--max-bytes", type=int, default=MAX_BYTES)
    args = ap.parse_args(argv)
    try:
        text = build(args.tiger, args.aliases, args.max_bytes)
        write_atomic(args.out, text)
    except BuildError as e:
        print(f"build_street_names: error: {e}", file=sys.stderr)
        return 1
    except OSError as e:
        print(f"build_street_names: error: cannot write {args.out}: {e}", file=sys.stderr)
        return 1
    doc = json.loads(text)
    print(f"wrote {args.out}: {len(text.encode('utf-8'))} bytes; "
          + "; ".join(f"{c}: {len(v)} names, {len(doc['in_1950_only'][c])} in_1950_only" for c, v in doc["cities"].items()))
    return 0


if __name__ == "__main__":
    sys.exit(main())
