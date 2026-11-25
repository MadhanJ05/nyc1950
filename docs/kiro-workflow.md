# How this project is built with Kiro

## Roles
- **Kiro builds.** Specs (requirements → design → tasks) are written in Kiro spec mode, and every implementation task is executed by Kiro. Kiro runs headless via `kiro-cli chat --v3 --no-interactive`, task by task.
- **Claude Code (Anthropic) coordinates and reviews.** It writes the steering files and findings from the feasibility research, briefs Kiro, reviews each change, runs the test suites and accuracy checks, and reports to the human owner.
- **The human owner approves.** They approve every spec before implementation, every paid API run, and anything published.

## Model policy (Kiro credits)
| Work | Model | Effort |
|---|---|---|
| Specs: requirements, design, task planning | `claude-opus-5.5` | high |
| Implementation tasks | `claude-sonnet-5.5` (workspace default, `.kiro/settings/cli.json`) | high |
| Hard algorithmic tasks (outline geometry, corner/cluster logic), or a task Sonnet fails twice | `claude-opus-5.5` | high |
| Mechanical chores (docs, renames, formatting) | `claude-haiku-5.5` | low |

## Hooks
- **Project guard** (`.kiro/hooks/guard.json`, PreToolUse): blocks risky commands, secrets, publishing, paid API scripts, edits to answer keys, baselines, steering and the guard, and writes outside the repo. Every decision is logged to `tests/results/guard.log`.
- **Regression self-check** (`.kiro/hooks/resolver-regression.json`, Stop, agent action): when Kiro finishes a turn it runs `scripts/regression-check.sh` (pytest, vitest, typecheck, resolver accuracy harness) and fixes failures it caused, stopping to report anything that needs an owner decision.
- **Verified behaviour (23 Nov):** a command-type Stop hook runs but its result never reaches the headless agent; an agent-type Stop hook makes Kiro run the check, react to the failure and re-run it until it passes.

## Guardrails
- **Tool trust:** headless runs trust only file tools. Shell access is granted only for implementation runs, behind a PreToolUse guard hook.
- **Cost:** no Anthropic API calls (runtime Claude) during development without the owner's approval. Offline tests are free.
- **Accuracy:** answer keys in `tests/fixtures/` are hand-made and never edited to make a test pass. Accuracy floors live in `.kiro/steering/structure-and-testing.md`.

