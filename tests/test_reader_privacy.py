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
FILES = ["prompts.ts", "types.ts", "cache.ts", "prompts.lock.json"]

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
