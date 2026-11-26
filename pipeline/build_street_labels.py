"""Street_Label_Builder. Spec: .kiro/specs/nyc-map/design.md section 15.2; Requirements 38.4, 38.5, 38.6, 38.9,
39.1, 39.2, 39.3, 44.1.

usage: .venv/bin/python pipeline/build_street_labels.py

Reads only committed files and the TIGER 2024 Manhattan files of `data/tiger/` (no network, Req 38.9):
`tl_2024_36061_edges.zip` and `..._featnames.zip`, `data/outlines/manhattan.geojson`, `data/ref/aliases.json` and
the Street_Name_Table `data/ref/street_names_1950.json` (checked by `street_name_table.load()` first, Req 38.2).

1. Select edges of MTFCC S1100, S1200 or S1400 with a non-empty FULLNAME, minus `exclude` names. Ramps, service
   drives, walkways, paths and unnamed edges are never read (Req 38.5).
2. Label_Eligible per edge, first reason that holds: `side_match` (the FULLNAME's or Display_Name's Street_Key matches
   a Side of a Manhattan outline under the Side matcher, or an Alias_Table name whose other name does); `rename` (the
   FULLNAME is the `today` of a `renames` entry); `inside_outlines` (the edge's half-length point lies inside an
   outline, `polygon.contains` with no tolerance over a grid index). Other edges are dropped (A13).
3. Display_Name = the `display` entry, else the FULLNAME. Name_1950 = the `name_1950` of the `renames` entry whose
   `today` is the FULLNAME and whose stretch holds the edge (`extent` null: the whole street), else the
   Display_Name. Today_Name = that entry's `today_label` when not null, else the Display_Name. The Alias_Table is used
   only for eligibility, never for a name (Req 38.4).
   An `extent` {from, to} is a stretch: each corner is the TIGER node the `today` street shares with an edge named
   `from` (or `to`) in its FULLNAME or featnames (`corners.intersection_corner`), or with no shared node the street
   node within 15 m of one (`corners.closest_pair`, `corners.BOUNDARY_M`); the stretch is the shortest walk on the
   `today` street's edges between the two corners, plus the parallel carriageways that leave and rejoin that walk
   between the corners. An unresolved corner, a corner pair with no walk, or two entries whose stretches share an
   edge fail the build, naming the entry.
4. Class `avenue` when the FULLNAME, the Display_Name or the Name_1950 has street type ave, blvd or dr, is Broadway,
   Bowery or Park Row, or has the Street_Key of a `major` name; else `street`.
5. Runs: edges of one (Name_1950, Today_Name, class) joined at shared TIGER nodes (TNIDF, TNIDT) into maximal
   LineStrings, walks starting at the lowest node id; simplified on the ground at 8 m (Avenue_Label_Set) or 2 m
   (Street_Label_Set), 5 decimals (Req 39.2).
6. Writes `app/public/map-data/avenues.<sha8>.json` (the avenue runs) and `streets.<sha8>.json` (every run), each a
   FeatureCollection whose features hold only `n`, `t` (only when it differs from `n`) and `c` (Req 39.1), merged
   into `dataManifest.json`; the server copy `data/ref/rename_extents.json` (each `renames` entry's `today`
   Street_Key, `name_1950` and stretch at 8 m, Req 44.1); and the report
   `tests/results/tmp/street-labels-report.json` (Req 38.6). Every check runs before anything is written: a set over
   its gzip limit (40 KB, 200 KB) or a label character outside U+0020 to U+00FF exits 1 with nothing written
   (Req 39.3, 38.9).

Output bytes are a pure function of the inputs: input order does not matter (edges are sorted by TLID, nodes and
features are sorted), keys are sorted and there is no timestamp (Req 38.8).

Exit codes follow `map_data.py`: 0 ok; 1 a failed check or limit, nothing written; 2 a missing input.
"""
import argparse, heapq, io, json, math, os, sys, zipfile
from collections import defaultdict
from typing import NamedTuple, Optional

import corners
import map_data
import polygon
import ref_data
import street_key
import street_name_table as SNT
from build_outlines import _compatible, FETCH_HINT
from landmarks import zip_problem
from lib import DATA, REPO, RESULTS, TIGER_DIR
from map_data import CheckFailed, MissingInput

