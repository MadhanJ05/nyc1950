# Devpost write-up: 1950 New York (final text, 4 Dec 2026)

Paste each section into the matching Devpost field. Every number here was measured; the sources are named in brackets and should be deleted when pasting.

**Form fields**
- **Project name:** 1950 New York
- **Tagline (elevator pitch):** Google Maps, opened in 1950: every street under its 1950 name, a photo of nearly every building, and the families who lived inside, read from the census taker's handwriting.
- **Category:** Frankenstein
- **Live app:** https://nyc1950.vercel.app
- **Repository:** https://github.com/MadhanJ05/nyc1950
- **Thumbnail:** `submission/thumbnail.jpg` (3:2). **Gallery:** `submission/gallery/01-map.jpg` … `08-phone.jpg` (3000×2000, 3:2).

---

## Inspiration

You can open Google Maps and look at any street in the world as it is today. Nobody can do that for 1950, even though the pieces exist: the city flew an aerial survey in 1951, it photographed nearly every building in 1939–41 for the tax rolls, and the 1950 census pages became public in 2022. But they live in different archives, under different keys (tax lot, aerial tile, enumeration district), and the census is handwriting filed by district, not by address.

So we stitched them together into the map that should exist: you open it, and it's 1950.

It matters most where the city erased whole neighbourhoods. San Juan Hill was a Black and Puerto Rican neighbourhood on the Upper West Side. In 1959 construction began on the Lincoln Square renewal project, which cleared it for Lincoln Center; the project as a whole displaced more than 7,000 families and about 800 businesses. The 1950 census was the last one taken before it disappeared. On this map you can still walk its blocks and meet the people who lived there. [docs/content/erased-neighborhoods.md]

## What it does

**1950 New York is a map of the city as it stood in 1950.** No login, nothing to install, and it works on a phone.

1. **The map.** Pan and zoom the 1951 aerial survey of all five boroughs. You can switch to the 1924 survey, or to a drawn **Map** view with the 1950 shoreline.
   - Every street wears its 1950 name.
   - Streets that have since vanished are dashed in red.
   - 41 landmarks and 29 neighbourhoods are labelled the way they were known in 1950.
2. **Search finds places.** Type `Hotel Astor`: the map flies to Broadway and 44th and opens its card with its 1940 photograph. Type `Lincoln Center` and press Enter: you land on **San Juan Hill**.
3. **Tap any building** and see it in 1939–41, from the city's tax photographs, credited to the Municipal Archives.
4. **Walk the block.** Step door by door through every photographed building on the block, like looking down the street. Block 1134, near today's Lincoln Center, has 48.
5. **Meet who lived there.** Type a Manhattan address and press Enter.
   - We find its 1950 enumeration district and scan the handwritten pages.
   - We read the household: names, relationships, ages, birthplaces and occupations.
   - Every person appears beside the crop of the line of ink they were read from, with the full page one tap away.
   - Example: `74 E 7th St`: 45 people on four sheets, including the ones the enumerator came back for on a later visit.
6. **Respect for the people on the page.** Race is never extracted; it appears only inside the original page image. Anyone can ask for a line or page to be withheld, and withheld lines are masked in every image the site serves.

## How we built it

- **Map:** Next.js 16 and MapLibre.
  - A server-side tile proxy fetches the City of New York's aerial tiles, tones them and caches them, so the key never reaches the browser.
  - The 1950 street names come from a table built from Census TIGER/Line.
  - Labels, landmarks and vanished streets ship as content-hashed static files.
- **Buildings:** a Lot_Index of 39,903 Manhattan lots from NYC PLUTO, and photos in all five boroughs. Tax photos are resized and cached on the CDN. Walk the block reads the block's photo list once and signs each step.
- **Census:** an evidence chain.
  1. Address → the 1950 district, using outlines we rebuilt from NARA's written boundary descriptions ("bounded by E. 7th St, 1st Ave…") and TIGER street lines.
  2. Claude Haiku 5.5 scans every page's address column, callback sheets included.
  3. Claude Sonnet 5.5 reads the matched lines.
  4. Each crop is cut from a per-page line grid, trusted only when two independent signals agree.
  - A spend guard reserves the worst case before every model call and fails closed.
  - Cached records are server-rendered, so a shared link opens straight on the answer.
