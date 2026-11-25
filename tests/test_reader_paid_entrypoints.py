"""Guard: paid entry points stay out of tests, hooks and CI (page-reader task 18.2; requirements 15.9, 16.1, 16.4).

Three paid entry points exist, and only the owner or the coordinator runs them:

  * the Showcase_Preread       app/scripts/preread-showcase.ts            npm script `preread`
  * the Paid_Eval              app/scripts/paid-eval-reader.ts            npm script `paid:eval-reader`
  * the NYC_Boston_Paid_Eval   app/scripts/record-nyc-boston.ts           npm script `record:nyc-boston`

(The Paid_Eval has no `--paid` flag anywhere. The spend switch of all three is `--confirm-spend`.)

This file fails when:

  1. any file under `.kiro/hooks/`, any CI config, or any script run by the hooks (`scripts/`) names one of
     the FORBIDDEN tokens below, or runs an npm script that does (through `npm run`, transitively);
  2. a test script of `package.json` (see `is_test_script`) names one of the tokens, or reaches, through
     `npm run` or an npm `pre`/`post` lifecycle hook, a script that does;
  3. a test file imports `preread-showcase` or `paid-eval-reader` at module level (static import, `import type`,
     `export ... from`, a top-level `import()` or `require()`), or `app/scripts/eval-reader.ts` names (in code, not in
     comments) or imports any paid entry point.

Not violations: the non-test npm scripts `preread`, `paid:eval-reader` and `record:nyc-boston` themselves, and
a dynamic `await import(...)` inside a function (the tests load the scripts that way, inside `beforeAll`).

One exception, from design.md section 16: `record-nyc-boston.ts` is imported by its own test
(RECORD_NYC_BOSTON_TEST_ALLOWLIST), because Req 15.17 requires tests for it, and only to call its exported
`runRecordNycBoston` with a mock model client. No other test may import it at module level, and no hook, CI
file or test script may reference it.

The module-level check uses a small tokenizer (comments, strings, templates and regex literals are skipped) plus
a function-depth tracker, not a bare regex. It is a heuristic for the TypeScript the tests are written in, not a
full parser. Type queries (`typeof import("...")`) are erased at compile time and are not counted.

The meta-tests at the end run the same checking functions on synthetic repositories written under
tests/results/tmp/paid_entrypoints/ and show that each violation is detected and that the allowed patterns pass.
No network, no model call, no paid script is run.
"""
from __future__ import annotations

import json
import os
import re
import shutil
from collections import deque, namedtuple
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parent.parent
SCRATCH = REPO / "tests" / "results" / "tmp" / "paid_entrypoints"

# --------------------------------------------------------------------------------------------------------------
# What is forbidden
# --------------------------------------------------------------------------------------------------------------

# `paid-eval-reader` is the Paid_Eval script; `paid:eval-reader` is its npm script. `preread` covers the npm
# script and preread-showcase.ts (lowercase only, so the prose name "Showcase_Preread" is not matched).
FORBIDDEN = re.compile(r"paid[-:]eval-reader|(?<![A-Za-z])preread(?![A-Za-z])|--confirm-spend|record[-:]nyc-boston")

PAID_MODULES = {"preread-showcase", "paid-eval-reader", "record-nyc-boston"}

# Test files (relative to the repository root) that may import record-nyc-boston at module level.
RECORD_NYC_BOSTON_TEST_ALLOWLIST = {"app/tests/reader/recordNycBoston.test.ts"}

# npm script names that count as test scripts: these run in tests, hooks and CI. `pre` and `post` variants of
# each (pretest, posttest, prebuild, ...) count too. `eval:*` are the free harness runs of regression-check.sh.
TEST_SCRIPT_BASES = {"test", "typecheck", "lint", "build", "ci", "check"}
TEST_SCRIPT_PREFIXES = ("test:", "typecheck:", "lint:", "build:", "ci:", "check:", "eval:")


def is_test_script(name: str) -> bool:
    candidates = {name}
    for p in ("pre", "post"):
        if name.startswith(p):
            candidates.add(name[len(p):])
    return any(c in TEST_SCRIPT_BASES or c.startswith(TEST_SCRIPT_PREFIXES) for c in candidates)


class Report:
    def __init__(self):
        self.violations: list[str] = []
        self.scanned: set[str] = set()

    def add(self, rel: str, msg: str, line: int | None = None):
        self.violations.append(f"{rel}:{line}: {msg}" if line else f"{rel}: {msg}")


# --------------------------------------------------------------------------------------------------------------
# npm scripts: which script runs which
# --------------------------------------------------------------------------------------------------------------

_OPTS = r"(?:\s+(?:--prefix|--cwd|--dir|--workspace|-C|-w)(?:=|\s+)\S+|\s+--?[A-Za-z][\w-]*)*"
_RUN = re.compile(r"\b(?:npm|pnpm|yarn|bun)\b" + _OPTS + r"\s+(?:run-script|run|rum|urn)\s+([\w:.@/-]+)")
_NPM_TEST = re.compile(r"\bnpm\b" + _OPTS + r"\s+(?:test|tst|t)\b")
_DIRECT = re.compile(r"\b(?:yarn|pnpm|bun)\b" + _OPTS + r"\s+([\w:.-]+)")


def invoked_scripts(text: str) -> list[str]:
    """Names of npm scripts that a command line or a CI file runs (names that are not scripts are ignored later)."""
    names = [m.group(1) for m in _RUN.finditer(text)]
    names += ["test" for _ in _NPM_TEST.finditer(text)]
    names += [m.group(1) for m in _DIRECT.finditer(text)]
    return names


def reach(seeds, table: dict[str, str]) -> dict[str, tuple[str, ...]]:
    """Scripts reached from `seeds` through `npm run` and the pre/post lifecycle scripts, with the chain to each."""
    chains: dict[str, tuple[str, ...]] = {}
    queue: deque[str] = deque()

    def add(name: str, parent: tuple[str, ...]):
        if name in table and name not in chains:
            chains[name] = parent + (name,)
            queue.append(name)

    for s in seeds:
        add(s, ())
    while queue:
        cur = queue.popleft()
        for hook in ("pre" + cur, "post" + cur):
            add(hook, chains[cur])
        for child in invoked_scripts(table[cur]):
            add(child, chains[cur])
    return chains


