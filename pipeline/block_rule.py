"""Block_Rule data: loader/validator and the offline intersection filler.
Spec: .kiro/specs/district-resolver/design.md section 2 and Data Models, Requirements 16.2 and 16.9.

data/ref/manhattan_block_rule.json holds two kinds of members:
  rules          hand-written. Per street side (E or W) and street-number range, inclusive house-number
                 ranges and the pair of bounding avenues (standard Manhattan numbering).
  intersections  generated here from the local TIGER network:
                 "<format(street key)>|<format(avenue key)>" -> [lat, lon] of the corner.

usage: .venv/bin/python pipeline/block_rule.py [--rule data/ref/manhattan_block_rule.json] [--tiger-dir data/tiger]

Offline: reads data/tiger/tl_2024_36061_edges.zip and _featnames.zip only. Rewrites only the text of the
`intersections` member; every other byte of the file (the hand-written rules) is kept. Exit 2: TIGER file
missing or rule file invalid.
"""
import argparse, json, os, re, sys
from corners import closest_pair, haversine
from lib import DATA, TIGER_DIR
from street_key import StreetKey, format as format_key, normalize

RULE_PATH = os.path.join(DATA, "ref", "manhattan_block_rule.json")
SCHEMA_VERSION = 1
MANHATTAN_COUNTY = "36061"
SIDES = ("E", "W")
NUMBERED = re.compile(r"^(\d+)(?:st|nd|rd|th)$")
LAT_RANGE = (40.68, 40.89)       # Manhattan bounding box of the Outline_Builder (CITY_BBOX["manhattan"])
LON_RANGE = (-74.05, -73.90)
COORD_DP = 6
EXIT_INVALID = 2
NEAR_MISS_M = 60.0               # a street that stops short of an avenue (a cleared block) still marks the corner


class BlockRuleError(ValueError):
    """The Block_Rule file is missing, unreadable, not valid JSON, or breaks the schema."""


# ---------- schema ----------
def _fail(problem):
    raise BlockRuleError(problem)


def _is_int(v):
    return isinstance(v, int) and not isinstance(v, bool)


def _is_nonblank_str(v):
    return isinstance(v, str) and v.strip() != ""


def _check_range(where, v, lo=1):
    if not (isinstance(v, list) and len(v) == 2 and all(_is_int(x) for x in v) and lo <= v[0] <= v[1]):
        _fail(f"{where}: expected two integers [low, high] with {lo} <= low <= high")


def street_key_for(side, number):
    """Street_Key of a Manhattan numbered street: ('w', 103) -> StreetKey('w', '103rd', 'st')."""
    n = int(number)
    suffix = "th" if 10 <= n % 100 <= 20 else {1: "st", 2: "nd", 3: "rd"}.get(n % 10, "th")
    return StreetKey(side.lower(), f"{n}{suffix}", "st")


def intersection_key(street, avenue):
    """'w 103rd st|columbus ave' from a street StreetKey and an avenue name (or StreetKey)."""
    a = avenue if isinstance(avenue, tuple) else normalize(avenue)
    return f"{format_key(street)}|{format_key(a)}"


