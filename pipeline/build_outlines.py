"""Outline_Builder entry point. Spec: .kiro/specs/district-resolver/design.md section 1, Requirements 8 and 9.

usage: .venv/bin/python pipeline/build_outlines.py [--city manhattan|boston|all] [--out data/outlines]

Offline: reads only local TIGER files, local NARA metadata, the Corner_Cache, the Alias_Table and the fixture Geocode_Cache
(no OpenStreetMap / Overpass, no network at all). Uncached Split_Point corners become corner_not_cached.
Writes <out>/manhattan.geojson, <out>/boston.geojson and <out>/build_report.json through a temp dir, validates
them (Requirements 9.1-9.4, 9.6, 9.7) and only then moves them into place.

Exit codes: 0 ok; 2 preflight (missing TIGER/NARA file, bad Corner_Cache); 3 ED count differs from the
expected 2,445 / 1,307 distinct EDs (files are still written, 8.9); 4 output check failed (nothing written, 9.9).
"""
import argparse, json, math, os, re, shutil, sys, tempfile, time, zipfile
from collections import Counter
from typing import NamedTuple, Optional
import corners
import ref_data
import street_key
import tiger2
from corners import haversine, EARTH_RADIUS_M
from lib import CENSUS, DATA, FIXTURES, TIGER_DIR

COUNTIES = ("36061", "25025")  # New York County (Manhattan), Suffolk County (Boston)
# members each zip must contain to be usable (edges are read as a shapefile, featnames as a bare dbf)
REQUIRED_MEMBERS = {"edges": (".shp", ".shx", ".dbf"), "featnames": (".dbf",)}
FETCH_HINT = "Run data/fetch_data.sh to download the TIGER/Line files."
PREFLIGHT_EXIT = 2
COUNT_EXIT = 3      # Requirement 8.9
INVALID_EXIT = 4    # Requirement 9.9


def required_tiger_files():
    """The 4 TIGER network zips (Requirement 3.4), as (file name, kind)."""
    return [(f"tl_2024_{c}_{kind}.zip", kind) for c in COUNTIES for kind in ("edges", "featnames")]


def check_tiger(tiger_dir):
    """One problem string per missing or unreadable TIGER network file; empty when all 4 are usable."""
    problems = []
    for fname, kind in required_tiger_files():
        path = os.path.join(tiger_dir, fname)
        if not os.path.isfile(path):
            problems.append(f"missing: {path}")
            continue
        try:
            with zipfile.ZipFile(path) as z:
                names = set(z.namelist())
        except (zipfile.BadZipFile, OSError) as ex:
            problems.append(f"unreadable: {path} ({type(ex).__name__}: {ex})")
            continue
        base = fname[:-len(".zip")]
        lacking = [base + ext for ext in REQUIRED_MEMBERS[kind] if base + ext not in names]
        if lacking:
            problems.append(f"unreadable: {path} (archive lacks {', '.join(lacking)})")
    return problems


def preflight(tiger_dir=TIGER_DIR):
    """Exit with code 2 before any output is written if a required TIGER file is missing or unreadable."""
    problems = check_tiger(tiger_dir)
    if problems:
        print("Outline_Builder preflight failed:", file=sys.stderr)
        for p in problems:
            print("  " + p, file=sys.stderr)
        print(FETCH_HINT, file=sys.stderr)
        sys.exit(PREFLIGHT_EXIT)


# ---------- outline assembly, quality and geometry validation (design 1.9; Requirements 8.2-8.7, 9.6) ----------
REASON_CODES = (
    "no_boundary_text", "institution_only", "street_not_found", "street_vanished", "ambiguous_street",
    "corner_not_found", "corner_not_cached", "city_limits_unresolved", "non_street_boundary_unresolved",
    "too_few_corners", "invalid_geometry", "no_streets_parsed", "direction_flip", "corner_no_intersection",
    "corner_near_miss", "corner_geocode_failed", "corner_ambiguous",
)
BOUNDARY_TEXT_REASONS = ("no_boundary_text", "institution_only")  # Requirement 1.6 / 1.7 -> 8.5
# (min_lon, min_lat, max_lon, max_lat), inclusive. Also the runtime's in-scope check (design 1.9).
CITY_BBOX = {
    "manhattan": (-74.05, 40.68, -73.90, 40.89),
    "boston": (-71.20, 42.22, -70.98, 42.40),
}
COORD_DP = 6            # Requirement 9.6
_SCALE = 10 ** COORD_DP  # rounded coordinates as exact integer micro-degrees for the geometry predicates
DISTINCT_M = 1.0        # two corners are distinct when more than 1 m apart (8.2)
MIN_AREA_M2 = 1.0       # 8.6


class Outline(NamedTuple):
    """Result of classify(): Quality_Flag, Reason_Code (None iff exact), GeoJSON Polygon or None, notes."""
    quality: str
    reason: Optional[str]
    geometry: Optional[dict]
    notes: tuple = ()


class RingCheck(NamedTuple):
    """Result of validate_ring(): the 6-dp-rounded closed ring when valid, else None and the failed check."""
    ring: Optional[list]
    problem: Optional[str]


def _finite_number(v):
    return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)


def ring_area_m2(ring):
    """Absolute area in square metres of a closed [lon, lat] ring (shoelace on a local equirectangular
    projection, accurate to well under 1% at district scale)."""
    pts = ring[:-1]
    lat0 = sum(p[1] for p in pts) / len(pts)
    lon0 = pts[0][0]
    k = math.radians(1) * EARTH_RADIUS_M
    xy = [((p[0] - lon0) * k * math.cos(math.radians(lat0)), (p[1] - lat0) * k) for p in pts]
    s = sum(xy[i][0] * xy[(i + 1) % len(xy)][1] - xy[(i + 1) % len(xy)][0] * xy[i][1] for i in range(len(xy)))
    return abs(s) / 2


