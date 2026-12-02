"""Shared Map_Data writer. Spec: .kiro/specs/nyc-map/design.md section 15.5; Requirements 39.2, 39.5, 39.6, 54.4, 54.5.

Used by the Map_Data builders (District_Set, Avenue_Label_Set, Street_Label_Set, Vanished_Street_Set, Landmark_Set and
its E2E fixture). Offline, no network. What every builder shares:

- `data_bytes(obj)`: compact JSON (no spaces), sorted keys, UTF-8, no NaN, and no timestamp, so the bytes are a pure
  function of the data;
- `sha8(data)`: the first 8 hex digits of the SHA-256 of those bytes; the file is `<set>.<sha8>.json`;
- `simplify_line(line, tol_m)`: Douglas-Peucker on the ground (local equirectangular metres at the line's mean
  latitude), then coordinates rounded to 5 decimal places with consecutive duplicates dropped;
- `write_sets({set: bytes}, ...)`: writes each file under `app/public/map-data/`, removes the previous hashed file of
  the same set, and merges the new names into `app/src/lib/map/dataManifest.json` (sorted keys). A builder calls it
  only after every check passed, so a failed check writes nothing.

Exit codes follow `build_map_tiles.py`: 0 ok; 2 a missing input (`MissingInput`); 1 a failed check or limit
(`CheckFailed`), with nothing written. `run(build)` maps the exceptions to those codes.
"""
import gzip, hashlib, json, math, os, re, sys
from lib import REPO
from build_map_tiles import simplify as _simplify_planar

OUT_DIR = os.path.join(REPO, "app", "public", "map-data")
MANIFEST = os.path.join(REPO, "app", "src", "lib", "map", "dataManifest.json")

# The keys of dataManifest.json (design, Data Models: DataManifest). `glyphs` is {mono, text} (written by the
# Glyph_Builder); `landmarks_fixture` may be null; every other value is a `<set>.<sha8>.json` file name.
FILE_SETS = ("avenues", "basemap", "coverage", "districts", "landmarks", "landmarks_fixture", "names", "numbers", "places",
             "streets", "vanished")
MANIFEST_KEYS = tuple(sorted(FILE_SETS + ("glyphs",)))
# Gzip limits of Requirement 54.1 (bytes). The fixture has no limit of its own.
GZIP_LIMITS = {"districts": 60 * 1024, "avenues": 40 * 1024, "streets": 200 * 1024,
               "vanished": 20 * 1024, "landmarks": 40 * 1024, "basemap": 120 * 1024,   # basemap: Req 58.5
               "coverage": 40 * 1024,   # coverage: Req 63 (the City_Coverage, nyc-map task 25)
               # The Label_Hierarchy (Req 64, nyc-map task 26)
               "names": 24 * 1024, "places": 40 * 1024, "numbers": 320 * 1024}

EXIT_OK, EXIT_FAILED, EXIT_MISSING = 0, 1, 2
PLACES = 5
DATA_FILE = re.compile(r"^[a-z_-]+\.[0-9a-f]{8}\.json$")  # the next.config.ts immutable route


class MissingInput(Exception):
    """An input file is absent (exit 2)."""


class CheckFailed(Exception):
    """A check or a limit failed (exit 1); nothing is written."""


# ---------- bytes and names ----------
def data_bytes(obj):
    """Compact, sorted-key, UTF-8 JSON bytes of `obj` (no NaN or Infinity)."""
    return json.dumps(obj, sort_keys=True, separators=(",", ":"), ensure_ascii=False, allow_nan=False).encode("utf-8")


def sha8(data):
    return hashlib.sha256(data).hexdigest()[:8]


def gzip_size(data):
    return len(gzip.compress(data, 9, mtime=0))


def hashed_name(set_name, data):
    _check_set(set_name)
    return f"{set_name}.{sha8(data)}.json"


def _check_set(set_name):
    if set_name not in FILE_SETS:
        raise ValueError(f"unknown Map_Data set {set_name!r}")


# ---------- geometry ----------
def simplify_ground(line, tol_m):
    """Douglas-Peucker of [[lon, lat], ...] at `tol_m` metres, measured on the ground in local equirectangular metres
    at the line's mean latitude. Keeps the end points and returns a subsequence of the input points."""
    pts = [(float(x), float(y)) for x, y in line]
    if len(pts) < 3:
        return [list(p) for p in pts]
    lat0 = sum(y for _, y in pts) / len(pts)
    return [list(p) for p in _simplify_planar(pts, lat0, tol_m)]