COUNTY = SNT.COUNTY
LABEL_MTFCC = ("S1100", "S1200", "S1400")
REASONS = ("side_match", "rename", "inside_outlines")
AVENUE_TYPES = ("ave", "blvd", "dr")
AVENUE_NAMES = frozenset({street_key.StreetKey("", "broadway", ""), street_key.StreetKey("", "bowery", ""),
                          street_key.StreetKey("", "park row", "")})
TOL_M = {"avenues": 8.0, "streets": 2.0}
EXTENT_TOL_M = 8.0
GRID_DEG = 0.005

EXTENTS_PATH = os.path.join(DATA, "ref", "rename_extents.json")
REPORT_PATH = os.path.join(RESULTS, "tmp", "street-labels-report.json")


class Edge(NamedTuple):
    tlid: int
    mtfcc: str
    fullname: str
    tnidf: int
    tnidt: int
    coords: tuple   # ((lon, lat), ...) from TNIDF to TNIDT


class Outline(NamedTuple):
    ed: str
    sides: tuple
    rings: tuple    # (outer, *holes), each ((lat, lon), ...) for polygon.contains; () when no geometry


class Built(NamedTuple):
    sets: dict      # {"avenues": FeatureCollection, "streets": FeatureCollection}
    extents: dict   # the rename_extents.json object
    report: dict


# ---------- reading ----------
def read_tiger(tiger_dir=TIGER_DIR):
    """(edges, alt_names): every edge of the Manhattan edges file (all MTFCC, so cross streets of an extent can be
    any feature) and {tlid: frozenset of featnames FULLNAMEs}."""
    import tiger_test
    files = {}
    problems = []
    for kind, exts in (("edges", (".shp", ".shx", ".dbf")), ("featnames", (".dbf",))):
        base = f"tl_2024_{COUNTY}_{kind}"
        path = os.path.join(tiger_dir, base + ".zip")
        p = zip_problem(path, base, exts)
        if p:
            problems.append(p)
        files[kind] = (path, base)
    if problems:
        raise MissingInput("; ".join(problems) + ". " + FETCH_HINT)
    r = tiger_test.read_shp(*files["edges"])
    fields = [f[0] for f in r.fields[1:]]
    edges = []
    for sr in r.iterShapeRecords():
        d = dict(zip(fields, sr.record))
        full = d.get("FULLNAME")
        edges.append(Edge(int(d["TLID"]), str(d.get("MTFCC") or ""), full if isinstance(full, str) else "",
                          int(d["TNIDF"]), int(d["TNIDT"]), tuple((float(x), float(y)) for x, y in sr.shape.points)))
    fr = tiger_test.read_dbf(*files["featnames"])
    ff = [f[0] for f in fr.fields[1:]]
    alt = defaultdict(set)
    for rec in fr.iterRecords():
        d = dict(zip(ff, rec))
        if isinstance(d.get("FULLNAME"), str) and d["FULLNAME"].strip():
            alt[int(d["TLID"])].add(d["FULLNAME"])
    return edges, {k: frozenset(v) for k, v in alt.items()}


def outlines_from_geojson(fc):
    out = []
    for f in fc.get("features", ()):
        props = f.get("properties") or {}
        g = f.get("geometry")
        polys = []
        if g and g.get("type") == "Polygon":
            polys = [g["coordinates"]]
        elif g and g.get("type") == "MultiPolygon":
            polys = g["coordinates"]
        sides = tuple(s for s in props.get("sides") or () if isinstance(s, str))
        if not polys:
            out.append(Outline(str(props.get("ed")), sides, ()))
        for poly in polys:
            rings = tuple(tuple((float(y), float(x)) for x, y in ring) for ring in poly)
            out.append(Outline(str(props.get("ed")), sides, rings))
    return out


def read_outlines(path=SNT.OUTLINES_PATH):
    if not os.path.isfile(path):
        raise MissingInput(f"missing: {path} (the committed Manhattan outlines)")
    with open(path, encoding="utf-8") as fh:
        return outlines_from_geojson(json.load(fh))


def read_aliases(path=SNT.ALIASES_PATH, city="manhattan"):
    if not os.path.isfile(path):
        raise MissingInput(f"missing: {path} (the Alias_Table)")
    try:
        return list(ref_data.load_aliases(path).get(city, []))
    except ref_data.AliasTableError as e:
        raise CheckFailed(str(e))


