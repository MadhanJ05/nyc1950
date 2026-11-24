# Reading the 1950 pages: what we measured (21 Nov 2026)

Input to Spec 2 (page reader). Measured against hand-made answer keys in `tests/fixtures/` (`house_numbers_key.json`: 29 sheets, 371 house numbers; `households_key.json`: 82 people). Reference outputs are in `tests/baselines/pages_*.json` and `households_*.json`. Prototype code: `pipeline/run_pages.py` (address-column scan), `pipeline/run_households.py` (household reader), `pipeline/score.py`, `pipeline/latency.py`.

## Accuracy

| Task | Model | Input | Result |
|---|---|---|---|
| House numbers on the address column | Sonnet 5.5 | address-column crop | **367/369 (99.5%)** |
| | Haiku 5.5 | address-column crop | 357/367 (97.3%) |
| | Haiku 5.5 | whole page downscaled | 81%: never send a downscaled whole page |
| Household reading | Sonnet 5.5 | lines 1–30 crop | surnames 91% exact / 96% close, given names 96%, relationship / age / birthplace / occupation 100% |
| | Haiku 5.5 | lines 1–30 crop | surnames 74% exact: not good enough for names people read |

**Rules that came out of it:**
- A lone 1–2 digit number in column 2 is an apartment, not a house number. Post-process with that rule; models sometimes put apartments in the house-number field.
- House numbers are written only on a dwelling's first line. Later lines inherit them (carry forward) until a new number appears, including across consecutive sheets of the same district.
- Street names in column 1 are written vertically and apply until a new street name is written.
- The same house number can appear on several pages: callback sheets numbered 71+ at the end of the district hold households first marked "No one home: see sheet 71". A lookup must return every page and line where the address appears.

## Cost and latency (one full live lookup, cold, home connection)

| Step | Time / cost |
|---|---|
| Download 43 page images (2 candidate districts) from S3 | 10.5 s (about 0.7 s per 6 MB page; parallel) |
| Haiku scan of 43 address-column crops (parallel 16) | 26 s, about $0.04 |
| Sonnet household read of the matching page(s) | 10 s, about $0.03 per page |
| **Total** | **about 47 s, about $0.10**. Expected about 25 s when running next to the S3 bucket |

**Token usage:**
- An address-column crop (about 558 × 2,564 px) costs about 2,700 input and 900 output tokens on Haiku.
- A lines 1–30 full-width crop costs about 4,800 input tokens on Sonnet.

## Practical constraints
- **Vercel function limit:** about 60 s, so a lookup must be split into short requests (scan pages in parallel batches; read households separately). The client orchestrates them and streams progress to the séance UI.
- **Image source:** S3 (`https://nara-1950-census.s3.us-east-2.amazonaws.com/<folder>/<file>`) is fast and reliable. NARA's IIIF server is flaky and has errored on out-of-bounds regions.
- **Image layout:**
  - `schedule_image.files[0]` is the district cover sheet; census sheets start at index 1.
  - Pages are about 4,300 × 4,900 px.
  - Crop boxes (percent of page) are in `pipeline/lib.py`:
    - `BOX_STRIP (5, 17, 13, 52)`: address column.
    - `BOX_TOP (5, 17, 88, 52)`: lines 1–30, all person columns.
- **Evidence:** every person shown needs the handwritten line as proof. A line crop is cut from the page image using the line's vertical position. Lines are evenly spaced between the line-1 and line-30 rows, and scans vary slightly in offset.
- **Race:** never extract race. The household prompt must not ask for column 9, and the response schema must not contain it.
- **Caching:** cache every address-column scan (per page) and household reading (per page and line range). Repeat lookups cost $0, and pre-read showcase streets are just a warm cache.
- **Showcase pre-reads** (West End: 21 districts / 552 pages; San Juan Hill: 19 districts / 647 pages): use the Message Batches API (50% off). About $0.55 with Haiku for the address scans. The owner has approved this spend.
- **Model IDs:** `claude-haiku-5-5` (scan), `claude-sonnet-5-5` (households), with structured outputs (`output_config.format` JSON schema).
