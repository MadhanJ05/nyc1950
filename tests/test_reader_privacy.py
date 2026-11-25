"""Privacy check for the page reader (page-reader task 2.6, Req 12.1, 12.4).

The reader must never ask a model for, store or show race. The files that define what is sent to the model
and what is stored must not contain whole-word `race` or `color`, or `column 9`, even in comments.
Free and offline: reads source text only.
"""
import os
import re

import pytest

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
READER = os.path.join(REPO, "app", "src", "lib", "reader")

# cache.ts does not exist until task 5.1; skipped while absent.
# header.ts is the page-header reader (task 5.15, Req 18.16).
FILES = ["prompts.ts", "types.ts", "cache.ts", "log.ts", "handlers.ts", "header.ts", "prompts.lock.json"]

FORBIDDEN = re.compile(r"\b(race|color)\b|\bcolumn\s*9\b", re.IGNORECASE)


@pytest.mark.parametrize("name", FILES)
def test_no_race_or_color_in_reader_files(name):
    path = os.path.join(READER, name)
    if not os.path.exists(path):
        pytest.skip(f"{name} does not exist yet")
    text = open(path, encoding="utf-8").read()
    hits = [(i + 1, line.strip()) for i, line in enumerate(text.splitlines()) if FORBIDDEN.search(line)]
    assert not hits, f"{name} mentions a forbidden term: {hits}"


def test_checker_catches_forbidden_terms():
    for bad in ("Race", "the COLOR field", "see Column 9", "column9", "(race)"):
        assert FORBIDDEN.search(bad), bad
    for ok in ("embrace", "colorful", "grace", "column 1", "column 90"):
        assert not FORBIDDEN.search(ok), ok


def test_schemas_have_no_forbidden_field():
    """The schemas live in prompts.ts, so the scan above covers them; also check property names directly."""
    text = open(os.path.join(READER, "prompts.ts"), encoding="utf-8").read()
    names = re.findall(r"^\s*(\w+):\s*\{\s*type:", text, re.MULTILINE)
    assert names, "no schema properties found in prompts.ts"
    assert not [n for n in names if FORBIDDEN.search(n)]


def _prompts_text():
    return open(os.path.join(READER, "prompts.ts"), encoding="utf-8").read()


def test_header_prompt_and_schema_are_covered():
    """Req 18.16: the header prompt and the header schema in prompts.ts, and header.ts, hold no forbidden term.

    The whole-file scan above already covers them. This test also proves that the header prompt and the header
    schema are really present in the scanned text, so a rename cannot silently take them out of the check.
    """
    text = _prompts_text()
    prompt = re.search(r"export const HEADER_PROMPT = `([^`]*)`", text)
    assert prompt, "HEADER_PROMPT not found in prompts.ts"
    schema = re.search(r"export const HEADER_SCHEMA = \{(.*?)\n\} as const;", text, re.DOTALL)
    assert schema, "HEADER_SCHEMA not found in prompts.ts"
    assert "Date sheet started" in prompt.group(1) and "Checked by" in prompt.group(1)
    for label, part in (("HEADER_PROMPT", prompt.group(1)), ("HEADER_SCHEMA", schema.group(1))):
        assert not FORBIDDEN.search(part), f"{label} mentions a forbidden term"
    header_ts = open(os.path.join(READER, "header.ts"), encoding="utf-8").read()
    assert not FORBIDDEN.search(header_ts)


def test_header_schema_has_exactly_the_three_fields():
    text = _prompts_text()
    schema = re.search(r"export const HEADER_SCHEMA = \{(.*?)\n\} as const;", text, re.DOTALL)
    assert schema
    props = re.search(r"properties: \{(.*?)\n  \},", schema.group(1), re.DOTALL)
    assert props
    names = re.findall(r"^\s{4}(\w+):", props.group(1), re.MULTILINE)
    assert names == ["date_started", "sheet_number", "enumerator_name"]
    assert not [n for n in names if FORBIDDEN.search(n)]


def test_cache_holds_geometry_support_and_no_forbidden_term():
    """Task 24.8: cache.ts now stores Page_Geometry; the whole-file scan must still pass over that code."""
    text = open(os.path.join(READER, "cache.ts"), encoding="utf-8").read()
    assert "isCanonicalGeometry" in text and "geometryKey" in text, "geometry cache code not found in cache.ts"
    assert not FORBIDDEN.search(text)
    types_ts = open(os.path.join(READER, "types.ts"), encoding="utf-8").read()
    assert "PageGeometry" in types_ts and not FORBIDDEN.search(types_ts)