def _forbidden_in(text: str) -> str | None:
    m = FORBIDDEN.search(text)
    return m.group(0) if m else None


def scripts_table(root: Path) -> dict[str, str]:
    table: dict[str, str] = {}
    for pkg in (root / "package.json", root / "app" / "package.json"):  # app/ wins on a name clash
        if pkg.is_file():
            try:
                scripts = json.loads(pkg.read_text(encoding="utf-8")).get("scripts") or {}
            except (json.JSONDecodeError, AttributeError):
                continue
            table.update({k: v for k, v in scripts.items() if isinstance(v, str)})
    return table


def check_package_json(root: Path, pkg: Path, rep: Report):
    rel = pkg.relative_to(root).as_posix()
    rep.scanned.add(rel)
    try:
        data = json.loads(pkg.read_text(encoding="utf-8"))
    except json.JSONDecodeError as e:
        rep.add(rel, f"cannot be parsed, so its test scripts cannot be checked ({e})")
        return
    scripts = {k: v for k, v in (data.get("scripts") or {}).items() if isinstance(v, str)}
    seeds = [n for n in scripts if is_test_script(n)]
    for name, chain in reach(seeds, scripts).items():
        hit = _forbidden_in(name) or _forbidden_in(scripts[name])
        if hit:
            rep.add(rel, f"test script chain {' -> '.join(chain)} references {hit!r}: {scripts[name]!r}")


# --------------------------------------------------------------------------------------------------------------
# Hooks, CI configs and the scripts that hooks run
# --------------------------------------------------------------------------------------------------------------

SKIP_DIRS = {"node_modules", ".next", ".git", "__pycache__", "results", "coverage", "dist", ".turbo", ".venv"}
CI_FILE_NAMES = {
    ".gitlab-ci.yml", ".gitlab-ci.yaml", ".travis.yml", "azure-pipelines.yml", "bitbucket-pipelines.yml",
    "Jenkinsfile", ".drone.yml", "cloudbuild.yaml", "cloudbuild.yml", "appveyor.yml", "buildspec.yml",
    "netlify.toml", "render.yaml", "vercel.json", "now.json", ".pre-commit-config.yaml",
}
CI_DIRS = {".github", ".circleci", ".gitlab", ".husky", ".buildkite"}
_CI_NAME = re.compile(r"(^|[._-])ci([._-]|$)", re.I)


def iter_files(base: Path):
    for dirpath, dirnames, filenames in os.walk(base):
        dirnames[:] = sorted(d for d in dirnames if d not in SKIP_DIRS)
        for f in sorted(filenames):
            yield Path(dirpath) / f


def ci_config_files(root: Path):
    """CI configs at the repository root and in app/: the well-known names, any `ci`-named file, the CI directories."""
    found = []
    for base in (root, root / "app"):
        if not base.is_dir():
            continue
        for entry in sorted(base.iterdir()):
            if entry.is_file() and (entry.name in CI_FILE_NAMES or _CI_NAME.search(entry.name)):
                found.append(entry)
            elif entry.is_dir() and entry.name in CI_DIRS:
                found.extend(iter_files(entry))
    return found


def check_command_file(root: Path, path: Path, table: dict[str, str], rep: Report):
    """A hook, CI config or hook-run script: no token, and no npm script that has one."""
    rel = path.relative_to(root).as_posix()
    rep.scanned.add(rel)
    text = path.read_text(encoding="utf-8", errors="replace")
    for ln, line in enumerate(text.splitlines(), 1):
        for m in FORBIDDEN.finditer(line):
            rep.add(rel, f"references {m.group(0)!r}", ln)
    for name, chain in reach(invoked_scripts(text), table).items():
        hit = _forbidden_in(name) or _forbidden_in(table[name])
        if hit:
            rep.add(rel, f"runs npm script chain {' -> '.join(chain)}, which references {hit!r}")


# --------------------------------------------------------------------------------------------------------------
# A small tokenizer and function-depth tracker for TypeScript / JavaScript
# --------------------------------------------------------------------------------------------------------------

Tok = namedtuple("Tok", "kind text line nl")  # kind: id str tmpl num regex punct; nl: a newline precedes it
Site = namedtuple("Site", "kind specs line module_level type_only")

_ID = re.compile(r"[A-Za-z_$#][\w$]*")
_REGEX_AFTER_KEYWORD = {"return", "typeof", "case", "do", "else", "in", "of", "new", "delete", "void", "throw",
                        "yield", "await", "instanceof"}
_BLOCK_KEYWORDS = {"if", "for", "while", "switch", "catch", "with", "await"}
_OPERATOR_WORDS = {"in", "of", "instanceof", "as", "satisfies", "extends", "typeof", "await", "return", "void",
                   "new", "delete", "throw", "yield", "case", "else", "do"}


