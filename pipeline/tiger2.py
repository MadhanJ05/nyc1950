"""District-outline resolver v2 (offline TIGER + Census geocoder), fixing v1's failure causes:
 - direction-aware street matching (E 7th vs W 7th, Huntington vs S Huntington)
 - geocoder E/W flips rejected; all geocoder candidates tried (ambiguous Boston names)
 - NYC 'to and including dwelling at house number N' split points geocoded as corners
 - per-city rename aliases (4th Ave -> Park Ave S)
 - convex-hull fallback when a side can't be resolved (erased / renamed street), flagged approximate
usage: tiger2.py <targets.json> <out.json>
"""
import json, math, os, re, sys, time
from collections import defaultdict
from typing import NamedTuple, Optional
import requests
import street_key
from resolver import DIRS, same, city_index, UA
from tiger_test import read_shp, read_dbf, TIGER, COUNTY
from lib import find_ed

RADIUS = {"Manhattan": 900, "Boston": 2500, "Chicago": 1500, "Detroit": 1500}
NEAR = {"Manhattan": 350, "Boston": 1500, "Chicago": 900, "Detroit": 900}


def _alias(old, new):
    """Alias entry built by the normalizer, so keys and targets cannot drift from street_key.normalize()."""
    return tuple(street_key.normalize(old)), [tuple(street_key.normalize(new))]


ALIASES = {"Manhattan": dict([_alias("4th Ave", "Park Ave S"), _alias("6th Ave", "Avenue of the Americas")])}


def nd(name):
    """(dir, core, type): 'W. 103rd' -> ('w','103rd',''), 'S Huntington Ave' -> ('s','huntington','ave').
    Delegates to street_key.normalize(); an invalid name gives ('', '', '') (callers test for an empty core)."""
    k = street_key.normalize(name)
    return tuple(k) if k else ("", "", "")


# ---------- network ----------
# TIGER network index: design section 1.3, Requirement 3.
class Edge(NamedTuple):
    tnid_a: int          # TNIDF, node at the first shape point
    tnid_b: int          # TNIDT, node at the last shape point
    polyline: tuple      # ((lat, lon), ...) rounded to 6 dp


class LineEdge(NamedTuple):
    """A railroad or water edge. name_norm is the primary name; names also holds every featnames alternate."""
    tnid_a: int
    tnid_b: int
    polyline: tuple
    name_norm: str
    names: frozenset


def name_norm(name):
    """Name compared ignoring case and punctuation (Requirements 7.3, 7.4): 'N.Y. & Harlem R.R.' -> 'n y harlem r r'."""
    return " ".join(re.sub(r"[^a-z0-9]+", " ", (name or "").lower()).split())


class Network:
    """node_xy[tnid] -> (lat, lon); street[key] -> set[tnid]; edges[key] -> [Edge]; rail, water -> [LineEdge];
    street_line[key] -> set[tnid].
    `street` / `edges` hold S-class edges only. `street_line` holds the end nodes of R- and H-class edges whose
    name normalizes to a Street_Key with a street type (TIGER names the uptown Park Ave viaduct "Park Ave" and
    codes it R1011); street lookups merge it with `street`. Railroads and water named as such ("New York Central
    R.R.") are only in `rail` / `water` (Requirement 3.3).

    `nodes` and `idx` are the prototype's point-based index, kept so `nodes, idx = load(county)` and
    local() / street_nodes() / resolve() keep working unchanged."""

    def __init__(self):
        self.node_xy = {}
        self.street = defaultdict(set)
        self.edges = defaultdict(list)
        self.street_line = defaultdict(set)
        self.rail = []
        self.water = []
        self.nodes = set()
        self.idx = defaultdict(set)

    def __iter__(self):  # legacy unpacking: nodes, idx = load(county)
        return iter((self.nodes, self.idx))

    def street_lookup(self, name_or_key):
        """TIGER node IDs of the S-class edges under one Street_Key (exact key, no fuzzy fallback)."""
        k = name_or_key if isinstance(name_or_key, tuple) else street_key.normalize(name_or_key)
        return set(self.street.get(tuple(k), ())) if k else set()

    def _line_nodes(self, coll, name):
        n = name_norm(name)
        return {t for e in coll if not n or n in e.names for t in (e.tnid_a, e.tnid_b)}

    def rail_nodes(self, name=""):
        """Node IDs of railroad edges whose primary or alternate name equals `name`; all railroads when empty."""
        return self._line_nodes(self.rail, name)

    def water_nodes(self, name=""):
        """Node IDs of water edges whose primary or alternate name equals `name`; all water edges when empty."""
        return self._line_nodes(self.water, name)


