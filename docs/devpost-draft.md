# Devpost write-up: working draft (rewritten 25 Nov 2026 against the official 2026 rules)

Status: real numbers measured so far. **TBD** marks what can only be filled after deploy, the showcase pre-read or the video. Before submission, re-check every number against `docs/*-findings.md` and the harness output. A number that hasn't been measured doesn't go in.

---

## Owner checklist (from the 2026 Official Rules)

Deadline: **4 Dec 2026, 2:00 pm PT**. No extensions. Drafts can be saved on Devpost before then.

| Rule | Status |
|---|---|
| Working app built with Kiro, in one category | Frankenstein. Built with Kiro CLI (see "How Kiro was used"). |
| URL to the functional app | **TBD**: deploy to Vercel (owner: `vercel login`, Upstash). |
| App available free to judges until **29 Jan 2027, 1 pm PT** | **TBD**: keep the deploy, the Upstash store and the API key alive until then. The spend cap must cover about 9 weeks. |
| Text description of features | This file, sections "What it does" onward. |
| Demo video under 3:00, public on YouTube, shows the app working on its device, no copyrighted music | **TBD**: outline at the end. Use royalty-free or no music. NARA images are public domain. |
| Public GitHub repo, all source, assets and instructions | **TBD**: switch `MadhanJ05/previous-occupants` to public (owner approval). README has the run instructions. |
| Open source license visible in the repo's About section | `LICENSE` is MIT. Check that GitHub detects it after the repo goes public. |
| `/.kiro` at the root, nothing under it in `.gitignore` | Done (31 tracked files). The Kiro CLI lock file is excluded locally in `.git/info/exclude`, not in `.gitignore`. |
| Category and bonus categories named | Frankenstein. Bonus: see below. |
| Write-up of how Kiro was used | Section "How Kiro was used" (answers each prompt of the rules). |
| Disclose pre-existing code or work | Section "Disclosure". |
| Third-party APIs and data used under their terms | Section "Data and licenses". |
| English | Yes. |

**Bonus prizes worth entering** (an entry can win one overall *or* one category prize, plus any number of bonus prizes):
- **Best Student Project, Frankenstein** (1-year Kiro Pro Max + $1,500): if the owner is enrolled, the form needs a LinkedIn profile, a student email, year, degree and school. The owner fills these in; they are never written into this repo.
- **Bonus Blog Prize** (2,000 Kiro credits, top 100 eligible entries): a public post on a third-party blog, published before the deadline, that says it was written as part of the Kiroween 2026 hackathon. A draft can be written from this file; the owner publishes it under their own name.
- **Social Blitz** (3-month Kiro Pro+, 5 winners): the post must *start* with `#KiroweenHackathon26`, share the owner's favourite thing about Kiro and how it changed their approach. Judged on original thought versus AI writing, so the owner writes it in their own words.
- **Best Demo** ($1,000): the top Presentation score among the top 10% overall. No form field; it rides on the video.
- **Best Ghost of Kiroween Past** ($2,000): only if the owner registered for Kiroween 2025. **TBD: ask the owner.**
- Not applicable: Best Startup Project, Best Kiro Crew App, Skeleton Crew.

**Judging** (stage 2, equal weights, 10 points each): Potential Impact, Technological Implementation (depth and variety of Kiro use, strategy, experimentation), Design (a complete product, not a proof of concept), Innovation/Idea (including "public resources like datasets combined in a unique way"), Presentation (the video end to end: problem, audience, why it matters). Judges may score from the text, images and video alone, so the video must show a real lookup working.

---

## Title / tagline
**The Previous Occupants**: *Who lived in your home before you?* Type a Manhattan or Boston address and meet the people who lived there on 1 April 1950, read from the census taker's handwriting, with every name tied to the line of ink it came from.

## Inspiration
Every old building has had people in it before us. The 1950 US census is the most recent census whose original pages are public. The National Archives released the scans in 2022. [TBD: verify the page count before use.] The pages are free, but they are organised by *enumeration district*, not by address. Finding your own building means working out which district it fell in from boundary descriptions written in 1950 ("bounded by E. 7th St, 1st Ave, E. 6th St…"), then paging through handwriting.

