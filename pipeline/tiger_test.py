"""Offline district-outline resolver using Census TIGER/Line edges (streets, railroads, water, all noded).

usage: tiger_test.py <targets.json> <out.json>
"""
import json, math, os, sys, time, zipfile, io
from collections import defaultdict
import shapefile  # pyshp
from resolver import norm, same, geocode, city_index
from polygon import sides, polygon, contains
import polygon as P
from lib import find_ed

from lib import TIGER_DIR as TIGER
COUNTY = {"Manhattan": "36061", "Boston": "25025", "Chicago": "17031", "Detroit": "26163"}
RADIUS = {"Manhattan": 900, "Boston": 2500}


def read_shp(zpath, base):
    z = zipfile.ZipFile(zpath)
    get = lambda ext: io.BytesIO(z.read(base + ext)) if base + ext in z.namelist() else None
    return shapefile.Reader(shp=get(".shp"), dbf=get(".dbf"), shx=get(".shx"))


def read_dbf(zpath, base):
    z = zipfile.ZipFile(zpath)
    return shapefile.Reader(dbf=io.BytesIO(z.read(base + ".dbf")))


def load(county):
    t0 = time.time()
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
    nodes = {}
    idx = defaultdict(set)
    for sr in r.iterShapeRecords():
        d = dict(zip(fields, sr.record))
        m = d.get("MTFCC", "")
        pts = sr.shape.points
        ids = []
        for (x, y) in pts:
            k = (round(y, 6), round(x, 6))
            nodes[k] = k
            ids.append(k)
        names = set(alt.get(d["TLID"], ())) | ({d["FULLNAME"]} if d.get("FULLNAME") else set())
        if m.startswith("R"):
            idx["__rail__"].update(ids)
        if m.startswith("H"):
            idx["__river__"].update(ids)
        if m.startswith("S") or m.startswith("R") or m.startswith("H"):
            for nm in names:
                idx[norm(nm)[0]].update(ids)
    print(f"loaded {county}: {len(nodes)} nodes, {len(idx)} names in {time.time()-t0:.1f}s", flush=True)
    return nodes, idx


def local(nodes, idx, lat, lon, radius):
    kx = 111320 * math.cos(math.radians(lat)); ky = 110540
    near = {k for k in nodes if abs((k[1] - lon) * kx) < radius and abs((k[0] - lat) * ky) < radius}
    return {name: s & near for name, s in idx.items() if s & near}


if __name__ == "__main__":
    targets = json.load(open(sys.argv[1]))
    nets = {}
    out = []
    for tid, state, city, truth, addr, cityst in targets:
        if city not in nets:
            nets[city] = load(COUNTY[city])
        nodes, idx = nets[city]
        g = None
        for attempt in range(3):
            try:
                g = geocode(f"{addr}, {cityst}"); break
            except Exception:
                time.sleep(3)
        if not g:
            out.append({"id": tid, "addr": addr, "truth": truth, "status": "no geocode"}); print(json.dumps(out[-1]), flush=True); continue
        P._memo.clear()
        lidx = local(nodes, idx, g["lat"], g["lon"], RADIUS.get(city, 1500))
        hits, built, fail = [], 0, None
        for ed, ds in city_index(state, city):
            desc = find_ed(state, ed)[1]["description"]
            seq = sides(desc)
            if not seq or not all(P.ways_for(x, lidx) for x in seq if "limit" not in x.lower()):
                if ed == truth:
                    fail = "boundary street not found nearby: " + str([x for x in (seq or []) if not P.ways_for(x, lidx)]) if seq else "no boundary text"
                continue
            poly, err = polygon(desc, nodes, lidx)
            if not poly:
                if ed == truth:
                    fail = err
                continue
            built += 1
            ok, d = contains(poly, g["lat"], g["lon"])
            if ok:
                hits.append((round(d), ed))
        hits.sort()
        row = {"id": tid, "addr": addr, "truth": truth, "matched": g["matched"], "n_hits": len(hits),
               "hits": [h[1] for h in hits[:6]], "hit": truth in [h[1] for h in hits], "built": built, "truth_fail": fail}
        out.append(row); print(json.dumps(row), flush=True)
    json.dump(out, open(sys.argv[2], "w"), indent=1)
    g = [r for r in out if "hit" in r]
    for city in sorted({t[2] for t in targets}):
        rs = [r for r, t in zip(out, targets) if t[2] == city]
        gg = [r for r in rs if "hit" in r]; h = [r for r in gg if r["hit"]]
        print(f"{city}: {len(rs)} addresses, {len(gg)} geocoded, right district found {len(h)} "
              f"(alone: {sum(1 for r in h if r['n_hits']==1)}, within <=3: {sum(1 for r in h if r['n_hits']<=3)})")
