# Devpost write-up: working draft (started 24 Nov 2026)

Status: skeleton with real numbers measured so far. **TBD** marks what can only be filled once the interface ships. Before submission, re-check every number against `docs/*-findings.md` and the harness output. A number that hasn't been measured doesn't go in.

---

## Title / tagline
**The Previous Occupants**: *Who lived in your home before you?* Type a Manhattan or Boston address and meet the people who lived there on 1 April 1950, read from the census taker's handwriting, with every name tied to the line of ink it came from.

## Inspiration
Every old building has had people in it before us. The 1950 US census is the most recent census whose original pages are public: 6.4 million handwritten sheets, released in 2022 and kept by the National Archives as microfilm scans. [TBD: verify count before use.] The pages are free, but they are organised by *enumeration district*, not by address. Finding your own building means working out which of thousands of districts it fell in, using boundary descriptions written in 1950 ("bounded by E. 7th St, 1st Ave, E. 6th St…"), then paging through handwriting.

We wanted the opposite: type where you live and the house tells you who it remembers. In two neighborhoods it remembers people the city later erased. Boston's West End and Manhattan's San Juan Hill were cleared by urban renewal within a decade of the census, and the 1950 pages are the last federal census taken before they disappeared.

## What it does
1. **You type an address.** Suggestions appear as you type, from a local street index. Streets that existed in 1950 but are gone today are marked *1950 street, no longer on the map*. [TBD]
2. **We find the 1950 district.** We rebuilt the district outlines for Manhattan and Boston from NARA's written boundary descriptions and Census TIGER street lines. We place the address with the Census geocoder, with fixes for its East/West flips. Addresses that no longer exist are placed with a Manhattan block rule.
3. **We read the pages like a microfilm reader.** Claude Haiku 5.5 scans the address column of each page in the district: house numbers written stacked above apartment numbers, and street names written sideways. It finds the lines for your house, including the enumerator's callback visits on later sheets.
4. **We read the household.** Claude Sonnet 5.5 reads names, relationships, ages, birthplaces and occupations from those lines.
5. **Every person comes with proof.** Each name sits beside the crop of the handwritten line it was read from, and one click opens the full page with that line outlined. No person is ever shown without a page and line. Race is never extracted; it appears only inside the original page image.
6. **Erased neighborhoods.** Two exhibition pages, the West End and San Juan Hill, have a street index of 1950 addresses read from the pages and short cited histories.

## How we built it: with Kiro
Kiro wrote and implemented the specs. Claude Code acted as coordinator and reviewer, and the owner approved every spec, every paid run and every publish. Everything is in the public repo's `.kiro/` folder.

**Specs** (`.kiro/specs/`): requirements in EARS form, then a design, then tasks.
- `district-resolver`: 15 tasks. Outlines, geocoding, block rule, evaluation harness.
- `page-reader`: about 29 tasks. Scan, match, read, evidence, cost guard, cache, line geometry, street snapping.
- `experience`: 29 requirements and 10 task groups (74 subtasks): the reading reels, the record, the page viewer, the etched map, the share card, the removal flow, and the e2e, axe and Lighthouse gates. Every group was reviewed from screenshots at 390 px and 1440 px before the next one started.
- `census-mcp`: 11 requirements and 8 tasks for the project's own MCP server (below).
- Specs changed as we learned. Two live smoke tests produced new tasks (24–29), written back into the spec before any code.

**Steering** (`.kiro/steering/`): six files, including:
- `evidence-and-privacy.md`: never invent a person, cite page and line, the race rule, removals.
- A 1950 census glossary that loads automatically.
- A design system that loads only when Kiro touches UI files.

**Hooks** (`.kiro/hooks/`):
- **Guard** (PreToolUse, 66 tests): blocks secrets, publishing, paid API scripts, edits to answer keys and baselines, and writes outside the repo. Every decision is logged.
- **Self-check** (agent-type Stop hook): at the end of every turn Kiro runs the full offline regression (pytest, vitest, typecheck, resolver and reader accuracy harnesses, about 37 s) and fixes what it broke. We found that a command-type Stop hook's result never reaches a headless agent, while an agent-type hook does.

**Headless Kiro CLI.** Every task ran through `kiro-cli chat --v3 --mode spec` with a per-task brief. Model policy: Opus 5.5 for specs and hard geometry, Sonnet 5.5 for implementation, Haiku for chores. Credits are logged per task in `docs/kiro-workflow.md`: about 3,000 of 4,000 used by 25 Nov. [TBD: final total]

**MCP server** (`app/mcp/`, registered in `.kiro/settings/mcp.json`): a local stdio server with four read-only tools, `resolve_address`, `list_district_pages`, `read_page_region` and `get_cached_reading`. It makes no paid calls, and a module-graph test proves there is no path from the server to the Anthropic SDK. Crops obey the same name-side limit and suppression masks as the web app, and readings never include race. Kiro used it to audit its own evidence: it pulled line crops and compared the ink with the cached readings: 9 of 10 matched, none mismatched, and one surname was flagged unclear ("Pazineta" or "Pazinets"), with no correction made. See `docs/reader-findings.md`.

