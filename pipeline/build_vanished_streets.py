"""Vanished_Street_Builder (nyc-map task 6.8; Requirements 41.1-41.4, 41.7, 41.8, 54.1; design section 15.3).

`.venv/bin/python pipeline/build_vanished_streets.py`, offline, no network.

Reads the Block_Rule (`data/ref/manhattan_block_rule.json`) with its `intersections`, the TIGER 2024 Manhattan edges
and featnames, the committed Manhattan outlines and the Alias_Table. For each numbered-street block of a rule (the
stretch of one street between two consecutive avenues):

1. Corners: from `intersections`; a missing corner is the crossing of the straight line through the street's two
   nearest existing corners (nearest in the rule's avenue order) with the avenue's TIGER line. When the street has
   fewer than two corners of its own (the whole street is gone), the corner is interpolated by street number between
   the nearest existing corners of the streets below and above it at the same avenue, at most GRID_SPAN (4) numbers
   apart. A block with a corner that cannot be made is reported `corner_unresolved` and drawn nowhere.
2. The block is a Vanished_Street when no TIGER 2024 edge of the street's Street_Key (FULLNAME or any featnames name)
   lies within VANISHED_EDGE_M (20 m) of the block midpoint, and the boundary of an outline whose Sides name the
   street (the outline builder's Side matcher, with the Alias_Table) lies within SIDE_NEAR_M (30 m) of the block's
   middle half (the points from 25 % to 75 % of its length). The middle half keeps an outline that only touches
   the block at an avenue corner from counting, so a street that ends at an avenue in 1950 is not continued
   across a superblock that was already there (Stuyvesant Town, ED 31-949).
3. Consecutive vanished blocks of one street are merged into one line. The public file `vanished.<sha8>.json` keeps
   `n` (the 1950 name in Display form, "W 63rd St") and `e` (the sorted ED ids of the outlines of step 2); the server
   copy `data/ref/vanished_streets.json` adds `from` and `to`, the avenue names at the ends.
4. A Side that names a typed street with no TIGER edge and is not a numbered Block_Rule street is reported
   `no_geometry_source` (Q31), with no line.

Report: `tests/results/tmp/vanished-streets-report.json`, with every line touching the San Juan Hill Showcase_EDs
(31-323 to 31-345) for the checkpoint review (Q32). Limit: 20 KB gzip (Req 54.1). Exit codes as map_data.run.
"""
import argparse, json, math, os, sys
from collections import defaultdict
from typing import NamedTuple

import block_rule
import map_data
import street_key
import street_name_table as SNT
from build_outlines import _compatible
from build_street_labels import read_aliases, read_outlines, read_tiger, SideMatcher
from lib import DATA, REPO, RESULTS, TIGER_DIR
from map_data import CheckFailed, MissingInput

VANISHED_EDGE_M = 20.0
SIDE_NEAR_M = 30.0
SIMPLIFY_M = 2.0
SAN_JUAN_HILL = ("31-323", "31-345")
STUYVESANT_TOWN = "31-949"
SERVER_PATH = os.path.join(DATA, "ref", "vanished_streets.json")
REPORT_PATH = os.path.join(RESULTS, "tmp", "vanished-streets-report.json")
GRID_DEG = 0.005
GRID_SPAN = 4      # street numbers between the corners a grid corner is interpolated from


class Built(NamedTuple):
    public: dict    # FeatureCollection of the Vanished_Street_Set
    server: dict    # {"lines": [...]} server copy
    report: dict


# ---------- geometry (local metres) ----------
def _m(p, lat0):
    """(x, y) metres of a (lon, lat) point in an equirectangular frame at lat0."""
    return (p[0] * 111320.0 * math.cos(math.radians(lat0)), p[1] * 110540.0)