def validate_ring(ring, city):
    """Requirement 8.6 after 9.6 rounding: every position is a finite [lon, lat] pair, then (rounded to 6 dp)
    the ring is closed, has at least 4 positions, an area of at least 1 m^2 and every vertex inside the city
    bounding box. Returns RingCheck(rounded ring, None) or RingCheck(None, problem). Pure."""
    if city not in CITY_BBOX:
        raise ValueError(f"unknown city {city!r}")
    if not isinstance(ring, (list, tuple)) or not ring:
        return RingCheck(None, "empty ring")
    for p in ring:
        if not isinstance(p, (list, tuple)) or len(p) != 2:
            return RingCheck(None, "position is not a [lon, lat] pair")
        if not (_finite_number(p[0]) and _finite_number(p[1])):
            return RingCheck(None, "non-finite coordinate")
    r = [[round(float(p[0]), COORD_DP), round(float(p[1]), COORD_DP)] for p in ring]
    if r[0] != r[-1]:
        return RingCheck(None, "ring not closed")
    if len(r) < 4:
        return RingCheck(None, f"ring has {len(r)} positions (fewer than 4)")
    a = ring_area_m2(r)
    if a < MIN_AREA_M2:
        return RingCheck(None, f"area {a:.3f} m^2 (under {MIN_AREA_M2:g} m^2)")
    x0, y0, x1, y1 = CITY_BBOX[city]
    for lon, lat in r:
        if not (x0 <= lon <= x1 and y0 <= lat <= y1):
            return RingCheck(None, f"vertex [{lon}, {lat}] outside the {city} bounding box")
    return RingCheck(r, None)


def distinct_corners(points):
    """Keep each (lat, lon) point that is more than 1 m from every point already kept, in order (8.2)."""
    out = []
    for p in points:
        if all(haversine(p, q) > DISTINCT_M for q in out):
            out.append(p)
    return out


def _to_int(p):
    """(lat, lon) rounded to 6 dp -> exact integer (x=lon, y=lat) in micro-degrees."""
    return (round(p[1] * _SCALE), round(p[0] * _SCALE))


def _cross(o, a, b):
    return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])


def _sign(v):
    return (v > 0) - (v < 0)


def _on_segment(a, b, p):
    """p (known collinear with a-b) lies on the closed segment a-b."""
    return min(a[0], b[0]) <= p[0] <= max(a[0], b[0]) and min(a[1], b[1]) <= p[1] <= max(a[1], b[1])


def _segments_meet(p1, p2, q1, q2):
    d1, d2 = _sign(_cross(q1, q2, p1)), _sign(_cross(q1, q2, p2))
    d3, d4 = _sign(_cross(p1, p2, q1)), _sign(_cross(p1, p2, q2))
    if d1 * d2 < 0 and d3 * d4 < 0:
        return True
    return ((d1 == 0 and _on_segment(q1, q2, p1)) or (d2 == 0 and _on_segment(q1, q2, p2))
            or (d3 == 0 and _on_segment(p1, p2, q1)) or (d4 == 0 and _on_segment(p1, p2, q2)))


def self_intersects(vertices):
    """True when the closed ring through the distinct integer vertices (unclosed list, >= 3) is not simple:
    two non-adjacent edges meet, or two adjacent edges overlap (a spike or a collinear ring). Exact arithmetic."""
    n = len(vertices)
    edges = [(vertices[i], vertices[(i + 1) % n]) for i in range(n)]
    for i in range(n):
        for j in range(i + 1, n):
            (a1, a2), (b1, b2) = edges[i], edges[j]
            if j == i + 1 or (i == 0 and j == n - 1):
                # adjacent edges share one vertex; they are bad only if they overlap along a line
                other_a, other_b = (a1, b2) if j == i + 1 else (a2, b1)
                if (_cross(a1, a2, other_b) == 0 and _on_segment(a1, a2, other_b)) or \
                        (_cross(b1, b2, other_a) == 0 and _on_segment(b1, b2, other_a)):
                    return True
            elif _segments_meet(a1, a2, b1, b2):
                return True
    return False


def convex_hull(vertices):
    """Counter-clockwise convex hull of integer (x, y) vertices (Andrew's monotone chain), starting at the
    lowest (x, y), collinear points dropped. Fewer than 3 points back for collinear input."""
    pts = sorted(set(vertices))
    if len(pts) < 3:
        return pts
    lower, upper = [], []
    for p in pts:
        while len(lower) >= 2 and _cross(lower[-2], lower[-1], p) <= 0:
            lower.pop()
        lower.append(p)
    for p in reversed(pts):
        while len(upper) >= 2 and _cross(upper[-2], upper[-1], p) <= 0:
            upper.pop()
        upper.append(p)
    return lower[:-1] + upper[:-1]


def _ccw(vertices):
    """Same cycle, counter-clockwise (RFC 7946 outer ring), keeping the first vertex first."""
    s = sum(_cross((0, 0), vertices[i], vertices[(i + 1) % len(vertices)]) for i in range(len(vertices)))
    return vertices if s >= 0 else vertices[:1] + vertices[:0:-1]


def _polygon(quality, reason, vertices, city, notes):
    """Close the integer ring, validate it (8.6) and wrap it as a GeoJSON Polygon, or fail to invalid_geometry."""
    ring = [[x / _SCALE, y / _SCALE] for x, y in vertices]
    ring.append(list(ring[0]))
    chk = validate_ring(ring, city)
    if chk.problem:
        return Outline("unresolved", "invalid_geometry", None, notes + (f"invalid_geometry: {chk.problem}",))
    return Outline(quality, reason, {"type": "Polygon", "coordinates": [chk.ring]}, notes)


