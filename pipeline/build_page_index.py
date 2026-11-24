"""Build data/ref/page_index.json: the page images of every Manhattan and Boston enumeration district.

Free and offline (page-reader task 13.1; requirements 2.1, 2.2, 2.3, 2.5, 2.6). Reads only the local NARA
metadata (data/nara/ny.json, ma.json) through lib.eds() and the committed outlines (data/outlines/*.geojson).
Makes no network or model call.

Format (read by app/src/lib/reader/pageIndex.ts):
  {"schema_version": 1,
   "cities": {"boston": {"<ed>": [{"folder": ..., "prefix": ..., "files": [...]}, ...]},
              "manhattan": {...}}}
One run per NARA metadata record, in metadata order. An ED that appears in several records (split rolls,
Boston 15-346) gets one run per record, each keeping its own S3 folder. A file name is prefix + suffix. The
image index of a file is its position in the concatenation of the ED's runs, so the cover sheet is index 0.
The prefix is the longest common prefix of the run's file names, cut after its last "-" so that the
suffixes are the numbered tail ("0001.jpg"). The compression is lossless.

Output: json.dumps(sort_keys=True, separators=(",", ":")) + LF, written to a temp file in the same
directory and renamed over the old file only after every check passed. Exit 1 (old file untouched) when:
  - a metadata file is missing or corrupt, or an outline file is missing or corrupt;
  - the output would exceed 5,000,000 bytes;
  - an ED in the committed outlines has no entry, or an entry with no page after image index 0
    (every such ED ID is listed).

Option --allow-cover-only (off by default): outline EDs whose metadata lists one image only are printed as
warnings and the index is still written. An outline ED with no entry at all always fails.

Usage: python pipeline/build_page_index.py [--out PATH] [--outlines DIR] [--nara DIR] [--allow-cover-only]
"""
import argparse, json, os, sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import lib  # noqa: E402  (no network at import time)

SCHEMA_VERSION = 1
MAX_BYTES = 5_000_000
OUT = os.path.join(lib.DATA, "ref", "page_index.json")
OUTLINES = os.path.join(lib.DATA, "outlines")
# city -> (state abbreviation known to lib, exact place name in the NARA metadata, outline file)
CITIES = {
    "manhattan": ("NY", "New York", "manhattan.geojson"),
    "boston": ("MA", "Boston, Suffolk", "boston.geojson"),
}


class BuildError(Exception):
    """A failure that makes the builder exit 1. The message names the cause."""


def split_prefix(files):
    """(prefix, suffixes) for one run. Lossless: prefix + suffix == file name."""
    if not files:
        return "", []
    common = os.path.commonprefix(files)
    cut = common.rfind("-") + 1          # 0 when there is no "-": an empty prefix
    prefix = common[:cut]
    return prefix, [f[cut:] for f in files]


def _record(c_name, rec, where):
    """Validate one metadata record. Returns (ed, folder, files)."""
    try:
        ed = rec["ed"]
        si = rec["schedule_image"]
        folder, files = si["folder"], si["files"]
    except (KeyError, TypeError) as e:
        raise BuildError(f"NARA metadata file is corrupt: {where} (record in '{c_name}' lacks {e})") from None
    if not (isinstance(ed, str) and ed and isinstance(folder, str) and isinstance(files, list)
            and all(isinstance(f, str) for f in files)):
        raise BuildError(f"NARA metadata file is corrupt: {where} (record for ED {ed!r} in '{c_name}' has a bad ed, folder or file list)")
    return ed, folder, files


def city_runs(city):
    """{ed: [run, ...]} for one city, in metadata order, read with lib.eds()."""
    abbr, place, _ = CITIES[city]
    where = os.path.join(lib.CENSUS, lib.STATE_FILES[abbr])
    runs = {}
    try:
        for c_name, rec in lib.eds(abbr, place):
            if c_name != place:           # lib.eds filters by substring; the place must match exactly
                continue
            ed, folder, files = _record(c_name, rec, where)
            prefix, suffixes = split_prefix(files)
            runs.setdefault(ed, []).append({"folder": folder, "prefix": prefix, "files": suffixes})
    except FileNotFoundError as e:
        raise BuildError(f"NARA metadata file is missing: {e.filename or where}") from None
    except (ValueError, KeyError, TypeError, AttributeError) as e:
        raise BuildError(f"NARA metadata file is corrupt: {where} ({type(e).__name__}: {e})") from None
    if not runs:
        raise BuildError(f"NARA metadata file {where} lists no ED under the place '{place}'")
    return runs


def build_index(nara_dir=None):
    """The Page_Index as a dict. `nara_dir` overrides lib.CENSUS for the call (tests)."""
    saved = (lib.CENSUS, lib._meta)
    if nara_dir is not None:
        lib.CENSUS, lib._meta = nara_dir, {}
    try:
        cities = {city: city_runs(city) for city in CITIES}
    finally:
        lib.CENSUS, lib._meta = saved
    return {"schema_version": SCHEMA_VERSION, "cities": cities}