def _seg_dist(p, a, b):
    """Distance from point p to segment a-b, all (x, y) metres."""
    dx, dy = b[0] - a[0], b[1] - a[1]
    L = dx * dx + dy * dy
    t = 0.0 if L == 0 else max(0.0, min(1.0, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L))
    return math.hypot(a[0] + t * dx - p[0], a[1] + t * dy - p[1])


def _segs_cross(a, b, c, d):
    def orient(p, q, r):
        v = (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0])
        return (v > 0) - (v < 0)
    o1, o2, o3, o4 = orient(a, b, c), orient(a, b, d), orient(c, d, a), orient(c, d, b)
    return o1 != o2 and o3 != o4


def _seg_seg_dist(a, b, c, d):
    if _segs_cross(a, b, c, d):
        return 0.0
    return min(_seg_dist(a, c, d), _seg_dist(b, c, d), _seg_dist(c, a, b), _seg_dist(d, a, b))


def point_line_m(p, line):
    """Ground distance (m) from a (lon, lat) point to a polyline of (lon, lat) points."""
    lat0 = p[1]
    q = _m(p, lat0)
    pts = [_m(c, lat0) for c in line]
    if len(pts) == 1:
        return math.hypot(pts[0][0] - q[0], pts[0][1] - q[1])
    return min(_seg_dist(q, pts[i], pts[i + 1]) for i in range(len(pts) - 1))


def segment_ring_m(a, b, ring_lonlat):
    """Ground distance (m) from the segment a-b to a closed ring, all (lon, lat)."""
    lat0 = (a[1] + b[1]) / 2
    pa, pb = _m(a, lat0), _m(b, lat0)
    pts = [_m(c, lat0) for c in ring_lonlat]
    return min(_seg_seg_dist(pa, pb, pts[i], pts[i + 1]) for i in range(len(pts) - 1))


def line_crossing(p1, p2, line):
    """Crossings of the infinite line through p1, p2 with the segments of a polyline (all (lon, lat)), as (lon, lat)
    points, nearest to p2 first (p2 is the existing corner nearest the missing one)."""
    lat0 = p2[1]
    a, b = _m(p1, lat0), _m(p2, lat0)
    dx, dy = b[0] - a[0], b[1] - a[1]
    if dx == dy == 0:
        return []
    out = []
    kx = 111320.0 * math.cos(math.radians(lat0))
    for i in range(len(line) - 1):
        c, d = _m(line[i], lat0), _m(line[i + 1], lat0)
        ex, ey = d[0] - c[0], d[1] - c[1]
        den = dx * ey - dy * ex
        if den == 0:
            continue
        u = ((c[0] - a[0]) * dy - (c[1] - a[1]) * dx) / den  # position on c-d
        if 0.0 <= u <= 1.0:
            x, y = c[0] + u * ex, c[1] + u * ey
            out.append((math.hypot(x - b[0], y - b[1]), (x / kx, y / 110540.0)))
    out.sort()
    return [p for _, p in out]


def along(a, b, f):
    return (a[0] + f * (b[0] - a[0]), a[1] + f * (b[1] - a[1]))


# ---------- names ----------
def display_name(key):
    """'W 63rd St' from StreetKey('w', '63rd', 'st')."""
    return f"{key.dir.upper()} {key.core} St"


def _edge_keys(e, alt):
    names = {e.fullname} | set(alt.get(e.tlid, ()))
    return {k for k in (street_key.normalize(n) for n in names if n) if k is not None}


class EdgeIndex:
    """TIGER lines per (dir, core), for "an edge of this Street_Key within 20 m" and for the avenue lines."""

    def __init__(self, edges, alt):
        self.by = defaultdict(list)
        for e in edges:
            for k in _edge_keys(e, alt):
                self.by[(k.dir, k.core)].append((k, e.coords))

    def lines(self, keys):
        out = []
        for k in keys:
            out += [c for kk, c in self.by.get((k.dir, k.core), ()) if _compatible(k, kk)]
        return out

    def has_key(self, key):
        return bool(self.lines([key]))


