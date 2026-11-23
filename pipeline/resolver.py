"""Address -> 1950 enumeration district candidates, using only free services.

1. US Census Geocoder: address -> point + modern street name.
2. OpenStreetMap (Overpass): walk the street from that point to the nearest
   intersection in each direction -> two cross streets.
3. Match the street and both cross streets against the "Bounded by ..." text
   NARA published for every district in that city.
"""
import json, math, os, re, time, difflib, sys, urllib.parse
import requests
from lib import eds

UA = {"User-Agent": "census-ed-resolver-test/0.1"}
TYPES = {"ave": "ave", "avenue": "ave", "av": "ave", "st": "st", "street": "st", "blvd": "blvd", "boulevard": "blvd",
         "rd": "rd", "road": "rd", "pl": "pl", "place": "pl", "ct": "ct", "court": "ct", "dr": "dr", "drive": "dr",
         "pkwy": "pkwy", "parkway": "pkwy", "ter": "ter", "terrace": "ter", "hwy": "hwy", "highway": "hwy",
         "way": "way", "ln": "ln", "lane": "ln", "cir": "cir", "circle": "cir", "sq": "sq", "square": "sq"}
DIRS = {"n", "s", "e", "w", "ne", "nw", "se", "sw", "north", "south", "east", "west", "northeast", "northwest",
        "southeast", "southwest"}


def norm(name):
    """Return (core, type) for a street name, e.g. 'W. Belmont Ave.' -> ('belmont', 'ave')."""
    s = name.lower().replace("saint ", "st ")
    s = re.sub(r"[^a-z0-9 ]", " ", s)
    toks = s.split()
    # merge "n e" -> "ne"
    out = []
    for t in toks:
        if out and out[-1] in {"n", "s"} and t in {"e", "w"}:
            out[-1] += t
        else:
            out.append(t)
    toks = out
    typ = ""
    changed = True
    while changed and len(toks) > 1:
        changed = False
        if toks[-1] in DIRS:
            toks.pop(); changed = True
        elif toks[-1] in TYPES:
            t_ = TYPES[toks.pop()]; typ = typ or t_; changed = True
    while len(toks) > 1 and toks[0] in DIRS:
        toks.pop(0)
    return " ".join(toks), typ


def same(a, b):
    """Street-name equality on (core, type): cores equal (or 1 typo in long names); types compatible."""
    (ca, ta), (cb, tb) = a, b
    if not ca or not cb:
        return False
    if ca != cb:
        if ca[0] != cb[0] or abs(len(ca) - len(cb)) > 2 or min(len(ca), len(cb)) < 5 or any(ch.isdigit() for ch in ca + cb):
            return False
        if difflib.SequenceMatcher(None, ca, cb).ratio() < 0.88:
            return False
    return not ta or not tb or ta == tb


def desc_streets(desc):
    m = re.search(r"Bounded by(.*?)(This Enumeration|$)", desc, re.S | re.I)
    if not m:
        return []
    parts = re.split(r"[;,]", m.group(1))
    return [norm(p) for p in parts if p.strip() and norm(p)[0] not in DIRS]


def geocode(addr):
    url = "https://geocoding.geo.census.gov/geocoder/locations/onelineaddress"
    for attempt in range(4):
        try:
            r = requests.get(url, params={"address": addr, "benchmark": "Public_AR_Current", "format": "json"},
                             headers=UA, timeout=30)
            break
        except requests.RequestException:
            time.sleep(5)
    else:
        return None
    ms = r.json()["result"]["addressMatches"]
    if not ms:
        return None
    m = ms[0]
    c = m["addressComponents"]
    street = " ".join(x for x in [c.get("preDirection"), c.get("preType"), c.get("streetName"),
                                  c.get("suffixType"), c.get("suffixDirection")] if x)
    return {"lat": m["coordinates"]["y"], "lon": m["coordinates"]["x"], "matched": m["matchedAddress"],
            "street": street, "side": m.get("tigerLine", {}).get("side")}


def overpass(lat, lon, radius):
    q = f"""[out:json][timeout:25];
way(around:{radius},{lat},{lon})["highway"]["name"]["highway"!~"footway|path|cycleway|steps|service|track|bridleway|corridor|proposed|construction"];
(._;>;);out body;"""
    last = None
    for attempt in range(2):
        for url in OVERPASS:
            try:
                r = requests.post(url, data={"data": q}, headers=UA, timeout=50)
                if r.status_code == 200:
                    return r.json()["elements"]
                last = r.status_code
            except requests.RequestException as ex:
                last = type(ex).__name__
        time.sleep(20)
    raise RuntimeError(f"overpass failed: {last}")


OVERPASS = ["https://maps.mail.ru/osm/tools/overpass/api/interpreter", "https://overpass-api.de/api/interpreter"]


