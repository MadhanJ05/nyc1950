"""One-time, offline: move the old Split_Point lookups of tests/fixtures/geocode_cache.json into the
Corner_Cache data/ref/corner_cache.json. Spec: design.md, Data Models "Corner_Cache"; Requirement 4.4.

usage: migrate_corner_cache.py [--src tests/fixtures/geocode_cache.json] [--out data/ref/corner_cache.json]

The source file is only read. Each old entry "addr, City, ST" -> [{lat, lon, matched, pre}] becomes
matched (first non-flip match), direction_flip (every match flips an E/W request) or no_match (empty list).
Entries already in the output file are kept as they are, so a second run changes nothing.
No network access.
"""
import argparse, json, os, sys
from collections import Counter
import corners
from lib import FIXTURES

DEFAULT_SRC = os.path.join(FIXTURES, "geocode_cache.json")


def migrate(old, existing=None):
    """-> (entries, counts, skipped). counts: Counter of new statuses plus 'kept' (already in the output);
    skipped: [(old key, reason)]."""
    if not isinstance(old, dict) or "schema_version" in old:
        raise ValueError("source is not the old geocode_cache.json shape (a dict of match lists)")
    entries = dict(existing or {})
    counts, skipped, done = Counter(), [], {}
    for addr in sorted(old):
        key = corners.normalize_key(addr)
        if not key:
            skipped.append((addr, "empty key"))
            continue
        if key in done:
            skipped.append((addr, f"same key as {done[key]!r}"))
            continue
        done[key] = addr
        try:
            e = corners.from_legacy(addr, old[addr])
        except ValueError as ex:
            skipped.append((addr, str(ex)))
            continue
        if key in entries:
            counts["kept"] += 1
            continue
        entries[key] = e
        counts[e["status"]] += 1
    return entries, counts, skipped


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--src", default=DEFAULT_SRC)
    ap.add_argument("--out", default=corners.CACHE_PATH)
    a = ap.parse_args(argv)
    with open(a.src, encoding="utf-8") as f:
        old = json.load(f)
    existing = dict(corners.CornerCache.load(a.out).items())
    entries, counts, skipped = migrate(old, existing)
    corners.write_cache(a.out, entries)
    print(f"{len(old)} old entries -> {a.out} ({len(entries)} entries)")
    for k in ("matched", "direction_flip", "no_match", "kept"):
        print(f"  {k}: {counts[k]}")
    print(f"  skipped: {len(skipped)}")
    for addr, why in skipped:
        print(f"    {addr!r}: {why}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
