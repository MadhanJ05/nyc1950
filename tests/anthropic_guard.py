"""Test money guard for pytest: no test may reach api.anthropic.com.

`socket.getaddrinfo` and `socket.create_connection` are patched for the whole run. A blocked
attempt raises before any DNS lookup or connection and is also recorded, so the test fails in
teardown even if the code under test swallowed the error. A test that triggers the guard on
purpose takes the record with `anthropic_guard.acknowledge()`.

`tests/conftest.py` imports the autouse fixture; the meta-test loads this file as a plugin in a
child pytest. Nothing here opens a connection.
"""
import socket
from dataclasses import dataclass

import pytest

BLOCKED_HOSTS = frozenset({"api.anthropic.com"})


def normalize_host(host):
    if isinstance(host, (bytes, bytearray)):
        try:
            host = bytes(host).decode("ascii")
        except UnicodeDecodeError:
            return None
    if not isinstance(host, str):
        return None
    h = host.strip().lower()
    if h.startswith("[") and h.endswith("]"):
        h = h[1:-1]
    return h.rstrip(".") or None


def is_blocked_host(host, blocked=BLOCKED_HOSTS):
    return normalize_host(host) in blocked


class AnthropicBlocked(OSError):
    """Raised instead of a connection to api.anthropic.com. Subclasses OSError like a network failure."""


@dataclass(frozen=True)
class Attempt:
    test: str
    host: str
    via: str


class AnthropicGuard:
    """What the autouse fixture yields: the attempts recorded during the current test."""

    def __init__(self, test_name):
        self.test_name = test_name
        self.attempts = []
        self.reported = False  # set once the call-phase report has been failed for these attempts

    def record(self, host, via):
        attempt = Attempt(self.test_name, normalize_host(host), via)
        self.attempts.append(attempt)
        return AnthropicBlocked(
            f"Blocked a connection to {attempt.host} (via {via}) from test {self.test_name!r}. "
            "Tests must never reach the Anthropic API; inject a mock client. No byte was sent."
        )

    def acknowledge(self):
        """Take the recorded attempts and clear them, so they no longer fail the test."""
        taken, self.attempts = self.attempts, []
        return taken

    def failure_message(self):
        lines = [f"  - test {a.test!r}: {a.host} via {a.via}" for a in self.attempts]
        return (
            "A test tried to reach api.anthropic.com (blocked, nothing was sent). The test is failed "
            "even if the code under test swallowed the error:\n" + "\n".join(lines)
        )


def install(guard, monkeypatch, blocked=BLOCKED_HOSTS):
    """Patch socket.getaddrinfo and socket.create_connection; return nothing. Undone by monkeypatch."""
    real_getaddrinfo = socket.getaddrinfo
    real_create_connection = socket.create_connection

    def guarded_getaddrinfo(host, *args, **kwargs):
        if is_blocked_host(host, blocked):
            raise guard.record(host, "socket.getaddrinfo")
        return real_getaddrinfo(host, *args, **kwargs)

    def guarded_create_connection(address, *args, **kwargs):
        host = address[0] if isinstance(address, (tuple, list)) and address else None
        if is_blocked_host(host, blocked):
            raise guard.record(host, "socket.create_connection")
        return real_create_connection(address, *args, **kwargs)

    monkeypatch.setattr(socket, "getaddrinfo", guarded_getaddrinfo)
    monkeypatch.setattr(socket, "create_connection", guarded_create_connection)


_GUARD_KEY = pytest.StashKey[AnthropicGuard]()


@pytest.fixture(autouse=True)
def anthropic_guard(request):
    guard = AnthropicGuard(request.node.nodeid)
    request.node.stash[_GUARD_KEY] = guard
    with pytest.MonkeyPatch.context() as mp:
        install(guard, mp)
        yield guard
    # Attempts made outside the call phase (fixtures, teardown) fail the test as a teardown error.
    if guard.attempts and not guard.reported:
        pytest.fail(guard.failure_message(), pytrace=False)


@pytest.hookimpl(hookwrapper=True)
def pytest_runtest_makereport(item, call):
    """Mark the test itself as failed when its call phase made an unacknowledged attempt."""
    outcome = yield
    report = outcome.get_result()
    guard = item.stash.get(_GUARD_KEY, None)
    if report.when == "call" and guard is not None and guard.attempts:
        guard.reported = True
        if report.passed:
            report.outcome = "failed"
            report.longrepr = guard.failure_message()