class OutlineBoundaries:
    """The outline rings (as (lon, lat)) per ED, and which outlines' Sides name a street (SideMatcher per outline)."""

    def __init__(self, outlines, aliases):
        self.rings = defaultdict(list)
        self.sides = {}
        for o in outlines:
            self.sides.setdefault(o.ed, set()).update(o.sides)
            if o.rings:
                self.rings[o.ed] += [tuple((lon, lat) for lat, lon in r) for r in o.rings]
        self.aliases = aliases
        self._matchers = {}
        self._named = {}

    def _matcher(self, ed):
        m = self._matchers.get(ed)
        if m is None:
            from build_street_labels import Outline
            m = self._matchers[ed] = SideMatcher([Outline(ed, tuple(sorted(self.sides[ed])), ())], self.aliases)
        return m

    def naming(self, name):
        """Sorted EDs with a geometry whose Sides name `name`."""
        if name not in self._named:
            self._named[name] = sorted(ed for ed in self.sides if self.rings.get(ed) and self._matcher(ed)(name))
        return self._named[name]

    def near(self, ed, a, b, radius_m):
        return any(segment_ring_m(a, b, r) <= radius_m for r in self.rings[ed])


# ---------- the build ----------
def _avenue_order(blocks):
    """The rule's avenues in street order: the chain of its block pairs (first appearance if not a chain)."""
    order = []
    for blk in blocks:
        for av in blk["avenues"]:
            if av not in order:
                order.append(av)
    return order


def _corner(intersections, side, number, av):
    p = intersections.get(block_rule.intersection_key(block_rule.street_key_for(side, number), av))
    return None if p is None else (float(p[1]), float(p[0]))


def grid_corner(rule, number, av, intersections):
    """The corner of street `number` at avenue `av` interpolated by street number between the nearest existing
    corners of the same rule's streets below and above it at that avenue, at most GRID_SPAN numbers apart; None
    when either is missing. Used when the street has fewer than two corners of its own (a whole street gone)."""
    lo_n, hi_n = rule["streets"]
    below = next((n for n in range(number - 1, max(lo_n, number - GRID_SPAN) - 1, -1)
                  if _corner(intersections, rule["side"], n, av)), None)
    above = next((n for n in range(number + 1, min(hi_n, number + GRID_SPAN) + 1)
                  if _corner(intersections, rule["side"], n, av)), None)
    if below is None or above is None or above - below > GRID_SPAN:
        return None
    a, b = _corner(intersections, rule["side"], below, av), _corner(intersections, rule["side"], above, av)
    return along(a, b, (number - below) / (above - below))


def block_corners(rule, number, intersections, edges_ix):
    """({avenue: (lon, lat)}, {avenue: reason}) for one numbered street of a rule."""
    order = _avenue_order(rule["blocks"])
    have = {}
    for av in order:
        p = _corner(intersections, rule["side"], number, av)
        if p is not None:
            have[av] = p
    corners, unresolved = dict(have), {}
    for i, av in enumerate(order):
        if av in have:
            continue
        near = sorted((abs(i - j), j) for j, other in enumerate(order) if other in have)
        if len(near) < 2:
            g = grid_corner(rule, number, av, intersections)
            if g is None:
                unresolved[av] = ("corner_unresolved: fewer than two existing corners on the street and no "
                                  "corners of the neighbouring streets at this avenue")
            else:
                corners[av] = g
            continue
        p_far, p_near = have[order[near[1][1]]], have[order[near[0][1]]]
        hits = []
        for line in edges_ix.lines(block_rule.avenue_keys(av)):
            hits += line_crossing(p_far, p_near, line)
        if not hits:
            unresolved[av] = "corner_unresolved: the street's line does not cross the avenue's TIGER line"
            continue
        hits.sort(key=lambda q: (map_data.ground_m(q, p_near), q))
        corners[av] = hits[0]
    return corners, unresolved


