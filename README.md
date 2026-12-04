# 1950 New York

**Google Maps for 1950, powered by Kiro.** Every street under its 1950 name, the 1951 aerial survey, a photograph of nearly every building from 1939–41, and the families who lived inside, read from the 1950 census in the census taker's own handwriting.

**Live: [nyc1950.vercel.app](https://nyc1950.vercel.app)**. No login, nothing to install. Works on a phone.

Built with [Kiro](https://kiro.dev) for [Kiroween 2026](https://kiroween.devpost.com), Frankenstein category. It stitches together six public sources that were never meant to meet:
- the 1951 and 1924 aerial surveys;
- the city's 1939–41 tax photographs;
- the 1950 census pages;
- the 1950 enumeration-district descriptions;
- Census Bureau street files;
- Claude vision, to read the handwriting.

![The 1951 aerial survey of Midtown with 1950 street names and landmarks](docs/images/map.jpg)

## Why it matters: preserving American heritage

Mid-century America is slipping out of living memory. The people who knew these streets are in their eighties and nineties. And in city after city, whole neighbourhoods were bulldozed in the 1950s and 60s for urban renewal and highways, many of them Black, immigrant and working-class. The records of those places survive, but scattered: aerial surveys in one archive, building photographs in another, census pages filed by district in a third, in handwriting no search engine reads.

1950 New York puts them back together as one map anyone can open. A descendant can find their grandparents' building and the line of ink with their names on it. A teacher can walk a class down a street that no longer exists. A historian can see who lived on a block before it was cleared. Every fact links back to its original source, so the record stays honest.

## The plan: New York now, every American city next

The 1950 census covers all of the more than 150 million people counted that April. Its district descriptions and maps cover the whole country, and our district-outline builder works for any city once its description file is loaded. New York is the first city, not the last.

1. **New York, deeper.** Read every household in San Juan Hill ahead of time, so its blocks open straight onto the families who lived there. Then extend the census reading from Manhattan to all five boroughs, which the map and photos already cover.
2. **The neighbourhoods America erased.** Boston's West End is next (our resolver already places Boston addresses). Then the places cleared in the decades after 1950:
   - Detroit's Black Bottom and Paradise Valley;
   - Pittsburgh's Lower Hill District;
   - St. Louis's Mill Creek Valley;
   - Los Angeles's Chavez Ravine and Bunker Hill;
   - Miami's Overtown.
3. **Every American city.** The same pipeline, city by city: 1950 district outlines, the census read line by line with the ink beside every name, and whatever aerial surveys and building photographs each city kept.
4. **Across time.** The 1940 census uses the same district system. In April 2032 the 1960 census opens, and with it the after picture: the same blocks, ten years and one urban-renewal wave later.
5. **Open data for everyone.** Publish the rebuilt 1950 district outlines as open GeoJSON; as far as we know, none exist publicly. Let families, local historians and archives add stories and corrections, each tied to its source.

## Try it

1. **Open the map.** Pan and zoom the 1951 aerial survey, or switch to 1924, or to the drawn **Map** view. Every street wears its 1950 name. Streets that have since vanished are dashed in red.
2. **Search for a place.** Type `Hotel Astor`: the map flies there and its card opens with its 1940 photograph. Type `Lincoln Center` and press Enter: you land on **San Juan Hill**, the Black and Puerto Rican neighbourhood the city cleared to build it.
3. **Tap any building.** You see its 1939–41 photograph. Press **Walk the block** to step through every building on the block, door by door. On block 1134, near today's Lincoln Center, that is 48 buildings.
4. **Meet who lived there.** Type `74 E 7th St, Manhattan` and press Enter: 45 people across four census sheets, each name beside the line of ink it was read from.

| Walk the block | The 1950 household |
|---|---|
| ![Walk the block on block 1134: 67 Amsterdam Avenue in 1939–41](docs/images/walk-the-block.jpg) | ![The household at 74 E 7th St with the handwritten line beside each name](docs/images/census.jpg) |

![The same map, Walk the block and household on a phone](docs/images/phone.jpg)

## How it works

- **The map** is MapLibre over the City of New York's 1924, 1951 and 2024 aerial tiles. A server-side tile proxy fetches and tones them, then caches them.
  - The 1950 street names come from a Street_Name_Table built from Census TIGER/Line.
  - The drawn Map view uses TIGER streets and a 1950 shoreline traced from the 1951 aerial.
  - Labels, 29 neighbourhoods, 41 landmarks and the vanished streets ship as hashed static files.
- **Tap a building** to look it up in a Lot_Index of NYC PLUTO lots. Its 1940s tax photograph is resized and cached on the CDN, and always credited.
- **Search an address** to run an evidence chain.
  1. Resolve the 1950 enumeration district from outlines rebuilt from NARA's written boundary descriptions and TIGER street lines.
  2. Claude Haiku 5.5 scans the district's address columns.
  3. Claude Sonnet 5.5 reads the matched household lines.
  4. Every person is shown beside the crop of the line they were read from, with the full page one tap away.
  - A spend guard reserves the worst-case cost before every model call and fails closed.
  - A cached record is server-rendered, so a shared link opens straight on the answer.
- **Place search** runs entirely in the browser over the map's own data, so choosing a place starts no lookup and costs nothing.

## How Kiro was used

Everything is in [`.kiro/`](.kiro):

| | |
|---|---|
| **Specs** ([`.kiro/specs/`](.kiro/specs)) | 5 specs, each requirements (EARS) → design (numbered correctness properties) → tasks: `district-resolver`, `page-reader`, `experience`, `census-mcp` and `nyc-map`. 177 requirements and 177 correctness properties in all. |
| **Steering** ([`.kiro/steering/`](.kiro/steering)) | 6 files, using all three inclusion modes. `evidence-and-privacy.md` holds the rules that matter most: never invent a person, every person cites a page and line, race is never extracted. Each rule is backed by a property test. |
| **Hooks** ([`.kiro/hooks/`](.kiro/hooks)) | `guard.py` (PreToolUse) blocks secrets, publishing, paid scripts and edits to the answer keys, and logs every decision. An agent-type Stop hook runs the full offline regression at the end of every turn. |
| **MCP** ([`app/mcp/`](app/mcp), [`.kiro/settings/mcp.json`](.kiro/settings/mcp.json)) | Our own read-only `census-mcp` server, which Kiro used to audit its own evidence crops against the ink. |
| **Custom agent** ([`.kiro/agents/evidence-auditor.json`](.kiro/agents/evidence-auditor.json)) | A least-privilege auditor: it can read files and call the fixture MCP tools only, with no shell, web or write access. |
| **Workflow log** ([`docs/kiro-workflow.md`](docs/kiro-workflow.md)) | Every Kiro run with its model and credits: about 5,100 credits across the 49 runs that reported them. It also records honestly which parts Claude Code (the coordinator) built directly, for example while Kiro's monthly quota was exhausted. |

Kiro ran headless through `kiro-cli`. Claude Code wrote the task briefs, reviewed every result from tests and screenshots, and wrote its reviews back into the specs. The owner approved scope changes, paid runs and every publish.

## Measured

| Check | Result |
|---|---|
| Tests | 3,512 vitest, 894 pytest and 207 Playwright end-to-end tests, all offline. A network guard fails any non-local request. |
| Lighthouse (mobile) | 100 / 100 / 100 / 100 on the map home, a record and the San Juan Hill page; LCP 0.62–0.91 s, CLS 0 |
| Handwritten house numbers, 29 census sheets | 367 / 369 correct (99.5%) |
| People's names, 82 people | 96% surnames and given names (close match); age, birthplace and occupation 100% |
| Address → 1950 district, Manhattan | right district for all 15 of 17 random 1950 addresses that still exist; the other 2 were demolished for 1950s public housing |

The answer keys were transcribed by hand from the original pages and are never edited to make a test pass; see [`tests/fixtures/`](tests/fixtures).

## Run it locally

```bash
cd app && npm ci
READER_FIXTURES=1 npm run dev      # http://localhost:3000
```

`READER_FIXTURES=1` needs no Anthropic key: lookups use recorded readings, and no model is called. Without `NYC_API_KEY` the map draws fallback tiles. With a free key from the NYC GeoServer you get the aerial surveys (see [`.env.example`](.env.example)). Never commit either key.

Checks:

```bash
bash scripts/regression-check.sh   # pytest, vitest, typecheck and the accuracy harnesses (~50 s)
bash scripts/e2e.sh                # production build + Playwright, fully offline
```

The Python pipeline and evaluation harness:

```bash
python3 -m venv .venv && .venv/bin/pip install -r requirements.txt
bash data/fetch_data.sh            # ~140 MB of public metadata and street files
.venv/bin/pytest -q                # offline checks: free, no API key needed
```

One step uses the network on purpose and is never run by tests, hooks or the harness: `npm --prefix app run geocode:refresh` sends 64 free US Census Geocoder requests and rewrites `tests/fixtures/geocode_cache.json`.

## Repository layout

```
app/        the Next.js 16 web app (src/), its MCP server (mcp/), tests and e2e
pipeline/   offline Python: district-outline resolver, page reader, scoring and evaluation
tests/      hand-made answer keys, baselines and pytest checks
scripts/    regression and e2e runners, tile warming, data builders
docs/       findings, the Kiro workflow log, sourced neighbourhood histories
.kiro/      Kiro specs, steering, hooks, MCP registration and the evidence-auditor agent
```

## MCP server

A read-only MCP server over the census data. It makes no paid call and needs no Anthropic key.

**Kiro** already has both servers registered in `.kiro/settings/mcp.json`:
- `census-mcp` is live. `resolve_address` calls the Census geocoder, and `read_page_region` fetches page images from the NARA bucket and caches them in `data/cache/pages`.
- `census-mcp-fixtures` sets `READER_FIXTURES=1` and runs offline. It is seeded with the fixture reading for ED 31-533 sheet 7 and uses page images from `app/tests/fixtures/ui/pages` only. It makes no network calls and writes nothing.

**Claude Code:**

```bash
claude mcp add census-mcp -- npm --prefix app run mcp
claude mcp add census-mcp-fixtures -e READER_FIXTURES=1 -- npm --prefix app run mcp
```

Tools:
- `resolve_address`: an address to its enumeration district (ED) and candidate pages.
- `list_district_pages`: the pages known for an ED.
- `read_page_region`: a crop of a page image.
- `get_cached_reading`: a cached household reading for a page, if one exists.

To run the crop audit, use `kiro-cli chat --agent evidence-auditor`. The agent can only read repository files and call the four `census-mcp-fixtures` tools, so an audit cannot change data, spend money or reach the network.

## Data and credits

- **Aerial surveys 1951 and 1924, and 2024 tiles:** © City of New York, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), via the NYC GeoServer.
- **1939–41 building photographs:** 1940s Tax Department photographs, courtesy of the Municipal Archives, City of New York. Every photo links to its archive record.
- **1950 census population schedules, enumeration-district descriptions and maps:** U.S. National Archives (public domain), via the AWS Open Data Registry (`nara-1950-census`).
- **Streets, railroads, water and the geocoder:** U.S. Census Bureau TIGER/Line 2024 (public domain).
- **Building years and lots:** NYC PLUTO, NYC Open Data.
- **Landmarks and neighbourhood histories:** our own text, with the sources on each card. Every sentence of the San Juan Hill history is cited in [`docs/content/erased-neighborhoods.md`](docs/content/erased-neighborhoods.md).
- **Fonts:** Instrument Serif, Inter Tight and IBM Plex Mono (SIL Open Font License).

## Privacy and respect

The 1950 census became public in 2022 under the 72-year rule. The app follows three rules:
- it shows a person only beside the original page and line they come from;
- it never extracts race, which appears only inside the original page image;
- anyone can ask for a line or page to be withheld through **Report an error or request removal**. A withheld line is masked in every image the site serves.

## License

MIT. See [`LICENSE`](LICENSE).
