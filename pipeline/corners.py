"""Corner resolution and the offline Corner_Cache. Spec: .kiro/specs/district-resolver/design.md
sections 1.7 and 1.8, Data Models "Corner_Cache"; Requirement 4.

Offline only: nothing here opens a network connection. Batch geocoding of uncached Split_Points
(`--geocode`) is added by task 11.1.

    key = cache_key("160", "E. 103rd", "New York", "NY")   # '160 E. 103RD, NEW YORK, NY'
    cache = CornerCache.load()                              # read-only
    corners = resolve_corners(sides, node_sets, cache, net.node_xy, "New York", "NY")
"""
import json, math, os, re, tempfile
from typing import NamedTuple, Optional
import street_key
from lib import DATA

CACHE_PATH = os.path.join(DATA, "ref", "corner_cache.json")
SCHEMA_VERSION = 1
STATUSES = ("matched", "direction_flip", "no_match", "failed")
FLIP_DIRS = ("e", "w")  # the Direction_Flip rule applies only to E/W requests (design 1.8, 3.1)
EARTH_RADIUS_M = 6371008.8
NEAR_MISS_M = 150.0  # two Sides that share no node still make a corner when their closest nodes are this near
_HOUSE_NUMBER = re.compile(r"^\s*\d+\S*\s+")


class CornerCacheError(ValueError):
    pass


# ---------- key (Requirement 4.4) ----------
def normalize_key(text):
    """Uppercase, whitespace collapsed to single spaces, trimmed."""
    return " ".join(str(text).upper().split())


def cache_key(hn, street, city, state):
    """Corner_Cache key of one Split_Point: '160 E. 103RD, NEW YORK, NY'. The street keeps its pre-direction
    as written. It equals normalize_key() of the prototype's lookup string f"{hn} {street}, {city}, {state}"."""
    return normalize_key(f"{str(hn).strip()} {str(street).strip()}, {str(city).strip()}, {str(state).strip()}")


def address_dir(address):
    """Pre-direction of a one-line address ('118 W. 103rd, New York, NY' -> 'w'), via the Street_Normalizer.
    Works for both requested and Census-matched addresses ('128 CENTRAL PARK S, ...' -> 's')."""
    k = street_key.normalize(_HOUSE_NUMBER.sub("", str(address).split(",")[0]))
    return k.dir if k else ""


def is_flip(requested_dir, match_pre):
    """Direction_Flip (Requirement 4.5): an E/W request answered with a different, non-empty pre-direction."""
    return requested_dir in FLIP_DIRS and bool(match_pre) and match_pre != requested_dir


# ---------- cache file ----------
def _check_entry(key, e):
    if not isinstance(e, dict) or e.get("status") not in STATUSES:
        raise CornerCacheError(f"entry {key!r}: status must be one of {', '.join(STATUSES)}")
    if e["status"] == "matched":
        for f in ("lat", "lon"):
            v = e.get(f)
            if isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v):
                raise CornerCacheError(f"entry {key!r}: matched entry needs a finite {f}")


class CornerCache:
    """Read-only view of data/ref/corner_cache.json. Every status counts as present (Requirement 4.6)."""

    def __init__(self, entries=None):
        self._entries = dict(entries or {})

    @classmethod
    def load(cls, path=CACHE_PATH):
        """Missing file -> empty cache (every Split_Point is then corner_not_cached). A malformed file raises
        CornerCacheError naming the file, so a bad commit fails the build instead of dropping corners."""
        if not os.path.exists(path):
            return cls()
        try:
            with open(path, encoding="utf-8") as f:
                doc = json.load(f)
        except (OSError, ValueError) as ex:
            raise CornerCacheError(f"{path}: cannot read Corner_Cache ({ex})") from ex
        if not isinstance(doc, dict) or doc.get("schema_version") != SCHEMA_VERSION \
                or not isinstance(doc.get("entries"), dict):
            raise CornerCacheError(f"{path}: expected schema_version {SCHEMA_VERSION} with an 'entries' object")
        try:
            for k, e in doc["entries"].items():
                _check_entry(k, e)
        except CornerCacheError as ex:
            raise CornerCacheError(f"{path}: {ex}") from ex
        return cls(doc["entries"])

    def get(self, key):
        return self._entries.get(normalize_key(key))

    def __contains__(self, key):
        return normalize_key(key) in self._entries

    def __len__(self):
        return len(self._entries)

    def items(self):
        return self._entries.items()


def dumps(entries):
    """Serialized Corner_Cache: keys sorted, 1-space indent, UTF-8, LF, trailing newline (design 1.8)."""
    return json.dumps({"schema_version": SCHEMA_VERSION, "entries": entries},
                      indent=1, sort_keys=True, ensure_ascii=False) + "\n"


