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
import requests
from resolver import TYPES, DIRS, same, city_index, UA
from tiger_test import read_shp, read_dbf, TIGER, COUNTY
from lib import find_ed

RADIUS = {"Manhattan": 900, "Boston": 2500, "Chicago": 1500, "Detroit": 1500}
NEAR = {"Manhattan": 350, "Boston": 1500, "Chicago": 900, "Detroit": 900}
ALIASES = {"Manhattan": {("", "4th", "ave"): [("", "park", "ave")], ("", "6th", "ave"): [("", "avenue of the americas", "")]}}
DIRMAP = {"north": "n", "south": "s", "east": "e", "west": "w", "northeast": "ne", "northwest": "nw",
          "southeast": "se", "southwest": "sw"}


def nd(name):
    """(dir, core, type): 'W. 103rd' -> ('w','103rd',''), 'S Huntington Ave' -> ('s','huntington','ave')."""
    s = name.lower().replace("saint ", "st ")
    s = re.sub(r"[^a-z0-9 ]", " ", s)
    toks = s.split()
    out = []
    for t in toks:
        if out and out[-1] in {"n", "s"} and t in {"e", "w"}:
            out[-1] += t
        else:
            out.append(t)
    toks = out
    typ, d = "", ""
    changed = True
    while changed and len(toks) > 1:
        changed = False
        if toks[-1] in DIRS:
            toks.pop(); changed = True
        elif toks[-1] in TYPES:
            t_ = TYPES[toks.pop()]; typ = typ or t_; changed = True
    if len(toks) > 1 and toks[0] in DIRS:
        d = DIRMAP.get(toks[0], toks[0]); toks.pop(0)
    return d, " ".join(toks), typ


# ---------- network ----------
def load(county):
    base = f"tl_2024_{county}_edges"
    r = read_shp(os.path.join(TIGER, base + ".zip"), base)
    fields = [f[0] for f in r.fields[1:]]
    alt = defaultdict(set)
    fb = f"tl_2024_{county}_featnames"
    fr = read_dbf(os.path.join(TIGER, fb + ".zip"), fb)
    ff = [f[0] for f in fr.fields[1:]]
    for rec in fr.iterRecords():
        d = dict(zip(ff, rec))
        if d.get("FULLNAME"):
            alt[d["TLID"]].add(d["FULLNAME"])
    nodes = set()
    idx = defaultdict(set)
    for sr in r.iterShapeRecords():
        d = dict(zip(fields, sr.record))
        m = d.get("MTFCC", "")
        ids = [(round(y, 6), round(x, 6)) for (x, y) in sr.shape.points]
        nodes.update(ids)
        if m.startswith("R"):
            idx["__rail__"].update(ids)
        if m.startswith("H"):
            idx["__river__"].update(ids)
        if m[:1] in "SRH":
            for nm in set(alt.get(d["TLID"], ())) | ({d["FULLNAME"]} if d.get("FULLNAME") else set()):
                idx[nd(nm)].update(ids)
    return nodes, idx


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
HN = re.compile(r"\b(from|to)\s+and\s+(?:including|excluding)\s+dwelling\s+at\s+house\s+number\s+(\d+[A-Za-z]?)", re.I)


def parse_sides(desc):
    m = re.search(r"Bounded by(.*?)(This Enumeration|$)", desc, re.S | re.I)
    if not m:
        return None
    seq = []
    for side in m.group(1).split(";"):
        for seg in side.split(","):
            raw = seg.strip()
            if not raw:
                continue
            hns = {k.lower(): v for k, v in HN.findall(raw)}
            name = HN.sub("", raw)
            name = re.sub(r"\b(north|south|east|west)\s*$", "", name.strip(), flags=re.I) if hns else name
            name = re.sub(r"\s+(to|from)\s+and\s+(including|excluding).*$", "", name, flags=re.I).strip().rstrip(".").strip()
            d, c, t = nd(name)
            if not c or c in DIRS or c in {"n w", "n e", "s w", "s e"}:
                continue
            if seq and nd(seq[-1]["name"]) == (d, c, t) and not hns:
                continue
            seq.append({"name": name, "from": hns.get("from"), "to": hns.get("to")})
    if len(seq) > 2 and nd(seq[0]["name"]) == nd(seq[-1]["name"]) and not (seq[0]["from"] or seq[-1]["to"]):
        seq.pop()
    return seq


# ---------- geocoding ----------
from lib import FIXTURES
GCACHE_PATH = os.path.join(FIXTURES, "geocode_cache.json")
GCACHE = json.load(open(GCACHE_PATH)) if os.path.exists(GCACHE_PATH) else {}


def geocode_all(addr):
    if addr in GCACHE:
        return GCACHE[addr]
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
    GCACHE[addr] = out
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
        seq = parse_sides(find_ed(state, ed)[1]["description"])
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
        json.dump(GCACHE, open(GCACHE_PATH, "w"))
    json.dump(out, open(sys.argv[2], "w"), indent=1)
    for city in sorted({t[2] for t in targets}):
        rs = [r for r, t in zip(out, targets) if t[2] == city]
        g = [r for r in rs if "hit" in r]; h = [r for r in g if r["hit"]]
        print(f"{city}: {len(rs)} addresses | right district in candidates {len(h)} "
              f"(alone {sum(1 for r in h if r['n_cands']==1)}, <=3 {sum(1 for r in h if r['n_cands']<=3)}) | "
              f"exact-outline hits {sum(1 for r in g if r['hit_exact'])} | no candidates {sum(1 for r in g if r['n_cands']==0)}")