def tokenize(src: str) -> list[Tok]:
    """Tokens of `src` with comments dropped. Template literals are split so that `${ ... }` code is tokenized."""
    toks: list[Tok] = []
    stack: list[str] = []  # "brace" or "tmpl": which kind of `}` closes next
    n = len(src)
    i = 0
    line = 1
    nl = False

    def emit(kind: str, text: str, ln: int):
        nonlocal nl
        toks.append(Tok(kind, text, ln, nl))
        nl = False

    def regex_allowed() -> bool:
        if not toks:
            return True
        p = toks[-1]
        if p.kind in ("num", "str", "tmpl", "regex"):
            return False
        if p.kind == "id":
            return p.text in _REGEX_AFTER_KEYWORD
        return p.text not in (")", "]", "}")

    def scan_template(i: int) -> int:
        """`i` is just after a backtick or after the `}` that closes a `${`."""
        nonlocal line
        start, ln0 = i, line
        while i < n:
            c = src[i]
            if c == "\\":
                if src[i + 1:i + 2] == "\n":
                    line += 1
                i += 2
                continue
            if c == "\n":
                line += 1
            elif c == "`":
                emit("tmpl", src[start:i], ln0)
                return i + 1
            elif c == "$" and src.startswith("${", i):
                emit("tmpl", src[start:i], ln0)
                emit("punct", "${", line)
                stack.append("tmpl")
                return i + 2
            i += 1
        emit("tmpl", src[start:], ln0)
        return n

    if src.startswith("#!"):
        j = src.find("\n")
        i = n if j < 0 else j
    while i < n:
        c = src[i]
        if c == "\n":
            line += 1
            nl = True
            i += 1
        elif c.isspace() or c == "\ufeff":
            i += 1
        elif src.startswith("//", i):
            j = src.find("\n", i)
            i = n if j < 0 else j
        elif src.startswith("/*", i):
            j = src.find("*/", i + 2)
            j = n if j < 0 else j + 2
            k = src.count("\n", i, j)
            if k:
                line += k
                nl = True
            i = j
        elif c in "'\"":
            j = i + 1
            while j < n and src[j] != c and src[j] != "\n":
                j += 2 if src[j] == "\\" else 1
            j = min(j, n)
            emit("str", src[i + 1:j], line)
            line += src.count("\n", i, j)
            i = min(j + 1, n)
        elif c == "`":
            i = scan_template(i + 1)
        elif c == "/" and regex_allowed() and _regex_end(src, i) > 0:
            j = _regex_end(src, i)
            emit("regex", src[i:j], line)
            i = j
        elif _ID.match(src, i):
            m = _ID.match(src, i)
            emit("id", m.group(0), line)
            i = m.end()
        elif c.isdigit() or (c == "." and src[i + 1:i + 2].isdigit()):
            j = i + 1
            while j < n and (src[j].isalnum() or src[j] in "._"):
                j += 1
            emit("num", src[i:j], line)
            i = j
        elif c == "}":
            emit("punct", "}", line)
            tmpl = bool(stack) and stack.pop() == "tmpl"
            i = scan_template(i + 1) if tmpl else i + 1
        elif c == "{":
            stack.append("brace")
            emit("punct", "{", line)
            i += 1
        elif src.startswith("=>", i):
            emit("punct", "=>", line)
            i += 2
        elif src.startswith("...", i):
            emit("punct", "...", line)
            i += 3
        else:
            emit("punct", c, line)
            i += 1
    return toks


def _regex_end(src: str, i: int) -> int:
    """End index (after the flags) of a regex literal starting at `i`, or -1 if none closes on the same line."""
    n = len(src)
    j = i + 1
    in_class = False
    while j < n and src[j] != "\n":
        ch = src[j]
        if ch == "\\":
            j += 2
            continue
        if ch == "[":
            in_class = True
        elif ch == "]":
            in_class = False
        elif ch == "/" and not in_class:
            j += 1
            while j < n and src[j].isalpha():
                j += 1
            return j
        j += 1
    return -1


def _value_end(t: Tok) -> bool:
    if t.kind == "id":
        return t.text not in _OPERATOR_WORDS
    return t.kind in ("str", "num", "tmpl", "regex") or (t.kind == "punct" and t.text in (")", "]", "}"))


def _statement_start(t: Tok) -> bool:
    return t.kind in ("str", "num", "tmpl") or (t.kind == "id" and t.text not in _OPERATOR_WORDS)


def _call_strings(toks: list[Tok], k: int) -> list[str]:
    """String pieces inside the parentheses that open at toks[k]."""
    out, depth = [], 0
    for j in range(k, len(toks)):
        t = toks[j]
        if t.kind == "punct" and t.text == "(":
            depth += 1
        elif t.kind == "punct" and t.text == ")":
            depth -= 1
            if depth == 0:
                break
        elif t.kind in ("str", "tmpl"):
            out.append(t.text)
    return out


def _from_string(toks: list[Tok], i: int) -> str | None:
    """The module string of the import/export clause that starts at toks[i]."""
    for j in range(i + 1, min(len(toks) - 1, i + 400)):
        t = toks[j]
        if t.kind == "punct" and t.text == ";":
            return None
        if t.kind == "id" and t.text == "from" and toks[j + 1].kind == "str":
            return toks[j + 1].text
    return None