def write_cache(path, entries):
    """Validate and write the whole cache atomically (temp file + os.replace)."""
    for k, e in entries.items():
        if k != normalize_key(k):
            raise CornerCacheError(f"key {k!r} is not normalized")
        _check_entry(k, e)
    d = os.path.dirname(os.path.abspath(path))
    os.makedirs(d, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=d, prefix=".corner_cache.", suffix=".tmp")
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as f:
            f.write(dumps(entries))
        os.replace(tmp, path)
    except BaseException:
        if os.path.exists(tmp):
            os.unlink(tmp)
        raise


# ---------- legacy shape: {"addr, City, ST": [{lat, lon, matched, pre}]} ----------
def from_legacy(address, matches):
    """One old geocode_cache.json lookup -> Corner_Cache entry. Keeps the Census outcome and applies the
    E/W Direction_Flip rule: first non-flip match -> matched; only flipped matches -> direction_flip;
    no match -> no_match. Raises ValueError for a malformed value."""
    if not isinstance(matches, list) or not all(
            isinstance(m, dict) and {"lat", "lon", "matched", "pre"} <= set(m) for m in matches):
        raise ValueError("value is not a list of {lat, lon, matched, pre} matches")
    if not matches:
        return {"status": "no_match"}
    want = address_dir(address)
    for m in matches:
        if not is_flip(want, (m["pre"] or "").lower()):
            return {"status": "matched", "lat": m["lat"], "lon": m["lon"], "matched": m["matched"]}
    return {"status": "direction_flip", "matched": matches[0]["matched"]}


def to_legacy(entry):
    """Corner_Cache entry -> the prototype's match list, for tiger2.geocode_all(). The pre-direction is read
    from the matched address with the Street_Normalizer, as the batch geocoder will (design 1.8)."""
    if entry.get("status") != "matched":
        return []  # direction_flip / no_match / failed: present, but no usable point
    return [{"lat": entry["lat"], "lon": entry["lon"], "matched": entry.get("matched", ""),
             "pre": address_dir(entry.get("matched", ""))}]


def _geocode_cache_lookups(doc):
    """Normalized key -> legacy match list, from tests/fixtures/geocode_cache.json in either the old
    (dict of lists) or the schema_version 2 (geographies) shape."""
    if isinstance(doc, dict) and doc.get("schema_version") == 2:
        out = {}
        for e in (doc.get("entries") or {}).values():
            r = e.get("request") or {}
            key = normalize_key(f"{r.get('street', '')}, {r.get('city') or ''}, {r.get('state', '')}")
            out[key] = [{"lat": m["lat"], "lon": m["lon"], "matched": m.get("matched", ""),
                         "pre": m.get("pre") or ""} for m in e.get("matches") or []]
        return out
    return {normalize_key(k): v for k, v in (doc or {}).items() if isinstance(v, list)}


def legacy_view(corner_path=CACHE_PATH, geocode_path=None, fixture_keys=()):
    """The prototype's GCACHE dict, keyed by normalize_key(address).
    Corner lookups come from the Corner_Cache (one point each). Fixture addresses (fixture_keys) come from
    the Geocode_Cache at geocode_path when present there, because they need every Census candidate, not
    only the first (Boston duplicate street names)."""
    view = {k: to_legacy(e) for k, e in CornerCache.load(corner_path).items()}
    if geocode_path and os.path.exists(geocode_path):
        with open(geocode_path, encoding="utf-8") as f:
            fixtures = _geocode_cache_lookups(json.load(f))
        keep = {normalize_key(k) for k in fixture_keys}
        view.update({k: v for k, v in fixtures.items() if k in keep})
    return view


# ---------- corners (design 1.7) ----------
class Corner(NamedTuple):
    point: Optional[tuple] = None   # (lat, lon) when resolved
    tnid: Optional[int] = None      # TIGER node ID for an intersection corner
    reason: Optional[str] = None    # Reason_Code when unresolved
    candidates: tuple = ()          # sorted node IDs of a multi-node intersection still to be chosen (4.8)
    source: str = ""                # 'a x b' or the Corner_Cache key, for ED notes
    gap_m: Optional[float] = None   # corner_near_miss only: distance between the two closest nodes

    @property
    def resolved(self):
        return self.point is not None


def haversine(p, q):
    """Great-circle distance in metres between two (lat, lon) points."""
    la1, lo1, la2, lo2 = map(math.radians, (p[0], p[1], q[0], q[1]))
    h = math.sin((la2 - la1) / 2) ** 2 + math.cos(la1) * math.cos(la2) * math.sin((lo2 - lo1) / 2) ** 2
    return 2 * EARTH_RADIUS_M * math.asin(min(1.0, math.sqrt(h)))