def cross_streets(lat, lon, street_nc):
    for radius in (300, 700):
        els = overpass(lat, lon, radius)
        nodes = {e["id"]: (e["lat"], e["lon"]) for e in els if e["type"] == "node"}
        ways = {e["id"]: {"name": e["tags"]["name"], "nc": norm(e["tags"]["name"]), "nodes": e["nodes"]}
                for e in els if e["type"] == "way"}
        node_ways = {}
        for wid, w in ways.items():
            for n in w["nodes"]:
                node_ways.setdefault(n, set()).add(wid)
        target = {wid for wid, w in ways.items() if same(w["nc"], street_nc) or w["nc"][0] == street_nc[0]}
        if target:
            break
    else:
        return None, None, "street not found in OSM"
    kx = 111320 * math.cos(math.radians(lat)); ky = 110540

    def xy(n):
        a, b = nodes[n]; return ((b - lon) * kx, (a - lat) * ky)

    best = None
    for wid in target:
        ns = [n for n in ways[wid]["nodes"] if n in nodes]
        for i in range(len(ns) - 1):
            (x1, y1), (x2, y2) = xy(ns[i]), xy(ns[i + 1])
            dx, dy = x2 - x1, y2 - y1
            t = max(0, min(1, -(x1 * dx + y1 * dy) / (dx * dx + dy * dy or 1)))
            d = math.hypot(x1 + t * dx, y1 + t * dy)
            if best is None or d < best[0]:
                best = (d, wid, i)
    _, wid0, i0 = best

    def walk(wid, i, step):
        seen = set()
        while True:
            ns = ways[wid]["nodes"]
            j = i
            while 0 <= j < len(ns):
                n = ns[j]
                others = [ways[o]["name"] for o in node_ways.get(n, ()) if o not in target]
                if others:
                    return sorted(set(others))
                j += step
            end = ns[-1] if step == 1 else ns[0]
            seen.add(wid)
            nxt = [o for o in node_ways.get(end, ()) if o in target and o not in seen]
            if not nxt:
                return []
            wid = nxt[0]
            ns2 = ways[wid]["nodes"]
            if ns2[0] == end:
                i, step = 1, 1
            else:
                i, step = len(ns2) - 2, -1

    return walk(wid0, i0 + 1, 1), walk(wid0, i0, -1), None


_CACHE = {}


def city_index(state, city):
    if city not in _CACHE:
        _CACHE[city] = [(e["ed"], desc_streets(e["description"])) for e in city_eds(state, city)]
    return _CACHE[city]


def city_eds(state, city):
    if city == "Hutchinson":
        return [e for c, e in eds("MN", "McLeod") if e["description"].startswith("Hutchinson city")]
    place = {"Chicago": "Chicago, Cook", "Detroit": "Detroit, Wayne", "Washington": "Washington",
             "Minneapolis": "Minneapolis, Hennepin", "Manhattan": "New York", "Boston": "Boston, Suffolk"}[city]
    return [e for c, e in eds(state) if c == place]


def candidates(state, city, street, cross_a, cross_b):
    s_nc = norm(street)
    a_nc = [norm(x) for x in cross_a]; b_nc = [norm(x) for x in cross_b]
    scored = []
    for ed, ds in city_index(state, city):
        sc = (any(same(s_nc, d) for d in ds) + any(same(a, d) for a in a_nc for d in ds)
              + any(same(b, d) for b in b_nc for d in ds))
        scored.append((sc, ed))
    top = max(s for s, _ in scored)
    return scored, top


if __name__ == "__main__":
    from lib import FIXTURES, RESULTS
    targets = json.load(open(os.path.join(FIXTURES, "resolver_addresses_round1.json")))
    out = []
    import ast, os
    done = {}
    LOG = os.path.join(RESULTS, "resolver_textmatch_log.txt")
    if os.path.exists(LOG):
        for line in open(LOG):
            line = line.strip()
            if line.startswith("{"):
                try:
                    d = json.loads(line)
                except ValueError:
                    d = ast.literal_eval(line)
                done[d["id"]] = d
    for tid, state, city, truth, addr, cityst in targets:
        if tid in done and done[tid].get("status") not in ("geocode failed", "osm error"):
            out.append(done[tid]); continue
        t0 = time.time()
        g = geocode(f"{addr}, {cityst}")
        row = {"id": tid, "addr": addr, "truth": truth}
        if not g:
            row.update(status="geocode failed"); out.append(row); print(row); continue
        try:
            a, b, err = cross_streets(g["lat"], g["lon"], norm(g["street"]))
        except Exception as ex:
            a, b, err = None, None, "osm error"
        row.update(matched=g["matched"], street=g["street"], cross_a=a, cross_b=b)
        if err:
            row.update(status=err); out.append(row); print(row); continue
        scored, top = candidates(state, city, g["street"], a, b)
        cand = sorted(ed for s, ed in scored if s == top) if top >= 2 else []
        tscore = next(s for s, ed in scored if ed == truth)
        row.update(top_score=top, n_top=len(cand), cand=cand[:8], truth_score=tscore,
                   hit_top=truth in cand, n_score3=sum(1 for s, _ in scored if s == 3),
                   n_ge2=sum(1 for s, _ in scored if s >= 2), secs=round(time.time() - t0, 1))
        out.append(row)
        print(json.dumps(row))
        time.sleep(1.5)
    json.dump(out, open(os.path.join(RESULTS, "resolver_textmatch_round1.json"), "w"), indent=1)