def scan_sites(src: str) -> list[Site]:
    """Every import, `export ... from` and require() of the source, with whether it runs at module level.

    Module level means: not inside a function body and not inside an arrow function's expression body. Blocks
    (`if`, `for`, `try`, ...), object literals, class bodies and template substitutions are module level.
    """
    toks = tokenize(src)
    n = len(toks)
    frames: list[list] = []  # [kind, is_function, token before "("]
    fn_depth = 0
    last_paren_is_function = False
    pending_return_type = False  # `function f(): T {` and `(x): T => {`
    sites: list[Site] = []

    def pop_arrow_bodies():
        nonlocal fn_depth
        while frames and frames[-1][0] == "arrowexpr":
            frames.pop()
            fn_depth -= 1

    for i, t in enumerate(toks):
        prev = toks[i - 1] if i else None
        nxt = toks[i + 1] if i + 1 < n else None
        # An arrow body without braces ends at a newline that starts a new statement (no semicolon written).
        if frames and frames[-1][0] == "arrowexpr" and t.nl and prev is not None and _value_end(prev) and _statement_start(t):
            pop_arrow_bodies()

        if t.kind == "punct":
            x = t.text
            if x == "(":
                frames.append(["(", False, prev])
            elif x == "[":
                frames.append(["[", False, None])
            elif x == "${":
                frames.append(["${", False, None])
            elif x == "{":
                if prev is not None and prev.kind == "punct" and prev.text == "=>":
                    is_fn = True
                elif prev is not None and prev.kind == "punct" and prev.text == ")":
                    is_fn = last_paren_is_function
                else:
                    is_fn = pending_return_type
                pending_return_type = False
                frames.append(["{", is_fn, None])
                fn_depth += 1 if is_fn else 0
            elif x in (")", "]", "}"):
                pop_arrow_bodies()
                if frames:
                    kind, was_fn, before = frames.pop()
                    fn_depth -= 1 if was_fn else 0
                    if x == ")" and kind == "(":
                        last_paren_is_function = not (before is not None and before.kind == "id" and before.text in _BLOCK_KEYWORDS)
                        pending_return_type = last_paren_is_function and nxt is not None and nxt.kind == "punct" and nxt.text == ":"
            elif x == "=>":
                pending_return_type = False
                if not (nxt is not None and nxt.kind == "punct" and nxt.text == "{"):
                    frames.append(["arrowexpr", True, None])
                    fn_depth += 1
            elif x in (",", ";"):
                pop_arrow_bodies()
                pending_return_type = False
            elif x == "=":
                pending_return_type = False
            continue

        if t.kind != "id":
            continue
        module_level = fn_depth == 0
        after_dot = prev is not None and prev.kind == "punct" and prev.text == "."
        nxt_is = lambda s: nxt is not None and nxt.kind == "punct" and nxt.text == s  # noqa: E731
        if t.text == "import" and not after_dot:
            if nxt_is("("):
                type_only = prev is not None and prev.kind == "id" and prev.text == "typeof"
                sites.append(Site("dynamic", _call_strings(toks, i + 1), t.line, module_level, type_only))
            elif nxt_is("."):
                pass  # import.meta
            elif nxt is not None and nxt.kind == "str":
                sites.append(Site("static", [nxt.text], t.line, module_level, False))
            else:
                spec = _from_string(toks, i)
                if spec is not None:
                    sites.append(Site("static", [spec], t.line, module_level, False))
        elif t.text == "export" and not after_dot:
            starts_clause = nxt_is("*") or nxt_is("{") or (
                nxt is not None and nxt.kind == "id" and nxt.text == "type" and i + 2 < n
                and toks[i + 2].kind == "punct" and toks[i + 2].text in ("*", "{"))
            spec = _from_string(toks, i) if starts_clause else None
            if spec is not None:
                sites.append(Site("export-from", [spec], t.line, module_level, False))
        elif t.text == "require" and not after_dot and nxt_is("("):
            sites.append(Site("require", _call_strings(toks, i + 1), t.line, module_level, False))
    return sites


def paid_module_name(spec: str) -> str | None:
    base = re.split(r"[\\/]", spec)[-1]
    base = re.sub(r"\.[cm]?[jt]sx?$", "", base)
    return base if base in PAID_MODULES else None


# --------------------------------------------------------------------------------------------------------------
# Test files, eval-reader.ts
# --------------------------------------------------------------------------------------------------------------

_TS_EXT = {".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"}
_TEST_NAME = re.compile(r"\.(test|spec)\.[cm]?[jt]sx?$")


def iter_test_files(root: Path):
    """Every TypeScript/JavaScript test file of app/: anything under a `tests` or `__tests__` folder, and *.test.* / *.spec.*."""
    base = root / "app"
    if not base.is_dir():
        return
    for f in iter_files(base):
        if f.suffix not in _TS_EXT:
            continue
        parts = f.relative_to(base).parts
        if "tests" in parts[:-1] or "__tests__" in parts[:-1] or _TEST_NAME.search(f.name):
            yield f


def check_test_file(root: Path, path: Path, rep: Report):
    rel = path.relative_to(root).as_posix()
    rep.scanned.add(rel)
    for site in scan_sites(path.read_text(encoding="utf-8", errors="replace")):
        if not site.module_level or site.type_only:
            continue
        for spec in site.specs:
            name = paid_module_name(spec)
            if name is None:
                continue
            if name == "record-nyc-boston" and rel in RECORD_NYC_BOSTON_TEST_ALLOWLIST:
                continue
            what = {"dynamic": "top-level import()", "require": "top-level require()",
                    "static": "static import", "export-from": "export ... from"}[site.kind]
            rep.add(rel, f"{what} of {name} at module level (load paid entry points only inside a function, e.g. beforeAll)", site.line)


def _resolve_import(root: Path, importer: Path, spec: str) -> Path | None:
    if spec.startswith("@/"):
        base = root / "app" / "src" / spec[2:]
    elif spec.startswith("."):
        base = importer.parent / spec
    else:
        return None
    stem = re.sub(r"\.[cm]?[jt]sx?$", "", str(base)) if re.search(r"\.[cm]?[jt]sx?$", str(base)) else str(base)
    for cand in [Path(stem + e) for e in (".ts", ".tsx", ".mts", ".js", ".mjs")] + [Path(stem) / ("index" + e) for e in (".ts", ".js")]:
        if cand.is_file():
            return cand
    return None


def check_eval_reader(root: Path, rep: Report):
    """app/scripts/eval-reader.ts is free and offline: it names no paid entry point and imports none, directly or not."""
    entry = root / "app" / "scripts" / "eval-reader.ts"
    if not entry.is_file():
        return
    rel_entry = entry.relative_to(root).as_posix()
    rep.scanned.add(rel_entry)
    # Code only: a comment that says where the recordings come from is documentation, not a reference.
    for tok in tokenize(entry.read_text(encoding="utf-8", errors="replace")):
        if tok.kind in ("id", "str", "tmpl", "regex"):
            m = FORBIDDEN.search(tok.text)
            if m:
                rep.add(rel_entry, f"references {m.group(0)!r} in code", tok.line)
    seen = {entry}
    queue = deque([entry])
    while queue:
        cur = queue.popleft()
        rel = cur.relative_to(root).as_posix()
        for site in scan_sites(cur.read_text(encoding="utf-8", errors="replace")):
            for spec in site.specs:
                name = paid_module_name(spec)
                if name:
                    rep.add(rel, f"{site.kind} of paid entry point {name}, reached from {rel_entry}", site.line)
                    continue
                target = _resolve_import(root, cur, spec)
                if target is not None and target not in seen and root in target.parents:
                    seen.add(target)
                    queue.append(target)


# --------------------------------------------------------------------------------------------------------------
# The whole check
# --------------------------------------------------------------------------------------------------------------