def index_network(edge_rows, featname_rows):
    """Build a Network from TIGER rows. Pure, so tests can pass a small synthetic network.
    edge_rows: iterable of (record, points), record holding TLID, MTFCC, FULLNAME, TNIDF, TNIDT and
    points the shape's (x=lon, y=lat) pairs. featname_rows: iterable of records holding TLID and FULLNAME."""
    alt = defaultdict(set)
    for d in featname_rows:
        if d.get("FULLNAME"):
            alt[int(d["TLID"])].add(d["FULLNAME"])
    net = Network()
    for d, points in edge_rows:
        m = d.get("MTFCC") or ""
        poly = tuple((round(y, 6), round(x, 6)) for (x, y) in points)
        names = set(alt.get(int(d["TLID"]), ())) | ({d["FULLNAME"]} if d.get("FULLNAME") else set())
        # legacy point index, exactly as the prototype built it
        net.nodes.update(poly)
        if m.startswith("R"):
            net.idx["__rail__"].update(poly)
        if m.startswith("H"):
            net.idx["__river__"].update(poly)
        if m[:1] in "SRH":  # as in the prototype ('' matches too)
            for nm in names:
                net.idx[nd(nm)].update(poly)
        if not poly:
            continue
        a, b = int(d["TNIDF"]), int(d["TNIDT"])
        net.node_xy.setdefault(a, poly[0])
        net.node_xy.setdefault(b, poly[-1])
        if m.startswith("S"):
            keys = {tuple(k) for k in map(street_key.normalize, names) if k}
            for k in keys:
                net.street[k].update((a, b))
                net.edges[k].append(Edge(a, b, poly))
        elif m.startswith("R") or m.startswith("H"):
            e = LineEdge(a, b, poly, name_norm(d.get("FULLNAME")), frozenset(filter(None, map(name_norm, names))))
            (net.rail if m.startswith("R") else net.water).append(e)
            for k in {tuple(k) for k in map(street_key.normalize, names) if k and k.type}:
                net.street_line[k].update((a, b))
    return net


def load(county, tiger_dir=None):
    """Network for one county (36061 Manhattan, 25025 Suffolk) from the local TIGER edges and featnames zips."""
    tiger_dir = tiger_dir or TIGER
    base = f"tl_2024_{county}_edges"
    r = read_shp(os.path.join(tiger_dir, base + ".zip"), base)
    fields = [f[0] for f in r.fields[1:]]
    fb = f"tl_2024_{county}_featnames"
    fr = read_dbf(os.path.join(tiger_dir, fb + ".zip"), fb)
    ff = [f[0] for f in fr.fields[1:]]
    return index_network(((dict(zip(fields, sr.record)), sr.shape.points) for sr in r.iterShapeRecords()),
                         (dict(zip(ff, rec)) for rec in fr.iterRecords()))


def local(nodes, idx, lat, lon, radius):
    kx = 111320 * math.cos(math.radians(lat)); ky = 110540
    near = {k for k in nodes if abs((k[1] - lon) * kx) < radius and abs((k[0] - lat) * ky) < radius}
    out = {}
    for key, s in idx.items():
        t = s & near
        if t:
            out[key] = t
    return out


_SN = {}


def street_nodes(name, lidx, city):
    key = (id(lidx), name)
    if key in _SN:
        return _SN[key]
    _SN[key] = r = _street_nodes(name, lidx, city)
    return r


def _by_core(lidx):
    k = ("core", id(lidx))
    if k not in _SN:
        m = defaultdict(list)
        for kk in lidx:
            if isinstance(kk, tuple):
                m[kk[1]].append(kk)
        _SN[k] = m
    return _SN[k]


def _street_nodes(name, lidx, city):
    low = name.lower()
    if re.search(r"rail ?road|railway|\br\. ?r\b", low):
        return lidx.get("__rail__", set())
    if "river" in low or "creek" in low or "channel" in low:
        return lidx.get("__river__", set())
    d, c, t = nd(name)
    if not c:
        return set()
    bc = _by_core(lidx)
    keys = [(d, c, t)] + ALIASES.get(city, {}).get(("", c, t), [])
    best = set()
    for (d0, c0, t0) in keys:
        cand = bc.get(c0, [])
        if not cand and len(c0) >= 5 and not any(ch.isdigit() for ch in c0):
            cand = [kk for core, ks in bc.items() if core[:1] == c0[:1] and same((core, ""), (c0, "")) for kk in ks]
        cand = [kk for kk in cand if not (t0 and kk[2] and t0 != kk[2])]
        exact = set().union(*[lidx[kk] for kk in cand if kk[0] == d0]) if cand else set()
        anyd = set().union(*[lidx[kk] for kk in cand]) if cand else set()
        best |= exact if exact else anyd
    return best


