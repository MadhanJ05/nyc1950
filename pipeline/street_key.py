"""Street_Normalizer (Python side). Spec: .kiro/specs/district-resolver/design.md section 1.2.

normalize("S Huntington Ave") -> StreetKey("s", "huntington", "ave")
normalize("Huntington Ave S") -> StreetKey("s", "huntington", "ave")
normalize("") -> None  (the explicit invalid result; never raises)

The TypeScript mirror (app/src/lib/resolver/streetKey.ts) must agree on every entry of
tests/fixtures/street_keys_golden.json.
"""
import re
from typing import NamedTuple, Optional

MAX_LEN = 200

TYPES = {"ave": "ave", "avenue": "ave", "av": "ave", "st": "st", "street": "st", "blvd": "blvd", "boulevard": "blvd",
         "rd": "rd", "road": "rd", "pl": "pl", "place": "pl", "ct": "ct", "court": "ct", "dr": "dr", "drive": "dr",
         "pkwy": "pkwy", "parkway": "pkwy", "ter": "ter", "terrace": "ter", "hwy": "hwy", "highway": "hwy",
         "way": "way", "ln": "ln", "lane": "ln", "cir": "cir", "circle": "cir", "sq": "sq", "square": "sq"}
DIRMAP = {"n": "n", "s": "s", "e": "e", "w": "w", "ne": "ne", "nw": "nw", "se": "se", "sw": "sw",
          "north": "n", "south": "s", "east": "e", "west": "w", "northeast": "ne", "northwest": "nw",
          "southeast": "se", "southwest": "sw"}
DIRS = set(DIRMAP)


class StreetKey(NamedTuple):
    dir: str
    core: str
    type: str


def normalize(name) -> Optional[StreetKey]:
    """Return the Street_Key of a street name, or None (invalid) for a non-string, empty,
    over-200-character or letter-and-digit-free name."""
    if not isinstance(name, str) or not name or len(name) > MAX_LEN:
        return None
    s = name.lower()
    s = re.sub(r"^\s*(?:saint|st\.)\s+", "st ", s)
    s = re.sub(r"[^a-z0-9 ]", " ", s)
    toks = s.split()
    if not toks:
        return None
    toks = ["mount" if t == "mt" else t for t in toks]  # "Mt. Morris Park W" and TIGER "Mount Morris Park W"
    merged = []
    for t in toks:  # 'n' 'e' -> 'ne' (handles "N.E." and "N E")
        if merged and merged[-1] in ("n", "s") and t in ("e", "w"):
            merged[-1] += t
        else:
            merged.append(t)
    toks = merged
    typ, trail = "", ""
    changed = True
    while changed and len(toks) > 1:
        changed = False
        if toks[-1] in TYPES:
            t = TYPES[toks.pop()]
            typ = typ or t
            changed = True
        elif toks[-1] in DIRS:
            d = toks.pop()
            trail = trail or d
            changed = True
    lead = ""
    if len(toks) > 1 and toks[0] in DIRS:
        lead = toks.pop(0)
    d = lead or trail
    return StreetKey(DIRMAP[d] if d else "", " ".join(toks), typ)


def format(key) -> str:  # noqa: A001  (name fixed by the design)
    """Join the non-empty parts of a Street_Key with single spaces: normalize(format(k)) == k."""
    return " ".join(p for p in key if p)