def validate(doc):
    """Raise BlockRuleError unless `doc` has the Block_Rule shape of the design (Data Models).
    Rules must not overlap per side and street-number range; blocks of one rule must not overlap."""
    if not isinstance(doc, dict):
        _fail("top level is not an object")
    if doc.get("schema_version") != SCHEMA_VERSION:
        _fail(f"schema_version must be {SCHEMA_VERSION}, got {doc.get('schema_version')!r}")
    if not _is_nonblank_str(doc.get("source")):
        _fail("'source' must be a non-empty string")
    rules = doc.get("rules")
    if not isinstance(rules, list) or not rules:
        _fail("'rules' must be a non-empty list")
    seen = {s: [] for s in SIDES}
    for i, rule in enumerate(rules):
        where = f"rules[{i}]"
        if not isinstance(rule, dict):
            _fail(f"{where}: not an object")
        side = rule.get("side")
        if side not in SIDES:
            _fail(f"{where}: 'side' must be 'E' or 'W'")
        _check_range(f"{where}.streets", rule.get("streets"))
        lo, hi = rule["streets"]
        for olo, ohi, oi in seen[side]:
            if lo <= ohi and olo <= hi:
                _fail(f"{where}: street range [{lo}, {hi}] on side {side} overlaps rules[{oi}] [{olo}, {ohi}]")
        seen[side].append((lo, hi, i))
        blocks = rule.get("blocks")
        if not isinstance(blocks, list) or not blocks:
            _fail(f"{where}: 'blocks' must be a non-empty list")
        spans = []
        for j, b in enumerate(blocks):
            bw = f"{where}.blocks[{j}]"
            if not isinstance(b, dict):
                _fail(f"{bw}: not an object")
            if not (_is_int(b.get("from")) and _is_int(b.get("to")) and 1 <= b["from"] <= b["to"]):
                _fail(f"{bw}: 'from' and 'to' must be integers with 1 <= from <= to")
            av = b.get("avenues")
            if not (isinstance(av, list) and len(av) == 2 and all(_is_nonblank_str(a) for a in av)):
                _fail(f"{bw}: 'avenues' must be two non-empty strings")
            keys = [normalize(a) for a in av]
            if any(k is None for k in keys):
                _fail(f"{bw}: 'avenues' holds an invalid street name")
            if keys[0] == keys[1]:
                _fail(f"{bw}: the two avenues are the same street")
            for f, t, k in spans:
                if b["from"] <= t and f <= b["to"]:
                    _fail(f"{bw}: house numbers [{b['from']}, {b['to']}] overlap blocks[{k}] [{f}, {t}]")
            spans.append((b["from"], b["to"], j))
    inter = doc.get("intersections", {})  # a file that is only hand-written rules is valid; the filler adds the member
    if not isinstance(inter, dict):
        _fail("'intersections' must be an object")
    for key, val in inter.items():
        parts = key.split("|") if isinstance(key, str) else []
        if len(parts) != 2 or not all(parts):
            _fail(f"intersections[{key!r}]: key must be '<street>|<avenue>'")
        for p in parts:
            k = normalize(p)
            if k is None or format_key(k) != p:
                _fail(f"intersections[{key!r}]: {p!r} is not a formatted Street_Key")
        if not (isinstance(val, list) and len(val) == 2
                and all(isinstance(x, (int, float)) and not isinstance(x, bool) for x in val)):
            _fail(f"intersections[{key!r}]: value must be [lat, lon]")
        if not (LAT_RANGE[0] <= val[0] <= LAT_RANGE[1] and LON_RANGE[0] <= val[1] <= LON_RANGE[1]):
            _fail(f"intersections[{key!r}]: {val} is outside Manhattan")


def load(path=RULE_PATH):
    """Parse and validate the Block_Rule file."""
    try:
        with open(path, encoding="utf-8") as f:
            doc = json.load(f)
    except OSError as e:
        raise BlockRuleError(f"{path}: cannot read ({e.strerror or e})") from e
    except ValueError as e:
        raise BlockRuleError(f"{path}: invalid JSON ({e})") from e
    try:
        validate(doc)
    except BlockRuleError as e:
        raise BlockRuleError(f"{path}: {e}") from None
    return doc


def lookup(doc, side, street_number, house_number):
    """The (avenue A, avenue B) names bounding the block of a house number, or None when no rule covers it.
    Python twin of the runtime lookup; used by the agreement checks."""
    for rule in doc["rules"]:
        lo, hi = rule["streets"]
        if rule["side"] == side.upper() and lo <= street_number <= hi:
            for b in rule["blocks"]:
                if b["from"] <= house_number <= b["to"]:
                    return tuple(b["avenues"])
    return None


# ---------- intersections ----------
def avenue_keys(name):
    """Street_Keys that may stand for a rule's avenue name in TIGER. A name without a direction also matches
    its directional variants, because TIGER calls the avenue below 32nd St "Park Ave S" and "7th Ave S"
    exists south of Greenwich Village."""
    k = normalize(name)
    if k is None:
        return []
    keys = [k]
    if not k.dir:
        keys += [StreetKey(d, k.core, k.type) for d in ("s", "n", "e", "w")]
    return keys


def street_nodes(net, keys):
    """TNIDs of all S-class edges (and the street-typed R/H edges, such as uptown Park Ave) under `keys`."""
    out = set()
    line = getattr(net, "street_line", {})
    for k in keys:
        out |= net.street.get(tuple(k), set()) | line.get(tuple(k), set())
    return out


def _centroid(nodes, node_xy):
    pts = [node_xy[t] for t in nodes if t in node_xy]
    return (sum(p[0] for p in pts) / len(pts), sum(p[1] for p in pts) / len(pts)) if pts else None


