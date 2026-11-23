"""Time one full live lookup with a cold page cache: download -> Haiku scan -> find page -> Sonnet household."""
import json, os, sys, time, shutil, tempfile
from concurrent.futures import ThreadPoolExecutor
import anthropic
import lib
from lib import find_ed, crop, jpeg_bytes, BOX_STRIP, BOX_TOP
from run_pages import run_one, load_key
import run_households as RH

state, eds_, house, street = sys.argv[1], sys.argv[2].split(","), sys.argv[3], sys.argv[4].lower()
lib.CACHE = tempfile.mkdtemp(prefix="cold_")  # cold cache
client = anthropic.Anthropic(api_key=load_key(), max_retries=4)
T0 = time.time()
jobs = []
for ed in eds_:
    _, e = find_ed(state, ed)
    jobs += [(ed, e, i) for i in range(1, len(e["schedule_image"]["files"]))]
with ThreadPoolExecutor(16) as ex:
    list(ex.map(lambda j: lib.page_path(j[1], j[2]), jobs))
t_dl = time.time() - T0
tag = lambda j: f"{j[0]}#{j[2]:02d}"


def scan(j):
    ed, e, i = j
    page = {"ed": ed, "idx": i}
    # run_one expects tag starting with il/mi to pick state; call the API directly instead
    import base64
    from run_pages import PROMPT, SCHEMA, MODELS, PRICE
    img = jpeg_bytes(crop(lib.page_path(e, i), BOX_STRIP))
    r = client.messages.create(model=MODELS["haiku"], max_tokens=16000,
        output_config={"effort": "low", "format": {"type": "json_schema", "schema": SCHEMA}},
        messages=[{"role": "user", "content": [
            {"type": "image", "source": {"type": "base64", "media_type": "image/jpeg",
                                         "data": base64.standard_b64encode(img).decode()}},
            {"type": "text", "text": PROMPT}]}])
    ents = json.loads(next(b.text for b in r.content if b.type == "text"))["entries"]
    cost = (r.usage.input_tokens * 0.10 + r.usage.output_tokens * 0.50) / 1e6
    return tag(j), {"entries": ents, "cost": cost}


t1 = time.time()
with ThreadPoolExecutor(16) as ex:
    scans = dict(ex.map(scan, jobs))
t_scan = time.time() - t1
# find pages: carry house numbers forward within each district, street must match or be blank
found = []
for ed in eds_:
    last_h, last_s = None, ""
    for j in [j for j in jobs if j[0] == ed]:
        for m in sorted(scans[tag(j)]["entries"], key=lambda m: m["line"]):
            h = m["house_number"].strip()
            if h.isdigit() and len(h) <= 2:
                h = ""
            if h:
                last_h = h
            if m["street"]:
                last_s = m["street"].lower()
            if last_h == house and (street in last_s or not last_s):
                found.append((ed, j[2], m["line"]))
pages = sorted({(f[0], f[1]) for f in found})
t2 = time.time()


def household(p):
    ed, i = p
    _, e = find_ed(state, ed)
    import base64
    img = jpeg_bytes(crop(lib.page_path(e, i), BOX_TOP))
    r = client.messages.create(model="claude-sonnet-5-5", max_tokens=20000,
        output_config={"effort": "low", "format": {"type": "json_schema", "schema": RH.SCHEMA}},
        messages=[{"role": "user", "content": [
            {"type": "image", "source": {"type": "base64", "media_type": "image/jpeg",
                                         "data": base64.standard_b64encode(img).decode()}},
            {"type": "text", "text": RH.PROMPT}]}])
    cost = (r.usage.input_tokens * 2 + r.usage.output_tokens * 10) / 1e6
    return p, json.loads(next(b.text for b in r.content if b.type == "text"))["persons"], cost


with ThreadPoolExecutor(4) as ex:
    hh = list(ex.map(household, pages))
t_hh = time.time() - t2
total = time.time() - T0
cost = sum(s["cost"] for s in scans.values()) + sum(c for _, _, c in hh)
print(f"districts {eds_}: {len(jobs)} pages")
print(f"download {t_dl:.1f}s | Haiku scan {t_scan:.1f}s | Sonnet household {t_hh:.1f}s | TOTAL {total:.1f}s | cost ${cost:.3f}")
print("address found on:", found)
for p, persons, _ in hh:
    lines = {f[2] for f in found if (f[0], f[1]) == p}
    print(p, [f"{x['line']}: {x['given_name']} {x['surname']}, {x['age']}, {x['occupation']}" for x in persons
              if min(abs(x['line'] - l) for l in lines) <= 6][:12])
shutil.rmtree(lib.CACHE, ignore_errors=True)