# ---------- geometry ----------
def _xy(lon, lat, lat0):
    return (lon * 111320.0 * math.cos(math.radians(lat0)), lat * 110540.0)


def line_length_m(coords):
    return sum(map_data.ground_m(coords[i], coords[i + 1]) for i in range(len(coords) - 1))


def half_point(coords):
    """The point at half the ground length of a line, as (lon, lat)."""
    if len(coords) == 1:
        return coords[0]
    segs = [map_data.ground_m(coords[i], coords[i + 1]) for i in range(len(coords) - 1)]
    half = sum(segs) / 2
    for i, s in enumerate(segs):
        if half <= s or i == len(segs) - 1:
            f = 0.0 if s == 0 else min(1.0, half / s)
            (x1, y1), (x2, y2) = coords[i], coords[i + 1]
            return (x1 + f * (x2 - x1), y1 + f * (y2 - y1))
        half -= s
    return coords[-1]


class OutlineIndex:
    """Point-in-outline over a grid of GRID_DEG cells: polygon.contains (tolerance 0) on the outer ring, and not
    inside a hole."""

    def __init__(self, outlines):
        self.polys = [o.rings for o in outlines if o.rings]
        self.grid = defaultdict(list)
        for i, rings in enumerate(self.polys):
            lats = [p[0] for p in rings[0]]
            lons = [p[1] for p in rings[0]]
            for gy in range(math.floor(min(lats) / GRID_DEG), math.floor(max(lats) / GRID_DEG) + 1):
                for gx in range(math.floor(min(lons) / GRID_DEG), math.floor(max(lons) / GRID_DEG) + 1):
                    self.grid[(gy, gx)].append(i)

    def contains(self, lon, lat):
        for i in self.grid.get((math.floor(lat / GRID_DEG), math.floor(lon / GRID_DEG)), ()):
            rings = self.polys[i]
            if _inside(rings[0], lat, lon) and not any(_inside(h, lat, lon) for h in rings[1:]):
                return True
        return False


def _inside(ring, lat, lon):
    pts = list(ring[:-1]) if len(ring) > 1 and ring[0] == ring[-1] else list(ring)
    if len(pts) < 3:
        return False
    return polygon.contains(pts, lat, lon, tol_m=0)[0]


# ---------- names ----------
def _key(name):
    return SNT.side_key(name)


class SideMatcher:
    """A name matches when its Street_Key is compatible (build_outlines._compatible) with a Side's, or with an
    Alias_Table name whose other name matches a Side."""

    def __init__(self, outlines, aliases):
        self.by = defaultdict(set)
        for o in outlines:
            for s in o.sides:
                k = _key(s)
                if k is not None:
                    self.by[(k.dir, k.core)].add(k)
        self.aliases = [(a.old_key, a.new_key) for a in aliases if a.new_key is not None]

    def side(self, k):
        return k is not None and any(_compatible(k, s) for s in self.by.get((k.dir, k.core), ()))

    def __call__(self, name):
        k = _key(name)
        if k is None:
            return False
        if self.side(k):
            return True
        return any((_compatible(k, new) and self.side(old)) or (_compatible(k, old) and self.side(new))
                   for old, new in self.aliases)


def is_avenue(names, major_keys):
    for nm in names:
        k = street_key.normalize(nm)
        if k is None:
            continue
        if k.type in AVENUE_TYPES or k in AVENUE_NAMES or k in major_keys:
            return True
    return False


def label_chars_problems(features, set_name):
    out = []
    for i, f in enumerate(features):
        for field in ("n", "t"):
            v = f["properties"].get(field)
            if v is not None and not SNT.label_chars_ok(v):
                bad = sorted({f"U+{ord(c):04X}" for c in v if not SNT.label_chars_ok(c)})
                out.append(f"{set_name} feature {i} {field} {v!r} holds {', '.join(bad)} (outside U+0020 to U+00FF)")
    return out


# ---------- graph walks ----------
def _adjacency(edges):
    adj = defaultdict(list)
    for e in edges:
        adj[e.tnidf].append(e)
        if e.tnidt != e.tnidf:
            adj[e.tnidt].append(e)
        else:
            adj[e.tnidf].append(e)
    for n in adj:
        adj[n].sort(key=lambda e: e.tlid)
    return adj