def check_repo(root: Path) -> Report:
    root = Path(root)
    rep = Report()
    table = scripts_table(root)
    # 1. package.json test scripts (root and app/)
    for pkg in (root / "package.json", root / "app" / "package.json"):
        if pkg.is_file():
            check_package_json(root, pkg, rep)
    # 2. Kiro hooks (read-only), CI configs, and the scripts that hooks run
    hooks = root / ".kiro" / "hooks"
    if hooks.is_dir():
        for f in iter_files(hooks):
            check_command_file(root, f, table, rep)
    for f in ci_config_files(root):
        check_command_file(root, f, table, rep)
    scripts_dir = root / "scripts"
    if scripts_dir.is_dir():
        for f in iter_files(scripts_dir):
            check_command_file(root, f, table, rep)
    # 3. module-level imports in test files, and eval-reader.ts
    for f in iter_test_files(root):
        check_test_file(root, f, rep)
    check_eval_reader(root, rep)
    return rep


# ==============================================================================================================
# The real repository
# ==============================================================================================================

def test_real_repo_has_no_paid_entry_point_in_hooks_ci_test_scripts_or_test_imports():
    rep = check_repo(REPO)
    assert rep.violations == [], "\n" + "\n".join(rep.violations)


def test_real_repo_scan_actually_looks_at_what_it_should():
    """Guards against a vacuous pass: the scanner finds the hooks, package.json and the tests it is meant to check."""
    rep = check_repo(REPO)
    assert ".kiro/hooks/guard.json" in rep.scanned and ".kiro/hooks/guard.py" in rep.scanned
    assert "app/package.json" in rep.scanned
    assert "app/scripts/eval-reader.ts" in rep.scanned
    for t in ("preread.test.ts", "preread.property.test.ts", "paidEval.test.ts", "recordNycBoston.test.ts"):
        assert f"app/tests/reader/{t}" in rep.scanned, t
    assert len([s for s in rep.scanned if s.startswith("app/tests/")]) >= 30


def test_real_app_package_json_keeps_paid_scripts_out_of_test_scripts_but_defines_them():
    scripts = json.loads((REPO / "app" / "package.json").read_text())["scripts"]
    tests = [n for n in scripts if is_test_script(n)]
    assert {"test", "typecheck", "build", "prebuild"} <= set(tests)
    for paid in ("preread", "paid:eval-reader"):
        assert paid in scripts and not is_test_script(paid), paid
    assert not is_test_script("record:nyc-boston")  # present from task 23.5 on; never a test script
    # No test script reaches a paid script.
    assert not [n for n in reach(tests, scripts) if _forbidden_in(n) or _forbidden_in(scripts[n])]


def test_real_tests_load_the_paid_modules_only_inside_functions():
    """The parser sees the dynamic imports of the three existing tests, and sees them inside functions."""
    for name in ("preread.test.ts", "preread.property.test.ts", "paidEval.test.ts"):
        sites = scan_sites((REPO / "app" / "tests" / "reader" / name).read_text(encoding="utf-8"))
        paid = [s for s in sites if any(paid_module_name(x) for x in s.specs)]
        runtime = [s for s in paid if not s.type_only]
        assert runtime, f"{name}: no paid import found, the scanner is blind"
        assert all(s.kind == "dynamic" and not s.module_level for s in runtime), (name, runtime)
    # recordNycBoston.test.ts imports its own script statically, which only the allow-list permits.
    sites = scan_sites((REPO / "app" / "tests" / "reader" / "recordNycBoston.test.ts").read_text(encoding="utf-8"))
    own = [s for s in sites if s.kind == "static" and s.module_level and any(paid_module_name(x) == "record-nyc-boston" for x in s.specs)]
    assert len(own) == 1
    assert "app/tests/reader/recordNycBoston.test.ts" in RECORD_NYC_BOSTON_TEST_ALLOWLIST


# ==============================================================================================================
# Meta-tests: the checking functions, on synthetic repositories under tests/results/tmp/paid_entrypoints/
# ==============================================================================================================

CLEAN_PACKAGE = {
    "scripts": {
        "prebuild": "node scripts/copy-data.mjs",
        "build": "next build",
        "typecheck": "tsc --noEmit",
        "test": "vitest",
        "eval:reader": "tsx scripts/eval-reader.ts",
        # Paid scripts are fine as non-test scripts, including the record script that task 23.5 adds.
        "preread": "tsx scripts/preread-showcase.ts",
        "paid:eval-reader": "tsx scripts/paid-eval-reader.ts",
        "record:nyc-boston": "tsx scripts/record-nyc-boston.ts",
    }
}
CLEAN_HOOK = {"version": "v1", "hooks": [{"name": "g", "trigger": "PreToolUse", "action": {"type": "command", "command": "python3 .kiro/hooks/guard.py"}}]}
CLEAN_CI = "jobs:\n  t:\n    steps:\n      - run: npm --prefix app run typecheck\n      - run: npm --prefix app test -- --run\n      - run: .venv/bin/pytest -q\n"
CLEAN_TEST = (
    'import { describe, it, beforeAll } from "vitest";\n'
    'type Mod = typeof import("../../scripts/preread-showcase");\n'
    "let M: Mod;\n"
    "beforeAll(async () => {\n"
    '  M = await import("../../scripts/preread-showcase");\n'
    "});\n"
)


def make_root(name: str, **overrides) -> Path:
    """A clean synthetic repository under tests/results/tmp/paid_entrypoints/<name>. Returns its root."""
    root = SCRATCH / name
    shutil.rmtree(root, ignore_errors=True)
    files = {
        "app/package.json": json.dumps(CLEAN_PACKAGE, indent=2),
        ".kiro/hooks/guard.json": json.dumps(CLEAN_HOOK),
        ".github/workflows/ci.yml": CLEAN_CI,
        "app/scripts/eval-reader.ts": 'import { x } from "./reader-eval/score";\nexport const y = x;\n',
        "app/scripts/reader-eval/score.ts": "export const x = 1;\n",
        "app/tests/reader/preread.test.ts": CLEAN_TEST,
        "scripts/regression-check.sh": "npm --prefix app run test -- --run\nnpm --prefix app run eval:reader\n",
    }
    files.update(overrides)
    for rel, text in files.items():
        if text is None:
            continue
        p = root / rel
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(text, encoding="utf-8")
    return root