def classify(parse_reason, codes, corners, city):
    """Quality_Flag, Reason_Code and Polygon of one ED (design 1.9). Pure and deterministic.

    parse_reason: ParseResult.reason (None, a Requirement 1.6/1.7 code, or no_streets_parsed).
    codes: Reason_Codes recorded for the ED's unresolved Sides and corners, in Boundary_Text order.
    corners: resolved corner points (lat, lon) in Boundary_Text corner order.
    city: 'manhattan' or 'boston' (bounding box of 8.6).
    """
    if city not in CITY_BBOX:
        raise ValueError(f"unknown city {city!r}")
    codes = list(codes)
    for c in ([parse_reason] if parse_reason is not None else []) + codes:
        if c not in REASON_CODES:
            raise ValueError(f"unknown Reason_Code {c!r}")
    if parse_reason in BOUNDARY_TEXT_REASONS:                                       # 8.5
        return Outline("unresolved", parse_reason, None)
    if parse_reason is not None:                                                    # no_streets_parsed (Req 1)
        codes.insert(0, parse_reason)
    pts = []
    for p in corners:
        if not (_finite_number(p[0]) and _finite_number(p[1])):
            return Outline("unresolved", "invalid_geometry", None, ("invalid_geometry: non-finite coordinate",))
        pts.append((round(float(p[0]), COORD_DP), round(float(p[1]), COORD_DP)))   # 9.6: round before checks
    distinct = distinct_corners(pts)
    verts = [_to_int(p) for p in distinct]
    if codes:
        if "ambiguous_street" in codes:                                             # 6.2
            return Outline("unresolved", "ambiguous_street", None)
        if len(distinct) >= 3:                                                      # 8.3, 7.5, 7.6
            return _polygon("approximate", codes[0], convex_hull(verts), city, ())
        return Outline("unresolved", codes[0], None)                                # 8.4
    if len(distinct) < 3:                                                           # 8.4
        return Outline("unresolved", "too_few_corners", None)
    if self_intersects(verts):  # wrong corner order: never ship a bow-tie as exact
        return _polygon("approximate", "invalid_geometry", convex_hull(verts), city,
                        ("invalid_geometry: exact ring self-intersects; convex hull used",))
    return _polygon("exact", None, _ccw(verts), city, ())                           # 8.2


_LEADING_DIGITS = re.compile(r"\d+")


def _house_int(n):
    m = _LEADING_DIGITS.match(str(n).strip()) if n is not None else None
    return int(m.group()) if m else None


def house_number_ranges(sides):
    """One {street, low, high} per Side with both a `from` and a `to` Split_Point (design 1.9), in Side order.
    Letter suffixes are dropped (45A -> 45). A Side with one Split_Point gives no range."""
    out = []
    for s in sides:
        a, b = _house_int(s.get("from")), _house_int(s.get("to"))
        if a is None or b is None:
            continue
        out.append({"street": s["name"], "low": min(a, b), "high": max(a, b)})
    return out


# ---------- per-ED assembly (design 1.4 minimal, 1.7, 1.9) ----------
class CityConf(NamedTuple):
    state: str          # Census state code, also the Corner_Cache key's state
    nara_file: str      # data/nara/<file>
    county_name: str    # 'county/city' entry name in the NARA state file
    fips: str           # TIGER county
    geo_city: str       # city written in Corner_Cache keys ('160 E. 103RD, NEW YORK, NY')
    fixture_city: str   # city column of tests/fixtures/resolver_addresses_nyc_boston.json


CITIES = {
    "manhattan": CityConf("NY", "ny.json", "New York", "36061", "New York", "Manhattan"),
    "boston": CityConf("MA", "ma.json", "Boston, Suffolk", "25025", "Boston", "Boston"),
}
CITY_ORDER = ("manhattan", "boston")

# Non-street Sides (design 1.6). Their geometry (cousub, arealm, rail and water polylines with the 15 m corner
# rule) is task 11.10; until then such a Side is omitted with its Requirement 7.5 / 7.6 Reason_Code instead of
# being reported as a missing street. A name with a street type ('River St', 'Railroad Ave') is always a street.
_LIMITS = re.compile(r"\blimits?\b")
_RAIL = re.compile(r"\brail ?road\b|\brailway\b|\br r\b")
_WATER = re.compile(r"\b(?:river|creek|channel|harbor|bay|pond)\b")
_LANDMARK = re.compile(r"\bboundary\b|\bline\b|\b(?:park|cemetery|common|playground|arboretum)$")
NON_STREET_CODE = {"city_limits": "city_limits_unresolved", "rail": "non_street_boundary_unresolved",
                   "water": "non_street_boundary_unresolved", "landmark": "non_street_boundary_unresolved"}


def side_kind(name):
    """'street', 'city_limits', 'rail', 'water' or 'landmark' for one Side name (first rule that matches)."""
    k = street_key.normalize(name)
    if k is None or k.type:
        return "street"
    n = tiger2.name_norm(name)
    for kind, rx in (("city_limits", _LIMITS), ("rail", _RAIL), ("water", _WATER), ("landmark", _LANDMARK)):
        if rx.search(n):
            return kind
    return "street"


def _compatible(k, other):
    """Same direction and core name, and equal street types unless one side has none (see street_nodes)."""
    return k.dir == other.dir and k.core == other.core and (not k.type or not other.type or k.type == other.type)


def _matching_keys(net, k):
    """Sorted Street_Keys of the network (S-class streets and street-named R/H edges) compatible with k."""
    by = getattr(net, "_by_dir_core", None)
    if by is None:
        by = {}
        for key in set(net.street) | set(getattr(net, "street_line", ())):
            by.setdefault((key[0], key[1]), set()).add(tuple(key))
        net._by_dir_core = by
    return sorted(kk for kk in by.get((k.dir, k.core), ()) if not k.type or not kk[2] or kk[2] == k.type)


def alias_entries(aliases, name):
    """Alias_Table entries (of one city) whose 1950 or modern Street_Key the Side name matches (Requirement 5.3),
    in table order. The type rule is the one of street_nodes()."""
    k = street_key.normalize(name)
    if k is None:
        return []
    return [e for e in aliases or () if _compatible(k, e.old_key) or (e.new_key and _compatible(k, e.new_key))]