def _oriented(e, start):
    return list(e.coords) if start == e.tnidf else list(reversed(e.coords))


def _other(e, node):
    return e.tnidt if node == e.tnidf else e.tnidf


def join_runs(edges):
    """Maximal LineStrings ([[lon, lat], ...]) of edges joined at shared TIGER nodes. Walks start at the lowest node
    id whose degree is not 2 (then, for closed loops, the lowest node id) and its lowest-TLID unused edge, and pass
    through nodes of degree 2. Independent of input order."""
    edges = sorted(set(edges), key=lambda e: e.tlid)
    adj = _adjacency(edges)
    used = set()
    runs = []

    def walk(start, e):
        coords = _oriented(e, start)
        used.add(e.tlid)
        cur = _other(e, start)
        while cur != start and len(adj[cur]) == 2:
            nxt = [x for x in adj[cur] if x.tlid not in used]
            if not nxt:
                break
            e = nxt[0]
            used.add(e.tlid)
            coords.extend(_oriented(e, cur)[1:])
            cur = _other(e, cur)
        return [[float(x), float(y)] for x, y in coords]

    nodes = sorted(adj)
    for only_ends in (True, False):
        for n in nodes:
            if only_ends and len(adj[n]) == 2:
                continue
            for e in adj[n]:
                if e.tlid not in used:
                    runs.append(walk(n, e))
    return runs


def _node_xy(edges):
    xy = {}
    for e in sorted(edges, key=lambda e: e.tlid):
        xy.setdefault(e.tnidf, (e.coords[0][1], e.coords[0][0]))
        xy.setdefault(e.tnidt, (e.coords[-1][1], e.coords[-1][0]))
    return xy


def corner_nodes(street_edges, cross_edges, node_xy):
    """The `today` street's TIGER nodes at its corner with a cross street: the shared nodes, else the street node
    within corners.BOUNDARY_M of a cross-street node. Empty when there is none."""
    a = {n for e in street_edges for n in (e.tnidf, e.tnidt)}
    b = {n for e in cross_edges for n in (e.tnidf, e.tnidt)}
    c = corners.intersection_corner(a, b, node_xy)
    if c.tnid is not None:
        return (c.tnid,)
    if c.candidates:
        return tuple(c.candidates)
    near = corners.closest_pair(a, b, node_xy, corners.BOUNDARY_M)
    return (near[1],) if near else ()


def stretch_edges(street_edges, from_nodes, to_nodes):
    """TLIDs of the stretch between the corners: the shortest walk (ground length; ties by node id) from any
    `from` node to any `to` node, plus the edges of the street reachable from that walk's inner nodes without
    passing a corner node (parallel carriageways between the corners). None when no walk joins them."""
    adj = _adjacency(street_edges)
    lengths = {e.tlid: line_length_m(e.coords) for e in street_edges}
    dist, prev = {}, {}
    heap = [(0.0, n, (-1, -1)) for n in sorted(from_nodes) if n in adj]
    goal = set(to_nodes)
    end = None
    while heap:
        d, n, via = heapq.heappop(heap)
        if n in dist:
            continue
        dist[n], prev[n] = d, via
        if n in goal:
            end = n
            break
        for e in adj[n]:
            m = _other(e, n)
            if m not in dist:
                heapq.heappush(heap, (d + lengths[e.tlid], m, (e.tlid, n)))
    if end is None:
        return None
    path, inner, n = set(), set(), end
    while prev[n] != (-1, -1):
        tlid, p = prev[n]
        path.add(tlid)
        n = p
        if prev[n] != (-1, -1):
            inner.add(n)
    block = set(from_nodes) | set(to_nodes)
    covered, seen, stack = set(path), set(inner), sorted(inner)
    while stack:
        n = stack.pop()
        for e in adj[n]:
            covered.add(e.tlid)
            m = _other(e, n)
            if m not in seen and m not in block:
                seen.add(m)
                stack.append(m)
    return covered


