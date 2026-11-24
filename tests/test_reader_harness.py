"""pytest gate for the offline Reader_Harness (page-reader task 12.6; requirements 14.6, 14.7, 16.4).

Runs `npx tsx scripts/eval-reader.ts` from app/ in its default offline mode, so `.venv/bin/pytest -q`
enforces the accuracy floors and the baseline ratios (Sonnet house numbers, Haiku house numbers,
Sonnet surname and given-name Close_Match). The harness blocks every network connection itself and
never calls the Anthropic API. `--update-baseline` is never passed, and the test checks that
tests/baselines/ is byte-identical afterwards.
"""
import hashlib
import os
import shutil
import subprocess

import pytest

TESTS_DIR = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(TESTS_DIR)
APP = os.path.join(REPO, "app")
BASELINES = os.path.join(REPO, "tests", "baselines")
CLI = os.path.join("scripts", "eval-reader.ts")  # relative to app/, as `npx tsx app/scripts/eval-reader.ts` from the repo root


def _tree_hashes(root):
    out = {}
    for dirpath, _dirs, files in os.walk(root):
        for name in sorted(files):
            full = os.path.join(dirpath, name)
            with open(full, "rb") as f:
                out[os.path.relpath(full, root)] = hashlib.sha256(f.read()).hexdigest()
    return out


def test_reader_harness_passes_offline_and_leaves_baselines_unchanged():
    if shutil.which("node") is None or shutil.which("npx") is None:
        pytest.skip("node/npx not found on PATH: cannot run the TypeScript reader harness")
    if not os.path.isdir(os.path.join(APP, "node_modules")):
        pytest.skip("app/node_modules is missing: run `npm --prefix app install` to enable the reader harness gate")
    if not os.path.isfile(os.path.join(APP, "node_modules", ".bin", "tsx")):
        pytest.skip("tsx is not installed in app/node_modules: run `npm --prefix app install`")

    before = _tree_hashes(BASELINES)
    # No key is passed to the child, and `--no-install` stops npx from fetching anything.
    env = {k: v for k, v in os.environ.items() if not k.startswith("ANTHROPIC_")}
    try:
        proc = subprocess.run(
            ["npx", "--no-install", "tsx", CLI],
            cwd=APP, env=env, capture_output=True, text=True, timeout=120,
        )
    finally:
        after = _tree_hashes(BASELINES)

    assert after == before, "tests/baselines/ changed during the harness run"
    out = proc.stdout
    report = f"exit {proc.returncode}\n--- stdout ---\n{out}\n--- stderr ---\n{proc.stderr}"
    assert proc.returncode == 0, "reader harness failed (accuracy floor, baseline ratio or input check)\n" + report
    assert "RESULT: PASS" in out, report
    gated = [line for line in out.splitlines() if line.startswith("GATED")]
    assert len(gated) == 4, report
    assert all(line.rstrip().endswith("ok") for line in gated), report
