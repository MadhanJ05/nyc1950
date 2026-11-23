"""Fallback: let Claude pick the district from text candidates when matching is ambiguous or misses.

Candidates = every district in the city whose description mentions the street or either cross street.
"""
import json, sys, time
import anthropic
from resolver import norm, same, city_index, city_eds
from lib import find_ed
from run_pages import load_key

SCHEMA = {"type": "object", "properties": {"ranked": {"type": "array", "items": {"type": "string"}},
          "reason": {"type": "string"}}, "required": ["ranked", "reason"], "additionalProperties": False}


def pick(client, model, row, state, city, cityst):
    import re as _re
    names = [row.get("street") or _re.sub(r"^\d+\s+", "", row["addr"])] + (row.get("cross_a") or []) + (row.get("cross_b") or [])
    ncs = [norm(n) for n in names]
    def sc(ds):
        return sum(any(same(a, d) for d in ds) for a in ncs)
    scored = [(sc(ds), ed) for ed, ds in city_index(state, city)]
    cands = [ed for s_, ed in sorted(scored, key=lambda x: -x[0]) if s_ > 0]
    if not cands:  # small towns / no matches: give every district in the city
        cands = [ed for ed, _ in city_index(state, city)][:120]
    cands = cands[:120]
    descs = "\n".join(f"{ed}: {find_ed(state, ed)[1]['description'][:400]}" for ed in cands)
    prompt = f"""Find which 1950 census enumeration district contains this address.

Address (modern): {row['addr']}, {cityst}
Geocoder match: {row.get('matched','(none: the address may no longer exist)')}
Street segment: the address lies on {row.get('street','?')} between {row.get('cross_a')} and {row.get('cross_b')}.

Each district below is described by NARA. Boundary streets are usually listed clockwise starting from the north side. Use your knowledge of {city}'s street grid and house numbering to decide which district's boundaries enclose the address (including which side of the street it is on). Streets may have been renamed since 1950.

Candidates:
{descs}

Return up to 3 district ids, most likely first."""
    t0 = time.time()
    r = client.messages.create(model=model, max_tokens=8000,
                               output_config={"effort": "medium", "format": {"type": "json_schema", "schema": SCHEMA}},
                               messages=[{"role": "user", "content": prompt}])
    out = json.loads(next(b.text for b in r.content if b.type == "text"))
    return out, len(cands), time.time() - t0, r.usage


if __name__ == "__main__":
    model = sys.argv[1] if len(sys.argv) > 1 else "claude-sonnet-5-5"
    import os
    from lib import FIXTURES, BASELINES, RESULTS
    rows = {r["id"]: r for r in json.load(open(os.path.join(BASELINES, "resolver_textmatch_round1.json")))}
    targets = json.load(open(os.path.join(FIXTURES, "resolver_addresses_round1.json")))
    targets.append(["det99", "MI", "Detroit", "85-254", "5241 Hastings St", "Detroit, MI"])
    rows["det99"] = {"id": "det99", "addr": "5241 Hastings St"}
    client = anthropic.Anthropic(api_key=load_key(), max_retries=4)
    res = []; cost = 0
    for tid, state, city, truth, addr, cityst in targets:
        row = rows[tid]
        if row.get("hit_top") and row.get("n_top") == 1:
            res.append({"id": tid, "method": "text", "top1": True, "top3": True}); continue
        out, n, secs, u = pick(client, model, row, state, city, cityst)
        cost += (u.input_tokens * 2 + u.output_tokens * 10) / 1e6
        rk = out["ranked"]
        res.append({"id": tid, "method": "llm", "n_cands": n, "ranked": rk, "truth": truth,
                    "top1": rk[:1] == [truth], "top3": truth in rk[:3], "secs": round(secs, 1), "reason": out["reason"][:300]})
        print(json.dumps(res[-1]))
    json.dump(res, open(os.path.join(RESULTS, "resolver_claude_round1.json"), "w"), indent=1)
    print(f"top1 {sum(r['top1'] for r in res)}/{len(res)}  top3 {sum(r['top3'] for r in res)}/{len(res)}  cost ${cost:.3f}")