def build(rule_doc, edges, alt, outlines, aliases):
    edges_ix = EdgeIndex(edges, alt)
    bounds = OutlineBoundaries(outlines, aliases)
    intersections = rule_doc.get("intersections", {})
    unresolved_report, vanished_blocks = [], defaultdict(list)
    seen_streets = set()
    for rule in sorted(rule_doc["rules"], key=lambda r: (r["side"], r["streets"])):
        lo, hi = rule["streets"]
        order = _avenue_order(rule["blocks"])
        for number in range(lo, hi + 1):
            key = block_rule.street_key_for(rule["side"], number)
            seen_streets.add((key.dir, key.core))
            name = display_name(key)
            corners, unresolved = block_corners(rule, number, intersections, edges_ix)
            street_lines = edges_ix.lines([key])
            for blk in rule["blocks"]:
                a_av, b_av = blk["avenues"]
                if a_av not in corners or b_av not in corners:
                    for av in (a_av, b_av):
                        if av in unresolved:
                            unresolved_report.append({"street": name, "block": [a_av, b_av], "avenue": av,
                                                      "reason": unresolved[av]})
                    continue
                a, b = corners[a_av], corners[b_av]
                mid = along(a, b, 0.5)
                if any(point_line_m(mid, line) <= VANISHED_EDGE_M for line in street_lines):
                    continue
                m1, m2 = along(a, b, 0.25), along(a, b, 0.75)
                eds = [ed for ed in bounds.naming(name) if bounds.near(ed, m1, m2, SIDE_NEAR_M)]
                if not eds:
                    continue
                # Orient every block of a street the same way (rule avenue order), for the merge below.
                ia, ib = order.index(a_av), order.index(b_av)
                if ia > ib:
                    a_av, b_av, a, b = b_av, a_av, b, a
                vanished_blocks[name].append((min(ia, ib), a_av, b_av, a, b, tuple(eds)))
    lines = []
    for name in sorted(vanished_blocks):
        run = None
        for _, a_av, b_av, a, b, eds in sorted(vanished_blocks[name], key=lambda t: (t[0], t[1])):
            if run is not None and run["to"] == a_av:
                run["coords"].append(b)
                run["to"] = b_av
                run["e"] |= set(eds)
            else:
                if run is not None:
                    lines.append(run)
                run = {"n": name, "from": a_av, "to": b_av, "coords": [a, b], "e": set(eds)}
        if run is not None:
            lines.append(run)
    features, server_lines = [], []
    for ln in lines:
        coords = map_data.simplify_line(ln["coords"], SIMPLIFY_M)
        e = sorted(ln["e"])
        features.append({"type": "Feature", "properties": {"e": e, "n": ln["n"]},
                         "geometry": {"type": "LineString", "coordinates": coords}})
        server_lines.append({"coordinates": coords, "e": e, "from": ln["from"], "n": ln["n"], "to": ln["to"]})
    features.sort(key=lambda f: (f["properties"]["n"], f["geometry"]["coordinates"]))
    server_lines.sort(key=lambda s: (s["n"], s["coordinates"]))

    # Sides naming a typed street that TIGER does not have and the Block_Rule does not number (Q31).
    no_geo = defaultdict(set)
    for ed, sides in bounds.sides.items():
        for s in sides:
            k = SNT.side_key(s)
            if k is None or not k.type or (k.dir, k.core) in seen_streets or edges_ix.has_key(k):
                continue
            no_geo[street_key.format(k)].add(ed)
    lo, hi = SAN_JUAN_HILL
    sjh = [s for s in server_lines if any(_ed_between(ed, lo, hi) for ed in s["e"])]
    report = {
        "counts": {"lines": len(server_lines), "corner_unresolved": len(unresolved_report),
                   "no_geometry_source": len(no_geo), "san_juan_hill_lines": len(sjh)},
        "corner_unresolved": sorted(unresolved_report, key=lambda r: (r["street"], r["block"], r["avenue"])),
        "no_geometry_source": [{"street": k, "eds": sorted(v), "reason": "no_geometry_source"}
                               for k, v in sorted(no_geo.items())],
        "san_juan_hill": [{"n": s["n"], "from": s["from"], "to": s["to"], "e": s["e"]} for s in sjh],
        "lines": [{"n": s["n"], "from": s["from"], "to": s["to"], "e": s["e"]} for s in server_lines],
    }
    return Built({"type": "FeatureCollection", "features": features}, {"lines": server_lines}, report)