def street_nodes(net, name, aliases=()):
    """TIGER node IDs of a Side street and the sorted Street_Keys that matched. Direction and core name must be
    equal (E 7th never matches W 7th, Requirement 3.2); the street type must be equal or empty on one side,
    because NARA usually omits it ('Rivington' is TIGER 'Rivington St', as in the prototype). No fuzzy match.

    Nodes come from the S-class edges of each matching key, merged with the R- and H-class edges whose own name
    is a street name with a street type (TIGER codes the uptown Park Ave viaduct as railroad 'Park Ave'; Requirement
    3.3). Railroads and water named as such are never returned. With `aliases` (the city's Alias_Table entries)
    the Side is also looked up under the other name of every entry it matches: the union of the 1950 and the
    modern key's nodes, a node counted once (Requirement 5.3). Vanished entries are skipped here; see
    vanished_alias()."""
    k = street_key.normalize(name)
    if k is None:
        return set(), []
    lookups = [k]
    for e in alias_entries(aliases, name):
        if not e.vanished:
            lookups += [e.old_key, e.new_key]
    keys = sorted({kk for lk in lookups for kk in _matching_keys(net, lk)})
    line = getattr(net, "street_line", {})
    nodes = set()
    for kk in keys:
        nodes |= net.street.get(kk, set())
        nodes |= line.get(kk, set())
    return nodes, keys


def vanished_alias(aliases, name):
    """The first Alias_Table entry marked vanished that the Side name matches, else None (Requirement 5.4)."""
    return next((e for e in alias_entries(aliases, name) if e.vanished), None)


def corner_positions(sides):
    """For each corner corners.resolve_corners() returns, the index of the Side it follows (same loop)."""
    n, pos = len(sides), []
    for i in range(n):
        a, b = sides[i], sides[(i + 1) % n]
        if a["to"] is None and b["from"] is None:
            if n == 2 and i == 1:
                break
            pos.append(i)
            continue
        pos.extend(i for hn in (a["to"], b["from"]) if hn is not None)
    return pos


def build_ed(parse, net, cache, city, aliases=()):
    """Outline of one ED from its ParseResult (design 1.9). Unresolved Sides are omitted and the corners are
    taken between the remaining Sides; every Side and corner code is kept in Boundary_Text order (a corner
    follows the Side it starts from), with one note each. Pure given the network, the Corner_Cache and the city's
    Alias_Table entries."""
    if parse.reason is not None:
        return classify(parse.reason, [], [], city)
    conf = CITIES[city]
    found = []          # (Boundary_Text position, code or None, note or None)
    kept, kept_nodes, kept_at = [], [], []
    vanished_seen = set()
    for i, s in enumerate(parse.sides):
        kind = side_kind(s["name"])
        if kind == "street":
            gone = vanished_alias(aliases, s["name"])
            if gone is not None:                    # 5.4: no TIGER lookup; one code per vanished street and ED
                if gone.old_key not in vanished_seen:
                    vanished_seen.add(gone.old_key)
                    found.append(((i, 0, 0), "street_vanished", f"side {s['name']!r}: street_vanished"))
                continue
            nodes, keys = street_nodes(net, s["name"], aliases)
            if nodes:
                kept.append(s); kept_nodes.append(nodes); kept_at.append(i)
                if len(keys) > 1 or alias_entries(aliases, s["name"]):
                    found.append(((i, 0, 0), None, f"side {s['name']!r}: matched "
                                  + ", ".join(street_key.format(street_key.StreetKey(*kk)) for kk in keys)))
                continue
            code = "street_not_found"
        else:
            code = NON_STREET_CODE[kind]
        found.append(((i, 0, 0), code, f"side {s['name']!r}: {code}"))
    points = []
    if len(kept) >= 2:
        cs = corners.resolve_corners(kept, kept_nodes, cache, net.node_xy, conf.geo_city, conf.state)
        pos = corner_positions(kept)
        if len(pos) != len(cs):
            raise AssertionError(f"corner bookkeeping: {len(pos)} positions for {len(cs)} corners")
        for k, (c, p) in enumerate(zip(cs, pos)):
            if c.resolved:
                points.append(c.point)
            if c.reason == "corner_near_miss":      # 4.12: the midpoint is used, the ED can no longer be exact
                found.append(((kept_at[p], 1, k), c.reason, f"corner {c.source}: {c.reason} ({c.gap_m:.1f} m)"))
            elif not c.resolved:
                code = c.reason or "corner_not_found"
                extra = f" ({len(c.candidates)} nodes)" if c.candidates else ""
                found.append(((kept_at[p], 1, k), code, f"corner {c.source}: {code}{extra}"))
    found.sort(key=lambda t: t[0])
    o = classify(None, [c for _, c, _ in found if c], points, city)
    return o._replace(notes=tuple(n for _, _, n in found if n) + o.notes)


def make_feature(ed, city, parse, outline, extra_notes=()):
    """One GeoJSON Feature with the 7 properties of Requirement 9.2, in a fixed key order."""
    return {"type": "Feature",
            "properties": {"ed": ed, "city": city, "quality": outline.quality, "reason": outline.reason,
                           "sides": [s["name"] for s in parse.sides],
                           "house_number_ranges": house_number_ranges(parse.sides),
                           "notes": list(extra_notes) + list(outline.notes)},
            "geometry": outline.geometry}


_ED_ID = re.compile(r"(\d+)-(\d+)(.*)", re.S)


def ed_sort_key(ed):
    """Requirement 9.6: integer before the hyphen, integer after it, then the rest by code point."""
    m = _ED_ID.fullmatch(ed)
    return (0, int(m.group(1)), int(m.group(2)), m.group(3)) if m else (1, 0, 0, ed)


def dedupe(records):
    """One entry per distinct ED ID: (ed, description, notes). The NARA metadata can list one ED in several
    microfilm folders (Boston 15-346: rolls 3489 and 3490). Requirement 8.1 allows no duplicated ED, so one
    Feature is written and the repeat is recorded in a note. The repeats are ordered by (roll, description),
    independent of metadata order, and the first one is used.
    Returns (entries, duplicates) with duplicates = [{"ed", "records"}] sorted by ED."""
    groups = {}
    for r in records:
        groups.setdefault(r["ed"], []).append(r)
    entries, dups = [], []
    for ed, rs in groups.items():
        notes = []
        if len(rs) > 1:
            rs = sorted(rs, key=lambda r: (str(r.get("roll") or ""), str(r.get("description") or "")))
            rolls = ", ".join(str(r.get("roll") or "?") for r in rs)
            same = all(r.get("description") == rs[0].get("description") for r in rs)
            notes.append(f"NARA metadata lists this ED {len(rs)} times (rolls {rolls})"
                         + ("" if same else "; descriptions differ, the first is used"))
            dups.append({"ed": ed, "records": len(rs)})
        entries.append((ed, rs[0].get("description"), notes))
    dups.sort(key=lambda d: ed_sort_key(d["ed"]))
    return entries, dups


