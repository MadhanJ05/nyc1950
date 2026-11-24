import os, sys
sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "pipeline"))
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

# Test money guard (page-reader task 1.2): api.anthropic.com is blocked in every test. Autouse fixture,
# defined in anthropic_guard.py so a child pytest in the meta-test can load the same code.
from anthropic_guard import anthropic_guard, pytest_runtest_makereport  # noqa: E402,F401