def serialize(index):
    return json.dumps(index, sort_keys=True, separators=(",", ":")) + "\n"


def outline_eds(city, outlines_dir):
    """ED IDs of the committed outline file of a city (feature property `ed`)."""
    path = os.path.join(outlines_dir, CITIES[city][2])
    try:
        with open(path) as fh:
            features = json.load(fh)["features"]
        return [f["properties"]["ed"] for f in features]
    except FileNotFoundError:
        raise BuildError(f"outline file is missing: {path}") from None
    except (ValueError, KeyError, TypeError) as e:
        raise BuildError(f"outline file is corrupt: {path} ({type(e).__name__}: {e})") from None


def coverage_problems(index, outlines_dir):
    """{city: {"no_entry": [ed...], "cover_only": [ed...]}} for outline EDs that have no usable page."""
    problems = {}
    for city in CITIES:
        runs_by_ed = index["cities"][city]
        no_entry, cover_only = [], []
        for ed in sorted(set(outline_eds(city, outlines_dir))):
            runs = runs_by_ed.get(ed)
            if runs is None:
                no_entry.append(ed)
            elif sum(len(r["files"]) for r in runs) < 2:      # index 0 is the cover sheet, not a Page
                cover_only.append(ed)
        if no_entry or cover_only:
            problems[city] = {"no_entry": no_entry, "cover_only": cover_only}
    return problems


def write_atomic(path, text):
    """Write text through a temp file in the same directory, then rename over `path`."""
    tmp = path + ".tmp"
    os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
    try:
        with open(tmp, "w", newline="\n") as fh:      # LF on every platform
            fh.write(text)
        os.replace(tmp, path)
    except BaseException:
        if os.path.exists(tmp):
            os.remove(tmp)
        raise


def describe(problems, kinds=("no_entry", "cover_only")):
    """Plain-text lines for the problem EDs of the given kinds."""
    text = {"no_entry": "no Page_Index entry for", "cover_only": "cover sheet only (no Page after image index 0) for"}
    lines = []
    for city, p in problems.items():
        for kind in kinds:
            if p[kind]:
                lines.append(f"  {city}: {text[kind]} {len(p[kind])} outline ED(s): " + ", ".join(p[kind]))
    return "\n".join(lines)


def build(out=OUT, outlines_dir=OUTLINES, nara_dir=None, max_bytes=None, allow_cover_only=False):
    """Run every check, then write. Returns (index, cover_only_problems). Raises BuildError; writes nothing on failure.

    `allow_cover_only` is an explicit opt-in: outline EDs whose metadata lists a cover sheet only are
    reported (second return value) instead of failing the build. An outline ED with no entry always fails.
    """
    limit = MAX_BYTES if max_bytes is None else max_bytes
    index = build_index(nara_dir)
    text = serialize(index)
    size = len(text.encode("utf-8"))
    if size > limit:
        raise BuildError(f"output would be {size} bytes, over the {limit} byte limit")
    problems = coverage_problems(index, outlines_dir)
    fatal = ("no_entry",) if allow_cover_only else ("no_entry", "cover_only")
    if any(p[k] for p in problems.values() for k in fatal):
        raise BuildError("outline EDs without pages:\n" + describe(problems, fatal))
    write_atomic(out, text)
    return index, (problems if allow_cover_only else {})


def summary(index, out):
    size = os.path.getsize(out)
    parts = []
    for city in CITIES:
        eds = index["cities"][city]
        pages = sum(max(0, sum(len(r["files"]) for r in runs) - 1) for runs in eds.values())
        parts.append(f"{city}: {len(eds)} EDs, {pages} pages")
    runs = sum(len(r) for c in index["cities"].values() for r in c.values())
    return f"wrote {out}: {size} bytes, {runs} runs; " + "; ".join(parts)


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--out", default=OUT)
    ap.add_argument("--outlines", default=OUTLINES)
    ap.add_argument("--nara", default=None, help="directory with ny.json and ma.json (default data/nara)")
    ap.add_argument("--allow-cover-only", action="store_true",
                    help="write the index even when outline EDs list a cover sheet only; they are printed as warnings")
    args = ap.parse_args(argv)
    try:
        index, tolerated = build(args.out, args.outlines, args.nara, allow_cover_only=args.allow_cover_only)
    except BuildError as e:
        print(f"build_page_index: error: {e}", file=sys.stderr)
        return 1
    if tolerated:
        print("build_page_index: warning: --allow-cover-only wrote the index although\n" + describe(tolerated, ("cover_only",)),
              file=sys.stderr)
    print(summary(index, args.out))
    return 0


if __name__ == "__main__":
    sys.exit(main())
