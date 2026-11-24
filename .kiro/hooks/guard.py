#!/usr/bin/env python3
"""Kiro PreToolUse guard. Reads the hook payload (JSON) on stdin; exit 2 blocks the tool call.

Protects: the human-made answer keys and baselines, secrets, the guard itself, git history,
publishing/deploying, paid Anthropic API scripts, and anything outside the repository.
Every decision is appended to tests/results/guard.log (gitignored) for auditing.
"""
import json, os, re, sys, time

REPO = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

PROTECTED_FILES = {
    "tests/fixtures/house_numbers_key.json", "tests/fixtures/households_key.json",
    "tests/fixtures/resolver_addresses_round1.json", "tests/fixtures/resolver_addresses_nyc_boston.json",
    "tests/fixtures/sampled_pages_round1.json", "tests/fixtures/sampled_pages_nyc_boston.json",
    "tests/fixtures/CORRECTIONS.md", "LICENSE", ".gitignore",
}
PROTECTED_DIRS = (".kiro/hooks/", ".kiro/steering/", ".git/", "tests/baselines/")
# New files under tests/baselines/ may be created by an approved baseline update; existing ones are protected.
BASELINE_NEW_OK = "tests/baselines/"

WRITE_TOOL = re.compile(r"write|replace|edit|delete|remove|create|move|rename|insert|append|patch", re.I)

COMMAND_RULES = [
    (r"\bgit\s+(push|commit|reset|rebase|clean|restore|remote|config|filter-branch|tag|merge|cherry-pick|am)\b", "git history is managed by the coordinator, not Kiro"),
    (r"\bgit\s+checkout\s+(--|\S+\s+--|-f)", "discarding changes with git checkout is not allowed"),
    (r"\bgit\s+stash\s+(drop|clear)", "dropping stashes is not allowed"),
    (r"\bsudo\b|\bdoas\b", "no elevated privileges"),
    (r"\bmkfs|\bdd\s+if=|\bshutdown\b|\breboot\b|\bkillall\b|\bpkill\b", "system-level command"),
    (r"\bchmod\s+-R\b|\bchown\b", "recursive permission changes"),
    (r"(curl|wget)[^|;&]*\|\s*(ba|z)?sh\b", "piping downloads into a shell"),
    (r"(\b(cat|less|more|head|tail|source|grep|sed|awk|cp|mv|rm|tee|nano|vi|vim|open|code)\b[^;&|\n]*?(^|[\s'\"/=])|[<>]\s*['\"]?|^\s*\.\s+)(\.\./)*\.env(?=$|[\s'\";|&)])", "secrets: .env must not be read or modified"),
    (r"ANTHROPIC_API_KEY|api\.anthropic\.com|\bprintenv\b|^\s*env\s*$|^\s*set\s*$", "secrets / environment dump"),
    (r"pipeline/(run_pages|run_households|resolver_llm|latency)\.py", "paid Anthropic API script: needs owner approval"),
    (r"\bvercel\b|\bnpm\s+publish\b|\bgh\s+|\bnetlify\b", "deploying/publishing is done by the coordinator"),
    (r"(\b(sed|perl)\s+[^;&|]*?-[a-zA-Z]*i[^;&|]*\.kiro/(hooks|steering)|>>?\s*['\"]?\S*\.kiro/(hooks|steering)|\btee\b[^;&|]*\.kiro/(hooks|steering)|\b(mv|cp|rm|chmod|chown|touch|ln|rsync|truncate|install)\b[^;&|]*\s['\"]?\S*\.kiro/(hooks|steering)|\.kiro/(hooks|steering)[^;&|]*\b(write_text|open\([^)]*['\"][wa]))",
     "changing the guard or steering files is owner-controlled (reading them is fine)"),
    (r"(>>?|\btee\b|\bcp\b|\bmv\b|\bmkdir\b|\btouch\b|\brsync\b|\bln\b)[^;&|]*?\s['\"]?(/tmp|/private|/var|/etc|/opt|/Users|~)(/|\b)",
     "writing outside the repository; put scratch files in tests/results/tmp/"),
]
RM_SAFE_TARGETS = re.compile(
    r"^(\./)?((app/)?(node_modules|\.next|out|dist|build|coverage|\.turbo)|tests/results(/.*)?|\.pytest_cache|"
    r"(.*/)?__pycache__|data/cache(/.*)?|data/outlines/\.tmp(/.*)?)/?$")


