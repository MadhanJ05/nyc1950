"""Write tests/fixtures/street_similarity_golden.json: Street_Similarity and Street_Snap golden table.

Free and offline (page-reader task 27.3, requirement 22.11, design 19.7 and 19.8). The TypeScript port
`app/src/lib/reader/streets.ts` (task 27.4) is checked against this table: every pair for `m` and `t`
exactly and the ratio within 1e-12, every snap row for the exact expected string.

Table layout: {"pairs": [...], "schema_version": 1, "snaps": [...]}, one row per line, sorted keys, final LF.

pairs: {a, b, m, t, ratio}
  `a` and `b` are street texts in Street_Key style (lowercase direction, core name, street type joined by
  single spaces, ordinals already removed), or the empty string, or (3 rows) a long string of 200+ characters
  that exercises difflib's `autojunk` rule. `m` is the sum of the sizes of the matching blocks of
  `difflib.SequenceMatcher(None, a, b)` and `t = len(a) + len(b)`. `ratio` is `SequenceMatcher.ratio()`, a JSON
  number written with `repr`, so it round-trips. Pairs are ordered, because difflib is not symmetric:
  (a, b) and (b, a) can differ in `m`. When `t` is 0 the ratio is 1.0 (difflib's own rule).
  `blue quill ave` against `blue hill ave` is m 12, t 27, ratio 0.8888888888888888 (which rounds to 0.8889).

snaps: {effective, known, expected}
  `effective` is the Effective_Street and `known` the Known_Street_Set, both as Street_Key-style texts (the
  TypeScript test passes them through `canonicalStreet` and `normalize` as the runtime does). `known` is in a
  deliberately mixed order. `expected` is the snapped street, copied exactly as it is written in `known`, or
  the empty string when no snap applies. No Alias_Table is used (the TypeScript test passes an empty one).

The Street_Snap rule implemented by `snap_street` below (all comparisons in exact integers, never floats):
  Notation: for a known street k, (M, T) = (matching chars, len(a) + len(b)) of
  `difflib.SequenceMatcher(None, e, k)`, where e is `format(normalize(effective))` and k is
  `format(normalize(known street))`. The first argument of SequenceMatcher is the effective street.
  Known streets that do not normalize, or whose core is empty, are skipped. Two streets have equal Street_Keys
  when (dir, core, type) are equal as tuples.
  0. effective that does not normalize, or whose core is empty            -> "".
  1. If effective is a Street_Match of a known street (equal dir and core, and equal type or no type on
     either side)                                                        -> "" (already a member, no snap).
  2. Best similarity: the greatest M/T over the known streets, compared as M1*T2 > M2*T1.
     When two or more streets with different Street_Keys share the greatest
     similarity (M1*T2 == M2*T1)                                         -> "" (a tie never snaps).
     When the tied streets have equal Street_Keys, best is the one with the smallest text.
  3. Return "" unless all of these hold for best:
       a. 200*M >= 88*T                                  (similarity >= 0.88)
       b. both cores are non-empty and start with the same letter
       c. neither core contains a digit
       d. the directions are equal when both are non-empty
       e. for every other known street with a different Street_Key (no alias relatives exist here):
          40*(M1*T2 - M2*T1) >= T1*T2                    (best exceeds it by at least 0.05)
  4. Otherwise the answer is best's text exactly as written in `known`.
  The result does not depend on the order of `known`. `build()` checks that on every row (reversed and sorted).
  Rows avoid known streets that share direction and core and differ only in type, where the spec text
  "different Street_Key" would be ambiguous. `build()` asserts that none exists.

Usage: python pipeline/street_similarity_golden.py [--check]
  --check compares the committed file with a fresh build and exits 1 on a difference. It writes nothing.
"""
import difflib, json, os, sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import street_key  # noqa: E402  (pure module, no I/O at import time)

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(REPO, "tests", "fixtures", "street_similarity_golden.json")
SCHEMA_VERSION = 1