# ---------- build ----------
def build(edges, alt_names, outlines, aliases, table, table_report=()):
    """Built(sets, extents, report) from in-memory inputs. Raises CheckFailed on an extent that cannot be placed, on
    two entries over one edge, or on a label character outside U+0020 to U+00FF. Gzip limits are checked by
    `check_and_encode()`."""
    edges = sorted(edges, key=lambda e: e.tlid)
    exclude = {e["tiger"]: e["reason"] for e in table["exclude"]}
    display = {e["tiger"]: e["display"] for e in table["display"]}
    major_keys = {k for k in (street_key.normalize(m) for m in table["major"]) if k is not None}
    renames = sorted(enumerate(table["renames"]), key=lambda ie: ie[0])
    rename_today = {e["today"] for _, e in renames}

    named = [e for e in edges if e.mtfcc in LABEL_MTFCC and e.fullname.strip()]
    excluded_edges = defaultdict(int)
    selected = []
    for e in named:
        if e.fullname in exclude:
            excluded_edges[e.fullname] += 1
        else:
            selected.append(e)

    # Stretches of the renames entries with an extent.
    by_name = defaultdict(list)
    for e in selected:
        by_name[e.fullname].append(e)
    node_xy = _node_xy(edges)
    names_of = defaultdict(set)
    for e in edges:
        if e.fullname:
            names_of[e.tlid].add(e.fullname)
        names_of[e.tlid] |= alt_names.get(e.tlid, frozenset())
    edges_named = defaultdict(list)
    for e in edges:
        for nm in names_of[e.tlid]:
            edges_named[nm].append(e)

    problems = []
    cover = {}            # tlid -> renames index
    entry_tlids = {}      # renames index -> sorted tlids
    entry_info = []
    for i, r in renames:
        street = by_name.get(r["today"], [])
        info = {"today": r["today"], "name_1950": r["name_1950"], "today_label": r["today_label"],
                "extent": r["extent"], "edges": 0}
        if r["extent"] is None:
            tl = {e.tlid for e in street}
        else:
            ends = []
            for side in ("from", "to"):
                cross = [e for e in edges_named.get(r["extent"][side], ()) if e.fullname != r["today"]]
                ends.append(corner_nodes(street, cross, node_xy))
            info["corner_nodes"] = {"from": list(ends[0]), "to": list(ends[1])}
            tl = None
            if not ends[0] or not ends[1]:
                missing = [s for s, n in zip(("from", "to"), ends) if not n]
                problems.append(f"renames[{i}] (today {r['today']!r}, name_1950 {r['name_1950']!r}): no corner of "
                                f"{r['today']!r} with " + " or ".join(repr(r['extent'][s]) for s in missing))
            else:
                tl = stretch_edges(street, ends[0], ends[1])
                if tl is None:
                    problems.append(f"renames[{i}] (today {r['today']!r}, name_1950 {r['name_1950']!r}): no walk on "
                                    f"{r['today']!r} between {r['extent']['from']!r} and {r['extent']['to']!r}")
            tl = tl or set()
        for t in sorted(tl):
            if t in cover and cover[t] != i:
                j = cover[t]
                problems.append(f"renames[{j}] (today {table['renames'][j]['today']!r}, name_1950 "
                                f"{table['renames'][j]['name_1950']!r}) and renames[{i}] (today {r['today']!r}, "
                                f"name_1950 {r['name_1950']!r}) both cover TIGER edge {t}")
            cover.setdefault(t, i)
        entry_tlids[i] = sorted(tl)
        info["edges"] = len(tl)
        entry_info.append(info)
    if problems:
        raise CheckFailed("; ".join(problems))

    # Eligibility, names and class per edge.
    sides = SideMatcher(outlines, aliases)
    index = OutlineIndex(outlines)
    side_cache = {}
    labelled = []     # (edge, reason, n, t, c)
    dropped = defaultdict(int)
    for e in selected:
        disp = display.get(e.fullname, e.fullname)
        if e.fullname not in side_cache:
            side_cache[e.fullname] = sides(e.fullname) or (disp != e.fullname and sides(disp))
        if side_cache[e.fullname]:
            reason = "side_match"
        elif e.fullname in rename_today:
            reason = "rename"
        elif index.contains(*half_point(e.coords)):
            reason = "inside_outlines"
        else:
            dropped[e.fullname] += 1
            continue
        i = cover.get(e.tlid)
        entry = table["renames"][i] if i is not None else None
        n = entry["name_1950"] if entry else disp
        today = entry["today_label"] if entry and entry["today_label"] is not None else disp
        c = "avenue" if is_avenue((e.fullname, disp, n), major_keys) else "street"
        labelled.append((e, reason, n, today if today != n else None, c))

    # Runs and features.
    groups = defaultdict(list)
    for e, _, n, t, c in labelled:
        groups[(n, t or "", c)].append(e)
    feats = {"avenues": [], "streets": []}
    dropped_short = 0
    for (n, t, c) in sorted(groups):
        for run in join_runs(groups[(n, t, c)]):
            props = {"n": n, "c": c}
            if t:
                props["t"] = t
            for set_name in ("avenues", "streets"):
                if set_name == "avenues" and c != "avenue":
                    continue
                line = map_data.simplify_line(run, TOL_M[set_name])
                if len(line) < 2:
                    if set_name == "streets":
                        dropped_short += 1
                    continue
                feats[set_name].append({"type": "Feature", "geometry": {"type": "LineString", "coordinates": line},
                                        "properties": dict(props)})
    for set_name in feats:
        feats[set_name].sort(key=lambda f: (f["properties"]["n"], f["properties"].get("t", ""),
                                            f["properties"]["c"], f["geometry"]["coordinates"]))
    char_problems = label_chars_problems(feats["avenues"], "avenues") + label_chars_problems(feats["streets"], "streets")
    if char_problems:
        raise CheckFailed("; ".join(char_problems))
    sets = {k: {"type": "FeatureCollection", "features": v} for k, v in feats.items()}

    # Server copy of the rename stretches (Req 44.1).
    by_tlid = {e.tlid: e for e in selected}
    ext_entries = []
    for i, r in renames:
        k = street_key.normalize(r["today"])
        lines = [map_data.simplify_line(run, EXTENT_TOL_M) for run in join_runs([by_tlid[t] for t in entry_tlids[i]])]
        ext_entries.append({"today": r["today"], "today_key": street_key.format(k) if k else None,
                            "name_1950": r["name_1950"], "stretch": sorted(l for l in lines if len(l) >= 2)})
    ext_entries.sort(key=lambda x: (x["today_key"] or "", x["name_1950"], x["stretch"]))
    extents = {"entries": ext_entries, "version": 1}

    report = _report(named, labelled, dropped, excluded_edges, exclude, entry_info, sets, table_report,
                     dropped_short)
    return Built(sets, extents, report)


