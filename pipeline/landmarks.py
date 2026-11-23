"""Non-street boundaries: city limits, town lines, landmarks, railroads and water. Spec:
.kiro/specs/district-resolver/design.md section 1.6 and Requirement 7.

Two extra TIGER/Line layers per state, read from data/tiger/ (data/fetch_data.sh downloads them):

    tl_2024_<ss>_cousub.zip   county subdivisions: the city's own polygon and its neighbouring towns
    tl_2024_<ss>_arealm.zip   area landmarks: parks, cemeteries, ...        (ss = 25 Massachusetts, 36 New York)

Side classification (side_kind; the first rule that matches), the Side text being normalized (case and punctuation
ignored):

    `city limit(s)`, `borough limit(s)`                      city_limits   outer ring(s) of the city's own cousub
    `<town> line`, <town> equal to one cousub NAME           city_limits   city ring vertices within 30 m of the town ring
    a railroad regex (railroad, railway, r r)                rail          rail edges with the same name
    contains river, creek, channel, ...                      water         water edges with the same name
    `<name> [north|south|east|west] boundary line`, or a
      name ending park, cemetery, common, playground, ...    landmark      outer ring(s) of the one arealm named <name>
    anything else                                            street        Street_Key lookup (build_outlines)

A boundary that matches nothing, or several entries with different geometry, is unresolved: the Side is omitted by
the caller with city_limits_unresolved (city_limits) or non_street_boundary_unresolved (the others).
Corners against a boundary polyline use the 15 m rule (corners.boundary_corner).

Everything here is offline and pure given the files; the geometry classes take plain (lat, lon) tuples so tests can
use synthetic in-memory polygons and lines.
"""
import functools, io, math, os, re, zipfile
from typing import NamedTuple, Optional
import shapefile  # pyshp
import street_key
from corners import BOUNDARY_M, EARTH_RADIUS_M
from tiger2 import name_norm

STATES = ("36", "25")            # New York, Massachusetts (Manhattan, Boston)
LAYERS = ("cousub", "arealm")
REQUIRED_MEMBERS = (".shp", ".shx", ".dbf")
TOWN_SHARE_M = 30.0              # design 1.6: city ring vertices within this distance of the town ring
# city -> (state FIPS, county FIPS inside the cousub file, normalized NAME(s) of the city's own cousub).
# TIGER names the Manhattan borough's county subdivision "Manhattan"; "new york" is accepted as well.
CITY_COUSUB = {"manhattan": ("36", "061", ("manhattan", "new york")), "boston": ("25", "025", ("boston",))}

NON_STREET_CODE = {"city_limits": "city_limits_unresolved", "rail": "non_street_boundary_unresolved",
                   "water": "non_street_boundary_unresolved", "landmark": "non_street_boundary_unresolved"}
_LIMITS = re.compile(r"\blimits?\b")
_RAIL = re.compile(r"\brail ?road\b|\brailway\b|\br r\b")
_WATER = re.compile(r"\b(?:river|creek|channel|harbor|bay|pond)\b")
_LANDMARK = re.compile(r"\bboundary\b|\bline\b|\b(?:park|cemetery|common|playground|arboretum)$")
_LIMIT_WORDS = {"city", "town", "borough", "limit", "limits", "line", "of", "the"}
_UNNAMED_RAIL = re.compile(r"^(?:the )?(?:rail ?road|railway|r r)(?: tracks?)?$")
_BOUNDARY_TAIL = re.compile(r"\s+(?:(?:north|south|east|west)\s+)?boundary(?:\s+line)?$")
_DIRECTIONS = {"", "north", "south", "east", "west"}


def side_kind(name, towns=()):
    """'street', 'city_limits', 'rail', 'water' or 'landmark' for one Side name (the table above). `towns` is the
    set of normalized cousub names (Boundaries.town_names); without it a `<town> line` is not recognized. A name
    with a street type ('River St', 'Railroad Ave') is always a street."""
    k = street_key.normalize(name)
    if k is None or k.type:
        return "street"
    n = name_norm(name)
    if _LIMITS.search(n) or (towns and n.endswith(" line") and n[:-len(" line")] in towns):
        return "city_limits"
    for kind, rx in (("rail", _RAIL), ("water", _WATER), ("landmark", _LANDMARK)):
        if rx.search(n):
            return kind
    return "street"