# Fixed built-in names in Street_Key style. Boston and Manhattan, with directions, digits and bare cores.
BOSTON = [
    "blue hill ave", "hiawatha rd", "mattapan st", "columbia rd", "washington st", "warren st",
    "belle isle ave", "dudley st", "tremont st", "w newton st", "n margin st", "s huntington ave",
    "commonwealth ave", "blue ledge dr", "cambridge st", "staniford st", "lomasney way", "causeway st",
]
MANHATTAN = [
    "e 7 st", "w 64 st", "amsterdam ave", "columbus ave", "broadway", "w end ave", "w central park",
    "e 116 st", "w 65 st", "lenox ave", "madison ave", "park ave s", "w 63 st", "e 7 ave",
    "st nicholas ave", "riverside dr", "fort washington ave", "bowery",
]
# Subset used for the OCR-style misreads (names with at least four letters).
MISREAD_BASE = [
    "blue hill ave", "hiawatha rd", "mattapan st", "columbia rd", "washington st", "warren st",
    "amsterdam ave", "columbus ave", "broadway", "w end ave", "lenox ave", "madison ave",
    "riverside dr", "belle isle ave", "commonwealth ave", "tremont st",
]
# (old, new): the first occurrence of `old` in the name is replaced by `new`. Letters a handwriting reader confuses.
MISREAD_RULES = [("h", "q"), ("l", "t"), ("i", "l"), ("e", "c"), ("n", "u"), ("a", "o"), ("m", "rn"),
                 ("r", "n"), ("w", "v"), ("t", "f"), ("u", "n"), ("d", "cl"), ("s", "5"), ("b", "h")]
RULES_PER_NAME = 5

# Hand-picked pairs: the known near-misses, directions, digits, empty cores and the cases difflib treats unusually.
HAND_PAIRS = [
    ("blue quill ave", "blue hill ave"),
    ("blue hill ave", "blue quill ave"),
    ("blue quill ave", "hiawatha rd"),
    ("blue quill ave", "belle isle ave"),
    ("hiawatha rd", "blue hill ave"),
    ("hiawatha rd", "hiawatha rd"),
    ("hiawatha rd", "hiawatha"),
    ("mattapan st", "mattapan"),
    ("mattapan", "mattapan st"),
    ("mattapan st", "mattapan ave"),
    ("matapan st", "mattapan st"),
    ("columbia rd", "columbus ave"),
    ("washington st", "warren st"),
    ("warren st", "washington st"),
    ("wasington st", "washington st"),
    ("n washington st", "s washington st"),
    ("n washington st", "washington st"),
    ("washington st", "n washington st"),
    ("e 7 st", "e 7 st"),
    ("e 7 st", "e 8 st"),
    ("e 7 st", "w 7 st"),
    ("e 7 st", "e 7 ave"),
    ("e 7 st", "e 116 st"),
    ("e 1000 st", "e 1006 st"),
    ("w 64 st", "w 65 st"),
    ("w 64 st", "w 63 st"),
    ("w 64 st", "w 46 st"),
    ("w 164 st", "w 154 st"),
    ("w 64 st", "64"),
    ("64", "w 64 st"),
    ("amsterdan ave", "amsterdam ave"),
    ("amsterdam ave", "amsterdan ave"),
    ("amsterdam ave", "w amsterdam ave"),
    ("amsterdam ave", "columbus ave"),
    ("broadway", "broadway"),
    ("broadway", "broadwav"),
    ("broadwav", "broadway"),
    ("w end ave", "w end ave"),
    ("w end ave", "e end ave"),
    ("w central park", "central park w"),
    ("park ave s", "park ave"),
    ("park ave s", "madison ave"),
    ("st nicholas ave", "saint nicholas ave"),
    ("s huntington ave", "huntington ave"),
    ("a" * 11, "a" * 14),
    ("a" * 21, "a" * 27),
    ("a", "a"),
    ("a", "b"),
    ("ab", "ba"),
    ("abcd", "bcda"),
    ("aaaa", "aa"),
    ("ave", "ave"),
    ("st", "ave"),
    ("e", "w"),
    ("", ""),
    ("", "blue hill ave"),
    ("blue hill ave", ""),
    ("", "e"),
    ("e", ""),
    ("e 7 st", ""),
    ("   ", "blue hill ave"),
    ("blue  hill ave", "blue hill ave"),
    ("blue hill ave ", "blue hill ave"),
    ("BLUE HILL AVE", "blue hill ave"),
    ("blue hill avenue", "blue hill ave"),
    ("dudley st", "dudley"),
    ("tremont st", "tremont"),
    ("cambridge st", "cambridge"),
    ("lomasney way", "causeway st"),
    ("staniford st", "stanford st"),
    ("commonwealth ave", "commonwealth av"),
    ("commonwealth ave", "common wealth ave"),
]
# Long strings: a `b` of 200 or more characters switches difflib's autojunk on (popular characters become junk).
LONG_A = "blue hill ave"
LONG_B = " ".join(["blue hill ave"] * 16)  # 223 characters
LONG_PAIRS = [(LONG_A, LONG_B), (LONG_B, LONG_A), (LONG_B, LONG_B.replace("hill", "quill", 3))]

