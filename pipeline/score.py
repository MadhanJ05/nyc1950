"""Score a run_pages.py output against key.json."""
import json, os, re, sys
from collections import defaultdict


def nunit(u):
    s = u.lower().replace("floor", "fl").replace("first", "1").replace("second", "2").replace("third", "3")
    s = re.sub(r"(\d)(st|nd|rd|th)\b", r"\1", s)
    s = s.replace("basement", "base").replace("bsmt", "base").replace("bas", "base").replace("basee", "base")
    s = s.replace("apt", "").replace("fl", "").replace("#", "")
    return re.sub(r"[^a-z0-9]", "", s)


def nhouse(h):
    return re.sub(r"[^0-9/½]", "", h or "")


def score(key, res, tags=None):
    st = defaultdict(int)
    errors = []
    tags = tags or list(key)
    for tag in tags:
        k = key[tag]; r = res.get(tag)
        ments = (r or {}).get("entries") or []
        by_line = {}
        for m in ments:
            by_line.setdefault(m["line"], m)
        used = set()
        for e in k["entries"]:
            if e.get("exclude"):
                continue
            st["entries"] += 1
            m = by_line.get(e["line"])
            if m is None:
                for d in (-1, 1):
                    mm = by_line.get(e["line"] + d)
                    if mm is not None and (e["line"] + d) not in used and \
                            not any(x["line"] == e["line"] + d for x in k["entries"]):
                        m = mm; break
            if m is None:
                st["missed"] += 1
                errors.append((tag, e["line"], e["house"], e["unit"], "MISSED"))
                continue
            used.add(m["line"])
            if e["house"]:
                st["house_entries"] += 1
                ok = nhouse(m["house_number"]) in [e["house"]] + e.get("alt", [])
                st["house_ok"] += ok
                if not ok:
                    errors.append((tag, e["line"], e["house"], e["unit"], f"read {m['house_number']!r} {m['unit']!r}"))
                if m.get("confidence") == "low":
                    st["low_conf"] += 1
                    st["low_conf_wrong"] += (not ok)
            else:
                st["apt_only"] += 1
                st["apt_only_noinvent"] += nhouse(m["house_number"]) == ""
            st["unit_ok"] += nunit(m["unit"]) == nunit(e["unit"])
        keylines = {e["line"] for e in k["entries"]}
        for m in ments:
            if m["line"] not in keylines and m["line"] not in used:
                st["extra"] += 1
                errors.append((tag, m["line"], "", "", f"EXTRA {m['house_number']!r} {m['unit']!r}"))
    return st, errors


def lookups(key, res, tags):
    """Product metric: for each distinct house number, did the reader put it on the right pages?
    Carry-forward of house numbers across apartment-only lines is applied to key and model alike."""
    def pairs(get_entries):
        out = set()
        for ed in sorted({key[t]["ed"] for t in tags}):
            last = None
            for t in sorted([t for t in tags if key[t]["ed"] == ed], key=lambda t: key[t]["idx"]):
                for e in sorted(get_entries(t), key=lambda e: e[0]):
                    h = e[1] or last
                    if e[1]:
                        last = e[1]
                    if h:
                        out.add((ed, h, t))
        return out
    K = pairs(lambda t: [(e["line"], e["house"]) for e in key[t]["entries"] if not e.get("exclude")])
    M = pairs(lambda t: [(m["line"], nhouse(m["house_number"])) for m in ((res.get(t) or {}).get("entries") or [])])
    houses = defaultdict(set); mh = defaultdict(set)
    for ed, h, t in K: houses[(ed, h)].add(t)
    for ed, h, t in M: mh[(ed, h)].add(t)
    full = sum(1 for k, v in houses.items() if v <= mh.get(k, set()))
    any_ = sum(1 for k, v in houses.items() if v & mh.get(k, set()))
    wrong_pages = sum(len(mh[k] - houses.get(k, set())) for k in mh)
    return {"addresses": len(houses), "all_pages_found": full, "some_page_found": any_,
            "pair_recall": round(len(K & M) / len(K), 3), "spurious_pairs": len(M - K), "wrong_pages": wrong_pages}


if __name__ == "__main__":
    from lib import FIXTURES
    key = json.load(open(os.path.join(FIXTURES, "house_numbers_key.json")))
    for f in sys.argv[1:]:
        res = json.load(open(f))
        tags = [t for t in key if t in res]
        st, errs = score(key, res, tags)
        lk = lookups(key, res, tags)
        he = st["house_entries"]
        cost = sum(r["cost"] for r in res.values()); secs = sorted(r["secs"] for r in res.values())
        print(f"\n== {f}: {len(tags)} pages  cost ${cost:.4f}  median call {secs[len(secs)//2]:.1f}s  max {secs[-1]:.1f}s")
        print(f"house numbers right: {st['house_ok']}/{he} = {st['house_ok']/max(he,1):.1%}   "
              f"missed lines: {st['missed']}  extra lines: {st['extra']}   unit right: {st['unit_ok']}/{st['entries']-st['missed']}")
        print(f"apartment-only lines left blank (not invented): {st['apt_only_noinvent']}/{st['apt_only']}   "
              f"low-confidence flags: {st['low_conf']} ({st['low_conf_wrong']} of them wrong)")
        print("lookups:", lk)
        for e in errs[:40]:
            print("   ", e)
        if len(errs) > 40:
            print(f"    ... {len(errs)-40} more")
