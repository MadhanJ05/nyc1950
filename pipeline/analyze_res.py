import json, collections
from resolver import city_index, desc_streets
from lib import find_ed
import os
from lib import FIXTURES, BASELINES
rows = json.load(open(os.path.join(BASELINES, "resolver_textmatch_round1.json")))
T = {t[0]: t for t in json.load(open(os.path.join(FIXTURES, "resolver_addresses_round1.json")))}
by = collections.defaultdict(list)
for r in rows: by[T[r["id"]][2]].append(r)
print("city | n | geocoded | 1 candidate & right | right in top set (median size) | truth score>=2")
for city, rs in by.items():
    g = [r for r in rs if "status" not in r or r["status"] not in ("geocode failed",)]
    g = [r for r in g if "top_score" in r]
    one = sum(1 for r in g if r["hit_top"] and r["n_top"] == 1)
    top = [r for r in g if r["hit_top"]]
    sizes = sorted(r["n_top"] for r in top)
    ge2 = sum(1 for r in g if r["truth_score"] >= 2)
    print(f"{city} | {len(rs)} | {len(g)} | {one} | {len(top)} (median {sizes[len(sizes)//2] if sizes else '-'}) | {ge2}")
for city, st in [("Chicago","IL"),("Detroit","MI"),("Washington","DC"),("Minneapolis","MN"),("Hutchinson","MN")]:
    idx = city_index(st, city)
    print(city, "districts:", len(idx), "with boundary text:", sum(1 for _, ds in idx if ds))
for r in rows:
    print(r["id"], r["addr"], "|", r.get("status") or f"score {r.get('truth_score')}/{r.get('top_score')} top{r.get('n_top')} hit={r.get('hit_top')}", "|", r.get("street"), r.get("cross_a"), r.get("cross_b"))