# Snap rows: (effective, known set). The known sets are in a fixed, deliberately mixed order.
BOSTON_KNOWN = [
    "tremont st", "hiawatha rd", "blue hill ave", "warren st", "columbia rd", "mattapan st",
    "washington st", "belle isle ave", "dudley st", "w newton st", "n margin st", "s huntington ave",
]
MANHATTAN_KNOWN = [
    "w 64 st", "amsterdam ave", "e 7 st", "columbus ave", "broadway", "w end ave", "lenox ave",
    "w 65 st", "madison ave", "park ave s", "w 63 st", "e 116 st",
]
SNAP_INPUTS = [
    # the case that matters: 0.8889, margin 0.175 over the second best (belle isle ave, 0.7143)
    ("blue quill ave", BOSTON_KNOWN),
    ("blue quill ave", list(reversed(BOSTON_KNOWN))),
    ("blue quill ave", sorted(BOSTON_KNOWN)),
    # Hiawatha Rd is a member; Blue Quill Ave is not corrected to it (NYC_Boston_Key line 29)
    ("hiawatha rd", BOSTON_KNOWN),
    ("hiawatha", BOSTON_KNOWN),
    # already members: no snap (including a missing type)
    ("blue hill ave", BOSTON_KNOWN),
    ("blue hill", BOSTON_KNOWN),
    ("mattapan st", BOSTON_KNOWN),
    ("e 7 st", MANHATTAN_KNOWN),
    ("broadway", MANHATTAN_KNOWN),
    # one letter misread, high similarity, a clear winner
    ("matapan st", BOSTON_KNOWN),
    ("wasington st", BOSTON_KNOWN),
    ("amsterdan ave", MANHATTAN_KNOWN),
    ("columbus ave", MANHATTAN_KNOWN),
    ("broadwav", MANHATTAN_KNOWN),
    ("lenox avc", MANHATTAN_KNOWN),
    # empty and invalid effective streets, empty and unusable known sets
    ("", BOSTON_KNOWN),
    ("   ", BOSTON_KNOWN),
    ("!!!", BOSTON_KNOWN),
    ("blue quill ave", []),
    ("blue quill ave", ["", "!!!"]),
    # below 0.88
    ("blue quill dr", BOSTON_KNOWN),
    ("hiawata", BOSTON_KNOWN),
    ("warrenton st", BOSTON_KNOWN),
    ("xyz ave", MANHATTAN_KNOWN),
    # numbered streets are never snapped, even at a high similarity
    ("e 1000 st", ["e 1006 st", "w 64 st", "amsterdam ave"]),
    ("w 64 st", ["w 65 st", "w 63 st", "e 7 st"]),
    ("w 66 st", MANHATTAN_KNOWN),
    # first letters differ
    ("bamsterdam ave", ["amsterdam ave", "columbus ave"]),
    ("kattapan st", BOSTON_KNOWN),
    # directions
    ("n washington st", BOSTON_KNOWN),
    ("s washington st", ["n washington st", "tremont st"]),
    ("w amsterdan ave", ["e amsterdam ave", "columbus ave"]),
    ("amsterdan ave", ["w amsterdam ave", "columbus ave"]),
    ("w amsterdan ave", ["amsterdam ave", "columbus ave"]),
    ("w amsterdan ave", ["w amsterdam ave", "columbus ave"]),
    # ties never snap (two different streets at the same highest similarity)
    ("blue quill ave", ["blue hill ave", "blue hilt ave", "tremont st"]),
    ("matapan st", ["mattapan st", "matapan sf"]),
    # two streets with equal highest similarity (0.9375 each) and different Street_Keys: a tie never snaps
    ("commonwealth ave", ["commonwealth avx", "commonwealth avy", "tremont st"]),
    ("warren st", ["warrens st", "warrene st"]),
    # tied streets with equal Street_Keys ("av" is "ave"): not a tie, the smallest text wins
    ("blue quill ave", ["blue hill ave", "blue hill av", "tremont st"]),
    # synthetic boundaries on runs of "a" (exact integer limits): ratio exactly 0.88, just below, just above
    ("a" * 11, ["a" * 14]),
    ("a" * 21, ["a" * 27]),
    ("a" * 21, ["a" * 26]),
    # margin exactly 0.05 snaps (0.9167 against 0.8667), margin just below 0.05 (0.9767 against 0.9268) does not
    ("a" * 13, ["a" * 11, "a" * 17]),
    ("a" * 22, ["a" * 21, "a" * 19]),
    # a close, unrelated second best: the margin is below 0.05
    ("blue hilt ave", ["blue hill ave", "blue hall ave", "tremont st"]),
    ("blue hilt ave", ["blue hill ave", "blue hilt ave x"]),
    ("dudley st", ["dudlev st", "dudloy st", "dudley sq"]),
    # a clear winner with a distant second
    ("blue hilt ave", ["blue hill ave", "tremont st", "hiawatha rd"]),
    ("commonwealth ave", ["commonwealth av", "commonwealth ave x", "tremont st"]),
    ("commonwealth avs", ["commonwealth ave", "tremont st"]),
    ("columbia rd", ["columbia rd", "columbus rd", "columbia rd x"]),
    ("columbla rd", ["columbia rd", "columbus rd", "tremont st"]),
    ("st nicholas ave", ["st nicholas ave", "riverside dr"]),
    ("st nicholas av", ["st nicholas ave", "riverside dr"]),
    ("riverside dr", ["riverside dr", "riverdale dr"]),
    ("rivercide dr", ["riverside dr", "riverdale dr"]),
    ("central park w", ["w central park", "riverside dr"]),
]