# ---------- descriptions ----------
# Boundary_Parser: design section 1.1, Requirement 1.
HN = re.compile(r"\b(from|to)\s+and\s+(including|excluding)\s+dwelling\s+at\s+house\s+number\s+(\d+[A-Za-z]?)", re.I)
SPAN = re.compile(r"Bounded\s+by(.*?)(?:This\s+Enumeration|$)", re.S | re.I)
INSTITUTION = re.compile(r"\bcompris(?:ing|es)\b", re.I)
TRAIL_COMPASS = re.compile(r"(?:[\s.,]*\b(?:north|south|east|west)\b)+[\s.,]*$", re.I)


class ParseResult(NamedTuple):
    """sides: list of {name, from, to, from_kw, to_kw}; reason: a Reason_Code when there are no sides, else None."""
    sides: list
    reason: Optional[str]


def _no_text_reason(desc):
    """Reason_Code for a text without 'Bounded by' (Requirement 1.7 takes precedence over 1.6)."""
    return "institution_only" if INSTITUTION.search(desc) else "no_boundary_text"


def _segment(raw):
    """One comma segment -> Side dict, or None when it is empty or only a compass direction (Requirement 1.3)."""
    side = {"name": None, "from": None, "to": None, "from_kw": None, "to_kw": None}
    found = False
    for which, kw, n in HN.findall(raw):  # Requirement 1.2: N exactly as written plus the keyword pair
        which = which.lower()
        side[which], side[which + "_kw"] = n, kw.lower()
        found = True
    name = HN.sub("", raw).strip()
    if found:  # Requirement 1.2: drop the trailing compass word(s) that introduced the phrase
        name = TRAIL_COMPASS.sub("", name).strip()
    # an incomplete or misspelt phrase (no house number matched) is cut off, as in the prototype
    name = re.sub(r"\s+(to|from)\s+and\s+(including|excluding).*$", "", name, flags=re.I).strip().rstrip(".").strip()
    k = street_key.normalize(name)
    if not k or k.core in DIRS:  # DIRS covers north..west and the merged pairs 'n w' -> 'nw' etc.
        return None
    side["name"] = name
    return side


def _has_split(s):
    return bool(s["from"] or s["to"])


def parse_sides(desc):
    """Parse NARA Boundary_Text into ParseResult(sides, reason). Never raises."""
    if not isinstance(desc, str) or not desc.strip() or desc.strip().upper() in ("N/A", "VOID"):
        return ParseResult([], "no_boundary_text")  # none of these can name an institution (1.6)
    m = SPAN.search(desc)
    if not m:
        return ParseResult([], _no_text_reason(desc))
    seq = []
    for part in m.group(1).split(";"):
        for seg in part.split(","):
            s = _segment(seg.strip())
            if s is None:
                continue
            # Requirement 1.4: merge consecutive equal Street_Keys when neither has a Split_Point (keep the first)
            if seq and nd(seq[-1]["name"]) == nd(s["name"]) and not _has_split(seq[-1]) and not _has_split(s):
                continue
            seq.append(s)
    # Requirement 1.5: the closing side repeats the first
    if len(seq) > 2 and nd(seq[0]["name"]) == nd(seq[-1]["name"]) and not (seq[0]["from"] or seq[-1]["to"]):
        seq.pop()
    return ParseResult(seq, None if seq else "no_streets_parsed")


# ---------- geocoding ----------
# Adapter (task 2.8): corner lookups are read from the Corner_Cache, data/ref/corner_cache.json, converted
# back to the old match-list shape; the fixture addresses themselves come from the Geocode_Cache
# (tests/fixtures/geocode_cache.json, old or schema_version 2 shape) so every Census candidate is kept.
# GCACHE is keyed by corners.normalize_key(address).
import corners
from lib import FIXTURES
GCACHE_PATH = corners.CACHE_PATH
GEOCODE_CACHE_PATH = os.path.join(FIXTURES, "geocode_cache.json")
FIXTURE_FILES = ("resolver_addresses_nyc_boston.json", "resolver_addresses_round1.json")