- **Place search** runs entirely in the browser over the map's own data: choosing a place starts no lookup and costs nothing.
- **Quality:**
  - Tests: 3,512 vitest, 894 pytest and 207 Playwright end-to-end tests, all offline. A network guard fails any non-local request.
  - Lighthouse: 100/100/100/100 on mobile for the map home, a record and the San Juan Hill page (LCP 0.62–0.91 s, CLS 0).

## How we used Kiro

Everything Kiro produced is in `.kiro/`. Every run is logged with its model and credits in `docs/kiro-workflow.md`: about 5,100 credits across the 49 runs that reported them.

**How we worked.** We used the Kiro CLI, headless (`kiro-cli chat --v3`, stream-JSON output, an explicit tool allowlist), so tasks could run unattended for hours with every event logged.
- A coordinator agent (Claude Code) wrote each task brief, launched Kiro and read the stream. It reviewed the result from tests and screenshots at 390 px and 1440 px, and wrote its review back into the spec before the next run.
- The owner approved every scope change, every paid API run and every publish.

**Spec-driven development.** 5 specs, each requirements (EARS) → design (numbered correctness properties) → tasks: 177 requirements and 177 correctness properties in all.

| Spec | Requirements | Correctness properties |
|---|---|---|
| `district-resolver` | 27 | 40 |
| `page-reader` | 28 | 68 |
| `experience` | 42 | 25 |
| `census-mcp` | 12 | 5 |
| `nyc-map` | 68 | 39 |

- Specs changed as we learned, but always before code. Our first live test on Manhattan pages found nothing, because enumerators stacked the apartment number under the house number and wrote street names sideways. That became new requirements and tasks (a rotated street crop, a unit-aware apartment rule, per-page line geometry) before Kiro touched the reader.
- Compared with vibe coding: our one-day prototype placed 15 of 17 Manhattan addresses in the right 1950 district. The spec-driven resolver, with an evaluation harness written into its requirements, places all 17.
- The owner's feedback on the live site became numbered requirements too. "Remove today", "I want it to be like Google Maps" and "add photos for all boroughs" each have a requirement and a task group in `nyc-map`.

**Steering.** 6 files using all three inclusion modes.
- *Always:* product, tech, structure-and-testing, and evidence-and-privacy.
- *Auto:* a census glossary.
- *File match:* a design system that loads only for UI files.
- Each rule in `evidence-and-privacy.md` (never invent a person; every person cites a page and line; never extract race) has a correctness property and a property test, so the rule can't drift.

**Hooks.**
- `guard.py` (PreToolUse) blocks secrets, publishing, paid scripts, edits to the answer keys and writes outside the repo, and logs every decision. Kiro rewrote its own commands when the guard blocked them.
- An agent-type Stop hook runs the full offline regression at the end of every turn, and Kiro fixes what it broke. We learned that a command-type Stop hook's output never reaches a headless agent, but an agent-type hook does.

**MCP.** We wrote our own read-only server, `census-mcp` (4 tools), registered in live and offline-fixture modes.
- It makes no paid call; a module-graph test proves it can't import the Anthropic SDK.
- It let Kiro check its own evidence: it pulled the line crops of a real page and compared the ink with the cached readings. One audit found a mismatch, "Pazinets" in the ink against "Pazineta" in the reading.

**Custom agent.** `evidence-auditor` is least-privilege: it can read files and call the fixture MCP tools only, with no shell, web or write access. Run in a fresh session, it gave a second, independent audit that couldn't change anything.

**What Kiro built and what it didn't** (also in `docs/kiro-workflow.md`):
- Kiro wrote the specs and built the resolver, the page reader, the record experience, the MCP server and the map's foundations (tiles, lot index, map data, task groups 1–6.5).
- On 26 Nov Kiro hit its monthly request limit. Until it came back on 2 Dec, Claude Code implemented `nyc-map` task groups 6.6–28 directly from Kiro's spec. The requirements added in that week were written by Claude Code in the same spec format, and Kiro's steering and tests carried the work.
- When Kiro returned (on Sonnet 4.5, the only model then offered), it wrote the Walk the block spec, built the 1950 New York rename and the first Walk the block routes. Claude Code reviewed and fixed them, rewrote the block route and wrote the Walk the block viewer.
- Place search (`nyc-map` group 31) was built directly by Claude Code on the last night, also inside the spec.

## Challenges we ran into