# ---------- data sources ----------
class LocalSources:
    """The real offline inputs. Tests pass an object with the same methods (aliases() is optional: none = no aliases)."""

    def __init__(self, nara_dir=CENSUS, tiger_dir=TIGER_DIR, corner_path=corners.CACHE_PATH,
                 fixtures_path=os.path.join(FIXTURES, "resolver_addresses_nyc_boston.json"),
                 geocode_path=os.path.join(FIXTURES, "geocode_cache.json"),
                 alias_path=os.path.join(DATA, "ref", "aliases.json")):
        self.alias_path = alias_path
        self.nara_dir, self.tiger_dir, self.corner_path = nara_dir, tiger_dir, corner_path
        self.fixtures_path, self.geocode_path = fixtures_path, geocode_path

    def records(self, city):
        """Every NARA ED record of the city, in metadata order: {ed, description, roll}."""
        conf = CITIES[city]
        path = os.path.join(self.nara_dir, conf.nara_file)
        if not os.path.exists(path):
            raise FileNotFoundError(f"missing NARA metadata: {path}. Run data/fetch_data.sh.")
        with open(path, encoding="utf-8") as f:
            meta = json.load(f)
        return [{"ed": e["ed"], "description": e.get("description"), "roll": e.get("roll")}
                for c in meta["county/city"] if c["name"] == conf.county_name for e in c["enumeration"]]

    def network(self, city):
        return tiger2.load(CITIES[city].fips, self.tiger_dir)

    def corner_cache(self):
        return corners.CornerCache.load(self.corner_path)

    def aliases(self):
        """The Alias_Table, {city: [AliasEntry]}. A missing or invalid file raises AliasTableError (5.6)."""
        return ref_data.load_aliases(self.alias_path)

    def fixtures(self):
        with open(self.fixtures_path, encoding="utf-8") as f:
            return json.load(f)

    def geocode_doc(self):
        """tests/fixtures/geocode_cache.json in the schema_version 2 shape or the legacy shape; None if absent."""
        if not os.path.exists(self.geocode_path):
            return None
        with open(self.geocode_path, encoding="utf-8") as f:
            return json.load(f)


# ---------- Boston fixture check (Requirement 8.8) ----------
TOLERANCE_M = {"exact": 20, "approximate": 60}  # Requirements 13.2, 13.3


def point_in_outline(feature, lat, lon):
    """Inside, or within the 13.2/13.3 tolerance of, an exact or approximate Outline."""
    if feature is None or feature["geometry"] is None:
        return False
    ring = feature["geometry"]["coordinates"][0]
    ok, _ = tiger2.inside([(p[1], p[0]) for p in ring[:-1]], lat, lon,
                          TOLERANCE_M[feature["properties"]["quality"]])
    return ok


def boston_fixture_check(features, fixtures, geocode_doc):
    """N of 18: Boston fixtures whose first non-flip Geocode_Cache point lies in their true ED's Outline.
    Reads the schema_version 2 Geocode_Cache and falls back to the legacy shape (corners handles both)."""
    rows = [r for r in fixtures if r[2] == CITIES["boston"].fixture_city]
    lookups = corners._geocode_cache_lookups(geocode_doc) if geocode_doc else {}
    by_ed = {f["properties"]["ed"]: f for f in features}
    count, not_counted, no_geocode = 0, [], []
    for fid, _state, _city, truth, addr, cityst in rows:
        want = corners.address_dir(addr)
        m = next((m for m in lookups.get(corners.normalize_key(f"{addr}, {cityst}")) or []
                  if not corners.is_flip(want, (m.get("pre") or "").lower())), None)
        if m is None:
            no_geocode.append(fid)
            not_counted.append(fid)
        elif point_in_outline(by_ed.get(truth), m["lat"], m["lon"]):
            count += 1
        else:
            not_counted.append(fid)
    return {"count": count, "of": len(rows), "summary": f"{count} of {len(rows)}",
            "not_counted": not_counted, "no_geocode": no_geocode}


# ---------- files (Data Models: Outline_Dataset, build report) ----------
SCHEMA_VERSION = 1
TIGER_VINTAGE = 2024
BUILDER_VERSION = "outline-builder 1.0.0"
QUALITY_FLAGS = ("exact", "approximate", "unresolved")
PROPERTY_KEYS = ("ed", "city", "quality", "reason", "sides", "house_number_ranges", "notes")
# Requirements 8.1, 8.9: expected distinct EDs per city. Boston's NARA metadata has 1,308 records but lists
# ED 15-346 twice (rolls 3489 and 3490), so 1,307 distinct EDs; dedupe() writes one Feature with a note and the
# report keeps metadata_records 1308 and duplicate_eds. User decision (2.15): expect 1,307 so a real build exits 0.
EXPECTED_EDS = {"manhattan": 2445, "boston": 1307}
MAX_FILE_BYTES = 5_000_000                            # Requirement 9.7
REPORT_NAME = "build_report.json"
OUTLINES_DIR = os.path.join(DATA, "outlines")


def city_file(city):
    return f"{city}.geojson"


def quality_counts(features):
    c = Counter(f["properties"]["quality"] for f in features)
    return {q: c.get(q, 0) for q in QUALITY_FLAGS}


def feature_collection(city, features):
    """Top-level members of Requirement 9.3 then the Features, sorted by ED (9.6)."""
    feats = sorted(features, key=lambda f: ed_sort_key(f["properties"]["ed"]))
    return {"type": "FeatureCollection", "schema_version": SCHEMA_VERSION, "city": city,
            "tiger_vintage": TIGER_VINTAGE, "builder_version": BUILDER_VERSION,
            "quality_counts": quality_counts(feats), "features": feats}


def _compact(obj):
    return json.dumps(obj, ensure_ascii=False, separators=(",", ":"), allow_nan=False)