def _report(named, labelled, dropped, excluded_edges, exclude, entry_info, sets, table_report, dropped_short):
    per = {}
    for e, reason, n, t, c in labelled:
        p = per.setdefault(e.fullname, {"name": e.fullname, "edges": 0, "reasons": defaultdict(int), "labels": {}})
        p["edges"] += 1
        p["reasons"][reason] += 1
        lk = (n, t or "", c)
        p["labels"][lk] = p["labels"].get(lk, 0) + 1
    names = []
    for nm in sorted(per):
        p = per[nm]
        names.append({"name": nm, "edges": p["edges"], "edges_dropped": dropped.get(nm, 0),
                      "reasons": dict(sorted(p["reasons"].items())),
                      "labels": [dict({"n": n, "c": c, "edges": k}, **({"t": t} if t else {}))
                                 for (n, t, c), k in sorted(p["labels"].items())]})
    edges_by_reason = {r: 0 for r in REASONS}
    names_by_reason = {r: 0 for r in REASONS}
    for e, reason, *_ in labelled:
        edges_by_reason[reason] += 1
    for x in names:
        names_by_reason[min(x["reasons"], key=REASONS.index)] += 1
    inside_only = [{"name": x["name"], "edges": x["edges"], "edges_dropped": x["edges_dropped"]}
                   for x in names if set(x["reasons"]) == {"inside_outlines"}]
    excluded = [{"name": nm, "edges": k, "reason": "exclude: " + exclude[nm]} for nm, k in excluded_edges.items()]
    excluded += [{"name": nm, "edges": k, "reason": "not_label_eligible: no Side match, no renames entry, and no "
                  "edge midpoint inside the 1950 outlines"} for nm, k in dropped.items() if nm not in per]
    excluded.sort(key=lambda x: x["name"])
    partly = [{"name": nm, "edges_dropped": k, "edges_labelled": per[nm]["edges"]}
              for nm, k in sorted(dropped.items()) if nm in per]
    return {
        "table": list(table_report) or ["ok"],
        "counts": {
            "edges_named_s1100_s1200_s1400": len(named),
            "edges_excluded_by_table": sum(excluded_edges.values()),
            "edges_not_eligible": sum(dropped.values()),
            "edges_labelled": len(labelled),
            "edges_by_reason": edges_by_reason,
            "names_labelled": len(names),
            "names_by_reason": names_by_reason,
            "names_excluded": len(excluded),
            "runs": {k: len(v["features"]) for k, v in sorted(sets.items())},
            "runs_dropped_shorter_than_rounding": dropped_short,
        },
        "labelled": names,
        "inside_outlines_only": inside_only,
        "partly_not_eligible": partly,
        "excluded": excluded,
        # Sorted, so the report does not depend on the order of the table entries (Property 26).
        "renames": sorted(entry_info, key=lambda i: json.dumps(i, sort_keys=True)),
    }


