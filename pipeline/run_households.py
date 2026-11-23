"""Household reader test: transcribe people on lines 1-30 of a sheet, score against hkey.json.

usage: run_households.py <haiku|sonnet> [effort] [top|halves]
"""
import base64, difflib, json, os, re, sys, time
from concurrent.futures import ThreadPoolExecutor
import anthropic
from lib import find_ed, page_path, crop, jpeg_bytes, BOX_TOP
from run_pages import MODELS, PRICE, load_key

PROMPT = """This image shows lines 1-30 of a page of the handwritten 1950 United States census (Form P1).
Transcribe every person listed. For each line that names a person, return:
- line: printed line number
- surname, given_name: as written ("Last name first" column). A dash or ditto mark under a surname means the same surname as the line above: write the surname out.
- relationship: relationship to head as written (head, wife, son, lodger, ...). If crossed out and replaced, give the replacement; if only crossed out, give "".
- sex: "M" or "F"
- age: age in years as written (integer); use -1 for infants recorded by month of birth or if illegible.
- birthplace: state or country, spelled out in full (e.g. "Ill." -> "Illinois").
- occupation, industry: columns 20a and 20b as written, "" if blank.
Spell names exactly as the enumerator wrote them, even if unusual. Skip lines that say "No one home", "vacant" or similar, and lines that are struck through."""

SCHEMA = {"type": "object", "properties": {"persons": {"type": "array", "items": {"type": "object", "properties": {
    "line": {"type": "integer"}, "surname": {"type": "string"}, "given_name": {"type": "string"},
    "relationship": {"type": "string"}, "sex": {"type": "string"}, "age": {"type": "integer"},
    "birthplace": {"type": "string"}, "occupation": {"type": "string"}, "industry": {"type": "string"}},
    "required": ["line", "surname", "given_name", "relationship", "sex", "age", "birthplace", "occupation", "industry"],
    "additionalProperties": False}}}, "required": ["persons"], "additionalProperties": False}

PAGES = {"il_01": ("IL", "103-4373", 1), "mi_01": ("MI", "85-254", 1), "mi_04": ("MI", "85-254", 4)}


def run(client, mk, effort, tag):
    st, ed, idx = PAGES[tag]
    _, e = find_ed(st, ed)
    img = jpeg_bytes(crop(page_path(e, idx), BOX_TOP))
    t0 = time.time()
    r = client.messages.create(model=MODELS[mk], max_tokens=20000,
        output_config={"effort": effort, "format": {"type": "json_schema", "schema": SCHEMA}},
        messages=[{"role": "user", "content": [
            {"type": "image", "source": {"type": "base64", "media_type": "image/jpeg",
                                         "data": base64.standard_b64encode(img).decode()}},
            {"type": "text", "text": PROMPT}]}])
    text = next((b.text for b in r.content if b.type == "text"), "{}")
    pin, pout = PRICE[mk]
    return tag, {"persons": json.loads(text).get("persons", []), "secs": round(time.time() - t0, 1),
                 "cost": (r.usage.input_tokens * pin + r.usage.output_tokens * pout) / 1e6,
                 "in": r.usage.input_tokens, "out": r.usage.output_tokens}


def letters(s):
    return re.sub(r"[^a-z]", "", (s or "").lower())


def close(a, b, thr=0.85):
    a, b = letters(a), letters(b)
    return a == b or (len(a) > 3 and difflib.SequenceMatcher(None, a, b).ratio() >= thr)


def score(hkey, res):
    tot = {k: [0, 0] for k in ["surname_exact", "surname_close", "given_close", "relationship", "age", "birthplace", "occupation"]}
    errs = []
    for tag, rows in hkey.items():
        got = {p["line"]: p for p in res[tag]["persons"]}
        for k in rows:
            p = got.get(k["line"])
            def chk(field, ok, shown):
                tot[field][1] += 1; tot[field][0] += ok
                if not ok: errs.append((tag, k["line"], field, shown))
            if p is None:
                errs.append((tag, k["line"], "MISSED", k["surname"]));
                for f in tot: tot[f][1] += 1
                continue
            if k["surname"] != "?":
                chk("surname_exact", letters(p["surname"]) == letters(k["surname"]), f"{k['surname']} -> {p['surname']}")
                chk("surname_close", close(p["surname"], k["surname"]), f"{k['surname']} -> {p['surname']}")
            if k["given"] != "?":
                chk("given_close", close(p["given_name"], k["given"]), f"{k['given']} -> {p['given_name']}")
            if k["relationship"] != "?":
                chk("relationship", letters(k["relationship"]) in letters(p["relationship"]) or close(p["relationship"], k["relationship"], 0.8),
                    f"{k['relationship']} -> {p['relationship']}")
            if k["age"] != "?":
                chk("age", p["age"] == k["age"], f"{k['age']} -> {p['age']}")
            chk("birthplace", letters(p["birthplace"])[:5] == letters(k["birthplace"])[:5], f"{k['birthplace']} -> {p['birthplace']}")
            if k["occupation"] not in ("", "?"):
                chk("occupation", close(p["occupation"], k["occupation"], 0.7), f"{k['occupation']} -> {p['occupation']}")
    return tot, errs


if __name__ == "__main__":
    mk = sys.argv[1]; effort = sys.argv[2] if len(sys.argv) > 2 else "low"
    client = anthropic.Anthropic(api_key=load_key(), max_retries=4)
    with ThreadPoolExecutor(3) as ex:
        res = dict(ex.map(lambda t: run(client, mk, effort, t), PAGES))
    from lib import FIXTURES, RESULTS
    json.dump(res, open(os.path.join(RESULTS, f"households_{mk}_{effort}.json"), "w"), indent=1)
    tot, errs = score(json.load(open(os.path.join(FIXTURES, "households_key.json"))), res)
    print(f"== households {mk} {effort}: cost ${sum(r['cost'] for r in res.values()):.4f}, "
          f"secs {[r['secs'] for r in res.values()]}")
    for f, (ok, n) in tot.items():
        print(f"  {f:15s} {ok}/{n} = {ok/max(n,1):.0%}")
    for e in errs:
        print("   ", e)
