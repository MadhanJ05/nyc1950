"""The offline regression script and its recommended hook never call the network or paid APIs (offline, fast).

The hook definition is kept in scripts/ (the coordinator copies it to .kiro/hooks/, which is owner-controlled).
Timeout unit: the existing .kiro/hooks/guard.json uses `"timeout": 10` for a Python script that returns instantly,
so the unit is taken to be seconds.
"""
import json
import os
import re

import pytest

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SCRIPT = os.path.join(REPO, "scripts", "regression-check.sh")
HOOK = os.path.join(REPO, "scripts", "resolver-regression.hook.json")

FORBIDDEN = [
    "geocode:refresh", "--geocode", "fetch_data.sh", "RUN_SLOW", "--update-baseline",
    "run_pages", "run_households", "resolver_llm", "latency.py", "anthropic",
]
REQUIRED = [
    ".venv/bin/pytest -q",
    "npm --prefix app run test -- --run",
    "npm --prefix app run typecheck",
    "npm --prefix app run eval:resolver",
]
TRIGGERS = {
    "PreToolUse", "PermissionRequest", "PostToolUse", "SessionStart", "Stop", "UserPromptSubmit",
    "PreTaskExec", "PostTaskExec", "PreCompact", "PostCompact", "PostFileCreate", "PostFileSave", "PostFileDelete",
}


def read(path):
    with open(path, encoding="utf-8") as f:
        return f.read()


def forbidden_in(text):
    low = text.lower()
    return [s for s in FORBIDDEN if s.lower() in low]


def test_script_exists_and_is_executable():
    assert os.path.isfile(SCRIPT)
    assert os.access(SCRIPT, os.X_OK)
    assert read(SCRIPT).startswith("#!")


def test_script_has_no_network_or_paid_commands():
    assert forbidden_in(read(SCRIPT)) == []


@pytest.mark.parametrize("cmd", REQUIRED)
def test_script_runs_required_commands(cmd):
    assert cmd in read(SCRIPT)


def test_script_exits_nonzero_on_failure():
    text = read(SCRIPT)
    assert re.search(r'\[ "\$failed" -eq 0 \]\s*$', text)


@pytest.fixture(scope="module")
def hook():
    return json.loads(read(HOOK))


def test_hook_schema(hook):
    assert set(hook) == {"version", "hooks"}
    assert hook["version"] == "v1"
    assert isinstance(hook["hooks"], list) and len(hook["hooks"]) == 1
    h = hook["hooks"][0]
    assert set(h) <= {"name", "description", "trigger", "matcher", "action", "timeout"}
    assert {"name", "description", "trigger", "action", "timeout"} <= set(h)
    assert isinstance(h["name"], str) and h["name"]
    assert isinstance(h["description"], str) and h["description"]
    assert h["trigger"] in TRIGGERS
    if "matcher" in h:
        re.compile(h["matcher"])
    assert h["action"]["type"] in ("command", "agent")
    key = "command" if h["action"]["type"] == "command" else "prompt"
    assert set(h["action"]) == {"type", key}
    assert isinstance(h["action"][key], str) and h["action"][key]
    assert isinstance(h["timeout"], (int, float)) and not isinstance(h["timeout"], bool)


def test_hook_command_points_at_script_and_is_clean(hook):
    h = hook["hooks"][0]
    text = h["action"].get("command") or h["action"].get("prompt")
    assert "scripts/regression-check.sh" in text
    assert forbidden_in(text) == []
    assert forbidden_in(json.dumps(hook)) == []


def test_hook_timeout_is_reasonable(hook):
    assert 0 < hook["hooks"][0]["timeout"] <= 60