def package_with(**scripts) -> str:
    return json.dumps({"scripts": {**CLEAN_PACKAGE["scripts"], **scripts}}, indent=2)


def violations(root: Path) -> list[str]:
    return check_repo(root).violations


def test_clean_synthetic_repo_passes_and_everything_is_scanned():
    root = make_root("clean")
    rep = check_repo(root)
    assert rep.violations == []
    assert {".kiro/hooks/guard.json", ".github/workflows/ci.yml", "app/package.json", "app/scripts/eval-reader.ts",
            "app/tests/reader/preread.test.ts", "scripts/regression-check.sh"} <= rep.scanned


def test_a_repository_with_no_hooks_ci_or_package_json_passes():
    root = SCRATCH / "empty"
    shutil.rmtree(root, ignore_errors=True)
    root.mkdir(parents=True)
    assert violations(root) == []


@pytest.mark.parametrize("flag_line", ["python3 x.py --confirm-spend", "npm run preread -- scan", "npm run paid:eval-reader",
                                       "npm --prefix app run record:nyc-boston", "tsx app/scripts/record-nyc-boston.ts",
                                       "tsx app/scripts/paid-eval-reader.ts", "tsx app/scripts/preread-showcase.ts"])
def test_hook_file_that_names_a_paid_entry_point_is_detected(flag_line):
    hook = {"version": "v1", "hooks": [{"name": "bad", "trigger": "Stop", "action": {"type": "command", "command": flag_line}}]}
    root = make_root("hook", **{".kiro/hooks/bad.json": json.dumps(hook)})
    v = violations(root)
    assert any(x.startswith(".kiro/hooks/bad.json") for x in v), v


def test_hook_agent_prompt_and_hook_scripts_are_scanned_too():
    root = make_root("hook_prompt", **{".kiro/hooks/p.json": '{"prompt": "run `npm run preread` first"}', ".kiro/hooks/g.py": "x = '--confirm-spend'\n"})
    v = violations(root)
    assert any(x.startswith(".kiro/hooks/p.json") for x in v) and any(x.startswith(".kiro/hooks/g.py") for x in v), v


def test_hook_that_runs_a_script_which_runs_a_paid_script_is_detected():
    hook = {"hooks": [{"action": {"type": "command", "command": "npm --prefix app run warm"}}]}
    root = make_root("hook_transitive", **{".kiro/hooks/w.json": json.dumps(hook), "app/package.json": package_with(warm="npm run preread -- scan")})
    v = violations(root)
    assert any(x.startswith(".kiro/hooks/w.json") and "warm" in x for x in v), v


def test_ci_workflow_that_runs_npm_run_preread_is_detected():
    yml = "jobs:\n  t:\n    steps:\n      - run: npm run preread\n"
    root = make_root("ci_direct", **{".github/workflows/bad.yml": yml})
    v = violations(root)
    assert any(x.startswith(".github/workflows/bad.yml:4") and "'preread'" in x for x in v), v


def test_ci_that_runs_a_non_test_script_which_reaches_a_paid_script_is_detected():
    yml = "steps:\n  - run: npm --prefix app run seed\n"
    root = make_root("ci_transitive", **{".github/workflows/bad.yml": yml,
                                         "app/package.json": package_with(seed="npm run warm", warm="tsx scripts/paid-eval-reader.ts")})
    v = violations(root)
    assert any(x.startswith(".github/workflows/bad.yml") and "seed -> warm" in x for x in v), v


@pytest.mark.parametrize("path", [".gitlab-ci.yml", "app/ci.json", ".circleci/config.yml", "ci.yaml", "vercel.json", "app/vercel.json", ".husky/pre-push"])
def test_other_ci_configs_are_found_and_scanned(path):
    text = '{"buildCommand": "npm run record:nyc-boston"}' if path.endswith("vercel.json") else "script:\n  - npm run preread\n"
    root = make_root("ci_other", **{path: text})
    v = violations(root)
    assert any(x.startswith(path) for x in v), (path, v)


def test_ignore_command_of_the_hosting_config_is_scanned():
    root = make_root("host_ignore", **{"vercel.json": '{"ignoreCommand": "tsx app/scripts/preread-showcase.ts"}'})
    assert any(x.startswith("vercel.json") for x in violations(root))


@pytest.mark.parametrize("scripts", [
    {"test": "vitest --run && tsx scripts/paid-eval-reader.ts"},
    {"test": "vitest && npm run paid:eval-reader"},
    {"test:unit": "tsx scripts/record-nyc-boston.ts"},
    {"pretest": "npm run record:nyc-boston"},
    {"posttest": "tsx scripts/preread-showcase.ts"},
    {"typecheck": "tsc --noEmit && npm run preread"},
    {"lint": "tsx scripts/x.ts --confirm-spend"},
    {"build": "next build && npm run preread -- scan"},
    {"prebuild": "tsx scripts/paid-eval-reader.ts"},
    {"eval:reader": "tsx scripts/eval-reader.ts --confirm-spend"},
])
def test_test_script_that_references_a_paid_entry_point_is_detected(scripts):
    root = make_root("test_script", **{"app/package.json": package_with(**scripts)})
    v = violations(root)
    assert any(x.startswith("app/package.json") for x in v), (scripts, v)


def test_test_script_that_reaches_a_paid_script_through_npm_run_is_detected():
    root = make_root("test_transitive", **{"app/package.json": package_with(test="npm run check:all", **{"check:all": "npm run seed", "seed": "npm --prefix . run preread -- read"})})
    v = violations(root)
    assert any("test -> check:all -> seed" in x for x in v), v


def test_test_script_that_reaches_a_paid_script_through_a_lifecycle_hook_is_detected():
    # `npm run build` also runs `prebuild`, and `npm run seed` would run `preseed`.
    root = make_root("test_lifecycle", **{"app/package.json": package_with(test="npm run seed", preseed="npm run record:nyc-boston", seed="echo seed")})
    v = violations(root)
    assert any("test -> seed -> preseed" in x for x in v), v


