"""Meta-tests for the pytest money guard (page-reader task 1.2, requirements 16.1, 16.2, 16.4).

No network is used. Deliberate attempts go either through a second guard installed over spies (the
spies prove that nothing was sent), or through the autouse guard after checking that it is installed
(the guard raises before any DNS lookup or connection).
"""
import os
import shutil
import socket
import subprocess
import sys
import textwrap
import xml.etree.ElementTree as ET

import pytest

import anthropic_guard as ag

TESTS_DIR = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(TESTS_DIR)


def test_host_matching():
    for h in ["api.anthropic.com", "API.Anthropic.COM", "api.anthropic.com.", b"api.anthropic.com", " api.anthropic.com "]:
        assert ag.is_blocked_host(h), h
    for h in ["example.com", "anthropic.com", "api.anthropic.com.evil.example", "localhost", "", None, 443]:
        assert not ag.is_blocked_host(h), h


def test_second_guard_over_spies_blocks_before_any_send(monkeypatch, request):
    calls = []
    monkeypatch.setattr(socket, "getaddrinfo", lambda *a, **k: calls.append(("getaddrinfo", a)) or [])
    monkeypatch.setattr(socket, "create_connection", lambda *a, **k: calls.append(("create_connection", a)))
    guard = ag.AnthropicGuard(request.node.nodeid)
    ag.install(guard, monkeypatch)

    with pytest.raises(ag.AnthropicBlocked) as e1:
        socket.getaddrinfo("api.anthropic.com", 443)
    with pytest.raises(ag.AnthropicBlocked) as e2:
        socket.create_connection(("API.ANTHROPIC.COM.", 443), timeout=1)
    with pytest.raises(OSError):  # looks like a network failure to code that catches OSError
        socket.getaddrinfo(b"api.anthropic.com", 443)

    assert calls == []  # the spies, which stand for the real functions, were never reached
    assert request.node.nodeid in str(e1.value) and request.node.nodeid in str(e2.value)
    assert [a.via for a in guard.attempts] == ["socket.getaddrinfo", "socket.create_connection", "socket.getaddrinfo"]
    assert request.node.nodeid in guard.failure_message()

    # Other hosts go straight through to the originals (here the spies).
    socket.getaddrinfo("example.com", 443)
    socket.create_connection(("example.com", 443))
    assert [c[0] for c in calls] == ["getaddrinfo", "create_connection"]
    assert len(guard.attempts) == 3


def test_autouse_guard_blocks_names_the_test_and_can_be_acknowledged(anthropic_guard, request):
    # Checked before the attempt: if the guard were missing, nothing below would run.
    assert socket.getaddrinfo.__name__ == "guarded_getaddrinfo"
    assert socket.create_connection.__name__ == "guarded_create_connection"
    name = request.node.nodeid

    with pytest.raises(ag.AnthropicBlocked) as e:
        socket.getaddrinfo("api.anthropic.com", 443)
    assert name in str(e.value)
    with pytest.raises(ag.AnthropicBlocked):
        socket.create_connection(("api.anthropic.com", 443))

    assert name in anthropic_guard.failure_message()
    taken = anthropic_guard.acknowledge()
    assert [(a.test, a.host, a.via) for a in taken] == [
        (name, "api.anthropic.com", "socket.getaddrinfo"),
        (name, "api.anthropic.com", "socket.create_connection"),
    ]
    assert anthropic_guard.attempts == []  # cleared: this test itself passes


CHILD_TESTS = textwrap.dedent(
    '''
    import socket

    def test_swallows_getaddrinfo_error():
        try:
            socket.getaddrinfo("api.anthropic.com", 443)
        except OSError:
            pass

    def test_swallows_create_connection_error():
        try:
            socket.create_connection(("api.anthropic.com", 443))
        except Exception:
            pass

    def test_makes_no_attempt():
        assert 1 + 1 == 2

    def test_acknowledges_its_attempt(anthropic_guard):
        try:
            socket.getaddrinfo("api.anthropic.com", 443)
        except OSError:
            pass
        assert len(anthropic_guard.acknowledge()) == 1

    def test_passes_after_an_earlier_violation():
        assert True
    '''
)


def test_a_swallowed_attempt_fails_the_test_that_made_it(tmp_path):
    tmp = os.path.join(REPO, "tests", "results", "tmp", "money_guard_py")
    shutil.rmtree(tmp, ignore_errors=True)
    os.makedirs(tmp)
    with open(os.path.join(tmp, "test_child.py"), "w") as f:
        f.write(CHILD_TESTS)
    junit = os.path.join(tmp, "junit.xml")
    env = {**os.environ, "PYTHONPATH": TESTS_DIR, "ANTHROPIC_API_KEY": ""}
    proc = subprocess.run(
        [sys.executable, "-m", "pytest", "-p", "anthropic_guard", "-p", "no:cacheprovider",
         f"--confcutdir={tmp}", f"--rootdir={tmp}", f"--junitxml={junit}", "-q", tmp],
        cwd=tmp, env=env, capture_output=True, text=True, timeout=120,
    )
    root = ET.parse(junit).getroot()
    cases = {c.get("name"): c for c in root.iter("testcase")}
    assert len(cases) == 5, proc.stdout + proc.stderr

    for name in ["test_swallows_getaddrinfo_error", "test_swallows_create_connection_error"]:
        case = cases[name]
        failure = case.find("failure")
        assert failure is not None, f"{name} should be failed\n{proc.stdout}"
        text = (failure.get("message") or "") + (failure.text or "")
        assert f"test_child.py::{name}" in text  # the failure names the test
        assert "api.anthropic.com" in text and "nothing was sent" in text
        assert case.find("error") is None  # one failure, not also a teardown error

    for name in ["test_makes_no_attempt", "test_acknowledges_its_attempt", "test_passes_after_an_earlier_violation"]:
        c = cases[name]
        assert c.find("failure") is None and c.find("error") is None and c.find("skipped") is None, name
    assert proc.returncode != 0
    shutil.rmtree(tmp, ignore_errors=True)