def _fixture_keys():
    keys = set()
    for name in FIXTURE_FILES:
        p = os.path.join(FIXTURES, name)
        if os.path.exists(p):
            with open(p, encoding="utf-8") as f:
                keys.update(corners.normalize_key(f"{row[4]}, {row[5]}") for row in json.load(f))
    return keys


GCACHE = corners.legacy_view(GCACHE_PATH, GEOCODE_CACHE_PATH, _fixture_keys())
GCACHE_NEW = {}  # lookups fetched during this run (CLI only); merged into the Corner_Cache by save_gcache()


def save_gcache():
    """Add this run's new lookups to the Corner_Cache. Existing entries are never overwritten."""
    if not GCACHE_NEW:
        return
    entries = dict(corners.CornerCache.load(GCACHE_PATH).items())
    for k, ms in GCACHE_NEW.items():
        entries.setdefault(k, corners.from_legacy(k, ms))
    corners.write_cache(GCACHE_PATH, entries)


def geocode_all(addr):
    key = corners.normalize_key(addr)
    if key in GCACHE:
        return GCACHE[key]
    url = "https://geocoding.geo.census.gov/geocoder/locations/onelineaddress"
    ms = None
    for attempt in range(4):
        try:
            r = requests.get(url, params={"address": addr, "benchmark": "Public_AR_Current", "format": "json"},
                             headers=UA, timeout=30)
            ms = r.json()["result"]["addressMatches"]; break
        except Exception:
            time.sleep(3)
    if ms is None:
        return []
    out = [{"lat": m["coordinates"]["y"], "lon": m["coordinates"]["x"], "matched": m["matchedAddress"],
            "pre": (m["addressComponents"].get("preDirection") or "").lower()} for m in ms]
    GCACHE[key] = GCACHE_NEW[key] = out
    return out


def geocode_ok(addr):
    want = nd(re.sub(r"^\d+\S*\s+", "", addr.split(",")[0]))[0]
    ms = geocode_all(addr)
    return [m for m in ms if not want or not m["pre"] or m["pre"] == want]


def corner_point(hn, name, cityst):
    if not hn:
        return None
    ms = geocode_ok(f"{hn} {name}, {cityst}")
    return (ms[0]["lat"], ms[0]["lon"]) if ms else None


# ---------- geometry ----------
def build(seq, lidx, city, cityst, anchor):
    corners, approx, err = [], False, None
    n = len(seq)
    for i in range(n):
        a, b = seq[i], seq[(i + 1) % n]
        if n == 2 and i == 1 and not (a["to"] or b["from"]):
            break
        pts = list(street_nodes(a["name"], lidx, city) & street_nodes(b["name"], lidx, city)) if not (a["to"] or b["from"]) else []
        if pts:
            corners.append(pts)
            continue
        pa = corner_point(a["to"] or (a["from"] if not b["from"] else None), a["name"], cityst)
        pb = corner_point(b["from"] or (b["to"] if not a["to"] else None), b["name"], cityst)
        got = [p for p in (pa, pb) if p]
        if got:
            corners.extend([[p] for p in got])
        else:
            err = f"no corner {a['name']} x {b['name']}"
            approx = True
    if len(corners) < 3:
        return None, approx, err or "too few corners"
    # choose one point per corner nearest to running centroid of unique ones
    fixed = [c[0] if len(set(c)) == 1 else None for c in corners]
    for _ in range(3):
        known = [f for f in fixed if f] or [anchor]
        cy = sum(p[0] for p in known) / len(known); cx = sum(p[1] for p in known) / len(known)
        fixed = [f if (f and len(set(c)) == 1) else min(c, key=lambda q: (q[0] - cy) ** 2 + (q[1] - cx) ** 2)
                 for f, c in zip(fixed, corners)]
    if approx:
        fixed = hull(fixed)
    return fixed, approx, err


def hull(pts):
    pts = sorted(set(pts))
    if len(pts) < 3:
        return pts
    cross = lambda o, a, b: (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])
    lo, up = [], []
    for p in pts:
        while len(lo) >= 2 and cross(lo[-2], lo[-1], p) <= 0: lo.pop()
        lo.append(p)
    for p in reversed(pts):
        while len(up) >= 2 and cross(up[-2], up[-1], p) <= 0: up.pop()
        up.append(p)
    return lo[:-1] + up[:-1]


def inside(poly, lat, lon, tol=20):
    kx = 111320 * math.cos(math.radians(lat)); ky = 110540
    P = [((p[1] - lon) * kx, (p[0] - lat) * ky) for p in poly]
    ins = False
    for i in range(len(P)):
        (x1, y1), (x2, y2) = P[i], P[(i + 1) % len(P)]
        if (y1 > 0) != (y2 > 0) and 0 < x1 + (0 - y1) * (x2 - x1) / (y2 - y1):
            ins = not ins
    if ins:
        return True, 0.0
    d = min(seg(P[i], P[(i + 1) % len(P)]) for i in range(len(P)))
    return d <= tol, d