def locate(net, street, avenue):
    """(lat, lon, gap_m) of the corner of a street and an avenue, or None.
    Shared TIGER node: gap_m is 0; with several shared nodes the one nearest the street's centroid wins, then the
    lowest TNID. No shared node (a cleared block whose street no longer reaches the avenue, such as W 103rd St
    at Columbus Ave, which ends 30 m short of it): the midpoint of the closest street/avenue node pair when
    they are at most NEAR_MISS_M apart, and gap_m is that distance."""
    s_nodes = street_nodes(net, [street])
    a_nodes = street_nodes(net, avenue_keys(avenue))
    shared = {t for t in s_nodes & a_nodes if t in net.node_xy}
    if shared:
        c = _centroid(s_nodes, net.node_xy)
        best = min(shared, key=lambda t: (haversine(c, net.node_xy[t]), t))
        lat, lon = net.node_xy[best]
        return round(lat, COORD_DP), round(lon, COORD_DP), 0.0
    near = closest_pair(s_nodes, a_nodes, net.node_xy, NEAR_MISS_M)
    if near is None:
        return None
    gap, a, b = near
    (la1, lo1), (la2, lo2) = net.node_xy[a], net.node_xy[b]
    return round((la1 + la2) / 2, COORD_DP), round((lo1 + lo2) / 2, COORD_DP), gap


def intersection(net, street, avenue):
    """[lat, lon] of the street/avenue corner (see locate), or None."""
    r = locate(net, street, avenue)
    return None if r is None else [r[0], r[1]]


def needed_pairs(doc):
    """Every (street StreetKey, avenue name) the rules can ask for, sorted by key text."""
    pairs = {}
    for rule in doc["rules"]:
        lo, hi = rule["streets"]
        for n in range(lo, hi + 1):
            street = street_key_for(rule["side"], n)
            for b in rule["blocks"]:
                for av in b["avenues"]:
                    pairs[intersection_key(street, av)] = (street, av)
    return dict(sorted(pairs.items()))


def compute_intersections(doc, net):
    """{key: [lat, lon]} for every needed pair that has a shared TIGER node, sorted by key."""
    out = {}
    for key, (street, av) in needed_pairs(doc).items():
        p = intersection(net, street, av)
        if p is not None:
            out[key] = p
    return out


def render_intersections(inter):
    """The `intersections` value, one entry per line, sorted keys, 6 dp, LF."""
    if not inter:
        return "{}"
    lines = [f"    {json.dumps(k)}: [{lat:.{COORD_DP}f}, {lon:.{COORD_DP}f}]" for k, (lat, lon) in sorted(inter.items())]
    return "{\n" + ",\n".join(lines) + "\n  }"


_MEMBER = re.compile(r'^  "intersections"\s*:\s*', re.M)


def replace_intersections(text, inter):
    """`text` with only the `intersections` member rewritten; every other character stays. A file without
    the member gets it before the final closing brace."""
    rendered = render_intersections(inter)
    m = _MEMBER.search(text)
    if m:
        _, end = json.JSONDecoder().raw_decode(text, m.end())
        return text[:m.end()] + rendered + text[end:]
    close = text.rstrip().rfind("}")
    if close < 0:
        raise BlockRuleError("no JSON object to add 'intersections' to")
    head = text[:close].rstrip()
    return f"{head},\n  \"intersections\": {rendered}\n{text[close:]}".rstrip("\n") + "\n"


def fill(path, net):
    """Rewrite only `intersections` in the rule file from `net`. Returns (written, needed) counts.
    The file is validated before and after; on any error nothing is written."""
    doc = load(path)
    with open(path, encoding="utf-8", newline="") as f:
        text = f.read()
    inter = compute_intersections(doc, net)
    new_text = replace_intersections(text, inter)
    new_doc = json.loads(new_text)
    if {k: v for k, v in new_doc.items() if k != "intersections"} != {k: v for k, v in doc.items() if k != "intersections"}:
        raise BlockRuleError("internal error: a member other than 'intersections' changed")
    validate(new_doc)
    if new_text != text:
        tmp = path + ".tmp"
        with open(tmp, "w", encoding="utf-8", newline="\n") as f:
            f.write(new_text)
        os.replace(tmp, path)
    return len(inter), len(needed_pairs(doc))


def main(argv=None):
    ap = argparse.ArgumentParser(description="Fill the intersections of the Block_Rule file from local TIGER data (offline).")
    ap.add_argument("--rule", default=RULE_PATH)
    ap.add_argument("--tiger-dir", default=TIGER_DIR)
    args = ap.parse_args(argv)
    import build_outlines, tiger2
    problems = [p for p in build_outlines.check_tiger(args.tiger_dir) if MANHATTAN_COUNTY in p]
    if problems:
        print("Block_Rule filler preflight failed:", file=sys.stderr)
        for p in problems:
            print("  " + p, file=sys.stderr)
        print(build_outlines.FETCH_HINT, file=sys.stderr)
        return EXIT_INVALID
    try:
        written, needed = fill(args.rule, tiger2.load(MANHATTAN_COUNTY, args.tiger_dir))
    except BlockRuleError as e:
        print(f"Block_Rule filler: {e}", file=sys.stderr)
        return EXIT_INVALID
    print(f"{args.rule}: {written} of {needed} (street, avenue) intersections found in TIGER")
    return 0


if __name__ == "__main__":
    sys.exit(main())