We wanted the opposite: type where you live and the house tells you who it remembers. In two neighborhoods it remembers people the city later erased. Boston's West End and Manhattan's San Juan Hill were cleared by urban renewal within a decade of the census, and the 1950 pages are the last federal census taken before they disappeared.

## What it does
1. **You type an address.** Suggestions appear as you type, from a local street index, so what you type about your home never leaves the page.
2. **We find the 1950 district.** We rebuilt the district outlines for Manhattan and Boston from NARA's written boundary descriptions and Census TIGER street lines. The address is placed with the Census geocoder, with a filter for its East/West flips. Addresses that no longer exist are placed with a Manhattan block rule.
3. **We read the pages like a microfilm reader.** Claude Haiku 5.5 scans the address column of every page in the district, including the callback sheets (71 and up) where the enumerator recorded households who were out on the first visit. It handles house numbers written above apartment numbers and street names written sideways.
4. **We read the household.** Claude Sonnet 5.5 reads names, relationships, ages, birthplaces and occupations from the matched lines, plus the sheet header: date, sheet number and the enumerator's signature.
5. **Every person comes with proof.** Each name sits beside the crop of the handwritten line it was read from, and one click opens the full page with that line outlined. No person is ever shown without a page and line. Race is never extracted; it appears only inside the original page image.
6. **Then and now.** An etched map shows the 1950 district over today's streets.
7. **Erased neighborhoods.** Two exhibition pages, the West End and San Juan Hill, hold a street index of 1950 addresses read from the pages and short histories in which every sentence is cited. [TBD: coverage after the pre-read.]
8. **Respect for the people on the page.** A removal form lets anyone ask for a line or a page to be withheld. Withheld lines are masked in every image the site serves, and a withheld page is never shown.

## How we built it
Two runtimes, one evidence chain:
- **Offline (Python):** the district outline builder (NARA boundary text + TIGER/Line edges → polygons, with house-number split points where New York districts split a block), the page index of every image per district, the street index and the map tiles.
- **Online (Next.js 16, TypeScript):** resolve → scan → match → read → evidence. A spend guard reserves the worst-case cost before every model call and settles it after, failing closed. Every page scan is cached, so a repeat lookup costs nothing. Cached records are server-rendered, so a shared link opens straight on the answer.
- **Reading geometry:** each page gets a fitted line grid, trusted only when two independent signals agree (the printed rules and the ends of the column lines). Otherwise the crop is labelled approximate and is never shown as a person's line.

## How Kiro was used
Everything Kiro produced is in the repo's `.kiro/` folder: 4 specs, 6 steering files, 2 hooks and the MCP registration. Kiro credits are logged per task in `docs/kiro-workflow.md`: **3,169 of 4,000** used by 25 Nov [TBD: final].

**Kiro IDE, CLI, Web or Crew?** Kiro CLI only, version 3, headless: `kiro-cli chat --v3 --mode spec --output-format stream-json`, with an explicit allowlist of trusted tools. We chose the CLI because tasks could run unattended for up to three hours, overnight, with every event streamed to a log we could audit and every task's credits recorded. A coordinator agent (Claude Code) wrote each task brief, launched Kiro, read the stream, reviewed the result from screenshots and test output, and wrote its review back into the spec before the next run. The owner approved every spec decision that changed scope, every paid API run and every publish. Model policy per task: Opus 5.5 for specs and hard geometry, Sonnet 5.5 for implementation, Haiku for chores.

**Spec-driven development.** Four specs, each requirements (EARS form) → design (with numbered correctness properties) → tasks:

| Spec | Requirements | Correctness properties | Tasks |
|---|---|---|---|
| `district-resolver` | 21 | 34 | 15 tasks |
| `page-reader` | 22 | 62 | about 29 tasks |
| `experience` | 35 | 15 | 11 task groups |
| `census-mcp` | 11 | 5 | 8 tasks |