def pair_row(a, b):
    sm = difflib.SequenceMatcher(None, a, b)
    m = sum(block.size for block in sm.get_matching_blocks())
    t = len(a) + len(b)
    ratio = sm.ratio()
    assert ratio == (2.0 * m / t if t else 1.0), (a, b)
    return {"a": a, "b": b, "m": m, "t": t, "ratio": ratio}


def _misreads(name):
    out = []
    for old, new in MISREAD_RULES:
        if old in name:
            out.append(name.replace(old, new, 1))
        if len(out) == RULES_PER_NAME:
            break
    return out


def pair_inputs():
    pairs = list(HAND_PAIRS)
    pairs += LONG_PAIRS
    # each base name against its misreads, in both orders of arguments for the first misread
    for name in MISREAD_BASE:
        for i, bad in enumerate(_misreads(name)):
            pairs.append((bad, name))
            if i == 0:
                pairs.append((name, bad))
    # unrelated pairs: name i of the combined list against name (7*i + 3) mod n
    names = sorted(set(BOSTON + MANHATTAN))
    n = len(names)
    for i, a in enumerate(names):
        j = (7 * i + 3) % n
        if j != i:
            pairs.append((a, names[j]))
    # each pair with an added direction prefix (directions in both texts, and in one only)
    for a, b in (("washington st", "warren st"), ("tremont st", "tremont st"), ("amsterdam ave", "amsterdan ave")):
        for da, db in (("n", "n"), ("n", "s"), ("w", "")):
            pairs.append(((da + " " + a).strip(), (db + " " + b).strip()))
    seen, out = set(), []
    for p in pairs:
        if p not in seen:
            seen.add(p)
            out.append(p)
    return sorted(out)


# ---------- the independent snap implementation (plain Python, no table, no TypeScript logic) ----------

def _matching(a, b):
    sm = difflib.SequenceMatcher(None, a, b)
    return sum(block.size for block in sm.get_matching_blocks()), len(a) + len(b)


