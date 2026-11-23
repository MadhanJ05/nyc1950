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

## Data and credits
- 1950 Census population schedules, enumeration-district descriptions and maps: U.S. National Archives (public domain), via the AWS Open Data Registry (`nara-1950-census`).
- TIGER/Line street, railroad and water files: U.S. Census Bureau (public domain).

The 1950 census became public in 2022 under the 72-year rule. The app shows people only alongside the original page and line they come from, and has a removal link.

## License
MIT. See `LICENSE`.