def seg(a, b):
    (x1, y1), (x2, y2) = a, b
    dx, dy = x2 - x1, y2 - y1
    t = max(0, min(1, -(x1 * dx + y1 * dy) / (dx * dx + dy * dy or 1)))
    return math.hypot(x1 + t * dx, y1 + t * dy)


def resolve(state, city, cityst, lat, lon, lidx, truth=None):
    kx = 111320 * math.cos(math.radians(lat)); ky = 110540
    near_m = NEAR.get(city, 900)
    exact, approx, tfail = [], [], None
    for ed, _ in city_index(state, city):
        seq = parse_sides(find_ed(state, ed)[1]["description"]).sides
        if not seq or any("limit" in s["name"].lower() for s in seq) and len(seq) < 4:
            if ed == truth: tfail = "no usable boundary text"
            continue
        sets = [street_nodes(s["name"], lidx, city) for s in seq]
        found = [s for s in sets if s]
        if len(found) < max(2, len(seq) - 1):
            if ed == truth: tfail = "streets not found: " + str([s["name"] for s, st in zip(seq, sets) if not st])
            continue
        # quick prefilter: some resolvable street within NEAR metres
        if not any(abs((p[1] - lon) * kx) < near_m and abs((p[0] - lat) * ky) < near_m for s in found for p in s):
            continue
        seq2 = [s for s, st in zip(seq, sets) if st]
        poly, is_approx, err = build(seq2, lidx, city, cityst, (lat, lon))
        is_approx = is_approx or len(seq2) < len(seq)
        if not poly:
            if ed == truth: tfail = err
            continue
        if is_approx:
            poly = hull(poly)
        ok, d = inside(poly, lat, lon, 20 if not is_approx else 60)
        if ok:
            (approx if is_approx else exact).append((round(d), ed))
    exact.sort(); approx.sort()
    return [e for _, e in exact], [e for _, e in approx], tfail


if __name__ == "__main__":
    targets = json.load(open(sys.argv[1]))
    nets, out = {}, []
    for tid, state, city, truth, addr, cityst in targets:
        if city not in nets:
            t0 = time.time(); nets[city] = load(COUNTY[city]); print(f"loaded {city} in {time.time()-t0:.1f}s", flush=True)
        nodes, idx = nets[city]
        t0 = time.time()
        ms = geocode_ok(f"{addr}, {cityst}")
        if not ms:
            out.append({"id": tid, "addr": addr, "truth": truth, "status": "no geocode"}); print(json.dumps(out[-1]), flush=True); continue
        per = []
        for m in ms[:3]:
            lidx = local(nodes, idx, m["lat"], m["lon"], RADIUS.get(city, 1500))
            ex, ap, tf = resolve(state, city, cityst, m["lat"], m["lon"], lidx, truth)
            per.append({"matched": m["matched"], "exact": ex, "approx": ap, "truth_fail": tf})
        exact = [e for p in per for e in p["exact"]]
        approx = [e for p in per for e in p["approx"] if e not in exact]
        cands = exact if exact else approx
        row = {"id": tid, "addr": addr, "truth": truth, "n_geocodes": len(ms), "matched": [p["matched"] for p in per],
               "exact": exact[:6], "approx": approx[:6], "hit_exact": truth in exact,
               "hit": truth in cands, "n_cands": len(cands), "method": "exact" if exact else ("approx" if approx else "none"),
               "truth_fail": per[0]["truth_fail"], "secs": round(time.time() - t0, 1)}
        out.append(row); print(json.dumps(row), flush=True)
        save_gcache()
    json.dump(out, open(sys.argv[2], "w"), indent=1)
    for city in sorted({t[2] for t in targets}):
        rs = [r for r, t in zip(out, targets) if t[2] == city]
        g = [r for r in rs if "hit" in r]; h = [r for r in g if r["hit"]]
        print(f"{city}: {len(rs)} addresses | right district in candidates {len(h)} "
              f"(alone {sum(1 for r in h if r['n_cands']==1)}, <=3 {sum(1 for r in h if r['n_cands']<=3)}) | "
              f"exact-outline hits {sum(1 for r in g if r['hit_exact'])} | no candidates {sum(1 for r in g if r['n_cands']==0)}")