def round_coords(coords, places=PLACES):
    """Every number of a nested coordinate array rounded to `places` decimals (-0.0 written as 0.0)."""
    if isinstance(coords, (list, tuple)):
        return [round_coords(c, places) for c in coords]
    return round(float(coords), places) + 0.0


def simplify_line(line, tol_m, places=PLACES):
    """simplify_ground, then round_coords, then consecutive duplicates dropped."""
    out = []
    for p in round_coords(simplify_ground(line, tol_m), places):
        if not out or out[-1] != p:
            out.append(p)
    return out


def ground_m(a, b):
    """Equirectangular distance in metres between two [lon, lat] points (for tests and builders' checks)."""
    lat0 = (a[1] + b[1]) / 2
    kx = 111320.0 * math.cos(math.radians(lat0))
    return math.hypot((b[0] - a[0]) * kx, (b[1] - a[1]) * 110540.0)


# ---------- checks ----------
def check_gzip_limits(sets, limits=GZIP_LIMITS):
    """Raise CheckFailed naming every set of {set: bytes} above its gzip limit, with size and limit."""
    over = []
    for name in sorted(sets):
        limit = limits.get(name)
        size = gzip_size(sets[name])
        if limit is not None and size > limit:
            over.append(f"{name} {size} bytes gzip, limit {limit}")
    if over:
        raise CheckFailed("; ".join(over))


# ---------- writing ----------
def _write_atomic(path, data):
    with open(path + ".part", "wb") as fh:
        fh.write(data)
    os.replace(path + ".part", path)


def read_manifest(path=MANIFEST):
    if not os.path.isfile(path):
        return {}
    with open(path, encoding="utf-8") as fh:
        m = json.load(fh)
    if not isinstance(m, dict):
        raise CheckFailed(f"{path} is not a JSON object")
    return m


def manifest_bytes(manifest):
    return (json.dumps(manifest, sort_keys=True, indent=2, ensure_ascii=False) + "\n").encode("utf-8")


def merge_manifest(updates, path=MANIFEST):
    """Merge {key: value} into dataManifest.json (sorted keys) and return the merged object. Keys outside
    MANIFEST_KEYS are refused; an absent file is treated as `{}`."""
    bad = sorted(k for k in updates if k not in MANIFEST_KEYS)
    if bad:
        raise ValueError(f"unknown dataManifest key(s): {', '.join(bad)}")
    merged = {**read_manifest(path), **updates}
    os.makedirs(os.path.dirname(path), exist_ok=True)
    _write_atomic(path, manifest_bytes(merged))
    return merged


def remove_previous(set_name, keep, out_dir):
    """Delete `<set>.<8 hex>.json` files of this set other than `keep`; returns the removed names (sorted)."""
    pat = re.compile(rf"^{re.escape(set_name)}\.[0-9a-f]{{8}}\.json$")
    removed = sorted(f for f in os.listdir(out_dir) if pat.match(f) and f != keep)
    for f in removed:
        os.remove(os.path.join(out_dir, f))
    return removed


def write_sets(sets, out_dir=OUT_DIR, manifest_path=MANIFEST):
    """Write {set: bytes} as hashed files, remove each set's previous file, merge the names into the manifest.
    Every name is validated before anything is written. Returns {set: file name}."""
    for name in sets:
        _check_set(name)
        if not isinstance(sets[name], (bytes, bytearray)):
            raise TypeError(f"{name}: expected bytes")
    names = {name: hashed_name(name, bytes(data)) for name, data in sorted(sets.items())}
    os.makedirs(out_dir, exist_ok=True)
    for name, fname in names.items():
        _write_atomic(os.path.join(out_dir, fname), bytes(sets[name]))
        remove_previous(name, fname, out_dir)
    merge_manifest(names, manifest_path)
    return names


def run(build, argv=None):
    """Call `build(argv)` and map its outcome to the exit codes of build_map_tiles.py."""
    try:
        build(argv)
    except MissingInput as e:
        print(f"missing input: {e}", file=sys.stderr)
        return EXIT_MISSING
    except CheckFailed as e:
        print(f"check failed, nothing written: {e}", file=sys.stderr)
        return EXIT_FAILED
    return EXIT_OK
