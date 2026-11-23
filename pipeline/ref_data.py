"""Committed reference data loaders. Spec: .kiro/specs/district-resolver/design.md, Data Models.

load_aliases("data/ref/aliases.json") -> {"manhattan": [AliasEntry, ...], "boston": [...]}

Any problem raises AliasTableError, whose message names the file and, where applicable, the
city and the `old` street name of the invalid entry (requirement 5.6). The builder turns that
into a non-zero exit before it writes any outline.
"""
import json
from typing import NamedTuple, Optional

from street_key import StreetKey, normalize

SUPPORTED_SCHEMA_VERSION = 1
MAX_SOURCE_LEN = 500


class AliasTableError(ValueError):
    """The Alias_Table file is missing, unreadable, not valid JSON, or has an invalid entry."""


class AliasEntry(NamedTuple):
    old: str                    # 1950 street name as written in the table
    old_key: StreetKey          # normalized 1950 name
    new: Optional[str]          # modern street name, or None when vanished
    new_key: Optional[StreetKey]
    vanished: bool
    source: str


def _fail(path, city, old, problem):
    where = f"{path}"
    if city is not None:
        where += f", city {city!r}"
    if old is not None:
        where += f", old {old!r}"
    raise AliasTableError(f"{where}: {problem}")


def _nonblank_str(v):
    return isinstance(v, str) and v.strip() != ""


def _parse_entry(path, city, idx, raw):
    if not isinstance(raw, dict):
        _fail(path, city, f"<entry {idx}>", "entry is not an object")
    old = raw.get("old")
    label = old if isinstance(old, str) and old else f"<entry {idx}>"
    if not _nonblank_str(old):
        _fail(path, city, label, "missing or empty field 'old'")
    old_key = normalize(old)
    if old_key is None:
        _fail(path, city, old, "field 'old' is not a valid street name")

    has_new = "new" in raw
    has_vanished = "vanished" in raw
    if has_new == has_vanished:
        _fail(path, city, old, "exactly one of 'new' or 'vanished' is required")
    new, new_key = None, None
    if has_new:
        new = raw["new"]
        if not _nonblank_str(new):
            _fail(path, city, old, "missing or empty field 'new'")
        new_key = normalize(new)
        if new_key is None:
            _fail(path, city, old, "field 'new' is not a valid street name")
    elif raw["vanished"] is not True:
        _fail(path, city, old, "field 'vanished' must be true")

    source = raw.get("source")
    if not _nonblank_str(source):
        _fail(path, city, old, "missing or empty field 'source'")
    if len(source) > MAX_SOURCE_LEN:
        _fail(path, city, old, f"field 'source' is longer than {MAX_SOURCE_LEN} characters")
    return AliasEntry(old, old_key, new, new_key, has_vanished, source)


def load_aliases(path) -> dict:
    """Read and validate the Alias_Table. Returns {city: [AliasEntry, ...]} in file order."""
    path = str(path)
    try:
        with open(path, encoding="utf-8") as f:
            data = json.load(f)
    except FileNotFoundError:
        _fail(path, None, None, "file is missing")
    except json.JSONDecodeError as e:
        _fail(path, None, None, f"not valid JSON ({e})")
    except (OSError, UnicodeDecodeError) as e:
        _fail(path, None, None, f"cannot be read ({e})")

    if not isinstance(data, dict):
        _fail(path, None, None, "top level is not an object")
    if data.get("schema_version") != SUPPORTED_SCHEMA_VERSION:
        _fail(path, None, None, f"schema_version must be {SUPPORTED_SCHEMA_VERSION}, found {data.get('schema_version')!r}")
    cities = data.get("cities")
    if not isinstance(cities, dict):
        _fail(path, None, None, "missing or invalid field 'cities'")

    out = {}
    for city, entries in cities.items():
        if not isinstance(entries, list):
            _fail(path, city, None, "city entries are not a list")
        out[city] = [_parse_entry(path, city, i, e) for i, e in enumerate(entries)]
    return out