def dumps_collection(fc):
    """Compact JSON with one Feature per line, LF, trailing newline (Data Models 'Serialization')."""
    head = _compact({k: v for k, v in fc.items() if k != "features"})
    lines = [head[:-1] + ',"features":[']
    feats = [_compact(f) for f in fc["features"]]
    lines.extend(f + "," for f in feats[:-1])
    lines.extend(feats[-1:])
    return "\n".join(lines) + "\n]}\n"


def build_report(city_builds, expected, fixture_check):
    """build_report.json content: per-city counts, all Reason_Codes, street misses, the 8.8 check.
    No timestamps or paths (9.4)."""
    cities = {}
    for city in CITY_ORDER:
        if city not in city_builds:
            continue
        cb = city_builds[city]
        reasons = Counter(f["properties"]["reason"] for f in cb.features if f["properties"]["reason"])
        cities[city] = {
            "expected_eds": expected[city], "actual_eds": len(cb.features),
            "metadata_records": cb.records, "duplicate_eds": cb.duplicates,
            "quality": quality_counts(cb.features),
            "reasons": {r: reasons.get(r, 0) for r in REASON_CODES},
            "street_misses": [],  # Requirement 5.5, filled by task 11.5
        }
    return {"schema_version": SCHEMA_VERSION, "builder_version": BUILDER_VERSION, "cities": cities,
            "boston_fixture_check": fixture_check}


def dumps_report(report):
    return json.dumps(report, ensure_ascii=False, indent=1, allow_nan=False) + "\n"


# ---------- output checks (Requirements 9.1-9.4, 9.6, 9.7; 9.9) ----------
class Problem(NamedTuple):
    file: str
    criterion: str
    detail: str

    def __str__(self):
        return f"{self.file}: violates Requirement {self.criterion}: {self.detail}"


def _is_int(v):
    return isinstance(v, int) and not isinstance(v, bool)


def _reject_constant(c):
    raise ValueError(f"non-finite number {c}")


def _read_json(path, problems):
    """Bytes -> object, recording UTF-8/LF (9.5) and JSON (9.1/9.4) failures. None when unreadable."""
    name = os.path.basename(path)
    with open(path, "rb") as f:
        data = f.read()
    try:
        text = data.decode("utf-8")
    except UnicodeDecodeError as ex:
        problems.append(Problem(name, "9.5", f"not UTF-8 ({ex})"))
        return None, data
    if "\r" in text or not text.endswith("\n"):
        problems.append(Problem(name, "9.5", "not LF line endings with a trailing newline"))
    try:
        return json.loads(text, parse_constant=_reject_constant), data
    except ValueError as ex:
        problems.append(Problem(name, "9.1" if name.endswith(".geojson") else "9.4", f"not valid JSON ({ex})"))
        return None, data


def _check_position(p, city):
    if not (isinstance(p, list) and len(p) == 2 and all(_finite_number(v) for v in p)):
        return "9.1", f"position {p!r} is not a finite [lon, lat] pair"
    lon, lat = p
    x0, y0, x1, y1 = CITY_BBOX[city]
    if not (-180 <= lon <= 180 and -90 <= lat <= 90 and x0 <= lon <= x1 and y0 <= lat <= y1):
        return "9.1", f"position {p!r} is not a WGS84 [lon, lat] inside {city}"
    if round(lon, COORD_DP) != lon or round(lat, COORD_DP) != lat:
        return "9.6", f"position {p!r} has more than {COORD_DP} decimals"
    return None


def _check_feature(f, city):
    """Problems (criterion, detail) of one Feature: 9.1 shape and positions, 9.2 properties, 9.6 rounding."""
    out = []
    if not isinstance(f, dict) or f.get("type") != "Feature" or not isinstance(f.get("properties"), dict) \
            or "geometry" not in f:
        return [("9.1", "item is not a GeoJSON Feature with properties and geometry")]
    pr, g = f["properties"], f["geometry"]
    if tuple(pr) != PROPERTY_KEYS:
        out.append(("9.2", f"properties are {list(pr)}, expected {list(PROPERTY_KEYS)}"))
        return out
    q, r = pr["quality"], pr["reason"]
    if not isinstance(pr["ed"], str) or not pr["ed"]:
        out.append(("9.2", "ed is not a non-empty string"))
    if pr["city"] != city:
        out.append(("9.2", f"city {pr['city']!r} in the {city} file"))
    if q not in QUALITY_FLAGS:
        out.append(("9.2", f"quality {q!r}"))
    if (r is None) != (q == "exact") or (r is not None and r not in REASON_CODES):
        out.append(("9.2", f"reason {r!r} with quality {q!r}"))
    if not isinstance(pr["sides"], list) or not all(isinstance(s, str) and s for s in pr["sides"]):
        out.append(("9.2", "sides is not a list of street names"))
    hr = pr["house_number_ranges"]
    if not isinstance(hr, list) or not all(
            isinstance(e, dict) and tuple(e) == ("street", "low", "high") and isinstance(e["street"], str)
            and _is_int(e["low"]) and _is_int(e["high"]) and e["low"] <= e["high"] for e in hr):
        out.append(("9.2", "house_number_ranges entries are not {street, low, high}"))
    if not isinstance(pr["notes"], list) or not all(isinstance(n, str) for n in pr["notes"]):
        out.append(("9.2", "notes is not a list of strings"))
    if q == "unresolved" or q not in QUALITY_FLAGS:
        if g is not None:
            out.append(("9.2", f"quality {q!r} with a non-null geometry"))
        return out
    if not (isinstance(g, dict) and g.get("type") == "Polygon" and isinstance(g.get("coordinates"), list)
            and len(g["coordinates"]) == 1 and isinstance(g["coordinates"][0], list)):
        out.append(("9.2", f"quality {q!r} without a one-ring Polygon geometry"))
        return out
    ring = g["coordinates"][0]
    for p in ring:
        bad = _check_position(p, city)
        if bad:
            out.append(bad)
            return out
    if len(ring) < 4 or ring[0] != ring[-1]:
        out.append(("9.2", "Polygon ring is not closed with at least 4 positions"))
    return out