def closest_pair(nodes_a, nodes_b, node_xy, limit_m):
    """(distance_m, node_a, node_b) of the closest pair with one node from each set, or None when no pair is
    within limit_m. Ties go to the lowest node IDs, so the result does not depend on set order. A grid of
    limit_m cells over nodes_b keeps this near-linear for long streets."""
    pts_b = [(n, node_xy[n]) for n in sorted(nodes_b) if n in node_xy]
    if not pts_b or not nodes_a:
        return None
    lat0 = pts_b[0][1][0]
    dlat = limit_m / (math.radians(1) * EARTH_RADIUS_M)
    dlon = dlat / max(math.cos(math.radians(lat0)), 1e-6)
    grid = {}
    for n, (la, lo) in pts_b:
        grid.setdefault((math.floor(la / dlat), math.floor(lo / dlon)), []).append((n, (la, lo)))
    best = None
    for a in sorted(nodes_a):
        if a not in node_xy:
            continue
        pa = node_xy[a]
        gy, gx = math.floor(pa[0] / dlat), math.floor(pa[1] / dlon)
        for cy in (gy - 1, gy, gy + 1):
            for cx in (gx - 1, gx, gx + 1):
                for n, pb in grid.get((cy, cx), ()):
                    d = haversine(pa, pb)
                    if d <= limit_m and (best is None or (d, a, n) < best):
                        best = (d, a, n)
    return best


def intersection_corner(nodes_a, nodes_b, node_xy, source=""):
    """Corner of two Sides with no Split_Point at their shared end (Requirements 4.1, 4.9, 4.12).
    A shared node is the corner. With none, the midpoint of the closest node pair is the corner when the pair is
    at most NEAR_MISS_M apart (reason corner_near_miss, which keeps the ED from being exact); farther apart the
    corner is unresolved as corner_no_intersection."""
    shared = sorted(set(nodes_a or ()) & set(nodes_b or ()))
    if not shared:
        near = closest_pair(nodes_a or (), nodes_b or (), node_xy, NEAR_MISS_M)
        if near is None:
            return Corner(reason="corner_no_intersection", source=source)
        d, a, b = near
        mid = ((node_xy[a][0] + node_xy[b][0]) / 2, (node_xy[a][1] + node_xy[b][1]) / 2)
        return Corner(point=mid, reason="corner_near_miss", source=source, gap_m=d)
    if len(shared) == 1:
        return Corner(point=tuple(node_xy[shared[0]]), tnid=shared[0], source=source)
    return Corner(candidates=tuple(shared), source=source)  # deferred to choose_nodes()


def split_point_corner(cache, hn, street, city, state):
    """Corner at a Split_Point, read from the Corner_Cache only (Requirements 4.2, 4.6, 4.7). 0 network calls."""
    key = cache_key(hn, street, city, state)
    e = cache.get(key)
    if e is None:
        return Corner(reason="corner_not_cached", source=key)
    st = e["status"]
    if st == "matched":
        return Corner(point=(e["lat"], e["lon"]), source=key)
    if st == "direction_flip":
        return Corner(reason="direction_flip", source=key)
    return Corner(reason="corner_geocode_failed", source=key)  # no_match, failed


def choose_nodes(corners, node_xy):
    """Resolve deferred multi-node corners (Requirements 4.8, 4.11): the node nearest the centroid of the
    ED's unambiguous corners, ties to the lowest TIGER node ID; corner_ambiguous when there is no centroid.
    A corner_near_miss midpoint is not a node or a geocoded location, so it is not unambiguous and does not
    count toward the centroid."""
    fixed = [c.point for c in corners if c.point is not None and c.reason != "corner_near_miss"]
    if fixed:
        centre = (sum(p[0] for p in fixed) / len(fixed), sum(p[1] for p in fixed) / len(fixed))
    out = []
    for c in corners:
        if not c.candidates or c.point is not None:
            out.append(c)
        elif not fixed:
            out.append(c._replace(reason="corner_ambiguous"))
        else:
            t = min(c.candidates, key=lambda n: (haversine(node_xy[n], centre), n))
            out.append(c._replace(point=tuple(node_xy[t]), tnid=t))
    return out


def resolve_corners(sides, node_sets, cache, node_xy, city, state):
    """Corners of one ED in Boundary_Text order (design 1.7). sides: parse_sides() Side dicts; node_sets:
    the TIGER node IDs of each Side (after cluster selection), aligned with sides. Unresolved corners carry
    a Reason_Code and the caller continues with the rest (Requirement 4.9)."""
    n = len(sides)
    corners = []
    for i in range(n):
        a, b = sides[i], sides[(i + 1) % n]
        if a["to"] is None and b["from"] is None:
            if n == 2 and i == 1:
                break  # two Sides without Split_Points meet at one corner only (prototype)
            corners.append(intersection_corner(node_sets[i], node_sets[(i + 1) % n], node_xy,
                                               f"{a['name']} x {b['name']}"))
            continue
        for hn, side in ((a["to"], a), (b["from"], b)):
            if hn is not None:
                corners.append(split_point_corner(cache, hn, side["name"], city, state))
    return choose_nodes(corners, node_xy)