- **Handwriting filed by district, not address.** We rebuilt the 1950 district outlines from boundary text. New York districts split blocks mid-street ("to and including dwelling at number 74"), so the outlines carry house-number split points.
- **The Census geocoder flips East and West** on some Manhattan streets. We reject any answer whose direction disagrees with the input.
- **Stacked cells and sideways streets.** Our first live read found nothing; the fix was a rotated crop and a unit-aware apartment rule.
- **Evidence has to point at the right ink.** Scans drift, so a fixed line position put crops on the column headings. We built a two-signal line grid, and a crop from an unconfirmed grid is never shown as a person's line.
- **Callback visits.** Households not home on the first visit appear on sheets 71 and up. The scanner reads every page of a district before it stops.
- **Making it feel like 1950.** No present-day names on the map's cards: the streets, landmarks and neighbourhoods use their 1950 names, and anything modern is marked as today.
- **Kiro's monthly limit mid-build.** See above. We kept working inside the spec so nothing drifted.

## Accomplishments that we're proud of

- **Walk the block:** the 1940s tax photos, filed by block and lot, became a street you can walk down.
- **Proof for every fact.** No person is shown without the line of ink they came from.
- **Accuracy**, measured against answer keys we transcribed by hand from the original pages:
  - handwritten house numbers 367/369 (99.5%) on 29 sheets;
  - names 96% on 82 people;
  - age, birthplace and occupation 100%;
  - the right 1950 district for every Manhattan test address.
- **Lighthouse 100/100/100/100 on mobile**, and 4,613 tests that run offline.

## What we learned

- Spec-driven development pays off when the ground truth is messy: every surprise became a numbered requirement before it became code.
- An agent-type Stop hook turns "please run the tests" into a habit the agent can't skip.
- A hook that blocks is only half the job; logging every decision is what made the guard trustworthy.
- Give the agent a way to see its own output. The MCP crop audit and the screenshot reviews found problems no unit test could.

## What's next

- Read every household in San Juan Hill ahead of time, so its blocks open straight onto the families.
- The 1940 census, which uses the same districts.
- Publish the rebuilt 1950 district outlines as open GeoJSON; as far as we know, none exist publicly.
- More cities: the outline builder works for any city with a district description file.

## Testing instructions for judges

- Open https://nyc1950.vercel.app. No login.
- Try:
  - pan the map and switch 1951 / 1924 / Map;
  - type `Hotel Astor` and choose it;
  - type `Lincoln Center` and press Enter;
  - tap a building and press **Walk the block**;
  - type `74 E 7th St, Manhattan` and press Enter (cached, opens at once).
- A new, uncached address takes about a minute while the real pages are scanned. A daily lookup limit protects the API budget. If it is reached, cached records, the map, photos and San Juan Hill still work.
- Offline: see the README. `READER_FIXTURES=1` runs the whole app with no API key.

## Disclosure of pre-existing work

- All work was done during the submission period, from 21 Nov 2026.
- **Before the Kiro specs** (21–23 Nov), a one-day feasibility check was scripted with Claude Code: a prototype resolver and reader in `pipeline/` (about 1,500 lines of Python), the answer keys in `tests/fixtures/`, and the scoring harness. The answer keys were transcribed from the page images separately from the app's reader, and are never edited to make a test pass. The prototype is kept as the evaluation baseline.
- **During the build**, Claude Code coordinated and reviewed Kiro, and built some parts directly (listed under "What Kiro built and what it didn't").
- Standard open-source frameworks and libraries only.

## Data and licences

- **Aerial surveys 1951 and 1924, and 2024 tiles:** © City of New York, CC BY 4.0, via the NYC GeoServer.
- **1939–41 building photographs:** 1940s Tax Department photographs, courtesy of the Municipal Archives, City of New York. Each photo links to its archive record.
- **1950 census population schedules, district descriptions and maps:** U.S. National Archives, public domain, via AWS Open Data (`nara-1950-census`).
- **TIGER/Line 2024 and the Census Geocoder:** U.S. Census Bureau, public domain.
- **Lots and building years:** NYC PLUTO, NYC Open Data.
- **Histories:** our own text; every sentence is cited in `docs/content/erased-neighborhoods.md`.
- **Fonts:** Instrument Serif, Inter Tight and IBM Plex Mono (SIL Open Font License).
- **Models:** Claude Haiku 5.5 and Sonnet 5.5 through the Anthropic API, under its terms.

## Built with

kiro, kiro-cli, claude, anthropic-api, next.js, react, typescript, maplibre, python, sharp, fast-check, hypothesis, playwright, axe-core, lighthouse, model-context-protocol, vercel, upstash, census-tiger, nara-1950-census, nyc-open-data
