# The Previous Occupants

**Type a Boston or Manhattan address. Meet the people who lived there in 1950**, read from the original handwritten census page, with every name linked to the line it came from.

Built for [Kiroween 2026](https://kiroween.devpost.com) (Frankenstein category). It stitches together:
- the 1950 US census page images (National Archives, public on AWS Open Data);
- NARA's written enumeration-district boundaries and maps;
- US Census Bureau street files;
- Claude vision.

> **Status:** in development. The app (Next.js on Vercel) is being built with Kiro specs, steering and hooks in `.kiro/`. This repo currently holds the evaluation harness and the measured feasibility results that the build is checked against.

## Measured so far

| Check | Result |
|---|---|
| Handwritten house numbers, 29 census sheets (Claude Sonnet 5.5) | 367 / 369 correct (99.5%) |
| People's names, 82 people (Sonnet 5.5) | surnames 96% (close match), given names 96%; age, birthplace, occupation 100% |
| Address → 1950 district, Manhattan (17 random 1950 addresses) | right district for all 15 addresses that still exist; the other 2 were demolished for 1950s public housing |
| Address → 1950 district, Boston (18 random 1950 addresses) | 7 / 18 (39%), work in progress |

The answer keys were transcribed by hand from the original pages; see `tests/fixtures/`.

## Layout

```
pipeline/   offline Python: district-outline resolver, page reader, scoring and evaluation scripts
tests/      fixtures (hand-made answer keys, 64 test addresses), baselines (reference results), pytest checks
data/       fetch_data.sh downloads public data here (gitignored)
.kiro/      Kiro steering, specs and hooks
```

## Setup

```bash
python3 -m venv .venv && .venv/bin/pip install -r requirements.txt
bash data/fetch_data.sh          # ~140 MB of public metadata + street files
.venv/bin/pytest -q              # offline checks: free, no API key needed
cp .env.example .env             # only for scripts that call Claude (these cost money)
```

One step uses the network on purpose and is never run by tests, hooks or the harness: `npm --prefix app run geocode:refresh` sends 64 free US Census Geocoder requests and rewrites `tests/fixtures/geocode_cache.json`. Run it yourself, explicitly, when the fixture geocodes need rebuilding.

The 50 s regression budget relies on `PROPERTY_QUICK=1`, which `scripts/regression-check.sh` sets. A plain `vitest` run takes about 70 s.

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
- `resolve_address`: address to enumeration district (ED) and candidate pages.
- `list_district_pages`: the pages known for an ED.
- `read_page_region`: a crop of a page image.
- `get_cached_reading`: a cached household reading for a page, if one exists.

Only `read_page_region` fetches page images (from the NARA bucket), and only `resolve_address` calls the Census geocoder. The crop audit uses `census-mcp-fixtures`.

To run the crop audit, use `kiro-cli chat --agent evidence-auditor`. The agent (`.kiro/agents/evidence-auditor.json`) can only read files in the repository and call the four `census-mcp-fixtures` tools. It has no shell, web or write tool and cannot reach the live `census-mcp`, so an audit cannot change data, spend money or fetch anything from the network.

## Data and credits
- 1950 Census population schedules, enumeration-district descriptions and maps: U.S. National Archives (public domain), via the AWS Open Data Registry (`nara-1950-census`).
- TIGER/Line street, railroad and water files: U.S. Census Bureau (public domain).

The 1950 census became public in 2022 under the 72-year rule. The app shows people only alongside the original page and line they come from, and has a removal link.

## License
MIT. See `LICENSE`.