# ---------- the files ----------
def required_files():
    """The 4 landmark zips (Requirements 7.7-7.9), as (file name, layer)."""
    return [(f"tl_2024_{s}_{layer}.zip", layer) for s in STATES for layer in LAYERS]


def zip_problem(path, base, exts):
    """None when `path` is a readable zip holding base+ext for every ext, else one problem string."""
    if not os.path.isfile(path):
        return f"missing: {path}"
    try:
        with zipfile.ZipFile(path) as z:
            names = set(z.namelist())
    except (zipfile.BadZipFile, OSError) as ex:
        return f"unreadable: {path} ({type(ex).__name__}: {ex})"
    lacking = [base + e for e in exts if base + e not in names]
    return f"unreadable: {path} (archive lacks {', '.join(lacking)})" if lacking else None


def check_files(tiger_dir):
    """One problem string per missing or unreadable landmark file; empty when all 4 are usable (Requirement 7.9)."""
    out = []
    for fname, _ in required_files():
        p = zip_problem(os.path.join(tiger_dir, fname), fname[:-len(".zip")], REQUIRED_MEMBERS)
        if p:
            out.append(p)
    return out


# ---------- polylines ----------
_KY = math.radians(1) * EARTH_RADIUS_M     # metres per degree of latitude


def _segment_distance_m(p, a, b, kx):
    """Metres from p to the segment a-b, in a local equirectangular projection around p (kx: metres per degree
    of longitude there). Points are (lat, lon)."""
    x1, y1 = (a[1] - p[1]) * kx, (a[0] - p[0]) * _KY
    x2, y2 = (b[1] - p[1]) * kx, (b[0] - p[0]) * _KY
    dx, dy = x2 - x1, y2 - y1
    L = dx * dx + dy * dy
    t = 0.0 if L == 0 else max(0.0, min(1.0, -(x1 * dx + y1 * dy) / L))
    return math.hypot(x1 + t * dx, y1 + t * dy)


class LineIndex:
    """A set of polylines ((lat, lon), ...) with a grid for 'is this point within d metres?' queries, so a long
    city ring costs a few cell lookups per point. A one-vertex polyline is a point. Queries are exact up to the
    local projection (well under a metre at city scale) for distances up to MAX_QUERY_M."""
    CELL_M = 100.0
    STEP_M = 50.0                         # segments are registered in the cells of samples this far apart
    MAX_QUERY_M = CELL_M - STEP_M / 2 - 1e-6

    def __init__(self, lines):
        self.lines = tuple(tuple((float(p[0]), float(p[1])) for p in ln) for ln in lines if len(ln))
        self.vertices = tuple(v for ln in self.lines for v in ln)
        self._grid = {}
        if not self.vertices:
            return
        self._lat0 = sum(v[0] for v in self.vertices[:1000]) / len(self.vertices[:1000])
        self._dlat = self.CELL_M / _KY
        self._kx0 = _KY * math.cos(math.radians(self._lat0))
        self._dlon = self.CELL_M / self._kx0
        for ln in self.lines:
            if len(ln) == 1:
                self._register((ln[0], ln[0]), [ln[0]])
            for a, b in zip(ln, ln[1:]):
                length = math.hypot((b[0] - a[0]) * _KY, (b[1] - a[1]) * self._kx0)
                n = max(1, math.ceil(length / self.STEP_M))
                self._register((a, b), [(a[0] + (b[0] - a[0]) * i / n, a[1] + (b[1] - a[1]) * i / n)
                                        for i in range(n + 1)])

    def _cell(self, p):
        return (math.floor(p[0] / self._dlat), math.floor(p[1] / self._dlon))

    def _register(self, seg, samples):
        for c in {self._cell(s) for s in samples}:
            self._grid.setdefault(c, []).append(seg)

    def distance(self, p, limit=BOUNDARY_M):
        """Metres from p to the nearest segment when that is at most `limit`, else math.inf."""
        if limit > self.MAX_QUERY_M:
            raise ValueError(f"limit {limit} m is over the {self.MAX_QUERY_M:.0f} m the grid supports")
        if not self._grid:
            return math.inf
        cy, cx = self._cell(p)
        kx = _KY * math.cos(math.radians(p[0]))
        best = math.inf
        for ny in (cy - 1, cy, cy + 1):
            for nx in (cx - 1, cx, cx + 1):
                for a, b in self._grid.get((ny, nx), ()):
                    best = min(best, _segment_distance_m(p, a, b, kx))
        return best if best <= limit else math.inf

    def near(self, p, limit=BOUNDARY_M):
        return self.distance(p, limit) <= limit

    def vertices_near(self, other, limit=BOUNDARY_M):
        """Sorted distinct vertices of this index within `limit` metres of the other index's polylines."""
        return sorted({v for v in self.vertices if other.near(v, limit)})