- Specs changed as we learned, but always before code. Two live smoke tests on Manhattan pages found nothing on the first try, because enumerators stacked the apartment number under the house number and wrote street names sideways. That became requirements 19–22 and tasks 24–29 (a rotated street crop, a unit-aware apartment rule, per-page line geometry), written into the spec before Kiro touched the reader.
- Each UI task group was reviewed from screenshots at 390 px and 1440 px. The review went back into requirements and design as amendments (for example, "the share card crop stops before the race column"), and the next run executed against the amended spec.
- **Compared with vibe coding:** the one-day feasibility prototype (`pipeline/`, written before the specs, see Disclosure) placed 7 of 18 Boston addresses and 15 of 17 Manhattan addresses. The spec-driven resolver, with an evaluation harness written into its requirements, places 15 of 18 Boston and 17 of 17 Manhattan, with no confident-wrong district.

**Steering** (`.kiro/steering/`), using all three inclusion modes:
- *Always:* `product.md`, `tech.md`, `structure-and-testing.md` and `evidence-and-privacy.md`. The last one holds the rules that matter most: never invent a person, every person cites a page and line, race is never extracted, removals are honoured.
- *Auto:* `census-1950-glossary.md` (enumeration districts, sheets, callback sheets, stacked cells), loaded when a task touches census concepts.
- *File match:* `design-system.md`, loaded only when Kiro edits UI files (`app/src/**/*.tsx`, CSS), so back-end tasks don't spend context on typography.
- The biggest difference came from turning steering rules into tests: each rule in `evidence-and-privacy.md` has a correctness property in a spec and a property test that enforces it, so the rule can't drift.

**Agent hooks** (`.kiro/hooks/`):
- **Guard** (PreToolUse, `guard.py`): blocks secrets, publishing, paid API scripts, edits to answer keys, recordings and baselines, and writes outside the repo. It logs every decision. Kiro rewrote its own commands when the guard blocked them (for example a recursive `rm` became a scoped cleanup).
- **Self-check** (agent-type Stop hook): at the end of every turn, Kiro runs the full offline regression (pytest, vitest, typecheck, and the resolver and reader accuracy harnesses, about 40 s) and fixes what it broke.
- What we learned: a command-type Stop hook's output never reaches a headless agent, but an agent-type hook does. The 40 s budget is kept by running property tests in a quick mode (`PROPERTY_QUICK=1`) inside the hook, and in full in a plain test run (about 70 s).

**MCP.** We wrote our own MCP server, `census-mcp` (`app/mcp/`, registered in `.kiro/settings/mcp.json` twice: live, and an offline fixture mode). It has four read-only tools: `resolve_address`, `list_district_pages`, `read_page_region` and `get_cached_reading`. It makes no paid calls; a module-graph test proves there is no import path from the server to the Anthropic SDK. Crops obey the same name-side limit and suppression masks as the web app, and readings never include race. This let Kiro check its own evidence with its own vision, which it otherwise could not do: it pulled the line crops of a real page and compared the ink with the cached readings. The first pass: 9 of 10 matched, none mismatched, one unclear. The second pass, by the `evidence-auditor` agent: 8 matched, 1 mismatched (the ink reads "Pazinets", the cached reading "Pazineta") and 1 unclear (a crossed letter: "Fields" or "Fietds"). No reading was corrected; the record page shows the ink beside every name so people can judge for themselves. See `docs/reader-findings.md`.

**Property-based testing.** 116 correctness properties across the four specs, run with fast-check (TypeScript) and Hypothesis (Python). Examples: the boundary-text parser round-trips and never throws; the outline files are byte-identical across builds; no page-derived image outside the viewer crosses the name-side limit; suppressed lines are always masked; a server-rendered record equals the client-rendered one. PBT caught what our unit tests missed in the line-geometry detector: grids shifted by one line when the column-line ends sat about a line pitch off, noisy pages with only 2 to 5 drawn rules read as full grids, and a pitch 12–14% off accepted in about 1 of 40 synthetic cases. We documented these as known weak spots and changed the product rule because of them: a crop from a calibrated (not detected) grid is never presented as a person's line.

**Custom agents.** `evidence-auditor` (`.kiro/agents/evidence-auditor.json`, census-mcp requirement 12) is a least-privilege workspace agent. It can read repository files and call the four `census-mcp-fixtures` tools. It has no shell, no web, no write tool and no access to the live server. Kiro wrote it from the format that `kiro-cli agent create` generates, and checked it with `kiro-cli agent validate`, including a deliberately broken copy to prove the validator rejects bad configs. We ran the crop audit again in a fresh session with `kiro-cli chat --agent evidence-auditor`, which cost about 1.2 credits. The restriction was visible in the run: when the self-check hook asked it to run the regression script, it declined because it has no shell. Its verdicts differed from the first audit on 2 of 10 lines (below), which is why the agent exists: a second, independent pass that can't change anything.