## Accuracy (measured against hand-made answer keys)
| What | Result |
|---|---|
| House numbers, Sonnet on the address column (29 sheets) | 367/369 (99.5%) |
| House numbers, Haiku (production scanner) | 357/367 (97.3%) |
| Manhattan/Boston stacked cells (2 sheets, after fix) | 26/27 house numbers [TBD: final after tasks 25–28] |
| Given names / surnames (Sonnet) | 96% / 91% exact (96% close) |
| Address → 1950 district, Manhattan (17 addresses) | 17/17, including two addresses demolished for public housing |
| Address → 1950 district, Boston (18 addresses) | 15/18, 0 confident-wrong |
| Out-of-coverage addresses refused correctly | 29/29 |
| Evidence line crops placed by detected page geometry | [TBD] % of cached pages; the rest fall back to calibrated crops and are flagged approximate |

## Challenges
- **The census geocoder flips East and West** on some Manhattan streets. We reject any result whose direction disagrees with the input.
- **TIGER codes uptown Park Avenue as a railroad.** The outline builder had to treat street-named rail edges as streets.
- **New York districts split blocks mid-street** ("to and including dwelling at house number 74"), so outlines carry house-number split points.
- **Stacked cells.** NYC and Boston enumerators wrote the apartment *under* the house number in the same cell, and wrote street names vertically. Our first live test found nothing. The fix was a rotated street-column crop and a unit-aware apartment rule.
- **Evidence has to point at the right ink.** Scans drift, so a fixed line position put crops on the column headings. Each page now gets a fitted line grid, trusted only when two independent signals agree: the printed rules and the end of the column lines. Otherwise the crop is labelled approximate.
- **Cost.** A lookup reads up to about 40 pages. A spend guard reserves the worst case before every call, settles the actual cost after, and fails closed. Every scan is cached, so a repeat lookup costs $0.

## Accomplishments
- A real lookup of 74 E 7th St, Manhattan, found the household in 61 s from cold and read the sheet header: "April 27 · sheet 7 · enumerator Sidney Kluger".
- No confident-wrong district on any answer-key address.
- Lighthouse 100 for performance, accessibility, best practices and SEO on Home (mobile). [TBD: Record after server rendering]
- Zero axe violations across 66 page states. 78 end-to-end tests run fully offline, with a guard that fails any non-local request.
- Address suggestions answer in 17.7 ms at p95 with the CPU throttled 4×. The index is local, so what you type about your home never leaves the page.
- [TBD: showcase coverage]

## What we learned
- Spec-driven development pays off when the ground truth is messy. Every surprise from a live test became a numbered requirement before it became code.
- An agent-type Stop hook turns "please run the tests" into a habit the agent can't skip.
- [TBD]

## What's next
More cities (the outline builder is city-agnostic once a district description file exists), the 1940 census, and publishing the rebuilt 1950 district outlines as open GeoJSON. As far as we know, none exist publicly.

## Honest comparison
- **Address to district already exists.** Steve Morse's Unified Census ED Finder (stevemorse.org) and Ancestry's 1950 Census District Finder, which overlays the 1950 district maps on a modern map, both turn an address into an enumeration district.
- **What they leave you with** is a district number and hundreds of handwritten pages to page through yourself. FamilySearch and NARA let you browse images by district. Name indexes (Ancestry, FamilySearch, MyHeritage) start from a *name* you already know.
- **What's different here:** we go from an address to the *household*. We find the line on the page and read it, and show the ink for every fact. There is no account, nothing to install, and no name needed. The district outlines are rebuilt from the 1950 boundary text and published openly. [TBD: confirm that Ancestry's finder still needs an account, and whether any tool reads the household automatically, before submission.]

Sources checked 24 Nov 2026: https://stevemorse.org/census/project1950intro.html, https://medium.com/ancestry-product-and-technology/1950-census-district-finder-solving-user-problems-using-new-solutions-aef4ffaf5061, https://www.archives.gov/research/census/1950/finding-aids

## Submission extras to consider
The 2025 edition offered bonus prizes for a blog post and for social posts (Social Blitz). Check the 2026 rules page; the owner pastes it, because Devpost returns 403 to fetches. A dev.to post on "spec-driven reading of 1950 handwriting with Kiro" is cheap to write from this draft.

## Built with
Kiro (specs, steering, hooks, headless CLI), Claude Haiku 5.5 and Sonnet 5.5, Next.js 16, TypeScript, Python, sharp, flatbush, Census TIGER/Line 2024, the Census Geocoder, the NARA 1950 Census on AWS Open Data, Vercel, Upstash.

---

## Video (3:00) outline
| Time | Shot |
|---|---|
| 0:00–0:10 | Dark reading room. "Who lived here before you?" Typing "74 E 7th St". |
| 0:10–0:35 | The reels: real address-column strips glide past, with an honest ledger line. They stop, and a line lights amber. |
| 0:35–1:05 | Night warms to paper. The household develops in, names first. Hover a name: the handwritten line. Click: the full page with the line outlined. |
| 1:05–1:25 | Then and now map: the 1950 district glows over today's streets. |
| 1:25–2:00 | San Juan Hill: the cited intro, the street index, a record from a street that no longer exists (dashed oxblood). |
| 2:00–2:40 | How it's built: the Kiro spec → task → hook loop on screen (Kiro IDE), the accuracy table, the guard log. |
| 2:40–3:00 | Share card: "Who lived at your address in 1950?" plus the live URL. |