# ---------- polygons from TIGER ----------
def _outer_rings(shape):
    """The outer rings of a pyshp polygon shape as tuples of (lat, lon) rounded to 6 dp; holes are dropped."""
    if not getattr(shape, "points", None):
        return ()
    gi = shape.__geo_interface__
    polys = gi["coordinates"] if gi["type"] == "MultiPolygon" else [gi["coordinates"]]
    return tuple(tuple((round(y, 6), round(x, 6)) for x, y in poly[0]) for poly in polys if poly)


class Area:
    """One named polygon (a cousub or an arealm record). `rings` are its outer rings as tuples of (lat, lon); they
    are given directly (tests) or read on first use through `loader` (the real files are large)."""
    __slots__ = ("name", "county", "key", "_rings", "_loader")

    def __init__(self, name, county="", rings=None, loader=None):
        self.name, self.county, self._rings, self._loader = name or "", county or "", rings, loader
        self.key = name_norm(self.name)     # compared for every Side, so computed once

    @property
    def rings(self):
        if self._rings is None:
            self._rings = tuple(self._loader()) if self._loader else ()
        return self._rings


def read_areas(zip_path, base, name_field):
    """Areas of one TIGER polygon layer; geometry is read lazily, record by record."""
    with zipfile.ZipFile(zip_path) as z:
        r = shapefile.Reader(shp=io.BytesIO(z.read(base + ".shp")), shx=io.BytesIO(z.read(base + ".shx")),
                             dbf=io.BytesIO(z.read(base + ".dbf")))
    fields = [f[0] for f in r.fields[1:]]
    areas = []
    for i, rec in enumerate(r.iterRecords()):
        d = dict(zip(fields, rec))
        areas.append(Area(d.get(name_field), d.get("COUNTYFP"),
                          loader=functools.partial(lambda rd, k: _outer_rings(rd.shape(k)), r, i)))
    return areas


class BoundaryLookup(NamedTuple):
    """Result of Boundaries.resolve / rail_lines / water_lines: the polylines as a LineIndex, or None with the
    reason in `problem`. `detail` describes what was matched (for the ED notes)."""
    index: Optional[LineIndex]
    detail: str = ""
    problem: str = ""

    @property
    def ok(self):
        return self.index is not None


def _distinct(areas):
    """The areas with distinct geometry: one representative per distinct ring set, in input order."""
    seen, out = set(), []
    for a in areas:
        sig = tuple(sorted(a.rings))
        if sig not in seen:
            seen.add(sig)
            out.append(a)
    return out