**Kiro powers.** [TBD: not used yet. Option: package `census-mcp` plus the glossary steering as a power others can install.]

## Challenges
- **The census geocoder flips East and West** on some Manhattan streets. We reject any result whose direction disagrees with the input.
- **TIGER codes uptown Park Avenue as a railroad.** The outline builder treats street-named rail edges as streets.
- **New York districts split blocks mid-street** ("to and including dwelling at house number 74"), so outlines carry house-number split points.
- **Stacked cells.** NYC and Boston enumerators wrote the apartment *under* the house number in the same cell, and wrote street names vertically. Our first live test found nothing. The fix was a rotated street-column crop and a unit-aware apartment rule.
- **Evidence has to point at the right ink.** Scans drift, so a fixed line position put crops on the column headings. Hence the two-signal line grid.
- **Callback visits.** Households not home on the first visit appear on sheets 71+ at the end of the district, marked "No one at home, see sheet 72" on the original line. The scanner reads every page of a district, callback sheets included, before it moves on. For 74 E 7th St the callback households are on sheets 72 and 74 of district 31-533.
- **Cost.** A lookup reads up to about 40 pages. The spend guard reserves the worst case before every call and fails closed.

## Accomplishments
- A real lookup of 74 E 7th St, Manhattan, found the household in 61 s from cold and read the sheet header: "April 27 · sheet 7 · enumerator Sidney Kluger".
- No confident-wrong district on any answer-key address.
- Lighthouse on mobile: Home 100 for performance, accessibility, best practices and SEO (LCP 0.91 s, CLS 0); a directly loaded record 94/100/100/100.
- Zero axe violations across 66 page states. 85 end-to-end tests run fully offline, with a guard that fails any non-local request.
- Address suggestions answer in 17.7 ms at p95 with the CPU throttled 4×.
- 2,629 TypeScript tests and 766 Python tests.
- [TBD: showcase coverage after the pre-read.]

## Accuracy (measured against answer keys transcribed from the page images)
| What | Result |
|---|---|
| House numbers, Sonnet on the address column (29 sheets) | 367/369 (99.5%) |
| House numbers, Haiku (production scanner) | 357/367 (97.3%) |
| Manhattan/Boston stacked cells (offline re-score) | house 27/27, unit 25/27, street 26/27 |
| Given names / surnames (Sonnet) | 96% / 91% exact (96% close) |
| Address → 1950 district, Manhattan (17 addresses) | 17/17, including two addresses demolished for public housing |
| Address → 1950 district, Boston (18 addresses) | 15/18, 0 confident-wrong |
| Out-of-coverage addresses refused correctly | 29/29 |
| Evidence crops on detected line geometry | 89 of 116 cached pages (NY/MA 40 of 49); every detected crop checked by eye |

## What we learned
- Spec-driven development pays off when the ground truth is messy. Every surprise from a live test became a numbered requirement before it became code.
- An agent-type Stop hook turns "please run the tests" into a habit the agent can't skip.
- A hook that blocks is only half the job; logging every decision is what made the guard trustworthy.
- Give the agent a way to see its own output. The MCP crop audit and the screenshot reviews found problems no unit test could.

## What's next
More cities (the outline builder is city-agnostic once a district description file exists), the 1940 census, and publishing the rebuilt 1950 district outlines as open GeoJSON. As far as we know, none exist publicly.

## Honest comparison
- **Address to district already exists.** Steve Morse's Unified Census ED Finder (stevemorse.org) and Ancestry's 1950 Census District Finder, which overlays the 1950 district maps on a modern map, both turn an address into an enumeration district.
- **What they leave you with** is a district number and hundreds of handwritten pages to page through yourself. FamilySearch and NARA let you browse images by district. Name indexes (Ancestry, FamilySearch, MyHeritage) start from a *name* you already know.
- **What's different here:** we go from an address to the *household*. We find the line on the page and read it, and show the ink for every fact. There is no account, nothing to install, and no name needed. [TBD: confirm that Ancestry's finder still needs an account, and whether any tool reads the household automatically, before submission.]