def snap_street(effective, known):
    """Step 0 to 4 of the module docstring. Returns the snapped street text as written in `known`, or ''."""
    ek = street_key.normalize(effective)
    if ek is None or ek.core == "":
        return ""
    cands = []  # (text as written, key, M, T)
    etext = street_key.format(ek)
    for text in known:
        kk = street_key.normalize(text)
        if kk is None or kk.core == "":
            continue
        if kk.dir == ek.dir and kk.core == ek.core and (kk.type == ek.type or kk.type == "" or ek.type == ""):
            return ""  # already a member
        m, t = _matching(etext, street_key.format(kk))
        cands.append((text, kk, m, t))
    if not cands:
        return ""
    # greatest M/T by cross multiplication, never by float
    top = cands[0]
    for c in cands[1:]:
        if c[2] * top[3] > top[2] * c[3]:
            top = c
    tied = [c for c in cands if c[2] * top[3] == top[2] * c[3]]
    if len({c[1] for c in tied}) > 1:
        return ""  # a tie between different Street_Keys never snaps
    best = min(tied, key=lambda c: c[0])
    _, bk, bm, bt = best
    if 200 * bm < 88 * bt:
        return ""
    if ek.core[0] != bk.core[0]:
        return ""
    if any(ch.isdigit() for ch in ek.core) or any(ch.isdigit() for ch in bk.core):
        return ""
    if ek.dir and bk.dir and ek.dir != bk.dir:
        return ""
    for c in cands:
        if c[1] == bk:
            continue
        if 40 * (bm * c[3] - c[2] * bt) < bt * c[3]:
            return ""
    return best[0]


def snap_rows():
    rows = []
    for effective, known in SNAP_INPUTS:
        _assert_no_type_ambiguity(known)
        expected = snap_street(effective, known)
        # the result must not depend on the order of the known streets
        assert snap_street(effective, list(reversed(known))) == expected, (effective, known)
        assert snap_street(effective, sorted(known)) == expected, (effective, known)
        rows.append({"effective": effective, "known": list(known), "expected": expected})
    return rows


def _assert_no_type_ambiguity(known):
    seen = {}
    for text in known:
        k = street_key.normalize(text)
        if k is None:
            continue
        other = seen.setdefault((k.dir, k.core), k.type)
        assert other == k.type, ("same direction and core, different type", known)


def build():
    pairs = [pair_row(a, b) for a, b in pair_inputs()]
    snaps = snap_rows()
    below = sum(1 for r in pairs if 200 * r["m"] < 88 * r["t"])
    above = len(pairs) - below
    assert len(pairs) >= 100 and below >= 10 and above >= 10, (len(pairs), below, above)
    assert any(r["a"] == "blue quill ave" and r["b"] == "blue hill ave" and r["ratio"] == 0.8888888888888888
               for r in pairs)
    assert len(snaps) >= 20
    return {"schema_version": SCHEMA_VERSION, "pairs": pairs, "snaps": snaps}


def render(table):
    """One row per line, sorted keys, ASCII only, final LF. Floats go through repr (json.dumps does that)."""
    def rows(name):
        body = ",\n".join("  " + json.dumps(r, sort_keys=True, ensure_ascii=True, separators=(", ", ": "))
                          for r in table[name])
        return "[\n" + body + "\n ]"

    return ('{\n "pairs": ' + rows("pairs") + ',\n "schema_version": ' + str(table["schema_version"])
            + ',\n "snaps": ' + rows("snaps") + "\n}\n")


def main(argv):
    text = render(build())
    if "--check" in argv:
        with open(OUT, "rb") as fh:
            same = fh.read() == text.encode("utf-8")
        print("street_similarity_golden: " + ("up to date" if same else "DIFFERS from a fresh build"))
        return 0 if same else 1
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    tmp = OUT + ".tmp"
    with open(tmp, "wb") as fh:
        fh.write(text.encode("utf-8"))
    os.replace(tmp, OUT)
    table = json.loads(text)
    below = sum(1 for r in table["pairs"] if 200 * r["m"] < 88 * r["t"])
    print(f"wrote {OUT}: {len(table['pairs'])} pairs ({below} below 0.88, {len(table['pairs']) - below} at or above), "
          f"{len(table['snaps'])} snap rows")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