## Log
| Date | Step | Kiro credits |
|---|---|---|
| 2026-11-23 | Spec 1 `district-resolver`: requirements (Sonnet 5.5, medium) | ~32 |
| 2026-11-23 | Spec 1: owner's 4 review changes, design and tasks (Opus 5.5, high) | ~65 |
| 2026-11-23 | Task 1: street normalizer, golden file, coverage and alias tables (Sonnet 5.5, high) | ~8.7 |
| 2026-11-23 | Task 1 review fix: alias targets from normalizer (regression caught by slow test), unsupported alias note removed (Sonnet 5.5, high) | ~0.9 |
| 2026-11-23 | Task 2: offline outline builder, corner cache, GeoJSON + build report (Opus 5.5, high) | ~144.5 |
| 2026-11-23 | Task 2 review fix: TIGER codes uptown Park Ave as railroad; near-miss corners; aliases in lookups (Sonnet 5.5, high). Manhattan unresolved 776 -> 596, Boston 368 -> 289 | ~19.3 |
| 2026-11-23 | Task 4: Next.js scaffold, TS normalizer, dataset index, candidate search, validation, coverage, status/confidence rule (Sonnet 5.5, high; one run interrupted by laptop sleep and resumed) | ~40 |
| 2026-11-23 | Task 6: geocode cache bindings (memory/file/Upstash REST), Census geographies client, resolve() orchestration, refresh command (Sonnet 5.5, high). Coordinator ran the refresh: 64/64 fixtures, 36 s, free | ~26 |
| 2026-11-23 | Task 7: evaluation harness (offline, deterministic) and initial baseline (Sonnet 5.5, high). Manhattan 15/17, Boston 12/18, 29/29 out-of-scope correct; checkpoint 8 fails on one confident-wrong (bos30, duplicate Green St) | ~22.6 |
| 2026-11-23 | Task 9: side-of-street tie-break, multi-match disambiguation, ZIP coverage, geocoder path (Sonnet 5.5, high). Manhattan 15/17 with 11 confident (0 wrong), Boston 12 -> 14/18 (target met), confident-wrong 1 -> 0, harness PASS | ~47.9 |
| 2026-11-23 | Task 11: split-point batch geocoding, Python flip filter, alias/street-miss report, cluster selection, non-street boundaries + landmark downloads (Sonnet 5.5, high) | ~90.4 |
| 2026-11-23 | Task 11 fixes: 1 km cluster rule + minimum-distance reference, Mt/Mount, 'extended', NARA typo alias; then unique-node corners (Kiro's proposal, verified). Coordinator ran downloads + 273 live corner geocodes. Manhattan unresolved 596 -> 373; Boston fixtures 14 -> 15/18 | ~31.3 |
| 2026-11-23 | Task 13: Manhattan block rule (vanished addresses), street-name fallback, response shaping, POST /api/resolve route (Sonnet 5.5, high). Manhattan 15 -> 17/17 (both demolished addresses found), Boston 15/18, 0 confident-wrong; live route smoke test by coordinator: 6/6 sensible | ~112.4 |
| 2026-11-23 | Task 14-15: static checks, scripts/regression-check.sh (~8 s, offline), final checkpoint (Sonnet 5.5, high). Coordinator verified hook semantics and installed an agent-type Stop hook so Kiro self-checks at the end of every turn | ~15.1 |
| 2026-11-24 | Spec 2 `page-reader`: requirements, owner/coordinator decisions, design and tasks (Opus 5.5, high; first attempt interrupted by laptop sleep, ~5) | ~125 |
| 2026-11-24 | Page-reader tasks 1-4: money guard (blocks api.anthropic.com in both test suites), crop geometry (parity with pipeline/lib.py on 4,162 golden rows), scan/match/read/evidence logic (Sonnet 5.5, high). First run where Kiro's Stop hook self-ran the regression check | ~59.5 |
| 2026-11-24 | Page-reader tasks 5-7: reader cache, scanPage/readPage with deadlines, lookup orchestration, handlers, sheet-header reading (owner-approved addition), real Anthropic client code (no live call), end-to-end mocked lookup (Sonnet 5.5, high; paused once at a guard false positive, resolved by the coordinator) | ~156.5 |
| 2026-11-24 | Page-reader tasks 8-11: cost model and daily spend guard (reserve worst case, settle actual, fail closed), lookup caps, Upstash binding and reader routes, suppression list (Sonnet 5.5, high) | ~88.2 |
| 2026-11-24 | Page-reader tasks 12-13: offline Reader_Harness (reproduces 367/369 Sonnet, 357/367 Haiku house numbers; 67/70 surnames, 72/75 given names; exact parity with the Python scorer), Page_Index for 2,445 Manhattan + 1,307 Boston EDs (Sonnet 5.5, high) | ~60.4 |
| 2026-11-24 | Live smoke test #1 (coordinator, owner-approved): chain works but not_found; root cause stacked house/apartment cells + vertical street names. Kiro fix: prompt, rotated street-column image, unit split, apartment rule, 'New York, NY' coverage, NYC/Boston key harness + paid recorder (Sonnet 5.5, high) | ~157 |
| 2026-11-24 | Paid 2-page key recording ($0.0022): 27/27 house numbers read; live smoke test #2: found in 61 s, households + headers ("April 27 · sheet 7 · Sidney Kluger") correct; evidence crop position wrong -> spec tasks 24-29 (two Kiro runs; one spec-only, one interrupted by laptop sleep) | ~192 |
| 2026-11-24 | Page-reader tasks 24-29 (Sonnet 5.5, high; two runs in one session, the first stopped by the coordinator's 65-minute limit and resumed). Per-page line geometry: printed rules plus column-line ends, two independent signals before a line number is trusted. 89/116 cached pages detected (NY/MA 40/49); fallbacks flagged `calibrated`. Unit-aware apartment rule, street continuity, street snap, offline NYC/Boston re-score: house 26 -> 27/27, unit 24 -> 25/27, street effective 17 -> 26/27. Coordinator reviewed the contact sheet: every detected crop is right and calibrated crops are often wrong, so the UI never shows a calibrated crop as a person's line. Coordinator added PROPERTY_QUICK to keep the self-check at about 25 s | ~403 |
| 2026-11-24 | Page-reader tasks 15-19 (Sonnet 5.5): Showcase_Selector, two-stage pre-read CLI (Message Batches, mocked tests only, dry run without --confirm-spend), Paid_Eval script, paid-entry-point guard test. West End 21/21 EDs; San Juan Hill rule gave 5/19. Coordinator reviewed and added a hand-reviewed include list (Amsterdam Houses EDs with no Bounded-by clause, and blocks cleared for Lincoln Center and Fordham): 20 EDs, about 606 pages. Stage-1 scan estimate about $0.42 for 1,136 pages (owner approval pending) | ~115 |
| 2026-11-24 | Spec 3 `experience`: requirements (Opus 5.5, ~28), coordinator answers to 11 questions, then design and tasks (Opus 5.5, ~80) | ~108 |
| 2026-11-24 | Experience groups 1-2 (Sonnet 5.5): shell, tokens and fonts, screenshot script, suggestion index (54 KB gzipped, 6,559 streets), ARIA combobox, Home. Keystroke to listbox under 6 ms p95. Coordinator reviewed screenshots | ~100 |
| 2026-11-25 | Experience group 3 (Sonnet 5.5): additive reader fields, Fixture_Mode with two re-encoded pages (refused in production), record page with header block, unit groups, person rows and line crops; suggestion fixes (Manhattan wins ties, non-street names dropped). Coordinator reviewed screenshots: detected crops read well at 1440; repeated calibrated thumbnails and per-line confidence notes sent back as fixes | ~212 |
| 2026-11-25 | Experience groups 4-5 (Sonnet 5.5): strip and Page_Image routes with suppression masks and the Withheld_Page rule (required privacy properties), microfilm reel of real address-column strips with ledger line and found-line moment, page viewer with pan/zoom, line outline and calibrated caption; plus 8 review fixes from group 3. Coordinator review: viewer and found moment right; reel below the fold at 1440x900 and every strip lit, sent back | ~108 |
| 2026-11-25 | Experience groups 6 and 8 (Sonnet 5.5): Map_Builder (3,103 deterministic district tiles, 2.98 MB gzipped), etched then-and-now map, Open Graph share card with the handwritten crop (text only for withheld pages), reel above the fold with one lit strip, strict crop limit. Coordinator review: share crop showed the race column (now cut before it), map too tight and unlabelled, viewer opening a crossfade; sent back with group 7 | ~92 |
| 2026-11-25 | Experience group 7 (Sonnet 5.5): all fixture scenarios, District_Picker on the etched map, Not_Placed/Not_Covered/Disambiguate, Service_State messages, exhibition pages and Home doors, How it works from baseline files; plus map framing and street labels, share crop before the race column, FLIP zoom into the page, tracing includes. Coordinator review: How it works read the old Day-1 resolver file (Boston 7/18 instead of 15/18) and exhibition fallback showed raw district descriptions; sent back with group 9 | ~143 |
| 2026-11-25 | Experience group 9 (Sonnet 5.5): Removal_Route (validation, honeypot, 5/10 min and 100/day limits, keyed-hash client keys, 90-day TTL), Removal_Form, Removal_List_Script, New_Lookup limit (10 uncached per client per hour); How it works now reads resolver_runtime.json (Manhattan 17/17, Boston 15/18, 0 confident-wrong) and compact exhibition fallback | ~67 |
| 2026-11-25 | Experience group 10 (Sonnet 5.5): Playwright e2e (78 pass, local-only guard), axe 0 violations on 66 pages, Lighthouse Home 100×4 and Record 90/100/100/100, suggestion p95 17.7 ms, CLS 0; atomic INCR-then-compare limits. Kiro raised the JS budgets to 170 KB after measuring a 135 KB framework floor; coordinator accepted | ~91 |
| 2026-11-25 | census-mcp spec (Sonnet 5.5): requirements (10), design (~180 lines) and tasks (8) for a stdio MCP server exposing resolve_address, list_district_pages, read_page_region and get_cached_reading, with no paid calls and no race text. Coordinator review: fixed the script path and added Fixture_Mode seeding so the crop audit has readings to check | ~26 |
| 2026-11-25 | census-mcp tasks 1-7 (Sonnet 5.5): server, four tools, Fixture_Mode seeding, module-graph money guard (Kiro found cache.ts and evidence.ts reached the model and split the shared parsing out), 78 MCP tests, stdio smoke test, two registrations in .kiro/settings/mcp.json | ~53 |
| 2026-11-25 | census-mcp task 8 (Sonnet 5.5, fresh session with the server loaded): crop audit through census-mcp-fixtures only, 10 lines, 9 match, 0 mismatch, 1 unclear | ~3 |
| 2026-11-25 | Experience group 11 spec (Sonnet 5.5): Polish requirements 30-35, design 17-20, 20 subtasks (vignette seam, door cards, Home_Print artifact, server-rendered cached records, temp-dir cleanup); the executor needs an explicit 'Execute task 11' run | ~38 |
| 2026-11-25 | Experience group 11 (Sonnet 5.5): vignette seam, equal door cards, Home_Print artifact, server-rendered cached records (Record perf 90 to 94-95, LCP 3.6 to 3.0 s), temp-dir cleanup. Kiro stopped short of loosening the Record bar and asked | ~87 |
| 2026-11-25 | Group 11 review (Sonnet 5.5): Home_Print redesign (border trim, warm duotone, 720 px bleed, overlap e2e at 4 widths), Record bar set to the measured 94 / 3.2 s, all temp-dir leaks closed (0 leftovers) | ~25 |
| 2026-11-25 | census-mcp task 9 (Sonnet 5.5): `evidence-auditor` custom agent, read-only files plus the four census-mcp-fixtures tools, validated with `kiro-cli agent validate`; requirement 12 | ~2.1 |
| 2026-11-25 | Crop audit re-run with `kiro-cli chat --agent evidence-auditor` (Sonnet 5.5): 8 match, 1 mismatch, 1 unclear; the agent declined the regression script for lack of a shell | ~1.2 |
| 2026-11-25 | Experience 11.21 (Sonnet 5.5): Offline demo screen for an unrecorded address in Fixture_Mode (`fixture_miss` flag on the 503, live path unchanged), Req 24.7/24.12 | ~5.8 |
| 2026-11-25 | Zero-choice lookup spec (Opus 5.5): district-resolver 23-26, page-reader 23-28, experience 36-42 and task group 12 (20 subtasks); auto-scan every candidate, 200-page cap, one not-found answer with nearby numbers, erased addresses never dead-end, non-street suggestion filter | ~94 |
