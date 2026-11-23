"""Prototype: rebuild 1950 district outlines from NARA's 'Bounded by' text + OpenStreetMap intersections,
then test which outlines contain the geocoded address."""
import json, math, os, re, sys, time
import requests
from resolver import norm, same, geocode, city_index, UA, OVERPASS
from lib import find_ed


def fetch_network(lat, lon, radius=1500):
    q = f"""[out:json][timeout:60];
(way(around:{radius},{lat},{lon})["highway"]["name"]["highway"!~"footway|path|cycleway|steps|service|track|bridleway|corridor|proposed|construction"];
 way(around:{radius},{lat},{lon})["waterway"="river"]["name"];
 way(around:{radius},{lat},{lon})["railway"="rail"];);
(._;>;);out body;"""
    for attempt in range(3):
        for url in OVERPASS:
            try:
                r = requests.post(url, data={"data": q}, headers=UA, timeout=90)
                if r.status_code == 200:
                    return r.json()["elements"]
            except requests.RequestException:
                pass
        time.sleep(20)
    raise RuntimeError("overpass")


def sides(desc):
    m = re.search(r"Bounded by(.*?)(This Enumeration|$)", desc, re.S | re.I)
    if not m:
        return None
    seq = []
    for side in m.group(1).split(";"):
        for seg in side.split(","):
            s = re.sub(r"\s+(to|from)\s+and\s+(including|excluding).*$", "", seg.strip(), flags=re.I).strip().rstrip(".")
            if not s or norm(s)[0] in {"n", "s", "e", "w", "ne", "nw", "se", "sw"}:
                continue
            seq.append(s)
    # collapse consecutive duplicates
    out = []
    for s in seq:
        if not out or not same((norm(out[-1])[0], ""), (norm(s)[0], "")):
            out.append(s)
    if len(out) > 1 and same((norm(out[0])[0], ""), (norm(out[-1])[0], "")):
        out.pop()
    return out


def build(net):
    nodes = {e["id"]: (e["lat"], e["lon"]) for e in net if e["type"] == "node"}
    idx = {"__rail__": set(), "__river__": set()}
    for e in net:
        if e["type"] != "way":
            continue
        t = e.get("tags", {})
        if t.get("railway") == "rail":
            idx["__rail__"].update(e["nodes"])
        if t.get("waterway") == "river":
            idx["__river__"].update(e["nodes"])
        for k in ("name", "old_name", "alt_name"):
            if k in t:
                idx.setdefault(norm(t[k])[0], set()).update(e["nodes"])
    return nodes, idx


_memo = {}


def ways_for(name, idx):
    low = name.lower()
    if "railroad" in low or "rail road" in low or "railway" in low or low.startswith("r. r"):
        return idx.get("__rail__", set())
    if "river" in low:
        return idx.get("__river__", set())
    nc = norm(name)[0]
    if nc in idx:
        return idx[nc]
    key = (id(idx), nc)
    if key not in _memo:
        m = set()
        for k, v in idx.items():
            if not k.startswith("__") and same((nc, ""), (k, "")):
                m |= v
        _memo[key] = m
    return _memo[key]


def intersections(a, b, nodes, idx):
    common = ways_for(a, idx) & ways_for(b, idx)
    return [nodes[n] for n in common if n in nodes]


def polygon(desc, nodes, idx):
    seq = sides(desc)
    if not seq or len(seq) < 3 or any("limit" in s.lower() for s in seq):
        return None, "unusable description"
    pts = []
    for i in range(len(seq)):
        c = intersections(seq[i], seq[(i + 1) % len(seq)], nodes, idx)
        if not c:
            return None, f"no crossing {seq[i]} x {seq[(i+1)%len(seq)]}"
        pts.append(c)
    # choose one point per corner: start from unique ones, then nearest to running centroid
    fixed = [p[0] if len(set(p)) == 1 else None for p in pts]
    for _ in range(2):
        known = [f for f in fixed if f]
        if not known:
            known = [pts[0][0]]
        cy = sum(p[0] for p in known) / len(known); cx = sum(p[1] for p in known) / len(known)
        fixed = [f or min(p, key=lambda q: (q[0] - cy) ** 2 + (q[1] - cx) ** 2) for f, p in zip(fixed, pts)]
    return fixed, None


def contains(poly, lat, lon, tol_m=20):
    kx = 111320 * math.cos(math.radians(lat)); ky = 110540
    P = [((p[1] - lon) * kx, (p[0] - lat) * ky) for p in poly]
    inside = False
    for i in range(len(P)):
        (x1, y1), (x2, y2) = P[i], P[(i + 1) % len(P)]
        if (y1 > 0) != (y2 > 0) and 0 < x1 + (0 - y1) * (x2 - x1) / (y2 - y1):
            inside = not inside
    if inside:
        return True, 0
    d = min(seg_dist(P[i], P[(i + 1) % len(P)]) for i in range(len(P)))
    return d <= tol_m, d


def seg_dist(a, b):
    (x1, y1), (x2, y2) = a, b
    dx, dy = x2 - x1, y2 - y1
    t = max(0, min(1, -(x1 * dx + y1 * dy) / (dx * dx + dy * dy or 1)))
    return math.hypot(x1 + t * dx, y1 + t * dy)


if __name__ == "__main__":
    targets = json.load(open(sys.argv[1] if len(sys.argv) > 1 else os.path.join(__import__("lib").FIXTURES, "resolver_addresses_round1.json")))
    out = []
    for tid, state, city, truth, addr, cityst in targets:
        g = geocode(f"{addr}, {cityst}")
        if not g:
            out.append({"id": tid, "status": "no geocode"}); print(out[-1]); continue
        try:
            nodes, idx = build(fetch_network(g["lat"], g["lon"], 600 if city == "Manhattan" else 1500))
        except Exception as ex:
            out.append({"id": tid, "status": "osm error"}); print(out[-1]); continue
        hits, built, fails = [], 0, {}
        for ed, ds in city_index(state, city):
            desc = find_ed(state, ed)[1]["description"]
            # only districts whose boundary streets all exist in the local network are buildable
            seq = sides(desc)
            if not seq or not all(ways_for(x, idx) for x in seq if "limit" not in x.lower()):
                if ed == truth:
                    fails[ed] = "boundary street not in local map: " + str([x for x in (seq or []) if not ways_for(x, idx)])
                continue
            poly, err = polygon(desc, nodes, idx)
            if not poly:
                if ed == truth:
                    fails[ed] = err
                continue
            # skip outlines far away (corners outside the local network window)
            built += 1
            ok, d = contains(poly, g["lat"], g["lon"])
            if ok:
                hits.append((round(d), ed))
        hits.sort()
        row = {"id": tid, "truth": truth, "n_hits": len(hits), "hits": [h[1] for h in hits[:6]],
               "hit": truth in [h[1] for h in hits], "built": built, "truth_fail": fails.get(truth)}
        out.append(row); print(json.dumps(row))
        time.sleep(1)
    json.dump(out, open(sys.argv[2] if len(sys.argv) > 2 else os.path.join(__import__("lib").RESULTS, "resolver_osm_outline_round1.json"), "w"), indent=1)