def test_test_script_that_reaches_a_script_named_like_a_paid_script_is_detected():
    root = make_root("test_named", **{"app/package.json": package_with(test="npm run read", read="echo harmless")})
    # `npm run read` runs the lifecycle script `preread` first: the paid Showcase_Preread.
    v = violations(root)
    assert any("test -> read -> preread" in x for x in v), v


def test_paid_scripts_that_are_not_test_scripts_pass_including_the_record_script():
    package = package_with(**{"record:nyc-boston": "tsx scripts/record-nyc-boston.ts --confirm-spend"})
    root = make_root("non_test_scripts", **{"app/package.json": package})
    assert violations(root) == []
    assert not is_test_script("preread") and not is_test_script("paid:eval-reader") and not is_test_script("record:nyc-boston")


def test_which_script_names_count_as_test_scripts():
    for n in ("test", "pretest", "posttest", "test:unit", "test:e2e", "typecheck", "lint", "build", "prebuild", "postbuild",
              "ci", "check", "eval:reader", "eval:resolver"):
        assert is_test_script(n), n
    for n in ("preread", "paid:eval-reader", "record:nyc-boston", "dev", "start", "contact-sheet", "verify:geometry",
              "geocode:refresh", "geometry:snapshot", "testing", "prestart"):
        assert not is_test_script(n), n


def test_invoked_scripts_understands_the_npm_command_forms():
    assert invoked_scripts("npm run a && npm --prefix app run b:c -- --run; npm run-script d") == ["a", "b:c", "d"]
    assert invoked_scripts("npm test") == ["test"] and invoked_scripts("npm --prefix app t") == ["test"]
    assert "x" in invoked_scripts("pnpm run x")
    assert "preread" in invoked_scripts("yarn preread")


@pytest.mark.parametrize("name,src", [
    ("static", 'import { a } from "../../scripts/preread-showcase";\n'),
    ("static_ts_ext", 'import { a } from "../../scripts/preread-showcase.ts";\n'),
    ("import_type", "import type { Mod } from '../../scripts/paid-eval-reader';\n"),
    ("side_effect", 'import "../../scripts/preread-showcase";\n'),
    ("export_from", 'export * from "../../scripts/paid-eval-reader";\n'),
    ("top_level_await", 'const m = await import("../../scripts/preread-showcase");\n'),
    ("top_level_then", 'import("../../scripts/paid-eval-reader").then((m) => m);\n'),
    ("top_level_require", 'const m = require("../../scripts/preread-showcase");\n'),
    ("in_block_not_function", 'if (process.env.X) {\n  await import("../../scripts/preread-showcase");\n}\n'),
    ("in_describe_but_top_level_template", "const s = `${await import('../../scripts/paid-eval-reader')}`;\n"),
    ("after_arrow_without_semicolon", 'const load = () => import("./a")\nconst m = await import("../../scripts/paid-eval-reader")\n'),
    ("after_regex_with_quote", "const r = /'/;\nawait import(\"../../scripts/paid-eval-reader\");\n"),
    ("computed_pieces", 'const m = await import("../../scripts/" + "preread-showcase");\n'),
    ("record_script_from_other_test", 'import { runRecordNycBoston } from "../../scripts/record-nyc-boston";\n'),
    ("type_import_alias", 'import type X = require("../../scripts/preread-showcase");\n'),
])
def test_test_file_that_imports_a_paid_script_at_module_level_is_detected(name, src):
    root = make_root("module_level", **{"app/tests/reader/bad.test.ts": CLEAN_TEST + src})
    v = violations(root)
    assert any(x.startswith("app/tests/reader/bad.test.ts") for x in v), (name, v)


def test_module_level_violation_names_the_line():
    src = "import { describe } from 'vitest';\n\n// comment\nimport { a } from '../../scripts/paid-eval-reader';\n"
    root = make_root("lines", **{"app/tests/reader/bad.test.ts": src})
    assert violations(root) == [
        "app/tests/reader/bad.test.ts:4: static import of paid-eval-reader at module level "
        "(load paid entry points only inside a function, e.g. beforeAll)"]


@pytest.mark.parametrize("name,src", [
    ("beforeAll_arrow", 'beforeAll(async () => {\n  M = await import("../../scripts/preread-showcase");\n});\n'),
    ("beforeAll_function", 'beforeAll(async function () {\n  M = await import("../../scripts/paid-eval-reader");\n});\n'),
    ("inside_describe_hook", 'describe("x", () => {\n  beforeAll(async () => {\n    M = await import("../../scripts/preread-showcase");\n  });\n});\n'),
    ("it_callback_with_cast", 'it("x", async () => {\n  const paid = (await import("../../scripts/paid-eval-reader")) as unknown as P;\n});\n'),
    ("arrow_expression_body", 'const load = () => import("../../scripts/preread-showcase");\n'),
    ("arrow_expression_body_in_call", 'beforeAll(() => import("../../scripts/preread-showcase").then((m) => { M = m; }));\n'),
    ("function_declaration", 'async function load(): Promise<void> {\n  await import("../../scripts/paid-eval-reader");\n}\n'),
    ("typed_arrow", 'const load = async (a: number): Promise<unknown> => {\n  return import("../../scripts/preread-showcase");\n};\n'),
    ("class_method", 'class A {\n  async load() {\n    return import("../../scripts/paid-eval-reader");\n  }\n}\n'),
    ("require_in_function", 'function f() {\n  return require("../../scripts/preread-showcase");\n}\n'),
    ("type_query_only", 'type Mod = typeof import("../../scripts/preread-showcase");\n'),
    ("in_line_comment", '// import { a } from "../../scripts/preread-showcase";\n'),
    ("in_block_comment", '/* const m = await import("../../scripts/paid-eval-reader"); */\n'),
    ("in_string", 'const s = "import(\'../../scripts/preread-showcase\')";\n'),
    ("in_single_quoted_string", "const s = 'import { a } from \"../../scripts/preread-showcase\"';\n"),
    ("in_template_text", "const s = `await import(\"../../scripts/paid-eval-reader\")`;\n"),
    ("in_regex", 'const r = /import\\("..\\/scripts\\/preread-showcase"\\)/;\n'),
    ("method_call_named_import", 'loader.import("../../scripts/preread-showcase");\nloader.require("../../scripts/paid-eval-reader");\n'),
    ("import_meta", "const u = import.meta.url;\n"),
    ("other_modules", 'import { runReaderHarness } from "../../scripts/eval-reader";\nimport x from "../../scripts/preread/batch";\n'),
    ("record_script_in_function", 'beforeAll(async () => {\n  R = await import("../../scripts/record-nyc-boston");\n});\n'),
])
def test_allowed_patterns_pass(name, src):
    root = make_root("allowed", **{"app/tests/reader/ok.test.ts": CLEAN_TEST + src})
    assert violations(root) == [], name