def check_and_encode(built):
    """{set: bytes} after the gzip limits of Req 39.3 (CheckFailed naming every set over)."""
    data = {k: map_data.data_bytes(v) for k, v in built.sets.items()}
    map_data.check_gzip_limits(data)
    return data


# ---------- main ----------
def run_build(argv=None):
    ap = argparse.ArgumentParser(description="Build the Avenue_Label_Set and the Street_Label_Set (Req 38, 39).")
    ap.add_argument("--tiger-dir", default=TIGER_DIR)
    ap.add_argument("--outlines", default=SNT.OUTLINES_PATH)
    ap.add_argument("--aliases", default=SNT.ALIASES_PATH)
    ap.add_argument("--table", default=SNT.TABLE_PATH)
    ap.add_argument("--out-dir", default=map_data.OUT_DIR)
    ap.add_argument("--manifest", default=map_data.MANIFEST)
    ap.add_argument("--extents-out", default=EXTENTS_PATH)
    ap.add_argument("--report", default=REPORT_PATH)
    args = ap.parse_args(argv)

    edges, alt = read_tiger(args.tiger_dir)
    outlines = read_outlines(args.outlines)
    aliases = read_aliases(args.aliases)
    tiger_names = frozenset({e.fullname for e in edges if e.fullname} | {n for s in alt.values() for n in s})
    inputs = SNT.Inputs(tiger_names, SNT.outline_side_keys(args.outlines), SNT.alias_keys(args.aliases))
    loaded = SNT.load(args.table, inputs=inputs)
    built = build(edges, alt, outlines, aliases, loaded.table, loaded.report)
    data = check_and_encode(built)

    names = map_data.write_sets(data, args.out_dir, args.manifest)
    os.makedirs(os.path.dirname(args.extents_out), exist_ok=True)
    map_data._write_atomic(args.extents_out, map_data.data_bytes(built.extents) + b"\n")
    report = dict(built.report)
    report["files"] = {k: {"file": names[k], "bytes": len(data[k]), "gzip_bytes": map_data.gzip_size(data[k]),
                           "gzip_limit": map_data.GZIP_LIMITS[k]} for k in sorted(data)}
    os.makedirs(os.path.dirname(args.report), exist_ok=True)
    with open(args.report, "w", encoding="utf-8") as fh:
        json.dump(report, fh, sort_keys=True, indent=1, ensure_ascii=False)
        fh.write("\n")
    c = report["counts"]
    print(f"street labels: {c['names_labelled']} names, {c['edges_labelled']} edges "
          f"({', '.join(f'{k} {v}' for k, v in c['edges_by_reason'].items())}); "
          + "; ".join(f"{k} {v['file']} {v['bytes']} B, {v['gzip_bytes']} B gzip (limit {v['gzip_limit']})"
                      for k, v in report["files"].items()))
    if loaded.report:
        print(f"note: {', '.join(loaded.report)}")
    print(f"report: {os.path.relpath(args.report, REPO)}")


def main(argv=None):
    return map_data.run(run_build, argv)


if __name__ == "__main__":
    sys.exit(main())