def _ed_between(ed, lo, hi):
    def num(x):
        d, n = x.split("-")
        return (int(d), int(n))
    try:
        return num(lo) <= num(ed) <= num(hi)
    except (ValueError, AttributeError):
        return False


def check_chars(public):
    bad = [f["properties"]["n"] for f in public["features"] if not SNT.label_chars_ok(f["properties"]["n"])]
    if bad:
        raise CheckFailed(f"label text outside U+0020-U+00FF: {', '.join(sorted(bad))}")


# ---------- main ----------
def run_build(argv=None):
    ap = argparse.ArgumentParser(description="Build the Vanished_Street_Set (Req 41).")
    ap.add_argument("--tiger-dir", default=TIGER_DIR)
    ap.add_argument("--rule", default=block_rule.RULE_PATH)
    ap.add_argument("--outlines", default=SNT.OUTLINES_PATH)
    ap.add_argument("--aliases", default=SNT.ALIASES_PATH)
    ap.add_argument("--out-dir", default=map_data.OUT_DIR)
    ap.add_argument("--manifest", default=map_data.MANIFEST)
    ap.add_argument("--server-out", default=SERVER_PATH)
    ap.add_argument("--report", default=REPORT_PATH)
    args = ap.parse_args(argv)

    if not os.path.isfile(args.rule):
        raise MissingInput(f"missing: {args.rule} (the Block_Rule)")
    try:
        rule_doc = block_rule.load(args.rule)
    except block_rule.BlockRuleError as e:
        raise CheckFailed(str(e))
    edges, alt = read_tiger(args.tiger_dir)
    outlines = read_outlines(args.outlines)
    aliases = read_aliases(args.aliases)
    built = build(rule_doc, edges, alt, outlines, aliases)
    check_chars(built.public)
    data = {"vanished": map_data.data_bytes(built.public)}
    map_data.check_gzip_limits(data)

    names = map_data.write_sets(data, args.out_dir, args.manifest)
    os.makedirs(os.path.dirname(args.server_out), exist_ok=True)
    map_data._write_atomic(args.server_out, map_data.data_bytes(built.server) + b"\n")
    report = dict(built.report)
    report["file"] = {"file": names["vanished"], "bytes": len(data["vanished"]),
                      "gzip_bytes": map_data.gzip_size(data["vanished"]), "gzip_limit": map_data.GZIP_LIMITS["vanished"]}
    os.makedirs(os.path.dirname(args.report), exist_ok=True)
    with open(args.report, "w", encoding="utf-8") as fh:
        json.dump(report, fh, sort_keys=True, indent=1, ensure_ascii=False)
        fh.write("\n")
    c, f = report["counts"], report["file"]
    print(f"vanished streets: {c['lines']} lines ({c['san_juan_hill_lines']} in San Juan Hill), "
          f"{c['corner_unresolved']} corner_unresolved, {c['no_geometry_source']} no_geometry_source; "
          f"{f['file']} {f['bytes']} B, {f['gzip_bytes']} B gzip (limit {f['gzip_limit']})")
    print(f"report: {os.path.relpath(args.report, REPO)}")


def main(argv=None):
    return map_data.run(run_build, argv)


if __name__ == "__main__":
    sys.exit(main())