def test_record_script_import_is_allowed_only_in_its_own_test_file():
    own = 'import { runRecordNycBoston } from "../../scripts/record-nyc-boston";\n'
    root = make_root("record_allowlist", **{"app/tests/reader/recordNycBoston.test.ts": own})
    assert violations(root) == []
    root = make_root("record_allowlist_other", **{"app/tests/reader/recordNycBoston.test.ts": own, "app/tests/reader/other.test.ts": own})
    v = violations(root)
    assert len(v) == 1 and v[0].startswith("app/tests/reader/other.test.ts:1")


def test_the_two_always_forbidden_modules_are_not_allowed_even_in_the_record_script_test():
    src = 'import { a } from "../../scripts/preread-showcase";\nimport { b } from "../../scripts/paid-eval-reader";\n'
    root = make_root("record_allowlist_not_for_others", **{"app/tests/reader/recordNycBoston.test.ts": src})
    assert len(violations(root)) == 2


def test_test_files_are_found_by_folder_and_by_name():
    bad = 'import { a } from "../scripts/preread-showcase";\n'
    root = make_root("discovery", **{"app/src/lib/x.test.ts": bad, "app/src/lib/y.spec.tsx": bad, "app/tests/setup/helper.ts": bad,
                                      "app/tests/resolver/deep/z.mjs": bad, "app/src/lib/not_a_test.ts": bad})
    v = violations(root)
    assert sorted(x.split(":")[0] for x in v) == ["app/src/lib/x.test.ts", "app/src/lib/y.spec.tsx",
                                                  "app/tests/resolver/deep/z.mjs", "app/tests/setup/helper.ts"]


@pytest.mark.parametrize("text", ['const a = "--confirm-spend";\n', 'import("./preread-showcase");\n',
                                  'import x from "./record-nyc-boston";\n', "const p = 'paid-eval-reader';\n",
                                  "const s = `npm run ${'preread'}`;\n", "const record = { 'record:nyc-boston': 1 };\n"])
def test_eval_reader_script_must_not_reference_a_paid_entry_point(text):
    root = make_root("eval_reader", **{"app/scripts/eval-reader.ts": text})
    v = violations(root)
    assert any(x.startswith("app/scripts/eval-reader.ts") for x in v), v


def test_eval_reader_script_may_mention_a_paid_script_in_a_comment():
    root = make_root("eval_reader_comment", **{
        "app/scripts/eval-reader.ts": '/** Written only by scripts/record-nyc-boston.ts */\n// npm run preread\nexport const x = 1;\n'})
    assert violations(root) == []


def test_eval_reader_script_must_not_reach_a_paid_entry_point_through_its_imports():
    root = make_root("eval_reader_graph", **{
        "app/scripts/eval-reader.ts": 'import { x } from "./reader-eval/score";\nimport { y } from "@/lib/util";\n',
        "app/scripts/reader-eval/score.ts": 'import { z } from "../preread-showcase";\n',
        "app/src/lib/util.ts": "export const y = 1;\n",
    })
    v = violations(root)
    assert v and v[0].startswith("app/scripts/reader-eval/score.ts:1") and "reached from app/scripts/eval-reader.ts" in v[0]


def test_unparseable_package_json_is_reported_not_ignored():
    root = make_root("bad_json", **{"app/package.json": "{ not json"})
    v = violations(root)
    assert any(x.startswith("app/package.json") and "cannot be parsed" in x for x in v), v


def test_the_guard_does_not_modify_hooks_or_other_inputs():
    root = make_root("read_only")
    before = {p: p.read_bytes() for p in iter_files(root)}
    check_repo(root)
    assert {p: p.read_bytes() for p in iter_files(root)} == before
    hooks = REPO / ".kiro" / "hooks"
    snapshot = {p: p.stat().st_mtime_ns for p in iter_files(hooks)}
    check_repo(REPO)
    assert {p: p.stat().st_mtime_ns for p in iter_files(hooks)} == snapshot


# --- the tokenizer and depth tracker, on their own ---------------------------------------------------------------

def _flags(src):
    return [(s.kind, s.specs, s.module_level, s.type_only) for s in scan_sites(src)]


def test_parser_reports_where_each_import_runs():
    src = (
        'import a from "a";\n'
        'beforeAll(async () => {\n'
        '  await import("b");\n'
        '});\n'
        'const f = () => import("c");\n'
        'type T = typeof import("d");\n'
        'await import("e");\n'
    )
    assert _flags(src) == [
        ("static", ["a"], True, False),
        ("dynamic", ["b"], False, False),
        ("dynamic", ["c"], False, False),
        ("dynamic", ["d"], True, True),
        ("dynamic", ["e"], True, False),
    ]


def test_parser_depth_returns_to_module_level_after_each_function():
    src = (
        "function f() { if (x) { y(); } }\n"
        "const g = (a) => { return a; };\n"
        "class C { m() { return 1; } }\n"
        "describe('x', () => { it('y', () => {}); });\n"
        'require("z");\n'
    )
    assert _flags(src) == [("require", ["z"], True, False)]


def test_parser_template_substitutions_comments_and_regexes_do_not_confuse_depth():
    src = (
        "const t = `a ${ (() => { return `b ${1}`; })() } // not a comment`;\n"
        "const r = /[/'\"`]/g; /* ` */ const d = 4 / 2 / 1;\n"
        'import("after");\n'
    )
    assert _flags(src) == [("dynamic", ["after"], True, False)]