class Boundaries:
    """The cousub and arealm layers of one city's state.

    cousubs, landmarks: lists of Area. county_fp: COUNTYFP of the city's county; own_names: normalized NAME(s) of
    the city's own cousub inside that county."""

    def __init__(self, cousubs, landmarks, county_fp, own_names):
        self.cousubs, self.landmarks = list(cousubs), list(landmarks)
        self.county_fp, self.own_names = county_fp, tuple(own_names)
        self.town_names = frozenset(a.key for a in self.cousubs if a.key)
        self._memo = {}

    def _own(self):
        """The city's own Area, or (None, problem)."""
        found = _distinct([a for a in self.cousubs if a.county == self.county_fp and a.key in self.own_names])
        if len(found) != 1:
            return None, (f"{len(found)} county subdivisions named {'/'.join(self.own_names)!r} in county "
                          f"{self.county_fp}, expected 1")
        if not found[0].rings:
            return None, f"county subdivision {found[0].name!r} has no polygon"
        return found[0], ""

    def city_limits(self, name):
        """Own city ring for `city limits`, the shared boundary for a town name (design 1.6)."""
        n = name_norm(name)
        rest = " ".join(t for t in n.split() if t not in _LIMIT_WORDS) if _LIMITS.search(n) \
            else re.sub(r"\s*\bline$", "", n)
        key = ("city_limits", rest)
        if key not in self._memo:
            self._memo[key] = self._city_limits(rest)
        return self._memo[key]

    def _city_limits(self, rest):
        own, problem = self._own()
        if own is None:
            return BoundaryLookup(None, problem=problem)
        if rest == "" or rest in self.own_names:
            return BoundaryLookup(LineIndex(own.rings), f"city limits ({own.name})")
        towns = _distinct([a for a in self.cousubs if a.key == rest])
        if len(towns) != 1:
            return BoundaryLookup(None, problem=f"{len(towns)} county subdivisions named {rest!r}, expected 1")
        town = LineIndex(towns[0].rings)
        runs = []
        for ring in own.rings:
            ring = ring[:-1] if len(ring) > 1 and ring[0] == ring[-1] else ring   # open the closed ring
            hit = [town.near(v, TOWN_SHARE_M) for v in ring]
            if all(hit):
                runs.append(ring)
                continue
            start = hit.index(False)                  # rotate to a vertex off the town ring: no run wraps around
            rot, flags = ring[start:] + ring[:start], hit[start:] + hit[:start]
            run = []
            for v, h in zip(rot, flags):
                if h:
                    run.append(v)
                elif run:
                    runs.append(tuple(run))
                    run = []
            if run:
                runs.append(tuple(run))
        if not runs:
            return BoundaryLookup(None, problem=f"{own.name!r} has no boundary within {TOWN_SHARE_M:g} m of {towns[0].name!r}")
        return BoundaryLookup(LineIndex(runs), f"shared with {towns[0].name} ({sum(map(len, runs))} vertices)")

    def landmark(self, name):
        """Outer ring(s) of the one arealm whose name equals the Side name (or, minus a trailing
        `[north|south|east|west] boundary [line]`, the landmark name); several different ones is unresolved."""
        n = name_norm(name)
        key = ("landmark", n)
        if key not in self._memo:
            stripped = _BOUNDARY_TAIL.sub("", n)
            names = {n} | ({stripped} - _DIRECTIONS if stripped != n else set())
            found = _distinct([a for a in self.landmarks if a.key in names])
            if len(found) == 1 and found[0].rings:
                self._memo[key] = BoundaryLookup(LineIndex(found[0].rings), f"landmark {found[0].name}")
            else:
                self._memo[key] = BoundaryLookup(None, problem=f"{len(found)} landmarks named "
                                                 f"{'/'.join(sorted(names))!r}, expected 1")
        return self._memo[key]

    def resolve(self, kind, name, net=None):
        """BoundaryLookup of one non-street Side of the given kind. rail and water need the network."""
        if kind == "city_limits":
            return self.city_limits(name)
        if kind == "landmark":
            return self.landmark(name)
        if kind in ("rail", "water"):
            return line_lookup(net, kind, name)
        raise ValueError(f"not a non-street kind: {kind!r}")


def line_lookup(net, kind, name):
    """Railroad or water polylines of the network (Requirements 7.3, 7.4): the edges whose primary or alternate name
    equals the Side name (case and punctuation ignored). An unnamed railroad Side ('Railroad') takes every railroad
    edge, as the prototype did (design 1.6). No match is unresolved. Memoized on the network."""
    n = name_norm(name)
    memo = getattr(net, "_boundary_memo", None)
    if memo is None:
        memo = net._boundary_memo = {}
    if (kind, n) not in memo:
        edges = net.rail if kind == "rail" else net.water
        every = kind == "rail" and bool(_UNNAMED_RAIL.match(n))
        hit = [e.polyline for e in edges if every or n in e.names]
        memo[(kind, n)] = BoundaryLookup(LineIndex(hit), f"{kind} ({len(hit)} edges)") if hit else \
            BoundaryLookup(None, problem=f"no {kind} edge named {n!r}")
    return memo[(kind, n)]


def load_boundaries(city, tiger_dir):
    """Boundaries of one city from data/tiger/. FileNotFoundError naming the file when a landmark zip is absent."""
    state, county, names = CITY_COUSUB[city]
    layers = {}
    for layer, field in (("cousub", "NAME"), ("arealm", "FULLNAME")):
        base = f"tl_2024_{state}_{layer}"
        path = os.path.join(tiger_dir, base + ".zip")
        if not os.path.isfile(path):
            raise FileNotFoundError(f"missing TIGER landmark file: {path}. Run data/fetch_data.sh.")
        layers[layer] = read_areas(path, base, field)
    return Boundaries(layers["cousub"], layers["arealm"], county, names)