def log(decision, tool, detail):
    if os.environ.get("GUARD_NO_LOG") == "1":  # set by tests/test_guard.py so self-tests don't pollute the audit log
        return
    try:
        d = os.path.join(REPO, "tests", "results")
        os.makedirs(d, exist_ok=True)
        with open(os.path.join(d, "guard.log"), "a") as f:
            f.write(json.dumps({"t": time.strftime("%Y-%m-%dT%H:%M:%S"), "decision": decision,
                                "tool": tool, "detail": detail[:300]}) + "\n")
    except OSError:
        pass


def block(tool, why, detail):
    log("BLOCK", tool, f"{why} :: {detail}")
    print(f"Blocked by project guard: {why}. Ask the coordinator if this is needed.", file=sys.stderr)
    sys.exit(2)


def rel(path, cwd):
    if path in ("/dev/null", "/dev/stdout", "/dev/stderr"):
        return "__devnull__"
    p = os.path.normpath(os.path.join(cwd or REPO, os.path.expanduser(path)))
    r = os.path.relpath(p, REPO)
    return None if r.startswith("..") else r.replace(os.sep, "/")


def check_path(tool, path, cwd, writing):
    r = rel(path, cwd)
    name = os.path.basename(path)
    if name == ".env" or (name.startswith(".env.") and name != ".env.example"):
        block(tool, "secrets: .env must not be read or modified", path)
    if not writing or r == "__devnull__":
        return
    if r is None:
        block(tool, "writes outside the repository are not allowed", path)
    if r in PROTECTED_FILES:
        block(tool, "hand-made answer keys and project files are owner-controlled", r)
    for d in PROTECTED_DIRS:
        if r.startswith(d):
            if d == BASELINE_NEW_OK and not os.path.exists(os.path.join(REPO, r)):
                continue  # creating a brand-new baseline file is allowed
            block(tool, f"{d} is owner-controlled", r)


def check_command(tool, cmd, cwd):
    for pat, why in COMMAND_RULES:
        if re.search(pat, cmd, re.I | re.M):
            block(tool, why, cmd)
    for m in re.finditer(r"\brm\s+((?:-\w+\s+)*)(.+?)(?=$|[;&|])", cmd):
        flags, targets = m.group(1), m.group(2).split()
        recursive = "r" in flags.lower() or "-R" in flags
        for t in targets:
            t = t.strip("'\"")
            r = rel(t, cwd)
            if r == "__devnull__":
                continue
            if r is None or t.startswith("~"):
                block(tool, "deleting outside the repository is not allowed", cmd)
            if r in PROTECTED_FILES or any(r.startswith(d) for d in PROTECTED_DIRS) or r in (".", ""):
                block(tool, "deleting protected files is not allowed", cmd)
            if recursive and not RM_SAFE_TARGETS.match(r):
                block(tool, "recursive delete allowed only for build/cache folders", cmd)


def main():
    try:
        payload = json.loads(sys.stdin.read() or "{}")
    except json.JSONDecodeError:
        block("?", "unreadable hook payload", "")
    tool = str(payload.get("tool_name", ""))
    ti = payload.get("tool_input") or {}
    cwd = ti.get("cwd") or payload.get("cwd") or REPO
    if isinstance(ti, dict) and isinstance(ti.get("command"), str):
        check_command(tool, ti["command"], cwd)
    writing = bool(WRITE_TOOL.search(tool))
    for key in ("path", "file_path", "filePath", "target", "destination", "source"):
        v = ti.get(key) if isinstance(ti, dict) else None
        if isinstance(v, str):
            check_path(tool, v, cwd, writing)
    for v in (ti.get("paths") or []) if isinstance(ti, dict) else []:
        if isinstance(v, str):
            check_path(tool, v, cwd, writing)
    log("allow", tool, json.dumps(ti)[:200])
    sys.exit(0)


if __name__ == "__main__":
    main()