def validate_city_file(path, city, expected_ids, max_bytes=MAX_FILE_BYTES):
    """Problems of one written city file (9.1, 9.2, 9.3, 9.6, 9.7). expected_ids: the distinct metadata EDs."""
    name, problems = os.path.basename(path), []
    doc, data = _read_json(path, problems)
    if len(data) > max_bytes:
        problems.append(Problem(name, "9.7", f"{len(data):,} bytes, over the {max_bytes:,}-byte limit"))
    if doc is None:
        return problems
    if not isinstance(doc, dict) or doc.get("type") != "FeatureCollection" or not isinstance(doc.get("features"), list):
        return problems + [Problem(name, "9.1", "not a GeoJSON FeatureCollection with a features list")]
    feats = doc["features"]
    for f in feats:
        for crit, detail in _check_feature(f, city):
            pr = f.get("properties") if isinstance(f, dict) else None
            ed = pr.get("ed") if isinstance(pr, dict) else None
            problems.append(Problem(name, crit, f"ED {ed}: {detail}"))
    ids = [f["properties"]["ed"] for f in feats if isinstance(f, dict) and isinstance(f.get("properties"), dict)
           and isinstance(f["properties"].get("ed"), str)]
    counts = Counter(ids)
    dup = sorted((e for e, n in counts.items() if n > 1), key=ed_sort_key)
    missing = sorted(set(expected_ids) - set(counts), key=ed_sort_key)
    extra = sorted(set(counts) - set(expected_ids), key=ed_sort_key)
    if dup or missing or extra or len(ids) != len(feats):
        problems.append(Problem(name, "9.1", f"not one Feature per ED: duplicated {dup[:5]}, missing {missing[:5]}, "
                                             f"unknown {extra[:5]}"))
    keys = [ed_sort_key(e) for e in ids]
    if any(a >= b for a, b in zip(keys, keys[1:])):
        problems.append(Problem(name, "9.6", "Features are not in ascending ED order"))
    if doc.get("city") != city:
        problems.append(Problem(name, "9.3", f"city member {doc.get('city')!r}"))
    sv = doc.get("schema_version")
    if not (_is_int(sv) and sv > 0):
        problems.append(Problem(name, "9.3", f"schema_version {sv!r} is not a positive integer"))
    if doc.get("tiger_vintage") != TIGER_VINTAGE or not _is_int(doc.get("tiger_vintage")):
        problems.append(Problem(name, "9.3", f"tiger_vintage {doc.get('tiger_vintage')!r}, expected {TIGER_VINTAGE}"))
    bv = doc.get("builder_version")
    if not (isinstance(bv, str) and bv.strip()):
        problems.append(Problem(name, "9.3", "builder_version is not a non-empty string"))
    qc = doc.get("quality_counts")
    actual = Counter(f["properties"].get("quality") for f in feats
                     if isinstance(f, dict) and isinstance(f.get("properties"), dict))
    if not isinstance(qc, dict) or set(qc) != set(QUALITY_FLAGS) or \
            any(not _is_int(qc[q]) or qc[q] != actual.get(q, 0) for q in QUALITY_FLAGS):
        problems.append(Problem(name, "9.3", f"quality_counts {qc!r} do not match the Features {dict(actual)}"))
    return problems


_TIMESTAMP = re.compile(r"\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}|\d{2}:\d{2}:\d{2}")
_RUN_KEY_WORDS = {"time", "timestamp", "date", "elapsed", "duration", "seconds", "path", "dir", "host", "user"}


def _run_dependent(obj, roots, where="report"):
    """Strings or keys that look like a timestamp, an absolute path or a path of this run (9.4)."""
    if isinstance(obj, dict):
        for k, v in obj.items():
            if _RUN_KEY_WORDS & set(str(k).lower().split("_")):
                yield f"{where}.{k}: key looks run-dependent"
            yield from _run_dependent(v, roots, f"{where}.{k}")
    elif isinstance(obj, list):
        for i, v in enumerate(obj):
            yield from _run_dependent(v, roots, f"{where}[{i}]")
    elif isinstance(obj, str):
        if _TIMESTAMP.search(obj) or os.path.isabs(obj) or re.match(r"[A-Za-z]:[\\/]", obj) \
                or any(r and r in obj for r in roots):
            yield f"{where}: {obj!r} looks like a timestamp or path"


def validate_report(path, city_docs, expected, roots=()):
    """Problems of build_report.json (9.4). city_docs: city -> the parsed city file it must agree with."""
    name, problems = os.path.basename(path), []
    rep, _ = _read_json(path, problems)
    if rep is None:
        return problems

    def bad(detail):
        problems.append(Problem(name, "9.4", detail))

    if not isinstance(rep, dict) or not isinstance(rep.get("cities"), dict):
        bad("no cities object")
        return problems
    if list(rep["cities"]) != [c for c in CITY_ORDER if c in city_docs]:
        bad(f"cities {list(rep['cities'])}, built {sorted(city_docs)}")
    for city, c in rep["cities"].items():
        if city not in city_docs or not isinstance(c, dict):
            continue
        fc = city_docs[city]
        if c.get("expected_eds") != expected.get(city) or c.get("actual_eds") != len(fc["features"]):
            bad(f"{city}: expected/actual ED counts {c.get('expected_eds')}/{c.get('actual_eds')}")
        if c.get("quality") != fc.get("quality_counts"):
            bad(f"{city}: quality {c.get('quality')!r} differs from {city_file(city)}")
        rs = c.get("reasons")
        if not isinstance(rs, dict) or set(rs) != set(REASON_CODES) or not all(_is_int(v) and v >= 0 for v in rs.values()):
            bad(f"{city}: reasons must hold all {len(REASON_CODES)} Reason_Codes as counts")
        else:
            want = Counter(f["properties"]["reason"] for f in fc["features"] if f["properties"]["reason"])
            if any(rs[r] != want.get(r, 0) for r in REASON_CODES):
                bad(f"{city}: reason counts differ from {city_file(city)}")
        sm = c.get("street_misses")
        if not isinstance(sm, list) or not all(isinstance(e, dict) and isinstance(e.get("name"), str)
                                               and _is_int(e.get("ed_count")) for e in sm):
            bad(f"{city}: street_misses is not a list of {{name, ed_count}}")
    fx = rep.get("boston_fixture_check")
    if "boston" in city_docs:
        ok = isinstance(fx, dict) and _is_int(fx.get("count")) and _is_int(fx.get("of")) \
            and 0 <= fx["count"] <= fx["of"] <= 18 and fx.get("summary") == f"{fx['count']} of {fx['of']}" \
            and isinstance(fx.get("not_counted"), list) and len(fx["not_counted"]) == fx["of"] - fx["count"] \
            and isinstance(fx.get("no_geocode"), list) and set(fx["no_geocode"]) <= set(fx["not_counted"])
        if not ok:
            bad(f"boston_fixture_check {fx!r} is not a count from 0 to 18 with the ids not counted")
    elif fx is not None:
        bad("boston_fixture_check present although Boston was not built")
    for msg in _run_dependent(rep, [r for r in roots if r]):
        bad(msg)
    return problems