Sources checked 24 Nov 2026: https://stevemorse.org/census/project1950intro.html, https://medium.com/ancestry-product-and-technology/1950-census-district-finder-solving-user-problems-using-new-solutions-aef4ffaf5061, https://www.archives.gov/research/census/1950/finding-aids

## Disclosure (rules: "disclose any other pre-existing code or work")
- All work was done during the submission period (from 21 Nov 2026).
- **Before the Kiro specs** (21–23 Nov), a one-day feasibility check was scripted with Claude Code: about 1,500 lines of Python in `pipeline/` (a prototype resolver and reader), the answer keys in `tests/fixtures/`, the scoring harness and the baselines. The answer keys were transcribed line by line from the full-resolution page images by the coordinator (Claude Code), separately from the app's reader, and are never edited to make a test pass (`tests/fixtures/CORRECTIONS.md`). The prototype is kept as the evaluation baseline; the production resolver, reader, web app and MCP server were built by Kiro from the specs.
- **During the build**, Claude Code acted as coordinator and reviewer: it wrote the task briefs, ran Kiro headless, reviewed screenshots and test output, and wrote review amendments into the specs. Kiro wrote the specs' requirements, designs and tasks, and implemented them.
- Standard frameworks and libraries only (listed under Built with).

## Data and licenses
- **1950 Census population schedules:** NARA, via the AWS Open Data bucket `nara-1950-census`. US Government work, public domain.
- **Enumeration district descriptions and maps:** NARA, public domain.
- **TIGER/Line 2024 and the Census Geocoder:** US Census Bureau, public domain and a public API.
- **Neighborhood histories:** our own text; every sentence cites its source (`docs/content/erased-neighborhoods.md`).
- **Fonts:** Instrument Serif, Inter Tight and IBM Plex Mono (SIL Open Font License, via Google Fonts).
- **Models:** Claude Haiku 5.5 and Sonnet 5.5 through the Anthropic API, under its terms.

## Testing instructions for judges
[TBD after deploy]
- Live site: [TBD URL]. No login.
- Try `74 E 7th St, Manhattan` (cached, opens at once) and the two exhibition pages: West End and San Juan Hill.
- A new, uncached address takes about 60 s: the reels show the real pages being scanned. A daily lookup limit protects the API budget; if it is reached, cached records and the exhibitions still work.
- Offline: `README.md` has the setup, `bash scripts/regression-check.sh` (about 40 s) and `bash scripts/e2e.sh`. Fixture mode (`READER_FIXTURES=1`) runs the whole app with no API key.

## Built with
Kiro CLI (specs, steering, hooks, MCP), Claude Haiku 5.5 and Sonnet 5.5, Next.js 16, React, TypeScript, Python, sharp, flatbush, fast-check, Hypothesis, Playwright, axe-core, Lighthouse, the Model Context Protocol SDK, Census TIGER/Line 2024, the Census Geocoder, the NARA 1950 Census on AWS Open Data, Vercel, Upstash.

---

## Video (under 3:00; target 2:50) outline
Rules: public on YouTube, shows the app working, no copyrighted music. Judges need not watch past 3:00, so the end card must land before it.

| Time | Shot |
|---|---|
| 0:00–0:10 | Dark reading room. "Who lived here before you?" Typing "74 E 7th St". |
| 0:10–0:35 | The reels: real address-column strips glide past, with an honest ledger line. They stop, and a line lights amber. |
| 0:35–1:05 | Night warms to paper. The household develops in, names first. Hover a name: the handwritten line. Click: the full page with the line outlined. |
| 1:05–1:20 | Then and now map: the 1950 district glows over today's streets. |
| 1:20–1:50 | San Juan Hill: the cited intro, the street index, a record from a street that no longer exists. |
| 1:50–2:35 | How it's built with Kiro: a spec's requirements → design → tasks, the headless CLI stream, the guard log blocking a paid script, the self-check hook, the MCP crop audit, the accuracy table. |
| 2:35–2:50 | Share card: "Who lived at your address in 1950?" plus the live URL. |
