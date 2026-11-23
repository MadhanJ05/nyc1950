"""Run the page-finder transcription on every answer-key page with a given model and input crop.

usage: run_pages.py <haiku|sonnet> <strip|page> [effort]
Reads ANTHROPIC_API_KEY from the environment or a .env file (never printed). Costs money: ask first.
"""
import base64, json, os, sys, time
from concurrent.futures import ThreadPoolExecutor
import anthropic
from lib import find_ed, page_path, crop, jpeg_bytes, BOX_STRIP, BOX_PAGE

MODELS = {"haiku": "claude-haiku-5-5", "sonnet": "claude-sonnet-5-5"}
PRICE = {"haiku": (0.10, 0.50), "sonnet": (2.0, 10.0)}  # $/MTok in, out


def load_key():
    if os.environ.get("ANTHROPIC_API_KEY"):
        return os.environ["ANTHROPIC_API_KEY"]
    from lib import REPO
    for path in (os.path.join(REPO, ".env"), os.path.join(os.path.dirname(REPO), ".env")):
        if os.path.exists(path):
            for line in open(path):
                if line.strip().startswith("ANTHROPIC_API_KEY="):
                    return line.split("=", 1)[1].strip().strip('"').strip("'")
    raise SystemExit("ANTHROPIC_API_KEY not set (environment or .env)")


PROMPT = """This image is from a page of the handwritten 1950 United States census (Form P1), showing the address columns.

Column 1, "Name of street, avenue, or road": street names are usually written vertically and span several lines. A street name applies to every line it spans and to the following lines until a different street name appears.
Column 2, "House (and apartment) number": usually written only on the first line of each dwelling. It may hold a house number plus an apartment, floor or position (for example "1648 / 3 Fl", "1623 / B12", "688 / 2"), or only an apartment number when the house number was given on an earlier line.

Return one entry for every printed line (1-30) that has something written in column 2:
- line: the printed line number.
- house_number: the house number written on that line, digits (and a fraction such as 1/2 if written) only. Use "" if only an apartment/floor/position is written on that line. If a number is crossed out and corrected, give the correction.
- unit: the apartment, floor or position exactly as written ("3 Fl", "Base", "Rear", "B12", "2"), or "".
- street: the street name that applies to this line, taken from column 1; "" if no street name is written anywhere on the page.
- confidence: "high" if the house number and unit are clearly legible, "low" otherwise.

Do not infer numbers that are not written on that line. Omit lines with nothing written in column 2."""

SCHEMA = {
    "type": "object",
    "properties": {"entries": {"type": "array", "items": {
        "type": "object",
        "properties": {"line": {"type": "integer"}, "house_number": {"type": "string"},
                       "unit": {"type": "string"}, "street": {"type": "string"},
                       "confidence": {"type": "string", "enum": ["high", "low"]}},
        "required": ["line", "house_number", "unit", "street", "confidence"],
        "additionalProperties": False}}},
    "required": ["entries"], "additionalProperties": False}


def run_one(client, model_key, box, effort, tag, page):
    state = "IL" if tag.startswith("il") else "MI"
    _, e = find_ed(state, page["ed"])
    img = jpeg_bytes(crop(page_path(e, page["idx"]), box))
    t0 = time.time()
    resp = client.messages.create(
        model=MODELS[model_key], max_tokens=16000,
        output_config={"effort": effort, "format": {"type": "json_schema", "schema": SCHEMA}},
        messages=[{"role": "user", "content": [
            {"type": "image", "source": {"type": "base64", "media_type": "image/jpeg",
                                         "data": base64.standard_b64encode(img).decode()}},
            {"type": "text", "text": PROMPT}]}])
    secs = time.time() - t0
    text = next((b.text for b in resp.content if b.type == "text"), "{}")
    try:
        entries = json.loads(text)["entries"]
    except Exception:
        entries = None
    u = resp.usage
    pin, pout = PRICE[model_key]
    cost = (u.input_tokens * pin + u.output_tokens * pout) / 1e6
    return tag, {"entries": entries, "secs": round(secs, 2), "in": u.input_tokens, "out": u.output_tokens,
                 "cost": cost, "stop": resp.stop_reason}


if __name__ == "__main__":
    model_key, inp = sys.argv[1], sys.argv[2]
    effort = sys.argv[3] if len(sys.argv) > 3 else "low"
    box = {"strip": BOX_STRIP, "page": BOX_PAGE}[inp]
    from lib import FIXTURES, RESULTS
    key = json.load(open(os.path.join(FIXTURES, "house_numbers_key.json")))
    only = sys.argv[4].split(",") if len(sys.argv) > 4 else None
    client = anthropic.Anthropic(api_key=load_key(), max_retries=4)
    jobs = [(t, p) for t, p in key.items() if not only or t in only]
    t0 = time.time()
    with ThreadPoolExecutor(8) as ex:
        res = dict(ex.map(lambda tp: run_one(client, model_key, box, effort, *tp), jobs))
    out = os.path.join(RESULTS, f"pages_{model_key}_{inp}_{effort}.json")
    json.dump(res, open(out, "w"), indent=1)
    cost = sum(r["cost"] for r in res.values())
    print(f"{out}: {len(res)} pages, wall {time.time()-t0:.1f}s, cost ${cost:.4f}, "
          f"median call {sorted(r['secs'] for r in res.values())[len(res)//2]:.1f}s")