# ---------- the build ----------
class CityBuild(NamedTuple):
    features: list
    ids: list
    records: int
    duplicates: list


def build_city(city, sources, cache, aliases=()):
    records = sources.records(city)
    entries, dups = dedupe(records)
    net = sources.network(city)
    feats = []
    for ed, desc, notes in entries:
        parse = tiger2.parse_sides(desc)
        feats.append(make_feature(ed, city, parse, build_ed(parse, net, cache, city, aliases), notes))
    feats.sort(key=lambda f: ed_sort_key(f["properties"]["ed"]))
    return CityBuild(feats, [e for e, _, _ in entries], len(records), dups)


def _write(path, text):
    with open(path, "w", encoding="utf-8", newline="\n") as f:
        f.write(text)


def build(cities, out_dir, sources, expected=EXPECTED_EDS, max_bytes=MAX_FILE_BYTES, out=None, err=None):
    """Build the given cities into out_dir and return the exit code (0, 3 or 4). Files are written to a temp
    dir inside out_dir, checked, and only then moved into place with os.replace; on a failed check nothing in
    out_dir changes (9.9). An ED-count difference (8.9) still writes everything and returns 3."""
    out, err = out or sys.stdout, err or sys.stderr
    cache = sources.corner_cache()
    aliases = sources.aliases() if hasattr(sources, "aliases") else {}   # AliasTableError aborts before any output
    builds = {c: build_city(c, sources, cache, aliases.get(c, ())) for c in CITY_ORDER if c in cities}
    fixture = (boston_fixture_check(builds["boston"].features, sources.fixtures(), sources.geocode_doc())
               if "boston" in builds else None)
    report = build_report(builds, expected, fixture)
    os.makedirs(out_dir, exist_ok=True)
    tmp = tempfile.mkdtemp(prefix=".build-", dir=out_dir)
    try:
        docs = {}
        for city, cb in builds.items():
            fc = feature_collection(city, cb.features)
            _write(os.path.join(tmp, city_file(city)), dumps_collection(fc))
            docs[city] = fc
        _write(os.path.join(tmp, REPORT_NAME), dumps_report(report))
        problems = []
        for city, cb in builds.items():
            problems += validate_city_file(os.path.join(tmp, city_file(city)), city, cb.ids, max_bytes)
        roots = {os.path.abspath(out_dir), os.path.abspath(tmp), os.path.expanduser("~")}
        problems += validate_report(os.path.join(tmp, REPORT_NAME), docs, expected, roots)
        if problems:
            print(f"Outline_Builder output check failed; {out_dir} left unchanged:", file=err)
            for p in problems[:20]:
                print("  " + str(p), file=err)
            if len(problems) > 20:
                print(f"  ... and {len(problems) - 20} more", file=err)
            return INVALID_EXIT
        for name in [city_file(c) for c in builds] + [REPORT_NAME]:
            os.replace(os.path.join(tmp, name), os.path.join(out_dir, name))
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
    print_summary(report, out)
    mismatched = [(c, r["expected_eds"], r["actual_eds"]) for c, r in report["cities"].items()
                  if r["expected_eds"] != r["actual_eds"]]
    for city, want, got in mismatched:
        print(f"ED count check failed (Requirement 8.9): {city} expected {want:,} EDs, the NARA metadata has "
              f"{got:,} distinct EDs", file=err)
    return COUNT_EXIT if mismatched else 0


def print_summary(report, out):
    for city, r in report["cities"].items():
        q = r["quality"]
        top = sorted(((n, c) for c, n in r["reasons"].items() if n), key=lambda t: (-t[0], t[1]))[:5]
        print(f"{city}: {r['actual_eds']:,} EDs (expected {r['expected_eds']:,}) | exact {q['exact']:,} "
              f"approximate {q['approximate']:,} unresolved {q['unresolved']:,} | top reasons: "
              + ", ".join(f"{c} {n}" for n, c in top), file=out)
        for d in r["duplicate_eds"]:
            print(f"  {city}: ED {d['ed']} is listed {d['records']} times in the NARA metadata; one Feature written",
                  file=out)
    fx = report["boston_fixture_check"]
    if fx:
        print(f"boston fixture check: {fx['summary']} (not counted: {', '.join(fx['not_counted']) or 'none'}; "
              f"no_geocode: {', '.join(fx['no_geocode']) or 'none'})", file=out)


def main(argv=None):
    ap = argparse.ArgumentParser(description="Build the 1950 ED outlines (offline).")
    ap.add_argument("--city", choices=CITY_ORDER + ("all",), default="all")
    ap.add_argument("--out", default=OUTLINES_DIR, help="output directory (default data/outlines)")
    a = ap.parse_args(argv)
    preflight(TIGER_DIR)
    cities = CITY_ORDER if a.city == "all" else (a.city,)
    t0 = time.monotonic()
    try:
        code = build(cities, a.out, LocalSources())
    except (FileNotFoundError, corners.CornerCacheError, ref_data.AliasTableError) as ex:
        print(f"Outline_Builder preflight failed: {ex}", file=sys.stderr)
        code = PREFLIGHT_EXIT
    print(f"done in {time.monotonic() - t0:.1f} s, exit {code}")
    sys.exit(code)


if __name__ == "__main__":
    main()
