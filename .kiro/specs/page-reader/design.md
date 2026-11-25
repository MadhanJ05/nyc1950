# Design Document: page-reader

## Overview

The page reader turns the resolver's candidate districts plus a house number and street into the people who lived there in 1950, each with the page and line they were read from. It extends the measured prototypes (`pipeline/run_pages.py`, `run_households.py`, `score.py`, `lib.py`) and keeps their prompts, crop boxes and scoring rules. The parts that change are the ones a deployed app needs: short resumable requests, a shared cache, cost guards, evidence crops and a free offline harness.

Three choices shape the design:

1. **The runtime is TypeScript in the existing Next.js app** (`app/src/lib/reader/`). The scan and read post-processing (apartment rule, carry-forward, matching, ditto and legibility rules) exists once, in TS. The offline harness, the showcase pre-read and the paid eval all call that same code, so what is scored is what runs.
2. **Pages are the unit of caching and cost.** A Page_Scan and a Household_Reading are keyed by (ED, image file, model, Prompt_Version). Lookups, showcases and repeat visits all reduce to "is this page cached?".
3. **Lookup state lives in the store, and every derived value is recomputed from it.** The client drives a loop of short requests (start, scan ≤16 pages, read ≤4 pages). The server holds only a small Lookup record and counters in Upstash. Progress, the current ED, Line_Matches and the outcome are pure functions of the cached Page_Scans and that record. Any request can be retried, and an interrupted lookup never pays twice for a page.

Manhattan and Boston add a fourth concern. They write the house number above the apartment or floor in one column-2 cell, and they write street names vertically in column 1. The prototype scan prompt was tuned on Chicago and Detroit, where neither occurs, and a live smoke test on 74 E 7th St (ED 31-533, sheet 7) returned an empty `house_number` and an empty `street` on every line. The scan therefore sends **two images in one call**, the Address_Crop and a rotated Street_Crop (section 18), under a new scan Prompt_Version `scan-2026-11-24a`. The interpretation adds a Unit_Split and a carry-aware Apartment_Rule in one left-to-right pass (section 19). A third, owner-controlled key, the NYC_Boston_Key, measures this layout, and a separate paid command records its two pages once (section 20).

Live smoke test #2 (the same address, 61 s, `found`) left four defects. They change this design in four places, all free, offline and without a new Prompt_Version:

1. **Evidence line crops showed the wrong part of the page (critical).** The Line_Crop assumed 30 even lines between y = 17% and y = 69%, but the printed column headings fill the top of that box, so line 1 showed the headings. A per-page **Line_Geometry** (section 22) now finds the printed horizontal rules of each Page and falls back to a calibrated geometry measured by hand. The Line_Crop route, `line_box_pct` and the Evidence all take their line positions from it. The read-time Household_Crop (BOX_TOP) is unchanged, so no prompt, cached reading or recording is invalidated. Section 23 verifies it offline on cached pages and renders a contact sheet for the coordinator.
2. **The Apartment_Rule refinement.** A lone 1 or 2 digit number is an apartment only when the line has **no** unit, so `17` over `1st` (Boston, Hiawatha Rd) stays a house number (sections 19.2, 19.5).
3. **Street continuity.** A line with a house number and no street written takes the street written beside the same house number elsewhere on the Page, marked as inherited and never invented (section 19.6).
4. **Street snapping.** A street name the model misread slightly snaps to the nearest street known for that district, only when the similarity is high and the choice is unambiguous. The handwritten text is kept for display (section 19.7).

The interpretation order is now: Unit_Split, Apartment_Rule, Carry_Forward, Street_Continuity, Street_Snap (section 19.3). Every step runs at read time on a copy. The cached Page_Scan keeps the model's raw values.

### Research findings that shape the design

| Finding | Source | Design consequence |
|---|---|---|
| Haiku on the address-column crop reads 97.3% of house numbers; a downscaled whole page reads 81% | `docs/reader-findings.md` | Only the Address_Crop, the Street_Crop and the Household_Crop are ever sent to a model, never a whole page (Req 3.4, 3.5) |
| Measured tokens: scan ≈ 2,673 in / 386–1,558 out (≈ 900 average); read ≈ 5,550 in / ≈ 2,000 out. These are Chicago and Detroit pages with the old one-image prompt | `tests/baselines/pages_haiku_strip.json`, `households_sonnet.json` (`in`, `out` fields) | Cost model constants (section 7). The Street_Crop adds about 254 input tokens per scanned Page and the longer prompt about 300 more (section 18.5) |
| With the one-image prompt, a live scan of 74 E 7th St (Manhattan ED 31-533, sheet 7) returned an empty `house_number` and an empty `street` on every line | Smoke test, 24 Nov 2026 (requirements, Introduction) | The Manhattan and Boston layout needs the street column as a second image and the Unit_Split (sections 18, 19) |
| Column 1 (street names) spans about 7.8–8.9% of the page width on Manhattan pages and 8.0–9.0% on Boston pages. Line numbers sit at about 6.8–7.7% and column 2 starts at about 8.9–9.0%. Measured by eye on 8 cached pages: Manhattan `43290879-New_York-009353-0008.jpg` (4,030 × 4,817 px, ED 31-533 sheet 7), `-009353-0005`, `-163775-0013`, `-221163-0019`; Boston `43290879-Massachusetts-061177-0023.jpg` (ED 15-1029 image 10), `-170272-0003`, `-161833-0006`, `-176081-0004` | Coordinator measurement, 24 Nov 2026 | BOX_STREET = (x 7.4%, y 17%, w 1.9%, h 52%), 0.4–0.6% of margin on each side (section 18.1). These bounds were read off the crops by eye, not measured by a program, on 8 of the cached pages |
| The NYC_Boston_Key holds 27 hand-transcribed entries on 2 pages. Its Boston page ends with `17` / `1st` on Hiawatha Rd (line 29) straight after `1395` / `3rd` on Blue Hill Ave | `tests/fixtures/house_numbers_key_nyc_boston.json` | The first Apartment_Rule (carried-house digits only) treated that `17` as an apartment. The amended rule (Req 5.15, 5.16) keeps a lone number as a house number whenever the line has a unit, so `17` over `1st` stays a house number (section 19.2). The harness is re-scored on the committed recording, free (section 20.8) |
| The committed recording `tests/baselines/pages_haiku_nyc_boston.json` (prompt `scan-2026-11-24a`, $0.0022) read the Manhattan sheet with an empty `street` on lines 1, 3 and 4 (`74` over `1F`, `2F`, `3F`), `East 7 Street` on lines 6 to 14, and the Boston page with `Blue Quill Ave` on lines 19 to 29 where the key has `Blue Hill Ave` (lines 19 to 28) and `Hiawatha Rd` (line 29) | the recording and the key, read by hand | Street_Continuity gives lines 1, 3 and 4 `East 7 Street` as `inherited` (section 19.6). Street_Snap maps `Blue Quill Ave` to `Blue Hill Ave` (Street_Similarity 0.889) for lines 19 to 28 and, because the model also wrote it on line 29, wrongly for that line too. That line stays wrong by design (Req 22.8, 14.29) |
| A scratch probe (free, offline, `tests/results/tmp/geom_probe.mjs`) computed the share of dark pixels per pixel row in x 5%–18% of 48 cached Manhattan and Boston pages. On `43290879-New_York-009353-0008.jpg` (ED 31-533 sheet 7) the 31 printed rules lie at y = 27.65% (top of line 1) to 66.18% (bottom of line 30), a fitted pitch of 1.284% and a line 1 centre of 28.28%, against the hand measurement 28.5% and 1.283%. The rules at the top and bottom of lines 1, 6, 11, 16, 21 and 26 are darker (share 0.90–1.00) than the other rules (0.5–0.8). On the Boston page `43290879-Massachusetts-170358-0011.jpg` (ED 15-1029 image 10) the line 1 centre is at 29.52%, about 1 point (0.8 line) below the calibrated 28.5%. The same detector, as prototyped, found a usable grid on 12 of the 48 pages (10 of 28 Manhattan, 2 of 20 Boston); on the others fewer than 20 rules, fewer than 3 bold rules or a ragged fit made it give up | Scratch prototype, 25 Nov 2026. Not a measurement of accuracy: no ground truth exists for these pages beyond sheet 7 | A per-page grid fit is worth building, because the line offset varies by about ±1 point between pages. A calibrated fallback is required, because most pages will use it. Thresholds in section 22.3 start from these numbers and are re-checked on the cached pages by the verification of section 23. The Geometry_Source is returned so that the UI can show a calibrated position as estimated (Req 19.10) |
| Python's `difflib.SequenceMatcher(None, "blue quill ave", "blue hill ave").ratio()` is 0.8889 and against `hiawatha rd` it is 0.08 | `python3`, 25 Nov 2026 | The Street_Snap threshold of 0.88 (Req 22.2) admits the first pair with 0.009 to spare. The ratio is compared as an exact fraction, never as a rounded float (section 19.7) |
| `app/src/lib/resolver/dataset.ts` already parses `data/outlines/*.geojson` into `Outline.sides` (the street names of each ED's sides, including streets that no longer exist) and `getDataset()` caches it. The TIGER `featnames` and `edges` zips for New York County (36061) and Suffolk County (25025) are in `data/tiger/` | `app/src/lib/resolver/dataset.ts`, `data/tiger/` | The Known_Street_Set reuses `getDataset()` for the ED sides, plus a committed Street_Name_List built offline from the two TIGER pairs (section 19.7) |
| Prototype prices: Haiku $0.10 / $0.50, Sonnet $2.00 / $10.00 per MTok | `pipeline/run_pages.py` `PRICE` | Price_Table seed values |
| One cold lookup over 43 pages took 47 s from a home connection, 26 s of it the Haiku scan at parallelism 16 | `docs/reader-findings.md` | Scan batches of ≤ 16 pages per request, several requests per lookup |
| Vercel functions must finish in about 60 s | steering `tech.md`, findings | Each request stops starting work at 35 s and returns by 50 s (Req 6.1, 6.2); model and fetch attempts are deadline-aware and resumable across requests |
| A page image is about 4,300 × 4,900 px, 6 MB; `files[0]` is the cover sheet | glossary steering, findings | Image index 0 is never a Page; decoding is limited to 4 concurrent images per request to bound memory |
| Message Batches API: 50% price, results usually within an hour, at most 256 MB per batch | Anthropic Message Batches docs (https://docs.anthropic.com/en/docs/build-with-claude/batch-processing) | Showcase pre-read submits in chunks of ≤ 200 MB of request body and records batch IDs so an interrupted run resumes without resubmitting |
| The existing resolver binds its cache through an interface with memory, file and Upstash bindings; only `route.ts` reads `process.env`; Upstash is called over REST with `fetch` | `app/src/lib/resolver/cache/*.ts`, `app/src/app/api/resolve/route.ts`, `app/tests/resolver/route.test.ts` | Reader_Cache uses the same pattern and the same REST client style; the env-reader test's allowlist gains the reader route files |
| The resolver Street_Normalizer keeps ordinal suffixes in the core (`W 61st St` → core `61st`, `W 61 St` → core `61`) | `app/src/lib/resolver/streetKey.ts` | The reader canonicalizes ordinals before normalizing (decision D3, accepted) |
| The Alias_Table lives in `data/ref/aliases.json` and is not yet copied into `app/data/` | `.kiro/specs/district-resolver/design.md` §1.4, `app/scripts/copy-data.mjs` | `copy-data.mjs` gains `aliases.json`, `page_index.json` and `suppressions.json` |
| The resolver harness already has a network guard (`installNetworkGuard` in `app/scripts/eval-resolver.ts`) and pytest tests patch `socket` | `app/scripts/eval-resolver.ts`, `tests/test_corners.py` | The reader harness reuses that guard; a vitest setup file and a pytest autouse fixture block `api.anthropic.com` for every test |

## Architecture

```mermaid
flowchart LR
  subgraph Offline["Offline (Python + TS scripts, free unless marked)"]
    NARA[(data/nara/ny.json, ma.json)]
    PIB[Page_Index builder<br/>pipeline/build_page_index.py]
    SEL[Showcase_Selector<br/>pipeline/select_showcases.py]
    PRE[Showcase_Preread<br/>app/scripts/preread-showcase.ts<br/>PAID, --confirm-spend]
    HAR[Reader_Harness<br/>app/scripts/eval-reader.ts<br/>free, never calls Claude]
    REC[(tests/baselines/pages_*_strip.json<br/>households_*.json)]
    KEYS[(tests/fixtures/*_key.json)]
    NBK[(tests/fixtures/house_numbers_key_nyc_boston.json)]
    NBR[(tests/baselines/pages_haiku_nyc_boston.json<br/>written once, never overwritten)]
    NBE[NYC_Boston_Paid_Eval<br/>app/scripts/record-nyc-boston.ts<br/>PAID, --confirm-spend]
    TIG[(data/tiger/*featnames, *edges)]
    SNB[Street_Name_List builder<br/>pipeline/build_street_names.py<br/>free, no network]
    CSS[Line_Contact_Sheet<br/>app/scripts/line-contact-sheet.ts<br/>free, cached pages only]
    CPG[(data/cache/pages/*.jpg<br/>local, gitignored)]
  end
  subgraph Data["Committed data (copied into app/data/ at prebuild)"]
    PI[(data/ref/page_index.json)]
    SH[(data/ref/showcases.json<br/>showcase_pages.json)]
    SUP[(data/ref/suppressions.json)]
    AL[(data/ref/aliases.json)]
    SN[(data/ref/street_names.json)]
    OL[(data/outlines/*.geojson<br/>ED sides)]
  end
  subgraph Runtime["Next.js route handlers (Node, Vercel Hobby)"]
    LK[POST /api/reader/lookup]
    SC[POST /api/reader/scan]
    RD[POST /api/reader/read]
    LC[GET /api/reader/line/ed/file/line?g=version]
    CORE[lib/reader: scanner, matcher,<br/>reader, outcome, evidence,<br/>lineGeometry, streets]
    RC[Reader_Cache<br/>Upstash, prefix rd:v1:]
    SL[Spend_Ledger + Lookup store<br/>Upstash]
  end
  S3[(NARA S3 bucket)]
  CL[Claude API<br/>Haiku scan / Sonnet read]
  UI[Client orchestrator<br/>séance UI]

  NARA --> PIB --> PI
  NARA --> SEL --> SH
  PI --> SEL
  SH --> PRE
  PRE -->|same keys as routes| RC
  PRE -.batch.-> CL
  REC --> HAR
  KEYS --> HAR
  NBK --> HAR & NBE
  NBR --> HAR
  NBE -->|new file only| NBR
  NBE -.-> CL
  NBE --> S3
  NBE --> CORE
  TIG --> SNB --> SN
  CPG --> CSS
  CSS --> CORE
  HAR --> CORE
  SN --> CORE
  OL --> CORE
  PRE --> CORE
  UI --> LK & SC & RD & LC
  LK & SC & RD --> CORE
  CORE --> RC & SL
  CORE --> S3
  CORE -.-> CL
  LC --> S3
  LC --> SUP
  CORE --> PI & SUP & AL
```

### Runtime request flow

The client calls the resolver, splits the typed address into house number and street (leading number token, shared helper `splitAddress`), and starts a Lookup with the candidate ED IDs in resolver order.

```mermaid
sequenceDiagram
  participant C as Client (séance UI)
  participant L as /api/reader/lookup
  participant S as /api/reader/scan
  participant R as /api/reader/read
  participant X as /api/reader/line
  participant K as Reader_Cache / Lookup store
  participant B as S3
  participant M as Claude

  C->>L: {house_number, street, city, eds[]}
  L->>K: SET rd:v1:lk:<id> (TTL 24 h)
  L-->>C: {lookup_id, eds[{ed, page_count, pages[]}], next:{ed, pages[≤16]}}
  loop until scan.finished
    C->>S: {lookup_id, pages[≤16] of next.ed}
    S->>K: MGET cached scans, attempt ledger
    par uncached pages (≤16, ≤4 decoding at once)
      S->>B: GET image (20 s, 1 retry)
      S->>M: Haiku, Address_Crop + Street_Crop (2 images, ≤30 s, 1 retry)
      S->>K: PUT Page_Scan
    end
    S-->>C: {progress, next | finished, read_plan?, result?}
  end
  loop pages of read_plan, ≤4 per request
    C->>R: {lookup_id, pages[≤4]}
    R->>K: GET cached readings, headers, Page_Geometry
    R->>B: GET image (one fetch shared by the read, the header and the geometry)
    R->>M: Sonnet, Household_Crop (≤45 s, 1 retry)
    R->>K: PUT Household_Reading, Page_Geometry
    R-->>C: {result (whole lookup so far, Evidence with line_box_pct and geometry_source)}
  end
  C->>X: GET line crops ?g=Geometry_Version (img src, CDN-cached 30 days when g is current)
  X->>B: GET image (8 s, no retry)
  X-->>C: JPEG cut at the Line_Band detected on that image
```

Per-request timing (Req 6.1, 6.2): each scan or read request records `t0`. No new S3 fetch or model call starts after `t0 + 35 s`. Every attempt gets a timeout of `min(nominal, t0 + 50 s − now)`: 20 s for an S3 attempt, 30 s for a scan call, 45 s for a read call. An attempt cut short by the request deadline counts as one failed attempt and is recorded in the attempt ledger. The page is then returned as unscanned (or unread), and the next request makes the second attempt. A page becomes `fetch_failed`, `scan_failed` or `read_failed` only after two failed attempts of that kind. `export const maxDuration = 60` on every reader route.

Read requests are capped at 4 pages so that 4 parallel Sonnet calls fit in one request. A lookup's first read request usually covers all its matched pages (1–2 in practice).

### Why the Lookup state is cache-backed, not signed

A signed stateless token would carry the request, but the Lookup_Caps (200 pages, 250 calls; section 24.1) and the attempt ledger must not be under client control. Upstash is already required (Req 10.4) and supports atomic `HINCRBY`, so the server keeps:

| Key | Type | Content | TTL |
|---|---|---|---|
| `rd:v1:lk:<id>` | string (JSON) | `LookupRecord`: validated request, Street_Key, page lists per ED, created time | 24 h |
| `rd:v1:lk:<id>:n` | hash | `pages` (pages that needed a model scan), `calls` (model calls incl. retries), `budget_stop` (0/1) | 24 h |
| `rd:v1:lk:<id>:att` | hash | `<kind>:<file>` → failed attempt count (kind `f` fetch, `s` scan, `r` read) | 24 h |

`lookup_id` is 128 random bits, base64url (22 characters). An unknown or expired ID is an `invalid_request` (Req 6.9). Concurrent requests for the same lookup are safe: page results are idempotent cache writes, and caps are reserved with `HINCRBY` before each call and released if the call is refused.

## Components and Interfaces

### File layout

| Path | Lang | Role |
|---|---|---|
| `app/src/lib/reader/types.ts` | TS | All request, response and record types (section Data Models) |
| `app/src/lib/reader/validate.ts` | TS | Lookup_Request, scan and read request validation |
| `app/src/lib/reader/pageIndex.ts` | TS | Loads `data/page_index.json`, expands runs to Pages |
| `app/src/lib/reader/images.ts` | TS | `fetchPage` (S3, timeouts, retry classification), `cropBox`, `makeCrop` (sharp), `BOX_STREET`, `makeStreetCrop` and `makeScanCrops` (section 18), decode semaphore |
| `app/src/lib/reader/prompts.ts` | TS | Scan and read prompts, schemas, Prompt_Versions (scan `scan-2026-11-24a`), `max_tokens` |
| `app/src/lib/reader/model.ts` | TS | `ModelClient` interface (`imagesJpeg`, one or two images), Anthropic SDK binding, `callStructured` |
| `app/src/lib/reader/scan.ts` | TS | `parseScan`, `scanPage` (fetch → two crops → one call → parse → cache) |
| `app/src/lib/reader/match.ts` | TS | Unit_Split (`unitSplit`), unit-aware, carry-aware Apartment_Rule (`applyApartmentRule(entry, carriedHouse = "")`), `interpretPages(slots, ctx?)` (one pass: Unit_Split, Apartment_Rule, Carry_Forward and, when `ctx` is given, Street_Continuity and Street_Snap; returns pages with `entries`), `carryForward` (`interpretPages` without `entries`), house/street equality, `findLineMatches` (section 19) |
| `app/src/lib/reader/streets.ts` | TS | `streetSimilarity` (a port of `difflib.SequenceMatcher.ratio`), `KnownStreetSet`, `snapStreet`, `inheritStreets` (Street_Continuity) (sections 19.6, 19.7) |
| `app/src/lib/reader/streetNames.ts` | TS | Loader of the Street_Name_List (`data/street_names.json`) and of the ED sides (`getDataset()`), builds one Known_Street_Set per (city, ED) (section 19.7) |
| `app/src/lib/reader/lineGeometry.ts` | TS | Line_Geometry: `GEOMETRY_VERSION`, `calibratedGeometry`, `computeGeometry(img)` (Rule_Profile, rule detection, grid fit, Geometry_Confidence), `bandPixelBox`, `lineBoxPct` (section 22). Pure; no I/O |
| `app/src/lib/reader/geometryOps.ts` | TS | `decodeGray`, `ensurePageGeometry` (cache → shared page image → compute → put) for the read path (section 22.8) |
| `app/src/lib/reader/geometry.lock.json` | json | `{version, sha256}` of the Geometry_Version and its constants, as `prompts.lock.json` is for prompts (section 22.5) |
| `app/src/lib/reader/read.ts` | TS | `parseReading`, ditto and legibility post-processing, `readPage`, `selectPersons` |
| `app/src/lib/reader/header.ts` | TS | `parseHeader`, `readHeader` (cache → guard → fetch → crop → call → parse → put) for matched Pages (section 17) |
| `app/src/lib/reader/lookup.ts` | TS | Lookup store, progress, current ED, read plan, outcome, result assembly |
| `app/src/lib/reader/evidence.ts` | TS | Evidence builder (with `geometry_source` and the `?g=` Line_Crop URL), `renderLineCrop` (decode once, Line_Geometry, cut the Line_Band), suppression lookup (section 9, 22) |
| `app/src/lib/reader/cost.ts` | TS | Price_Table, token estimates, Spend_Ledger, caps, env parsing |
| `app/src/lib/reader/cache.ts` | TS | `KvStore`, `ReaderCache`, key functions, validators |
| `app/src/lib/reader/kv/{memory,upstash,file}.ts` | TS | Store bindings |
| `app/src/lib/reader/log.ts` | TS | Typed logger (whitelisted fields only) |
| `app/src/lib/reader/handlers.ts` | TS | Request → Response for each route; no env access |
| `app/src/app/api/reader/{lookup,scan,read}/route.ts` | TS | Route files: read env, bind deps, call handlers |
| `app/src/app/api/reader/line/[ed]/[file]/[line]/route.ts` | TS | Line_Crop route |
| `app/src/app/api/reader/header/[ed]/[file]/route.ts` | TS | Header_Crop route (section 17) |
| `app/scripts/eval-reader.ts` + `app/scripts/reader-eval/{adapter,score,nycBoston}.ts` | TS | Reader_Harness, Recording_Adapter, scorer. Offline and free; imports no Claude client. The NYC_Boston_Key code (key parser, recordings file parser and writer, `adaptNycBostonPage`, `scoreNycBoston`, summary lines) lives in `nycBoston.ts`, and `eval-reader.ts` only imports it. Scores the NYC_Boston_Key when recordings exist, with four measures: house number, unit, street as written, street effective (section 20) |
| `app/scripts/line-contact-sheet.ts`, `app/scripts/verify-geometry.ts` | TS | Free offline Line_Contact_Sheet script and geometry verification on cached pages (section 23). npm scripts `contact-sheet`, `verify:geometry` |
| `app/scripts/record-nyc-boston.ts` | TS | NYC_Boston_Paid_Eval: the only new paid entry point of this change (section 20). npm script `record:nyc-boston` |
| `app/scripts/preread-showcase.ts` | TS | Showcase_Preread (`scan` and `read` stages) |
| `pipeline/build_page_index.py` | Py | Page_Index builder |
| `pipeline/select_showcases.py`, `pipeline/showcases_criteria.md` | Py/md | Showcase_Selector and its documented criteria |
| `pipeline/reader_reference.py` | Py | Writes the Python-scorer reference counts used by the parity test (free) |
| `pipeline/build_street_names.py` | Py | Street_Name_List builder: TIGER `featnames` and `edges` of counties 36061 and 25025, plus the Alias_Table names, to `data/ref/street_names.json` (section 19.7). Free, no network |
| `pipeline/street_similarity_golden.py` | Py | Writes `tests/fixtures/street_similarity_golden.json` (similarity pairs and snap decisions, from `difflib` and a Python reference of the snap rule). Free |
| `data/ref/page_index.json`, `west_end_streets.json`, `showcases.json`, `showcase_pages.json`, `suppressions.json`, `street_names.json` | data | Committed inputs |
| `tests/fixtures/geometry_pages.json` | data | The committed list of at least 10 cached pages for geometry verification and the contact sheet (section 23) |
| `tests/baselines/reader_baseline.json`, `reader_python_reference.json` | data | Harness baseline, Python reference counts. Unchanged by this change |
| `tests/fixtures/house_numbers_key_nyc_boston.json`, `tests/baselines/pages_haiku_nyc_boston.json` | data | NYC_Boston_Key (hand-made, never edited) and its recordings (written only by `record-nyc-boston.ts`, section 20) |

Every module below receives its I/O (model client, image fetcher, store, clock, logger) as arguments (Req 16.3).

### 1. Route handlers and HTTP API

All reader routes return `Content-Type: application/json` and `Cache-Control: no-store`, except the Line_Crop and Header_Crop routes. Error bodies are `{ error: ErrorCode, message, invalid_fields? }`.

| Route | Body | Success | Errors |
|---|---|---|---|
| `POST /api/reader/lookup` | `LookupRequest` | 200 `LookupStarted` | 400 `invalid_request`; 503 `reader_unavailable` (Page_Index unreadable, Upstash missing) |
| `POST /api/reader/scan` | `ScanRequest` | 200 `ScanResponse` | 400 `invalid_request`; 503 `reader_unavailable` |
| `POST /api/reader/read` | `ReadRequest` | 200 `ReadResponse` | 400 `invalid_request`; 503 `reader_unavailable` |
| `GET /api/reader/line/:ed/:file/:line?g=<Geometry_Version>` | none | 200 `image/jpeg`: 30-day caching headers when `g` equals the current Geometry_Version, `Cache-Control: no-store` otherwise (Req 19.14) | 404 (unknown page, bad line, suppressed); 502 `source_unavailable` (S3 failed or slow, or the bytes cannot be decoded, Req 19.17) |
| `GET /api/reader/header/:ed/:file` | none | 200 `image/jpeg` | 404 (unknown page); 502 `source_unavailable` |

Route files are the only reader files that read `process.env` (Req 12.5). They read `ANTHROPIC_API_KEY`, the Upstash pair (`upstashCredentials()` from the resolver), `READER_DAILY_BUDGET_USD`, `READER_MAX_PAGES` and `READER_MAX_CALLS`, then build a `ReaderDeps` object. `app/tests/resolver/route.test.ts`'s env-reader allowlist is extended with the five reader route files.

Missing secrets (Req 12.6): with no Upstash pair, `lookup`, `scan` and `read` return 503 `reader_unavailable` before any work, because the Lookup store cannot exist. With no Anthropic key, the model client is `null`. Cached pages are still served, and any page that needs a model call gets the reader-unavailable notice (`notice: "reader_unavailable"`) in place of a call. No message names a variable value.

`handlers.ts` holds `handleLookup`, `handleScan`, `handleRead`, `handleLineCrop` and `handleHeaderCrop`. Each takes `(req: Request, deps: ReaderDeps)` and is tested without Next.js, like `handleResolve`. `handleScan` and `handleRead` load the Known_Street_Set of each ED of the Lookup through `deps.knownStreets` (a `null` set means no snap for that ED, section 19.7) and pass the interpretation context (city, Alias_Table, known sets) to `progress` and `assembleResult`. `handleRead` also calls `ensurePageGeometry` for each Page it reads (section 22.6). `handleLineCrop` reads the `g` query parameter from the request URL (section 9).

```ts
interface ReaderDeps {
  pageIndex: () => Promise<PageIndex>;          // throws → reader_unavailable (Req 2.4)
  aliases: () => Promise<AliasIndex>;
  /** Known_Street_Set of an ED (ED sides + Street_Name_List). Null when it cannot be loaded: no Street_Snap, never an error (Req 22.10). */
  knownStreets: (city: CoveredCity, ed: string) => Promise<KnownStreetSet | null>;
  suppressions: () => Promise<SuppressionSet>;
  cache: ReaderCache;                           // Upstash, prefix rd:v1: (shared with the Showcase_Preread)
  store: KvStore;                               // Upstash (Lookup store, Spend_Ledger)
  model: ModelClient | null;                    // null when ANTHROPIC_API_KEY is missing
  fetchImage: (url: string, timeoutMs: number) => Promise<Uint8Array>;
  limits: { dailyBudgetMicro: number | null; maxPages: number; maxCalls: number };
  now: () => number;                            // ms; UTC day derived from it
  log: ReaderLogger;
  randomId: () => string;
}
```

### 2. Validation (`validate.ts`)

`validateLookupRequest(body, pageIndex) → { ok: true, value } | { ok: false, invalid_fields }` (Req 1.1, 1.2):

- `house_number`: trimmed, matches `^\d{1,6}(?:[A-Za-z]|\s?1/2|½)?$`.
- `street`: 2–100 characters, at least one `\p{L}`, and `normalize(canonicalStreet(street))?.core` is non-empty.
- `city`: `manhattan` or `boston`.
- `eds`: array of 1–4 strings, no duplicates, each a key of `pageIndex.cities[city]`.

All four checks run, so `invalid_fields` names every failing field. Validation happens before any store, S3 or model access. A rejected request gets no Lookup_Id.

`validateScanRequest` (Req 6.9): `lookup_id` resolves to a Lookup record; `pages` holds 1–16 distinct file names, all Pages of one ED that the scan has reached (the current ED, or an earlier candidate ED that is already complete; a Page of a later ED is invalid). A Page that already has a cached Page_Scan is accepted and answered from the cache with no S3 request and no model call, which is what a repeat lookup over a warm cache sends (`LookupStarted.next` is computed before the cache is read). `validateReadRequest`: `pages` holds 1–4 distinct file names, each in the lookup's read plan. A failed check changes nothing in the store.

### 3. Page_Index (`pipeline/build_page_index.py`, `pageIndex.ts`)

The builder reads `data/nara/ny.json` (place exactly `New York`) and `data/nara/ma.json` (place exactly `Boston, Suffolk`) with `lib.eds()`. For each distinct `ed`, it appends one **run** per metadata record, in metadata order (Req 2.1, 2.2). Each run records the record's `schedule_image.folder`, the longest common prefix of its file names, and the file-name suffixes. Prefix compression keeps the file under the 5,000,000-byte limit (Req 2.3) and is lossless.

```json
{
  "schema_version": 1,
  "cities": {
    "boston": {
      "15-346": [
        { "folder": "<roll 3489 folder>", "prefix": "<common prefix>", "files": ["0101.jpg", "0102.jpg"] },
        { "folder": "<roll 3490 folder>", "prefix": "<common prefix>", "files": ["0001.jpg"] }
      ]
    },
    "manhattan": { "31-1450": [ { "folder": "...", "prefix": "...", "files": ["..."] } ] }
  }
}
```

The image index of a file is its position in the concatenation of an ED's runs, so index 0 is the cover sheet (Req 2.1). Output is `json.dumps(sort_keys=True, separators=(",", ":"))` plus LF, written to a temp file and renamed only after every check passes (Req 2.3, 2.5). Check failures exit 1 with the cause:

- a missing or unparseable metadata file;
- an output over 5,000,000 bytes;
- any ED in `data/outlines/manhattan.geojson` or `boston.geojson` (feature property `ed`) with no entry, or with only a cover sheet. Every such ED ID is listed (Req 2.6).

`pageIndex.ts` loads the copy in `app/data/page_index.json` once per instance (a failed load is retried, like `onceOnSuccess`). It exposes `pages(city, ed): Page[]`, where `Page = { ed, file, folder, image_index }` and `image_index ≥ 1`, plus `page(ed, file)`.

### 4. Images and crops (`images.ts`)

**Fetch** (Req 3.1–3.3, 3.7): URL `https://nara-1950-census.s3.us-east-2.amazonaws.com/${folder}/${file}`, with path segments URL-encoded. One attempt is one `fetch` with `AbortSignal.timeout(t)`. Timeouts, connection errors and HTTP 5xx are retryable. Any other non-2xx is final immediately. There is no IIIF code path. A body that sharp cannot decode is `fetch_failed`, with no retry.

**Crop geometry** mirrors `pipeline/lib.py crop()` exactly (Req 3.6):

```ts
function cropBox(W: number, H: number, [x, y, w, h]: Box) {
  const left = Math.trunc((W * x) / 100), top = Math.trunc((H * y) / 100);
  const right = Math.trunc((W * (x + w)) / 100), bottom = Math.trunc((H * (y + h)) / 100);
  const cw = right - left, ch = bottom - top;
  const s = Math.min(1, 2576 / Math.max(cw, ch), Math.pow(3_750_000 / (cw * ch), 0.5));
  const out = s < 1 ? [Math.trunc(cw * s), Math.trunc(ch * s)] : [cw, ch];
  return { left, top, right, bottom, width: out[0], height: out[1] };
}
const BOX_STRIP: Box = [5, 17, 13, 52];   // Address_Crop
const BOX_TOP: Box = [5, 17, 88, 52];     // Household_Crop
const BOX_STREET: Box = [7.4, 17, 1.9, 52]; // Street_Crop source box (section 18.1)
```

JavaScript and Python both evaluate `W * x / 100` left to right in IEEE doubles, so the integer boxes agree. Python's `** 0.5` and `Math.pow(…, 0.5)` can differ in the last bit. The parity test (Property 3 for BOX_STRIP and BOX_TOP, Property 41 for BOX_STREET) therefore checks TS against a golden table that Python writes, rather than assuming agreement. BOX_STREET has fractional percentages (7.4 and 1.9), so `W * 7.4` is no longer an exact integer product and the `Math.trunc` argument above does not apply to it. TS and Python still perform the same double operations in the same order (`trunc((W * x) / 100)`, with `x + w` added first for the right edge), so they agree bit for bit, and the golden table includes sizes where `W * x / 100` is an integer in exact arithmetic (multiples of 500 up to 8,000) to prove it.

`makeCrop(bytes, box) → { jpeg, width, height }` runs `sharp(bytes).extract(box).grayscale().resize(width, height, { kernel: "lanczos3", fit: "fill" }).toColourspace("b-w").jpeg({ quality: 85 })`. The output is single-channel, at quality 85 like `jpeg_bytes()`. Pixel values may differ slightly from PIL. Parity is defined on the box and the output size, as Req 3.6 states. The Street_Crop uses a variant of this function that also rotates (`makeStreetCrop`, section 18.2). A semaphore allows at most 4 concurrent decodes per instance, which keeps peak memory near 4 × 21 MB of raw grayscale.

### 5. Prompts, schemas and the model client (`prompts.ts`, `model.ts`)

```ts
export const SCAN_MODEL = "claude-haiku-5-5";
export const READ_MODEL = "claude-sonnet-5-5";
export const SCAN_PROMPT_VERSION = "scan-2026-11-24a";   // was scan-2026-11-22a: new prompt text and a second image (section 18.4)
export const READ_PROMPT_VERSION = "read-2026-11-22a";
export const SCAN_MAX_TOKENS = 16000;  // run_pages.py (Req 4.1)
export const READ_MAX_TOKENS = 8000;   // 30 people ≈ 3,600 tokens; prototype used 20000 (decision D6)
export const EFFORT = "low";           // the recorded baselines were made at effort "low"
```

**Scan prompt and schema:** the `SCHEMA` of `pipeline/run_pages.py` is copied verbatim and does not change: `{entries: [{line: integer, house_number, unit, street: string, confidence: "high"|"low"}]}` with `additionalProperties: false` at both levels. The prompt is the `PROMPT` of `pipeline/run_pages.py` (column 1 street rule, column 2 house and unit rule, crossed-out corrections, "Do not infer") kept verbatim, with a fixed block added before it and a fixed block added after it. The blocks, the new Prompt_Version and the lock are in section 18.4. The call carries two images (section 18.3).

**Read prompt:** the `run_households.py` prompt with the age line replaced and three lines added. The full text:

```text
This image shows lines 1-30 of a page of the handwritten 1950 United States census (Form P1).
Transcribe every person listed. For each line that names a person, return:
- line: printed line number
- surname, given_name: as written ("Last name first" column). A dash or ditto mark under a surname means the same surname as the line above: write that surname out and set surname_from_ditto to true; otherwise set surname_from_ditto to false.
- relationship: relationship to head as written (head, wife, son, lodger, ...). If crossed out and replaced, give the replacement; if only crossed out, give "".
- sex: "M" or "F"
- age_as_written: the age exactly as written, as text ("34", "3/12" for an infant recorded in months, "" if it cannot be read).
- birthplace: state or country, spelled out in full (e.g. "Ill." -> "Illinois").
- occupation, industry: columns 20a and 20b as written, "" if blank.
- legibility: "clear" if every value on the line is clearly legible; "unclear" if any value is uncertain or any field other than the names cannot be read; "illegible" if the surname or given name cannot be read.
If a value cannot be read, return "" for it. Never guess or correct a value.
Spell names exactly as the enumerator wrote them, even if unusual. Skip lines that say "No one home", "vacant" or similar, and lines that are struck through.
```

**Read schema:** `{persons: [{line: integer, surname, given_name: string, surname_from_ditto: boolean, relationship, sex, age_as_written, birthplace, occupation, industry: string, legibility: "clear"|"unclear"|"illegible"}]}`, all fields required, `additionalProperties: false` at both levels (Req 7.2, 7.13). The parser enforces `line` 1–30. Line limits are not written into the schema because numeric bounds may not be supported by structured outputs.

**Privacy:** no prompt mentions race, color or column 9, and no schema has a field for them (Req 12.1). `prompts.ts`, `types.ts` and `cache.ts` must not contain those words even in comments, because the offline check scans their whole text (Req 12.4).

**Prompt-version lock:** `app/src/lib/reader/prompts.lock.json` stores `{scan: {version, sha256}, read: {version, sha256}, header: {version, sha256}}`, where each hash is taken over prompt + canonical schema JSON + model + max_tokens. A test fails when a hash changes but its version string does not. The cache then can never serve results from an old prompt under the new version (Req 10.1). The Street_Crop change updated only the `scan` entry (section 18.4). The geometry, continuity and snap amendment changes none of the three entries and adds no Prompt_Version (Req 19.7, 21.6, 22.13).

**Model client:**

```ts
interface ModelRequest { model: string; maxTokens: number; prompt: string; schema: object; imagesJpeg: readonly Uint8Array[]; } // 1 or 2 images, in prompt order
interface ModelResult {
  text: string | null; stopReason: string | null;
  usage: { input: number; output: number } | null;    // null when the call ended without usage
  error?: "timeout" | "network" | "api";
}
interface ModelClient { call(req: ModelRequest, timeoutMs: number): Promise<ModelResult>; }
```

`anthropicClient(apiKey)` wraps `@anthropic-ai/sdk` `messages.create({ model, max_tokens, output_config: { effort: "low", format: { type: "json_schema", schema } }, messages: [{ role: "user", content: [...images in order, text] }] })` with `maxRetries: 0`, since our own retry and cost accounting own retries. The content is one image block per entry of `imagesJpeg`, in order (image 1, then image 2 for a scan), followed by the prompt text block, with no extra label text. The binding never throws. It always returns a `ModelResult`, so the cost code sees every call (Req 4.3, 11.1, 11.2). The read and header calls pass a one-element array.

### 6. Scanner (`scan.ts`) and matcher (`match.ts`)

**`parseScan(text) → PageScan | null`** (Req 4.2, 12.3): `JSON.parse`, then require `entries` to be an array of objects with the five fields of the right types. Entries whose `line` is not an integer 1–30 are dropped. The first entry wins for a repeated line. Each kept entry is rebuilt from exactly the five Scan_Entry fields, which drops any extra field. Values are not trimmed or changed. Output is `{ v: 1, entries }`, sorted by line. A stop reason of `max_tokens`, or a schema failure, returns `null`, which counts as a failed attempt (Req 4.5).

**`scanPage(page, deps, deadline) → ScanOutcome`:**
1. Cached scan under `scanKey(page)` → return it, with no fetch and no call (Req 6.3).
2. Guards, in order: caps (section 7), model present, budget reservation. A refusal returns `{ state: "unscanned", stop: "cap" | "budget" | "unavailable" }`.
3. Fetch with one retry, then make both crops (Address_Crop at BOX_STRIP and Street_Crop at BOX_STREET, from the same fetched bytes, section 18.2), then call once with both images, with one retry. Each failed attempt increments `att` (`f:` or `s:`). Two failed fetch attempts give `fetch_failed`, two failed scan attempts give `scan_failed`. A page that is fetched and decoded but whose Street_Crop (or Address_Crop) cannot be cut is `fetch_failed` at once, with no model call (section 18.6). When time runs out, the result is `unscanned`.
4. On success, `await cache.putScan(key, scan)` before the response (Req 4.4, 6.4). Failures are never written (Req 3.7, 10.6).

**Street text canonicalization (decision D3):** `canonicalStreet(s)` replaces `\b(\d+)(st|nd|rd|th)\b` with `$1` (case-insensitive) before `normalize()`. It applies on both sides of every comparison and in validation.

**`streetMatch(a, b, city, aliases): boolean`** (Req 5.4, Street_Match): let `ka = normalize(canonicalStreet(a))` and `kb = normalize(canonicalStreet(b))`. They match when `ka.dir === kb.dir && ka.core === kb.core && (ka.type === kb.type || !ka.type || !kb.type)`. They also match when an alias entry of the city has `old`/`new` keys that match `ka` and `kb` (either way round) under the same rule. Vanished entries add no relation. The relation is symmetric by construction.

**`houseEqual(a, b)`** (Req 5.4): `canon(h) = { digits: h.replace("½", "1/2").replace(/[^0-9/]/g, ""), suffix: (h.match(/\d\s*([A-Za-z])\s*$/)?.[1] ?? "").toLowerCase() }`. The two are equal when both `digits` and `suffix` are equal. A suffix on one side only is not equal.

**`applyApartmentRule(entry, carriedHouse = "")`** (Req 5.15, 5.16): the rule depends on the entry's `unit` and on the Carried_House_Number. It runs after the Unit_Split, inside the single interpretation pass of section 19. The stored Page_Scan keeps the model's raw values (Req 5.1). Section 19.2 gives the algorithm.

**`carryForward(pages: PageScanSlot[]) → EffectiveLine[][]`** (Req 5.2, 5.3): input is one ED's Pages in image order, each slot either a Page_Scan or a failure or unscanned marker. Output is 30 `EffectiveLine` per scanned Page (`line, house, street, written, confidence`, plus `written_street`, `street_basis` and `street_snapped_to`, section 19.3). It is a thin wrapper over `interpretPages` (section 19.3), which also returns the interpreted entries. Called **without** an interpretation context it does Unit_Split, Apartment_Rule and the carry only, which is all the house-number scorers need and what keeps the Chicago and Detroit floors untouched (Req 5.18, 14.30). The runtime passes a context (city, Alias_Table, Known_Street_Set) and gets Street_Continuity and Street_Snap as well. State `(house, street)` starts empty and is reset to empty after any non-scanned slot or any image-index gap (Req 5.3). For each line 1–30:
- The entry is interpreted first (Unit_Split, then Apartment_Rule against the carried house). If the interpreted `house_number` is non-empty, set `house` from it, `written = true`.
- If that entry's `street` is non-empty, set `street` from it.
- A line with no Scan_Entry, or with an apartment-only entry, keeps the carried state.

**`findLineMatches(effective, request, city, aliases) → LineMatch[]`** (Req 5.4–5.9, 22.5): a line is `exact` when `houseEqual(line.house, req)` and `streetMatch(line.street, req.street)`. It is `street_snapped` when `houseEqual` holds, the Effective_Street is non-empty and not a Street_Match, and `line.street_snapped_to` is a Street_Match for the requested street (section 19.7). It is `street_unconfirmed` when `houseEqual` holds and `line.street === ""`. Otherwise it is no match, including a non-empty street that does not match and whose snapped street does not match either (Req 5.6). A Line_Match is a maximal run of consecutive lines (in image order, then line order, crossing to the next Page only when it is consecutive and scanned) that share one Match_Strength. Each run lists one segment per Page `{ file, image_index, first_line, last_line }`. `low_confidence` is true when any line of the run has a Scan_Entry with `confidence: "low"` (Req 5.9). Runs are ordered by first segment image index, then first line (Req 5.7). Each run also carries `written_streets`, `street_basis` and `street_snapped_to` (section 19.6, 19.7); the old `street_as_written` field is removed, because its value was the Effective_Street, which Req 21.7 forbids showing as if it had been written.

Merging adjacent dwellings at the same address into one run is deliberate (decision D4). Two apartments of one building on consecutive lines are one household list for the user. The rule also makes carry-forward idempotent (Req 5.10): interpreting the already interpreted entries again (the `entries` of `interpretPages`, which keep `house_number`, `unit`, `street` and `confidence`) yields the same effective addresses and therefore the same runs. This still holds with the unit-aware, carry-aware Apartment_Rule. An entry that the first pass emptied (an apartment) has an empty house number and is left alone. An entry that the first pass kept is kept again: a lone 1–2 digit house was kept because its unit is not empty, or because the carried house had the same or fewer digits, and the carried house at that line is the same on the second pass by induction over the lines (Property 10).

### 7. Cost controls (`cost.ts`)

**Price_Table** (USD per MTok, from `run_pages.py`):

| Model | Input | Output | Batch input | Batch output |
|---|---|---|---|---|
| `claude-haiku-5-5` | 0.10 | 0.50 | 0.05 | 0.25 |
| `claude-sonnet-5-5` | 2.00 | 10.00 | 1.00 | 5.00 |

Costs are kept in integer **micro-dollars**, so `INCRBY` is exact. `costMicro(model, in, out, batch=false) = ceil((in·pIn + out·pOut) · (batch ? 0.5 : 1))`, where the prices are in micro-dollars per token (USD/MTok).

**Input estimate:** `estIn(width, height, extraImages = []) = ceil(Σ width·height / 750) + 600`, summed over the first image and the extra images of the call. This is the image-token formula from Claude's vision docs plus a fixed allowance for prompt and schema, counted once. For a scan with an Address_Crop of 558 × 2,564 and a Street_Crop of 2,505 × 76 it gives 1,908 + 254 + 600 = 2,762 against a measured 2,673 for the old one-image call. The Street_Crop adds about 254 tokens (Req 4.10). The new scan prompt is about 300 tokens longer than the old one (a character-count estimate, not measured), so the real input is expected near 3,200. The estimate is used only for worst-case reservations. It is multiplied by 1.25 for safety: `worstMicro = costMicro(model, ceil(1.25·estIn(width, height, extraImages)), maxTokens)`. The 1.25 factor leaves about 7% of headroom over the expected real input. A call that still exceeds its reservation is booked at its actual cost at settlement (`INCRBY actual − worst`), so the ledger stays exact. Worst case is about $0.0084 for a Haiku scan (a rise of about $0.00003 over one image) and $0.096 for a Sonnet read. `CallInfo` keeps `imageWidth`/`imageHeight` for the first image and adds an optional `extraImages?: { width; height }[]` for the further images. `estIn(width, height, extraImages = [])` and `worstMicro(model, w, h, maxTokens, extraImages = [])` count the extra images with the image-token formula and give no second 600-token allowance.

**Spend_Ledger:** key `rd:v1:spend:<YYYY-MM-DD>` (UTC), integer micro-dollars, `EXPIRE` 8 days.
- Before a call: `total = INCRBY key worst`. If `total > budgetMicro`, then `DECRBY key worst` and refuse (Req 11.3). Concurrent requests cannot jointly overspend, because each reservation is atomic.
- After a call: `INCRBY key (actual − worst)` when the call reported usage, and nothing when it did not, so the worst case stays booked (Req 11.1, 11.2).
- Any ledger read or write error refuses the call (Req 11.9).
- Budget refused, unset or invalid (`parseBudget(env)` returns `null` unless the value is a finite number > 0) → cache-only mode (Req 11.4, 11.5). The lookup gets `notice: "budget_exhausted"` and `budget_stop = 1` on the Lookup record.

**Lookup_Caps** (Req 11.6, 11.7, 23.3): **[Amended 25 Nov 2026 (zero-choice lookup)]** `parseCap(v, default)` accepts `^\d+$` > 0, else the default (200 pages, 250 calls; the earlier 100 and 120 are retired, section 24.1). Before the first model call for a page, `HINCRBY n pages 1`. Before every call (retries included), `HINCRBY n calls 1`. If either exceeds its cap, the counter is decremented back and the call is refused with `stop: "cap_pages"` or `"cap_calls"`. Household reads count against `calls`.

**Expected per-lookup cost** (measured tokens):
- Scan: 2,950 in / 900 out on Haiku (the measured 2,700 in plus about 250 for the Street_Crop, Req 11.8) = 745 micro-dollars ($0.000745) per page, or 32,035 micro-dollars ($0.032) for 43 pages. The scenario test also runs at 3,300 in to cover the longer prompt.
- Read: 5,550 in / 2,000 out on Sonnet = $0.031 per page.

A 43-page lookup with 2 matched pages (original plus callback) costs 94,635 micro-dollars (about $0.095) with the two header calls, under the $0.15 of Req 11.8 and 18.17 and near the $0.10 target. **[Amended 25 Nov 2026 (zero-choice lookup)]** The 8-page read limit puts the worst real lookup at about 200 × $0.000745 + 8 × $0.0313 ≈ $0.40 with the new page cap. The full derivation, the nearby-numbers reads and the comparison with the $0.10 target are in section 24.2.

### 8. Household reader (`read.ts`)

**`parseReading(text, stopReason?) → HouseholdReading | null`** (Req 7.2, 7.9, 7.10, 7.13, 7.14, 12.2). It separates structural failures, which reject the whole reading, from field failures, which are repaired field by field.

- **Structural failures return `null`** (a failed attempt, retried once): a `max_tokens` stop; text that is not JSON; a value that is not an object; `persons` missing or not an array; an entry that is not an object; an entry whose `line` is not an integer; and any entry whose `legibility` is the marker `unknown`. The `unknown` rule exists because the Recording_Adapter gives `unknown` to every old recording, and such a reading must never reach a user through the parser or the cache (Req 7.13). Old behaviour that rejected a whole reading because one person had one bad field is gone: it threw away good data.
- **Kept as before:** integer lines outside 1–30 are dropped, the first entry per line wins, extra keys are discarded, each person is rebuilt from exactly the 11 fields, and the output is `{ v: 1, persons }` sorted by line.
- **Field failures keep the person** (Req 7.14). A field fails when it is missing, has the wrong type, or (for `legibility`) is neither `clear`, `unclear` nor `illegible` and is not the marker `unknown`. The failing field is replaced by its uncertain value, and the person's legibility is raised to at least `unclear` (never lowered). Nothing is converted, corrected or guessed: a number `34` in `age_as_written` becomes `""`, not `"34"`.

**Uncertain-field representation (decision D10).** The types stay exactly as in Data Models: no `null`, no new field. The existing "cannot be read" form of a string field is `""` (Req 7.5), so every one of the 8 string fields becomes `""`. `surname_from_ditto` becomes `false`, which records only that no ditto mark was recorded; it never triggers the ditto rule, so no surname is filled in from another line, and the raised legibility marks the line as uncertain. `legibility` itself becomes `unclear`. An empty surname or given name then reaches `postProcess`, which raises legibility to `illegible` as for any unreadable name.

**Cache validity is strict** (Req 10.9). `parseReadingValue` is the lenient parser for fresh model output. The cache validates with `isCanonicalReading(value)`: the value must be `{ kind: "reading", v: 1, persons }` and parsing it must change nothing (no field repaired, nothing dropped, no extra key, sorted, unique lines, no `unknown`). Anything else is a miss, so a damaged cached value is never silently repaired.

**Post-processing** `postProcess(reading)`. It runs after parsing and before caching, so the cache holds final values. It is idempotent.
1. **Ditto** (Req 7.4): walk persons in line order, keeping `lastWritten` = surname of the latest person with `surname_from_ditto === false` and a non-empty surname. A ditto person gets `surname = lastWritten`. If there is none, it gets `surname = ""` and legibility raised to at least `unclear`.
2. **Unreadable names** (Req 7.5): an empty `given_name`, or an empty non-ditto `surname`, raises legibility to `illegible`. Raising follows the order `clear < unclear < illegible` and never lowers a value. No value is ever filled in or corrected (Req 7.6, 9.5).

**`readPage(page, deps, deadline)`** works like `scanPage`: Household_Crop (BOX_TOP), Sonnet, 45 s nominal timeout, one retry, `r:` attempts, `read_failed` after two failed attempts, and the result written to `readKey(page)` before returning (Req 7.1, 7.9, 7.11). At most one successful call per Page per Prompt_Version: a cached reading short-circuits. Within a request, pages are deduplicated, so one reading serves every Line_Match on that page (Req 7.2).

**`selectPersons(reading, segment)`** (Req 7.7, 7.8) returns the persons with `first_line ≤ line ≤ last_line`, in ascending order. An empty result makes the segment `no_persons`.

**Read plan** (Req 7.12): the distinct Pages of all Line_Matches in candidate-ED order, then image order. The first 8 make up `read_plan`, and later pages are `not_read`. Cached pages count toward the 8.

### 9. Evidence, Line_Crop and suppression (`evidence.ts`)

**Evidence** (Req 8.1, 8.2, 8.9, 19.10, 19.13):

```ts
interface Evidence {
  ed: string; file: string; image_url: string; image_index: number; line: number;
  line_crop_url: string;                 // /api/reader/line/<ed>/<file>/<line>?g=<Geometry_Version>
  line_box_pct: { x: number; y: number; w: number; h: number }; // the Line_Band of the line, for the full-page zoom outline
  geometry_source: "detected" | "calibrated";                    // of the Page_Geometry that gave line_box_pct
}
```

`buildEvidence(page, line, geometry)` builds it from the Page_Index entry and the Page_Geometry of the Page (section 22). `line_box_pct` is `lineBoxPct(band)`: `x = left × 100`, `y = top × 100`, `w = (right − left) × 100`, `h = (bottom − top) × 100`, each rounded to 4 decimals (a rounding error of at most 0.00005 against the 0.001 tolerance of Req 19.10). When the Page_Geometry is missing or invalid, `geometry` is the Calibrated_Geometry and `geometry_source` is `calibrated` (section 22.8). `validEvidence(e)` checks that every field is non-empty, that `image_index ≥ 1` and `line` is 1–30, that `geometry_source` is one of the two values, and that `image_url` and `line_crop_url` encode the same ED, file and line. The Line_Crop URL pattern is `^/api/reader/line/<ed>/<file>/<line>\?g=<token>$`, and `<token>` must equal the current `GEOMETRY_VERSION` (a URL built by this server always does). A person whose Evidence fails the check is dropped and logged as `evidence_invalid` (Req 8.2).

**Line_Crop geometry** (Req 8.4, 19.1). A line's position comes from the Line_Geometry of the Page (section 22) and from nothing else. The formula that took 30 even lines between y = 17% and y = 69% of the page (the Household_Crop box) is removed, together with its constants (`ROWS_TOP_PCT`, `ROWS_BOTTOM_PCT`, `X_LEFT_PCT`, `X_RIGHT_PCT`, `MARGIN_PITCHES`). It was the cause of the live defect: the printed column headings occupy the top of that box, so line 1 of that formula showed the headings. A static test asserts that no file of `app/src/lib/reader/` other than `lineGeometry.ts` contains the calibrated constants `28.5` and `1.283`, or the old row percentages.

`renderLineCrop(bytes, line)` decodes the image once to a grayscale raster (`decodeGray`, section 22.8), computes the Page_Geometry from that raster, takes the Line_Band of the line, converts it to an integer pixel box with `bandPixelBox` (floor for `left` and `top`, ceil for `right` and `bottom`, clamped to the page), cuts that box from the same raster, resizes it to width 1,600 px (lanczos3) and encodes a grayscale JPEG at quality 80 without metadata. The output is a pure function of (image bytes, line, Geometry_Version) with a pinned sharp version and fixed encoder options, so two requests give byte-identical images (Req 8.4). It returns the JPEG, the Page_Geometry and the pixel box, so the route can log the Geometry_Source.

A Line_Band is 1.56% of the page height tall at the calibrated pitch (about 75 px on a 4,800 px page) and 46.5% of the page width wide (about 1,870 px), so a crop is about 1,600 × 64 px: one line, with the slivers of its neighbours that the 0.216-pitch overlap allows. That is thinner than the old crop (2.5 pitches). Req 19.3 fixes the half-height at 0.608 pitch. If the coordinator's contact-sheet review (Req 20.11) finds ascenders cut off, the constant changes together with the Geometry_Version, and no other code changes.

**Route** `GET /api/reader/line/:ed/:file/:line?g=<Geometry_Version>` (Req 8.3–8.8, 19.9, 19.14, 19.17):
1. Return 404 if `line` is not `^([1-9]|[12]\d|30)$`, the page is not in the Page_Index, or the (ed, file, line) is suppressed. None of these makes an S3 request. These checks come first.
2. Compare the `g` query parameter with `GEOMETRY_VERSION` (case-sensitive). A missing, empty or different `g` is not an error: the route serves the crop of the **current** geometry with `Cache-Control: no-store`, so a crop made under an earlier geometry and kept by the CDN under an earlier URL is never renewed for 30 days.
3. Fetch the image with an 8 s timeout and no retry. On failure, or when the bytes cannot be decoded, return 502 `{error: "source_unavailable"}` with `Cache-Control: no-store`. Nothing is stored.
4. Return 200 `image/jpeg`. With `g` equal to the current version the headers are `Cache-Control: public, max-age=2592000, s-maxage=2592000, immutable`.

The route makes one S3 request, one decode and no model call. It never reads the Page_Geometry cache: it recomputes the geometry from the image it just decoded, so the crop and the Page_Geometry of the same Geometry_Version cannot disagree (Req 19.9). It logs `{code: "line_geometry", ed, file, source, count: rules located, ms}` and nothing else (Req 19.16).

**Suppression_List** `data/ref/suppressions.json`: `{schema_version: 1, entries: [{ed, file, line, added: "YYYY-MM-DD"}, {ed, file, added: "YYYY-MM-DD"}]}`. An entry with a `line` is a person entry; an entry with no `line` is a header entry (section 17, Req 18.18). The loader builds one `Set` of `"${ed}|${file}|${line}"` for person entries and `"${ed}|${file}|header"` for header entries. It is applied at result assembly, so cached readings are filtered too (Req 9.6). A suppressed line appears as `{ line, status: "suppressed" }` with no person fields and no crop URL. A removal is a commit plus a redeploy. A Vercel deployment starts with an empty CDN cache, so the redeploy also stops serving the old line crop.

### 10. Lookup orchestration and outcome (`lookup.ts`)

**`progress(record, scans, att, n) → Progress`:** for each ED, every Page is in one of these states: `scanned` (cached Page_Scan), `fetch_failed`, `scan_failed` (two failed attempts recorded), or `unscanned`. An ED is complete when no Page is `unscanned` (Req 6.5). The **current ED** is the first ED, in request order, that is not complete. The scan is **finished** when either:
- the first complete ED in request order that has Line_Matches has been reached (Req 6.6), or
- every ED is complete (Req 6.7), or
- a cap or budget stop means nothing more can be scanned.

`next` is the first 16 `unscanned` Pages of the current ED. The scanner never sees Pages of a later ED until the current one is complete (Req 1.4). `progress` and `assembleResult` take the interpretation context (city, Alias_Table and the Known_Street_Set of each ED, section 19.3) and pass it to `carryForward`, so the matches they return include Street_Continuity and Street_Snap. A set that is `null` or missing means no snap for that ED, never an error.

**`outcome(progress, matches, n) → LookupOutcome`** (Req 9.1) applies the rules in order:
1. `found`: any `exact` match.
2. `found_unconfirmed`: no `exact` match and at least one `street_snapped` or `street_unconfirmed` match.
3. `budget_exhausted`: `budget_stop` is set and no Page of the lookup has a Page_Scan.
4. `partial` **[Amended 25 Nov 2026 (zero-choice lookup)]** (replaces `incomplete`): any Page is failed, or unscanned because of a cap or budget stop.
5. `not_found`: otherwise. Every Page has a Page_Scan.

For `not_found`, `partial` and `budget_exhausted`, `assembleResult` also builds the Search_Report, the Nearby_Households and the Absence_Reasons of section 24 (Req 24 to 27). No outcome carries a list to choose from.

The messages come from fixed templates per outcome. Only `not_found` uses the "didn't find number N" template of Req 24.2, and `partial` uses the template of Req 24.3 (Req 3.8, 9.2, 9.3). Cap stops add `notice: "cap_pages" | "cap_calls"` and set `search_report.stop` (Req 11.6, 27.5).

**`assembleResult(record, deps) → LookupResult`:** recomputes matches from cached scans (the interpretation context is built from the lookup's city, the Alias_Table and the Known_Street_Set of each ED in scope, which the handlers load before calling it, section 19.7), loads cached readings, headers and Page_Geometries for the pages in the read plan, applies `selectPersons`, Evidence and suppression, and sets the Line_Status of each segment:
- `read`: the segment has persons;
- `no_persons`;
- `read_failed`;
- `not_read`: the page is beyond the read limit;
- `pending`: the page is in the read plan but not yet read (transient).

It attaches `match_strength`, `street_note` for `street_unconfirmed` ("street not legible on the page") and `street_snapped` ("street read differently, matched to the nearest known street") matches (Req 9.4, 22.6), `written_streets`, `street_basis`, `street_snapped_to` (Req 21.7, 22.4), `low_confidence`, and `report_link` whenever there is any Line_Match (Req 9.8). The Page_Geometry of a read-plan Page comes from `cache.getGeometry` only: `assembleResult` makes no S3 request, so a Page whose geometry is not cached gets the Calibrated_Geometry in its Evidence (section 22.8). `REPORT_LINK` is a committed constant in `app/src/lib/reader/config.ts`.

### 11. Reader_Cache and stores (`cache.ts`, `kv/*`)

```ts
interface KvStore {                              // the commands the reader needs, nothing more
  get(key: string): Promise<string | null>;
  mget(keys: string[]): Promise<(string | null)[]>;
  set(key: string, value: string, ttlSec?: number): Promise<void>;
  incrBy(key: string, by: number, ttlSec?: number): Promise<number>;
  hincrBy(key: string, field: string, by: number, ttlSec?: number): Promise<number>;
  hgetall(key: string): Promise<Record<string, string>>;
}
interface ReaderCache {
  getScan(page: PageRef): Promise<PageScan | null>;       // invalid or unreadable → null (miss)
  getScans(pages: PageRef[]): Promise<(PageScan | null)[]>;
  putScan(page: PageRef, scan: PageScan): Promise<void>;  // never throws; logs key only on failure
  getReading(page: PageRef): Promise<HouseholdReading | null>;
  putReading(page: PageRef, r: HouseholdReading): Promise<void>;
  getHeader(page: PageRef): Promise<PageHeader | null>;    // invalid or unreadable → null (miss)
  putHeader(page: PageRef, h: PageHeader): Promise<void>;  // never throws; logs key only on failure
  getGeometry(page: PageRef): Promise<PageGeometry | null>; // invalid, unreadable or another Geometry_Version → null (miss)
  putGeometry(page: PageRef, g: PageGeometry): Promise<void>; // never throws; logs key only on failure
}
```

**Keys** (Req 10.1), prefix `rd:v1:`, which shares nothing with `geo:v1:` (Req 10.4):
- `rd:v1:scan:<SCAN_MODEL>:<SCAN_PROMPT_VERSION>:<ed>:<file>`
- `rd:v1:read:<READ_MODEL>:<READ_PROMPT_VERSION>:<ed>:<file>`
- `rd:v1:hd:<HEADER_MODEL>:<HEADER_PROMPT_VERSION>:<ed>:<file>` (section 17; Req 18.7)
- `rd:v1:pg:<GEOMETRY_VERSION>:<ed>:<file>` (section 22.8; Req 19.11). The prefix is `pg`, not `geo`, so that no key can be mistaken for a geocode cache key (`geo:v1:`, Req 10.4).

Fields are joined with `:`. ED IDs, model IDs and versions never contain `:`, and file names are percent-encoded, so the key is injective.

**Bindings:**
- `MemoryKv`: tests, including the Showcase_Preread tests (Req 10.5).
- `UpstashKv`: REST over `fetch`, same pattern as `UpstashGeocodeCache`, with a 3 s timeout. Errors in `get`/`mget` become misses (Req 10.7). Errors in `set` are logged as `cache_write_failed` with the key only and swallowed (Req 10.8). `incrBy` and `hincrBy` errors throw, because the ledger and caps must fail closed. The route handlers and the Showcase_Preread both bind this, with the same `rd:v1:` key functions, so pre-read results are found by runtime lookups (Req 10.4, 10.5).
- `FileKv`: a local JSON file, `{schema_version: 1, entries: {key: valueJson}}` with sorted keys, temp file and rename. Only offline tools use it: the Reader_Harness and Paid_Eval, with files under `tests/results/` (gitignored). No committed file holds Page_Scans, Household_Readings or other person data (Req 10.5).

Values are canonical JSON (fixed field order), `{kind: "scan" | "reading" | "header" | "geometry", v: 1, ...}`. `getScan` validates with `parseScan`'s check, requiring that parsing changes nothing, and `getReading` with the strict `isCanonicalReading` (section 8), so the lenient field repair of Req 7.14 never touches a cached value. `getGeometry` validates with `isCanonicalGeometry` (section 22.8). A value that fails is a miss, and the next good result overwrites it (Req 10.9). Values have no expiry (Req 10.2). The Page_Geometry holds no person data and no model output, and is stored only for Pages whose image was fetched.

### 12. Showcase_Selector (`pipeline/select_showcases.py`)

Reads only `data/nara/ma.json`, `data/nara/ny.json`, `data/ref/west_end_streets.json` and `data/ref/page_index.json`, and makes no network or model call (Req 17.1). On every run it prints the criteria from `pipeline/showcases_criteria.md` and the street list (Req 17.2).

- **Ward** (Req 17.3): a metadata ward field if one exists (`ward`). Otherwise the first match of `(?i)\bward\s*(?:no\.?\s*|#\s*)?(\d+)\b` in the district name, then in the description. `int(group) == 3`, so "Ward 13" and "Ward 30" do not match.
- **Bounded-by clause:** the text after the first case-insensitive `Bounded by`, up to `This Enumeration` or the end. It is parsed with `tiger2.parse_sides()`, which handles `N/A`, comma-separated multi-street sides and split points. Split points are removed before comparison.
- **West End** (Req 17.4): ward 3, at least one boundary, and every boundary in `west_end_streets.json`. Street boundaries are compared by `street_key.normalize(canonical_street(name))`. Non-street entries (`Charles River`) are compared as lowercased, whitespace-collapsed text.
- **San Juan Hill** (Req 17.5): every boundary is in the fixed allowed set: W 59th to W 65th St, Amsterdam Ave, West End Ave, 11th Ave, 12th Ave, Hudson River. The set also holds spelled-out variants (`Eleventh Avenue`, `Twelfth Avenue`), listed in the criteria file.
- **Reported, not selected** (Req 17.6): Boston EDs with no determinable ward, and EDs with no Bounded-by clause.
- **Output** (Req 17.7, 17.8): `data/ref/showcases.json`, `{schema_version: 1, eds: [{ed, city, showcase, district_name, description}]}`, sorted by (city, ed), `json.dumps(indent=1, ensure_ascii=False, sort_keys=True)` + LF, written by temp file and rename. Counts are printed against 21 and 19, with a warning on mismatch and exit 0 (Req 17.9). A selected ED missing from the Page_Index, or an unreadable metadata file, exits 1 and leaves the old file untouched (Req 17.10).

`data/ref/showcase_pages.json` (`{schema_version: 1, pages: [{ed, file, note}]}`, ≤ 60) is curated by hand after Stage 1, for example by browsing the warm scans by street. The coordinator reviews both files before any `--confirm-spend` run (Req 17.12).

### 13. Showcase_Preread (`app/scripts/preread-showcase.ts`)

`npm --prefix app run preread -- <scan|read> [--confirm-spend]`. It runs on the builder's machine and reads `ANTHROPIC_API_KEY` and the Upstash pair (`upstashCredentials()`) from the environment only. It binds the Reader_Cache to `UpstashKv` with the same `rd:v1:` key functions as the route handlers, so every result lands under the runtime key (Req 10.5, 13.11). Nothing it produces is committed to git. Selection reads the cache, so the Upstash pair is needed in every mode: if it is missing, the command prints the cause without any value, exits 1, and makes no call and no write. The tests bind `MemoryKv` and a mock batch client instead.

```mermaid
flowchart TD
  A[Load showcases.json + Page_Index; validate 13.1] -->|fail| X1[print cause + IDs, exit 1, no call, no write]
  A --> U{Upstash pair set?}
  U -->|no| X3[print cause without values, exit 1, no call, no write]
  U -->|yes| B[Print counts vs 21 / 19, warn on mismatch 13.3, 13.17]
  B --> C{stage}
  C -->|scan| D[Select every Page of every Showcase_ED without cached scan 13.4]
  C -->|read| E[Validate showcase_pages.json 13.5] -->|fail| X1
  E --> F[Select listed Pages without cached reading 13.7;<br/>drop those without cached scan as 'scan missing' 13.8]
  D & F --> G{selected = 0?}
  G -->|yes| Z[print 'no page needs work', exit 0 13.14]
  G -->|no| H[Print count + estimate at Batch_Price 13.9]
  H --> I{--confirm-spend?}
  I -->|no| Z2[exit 0, no call 13.10]
  I -->|yes| J{API key set?}
  J -->|no| X2[print cause, exit 1 13.18]
  J -->|yes| K[Fetch + crop with runtime images.ts: scan stage cuts the Address_Crop and the Street_Crop, read stage the Household_Crop; build requests with runtime prompts.ts<br/>chunk ≤ 200 MB; submit; record batch IDs in data/cache/preread_batches.json]
  K --> L[Poll every 60 s; stream results]
  L --> M[parseScan / parseReading + postProcess; write Upstash under runtime keys; list failures 13.11, 13.12]
  M --> N[Report counts + actual batch cost; exit 1 if any failed 13.13]
```

- Request `custom_id`s are `p<index>` into the selection list. That satisfies the API's ID pattern and maps each result back to its page.
- The scan stage sends each Page as one batch request with the same two images and the same prompt, schema and Prompt_Version as the runtime scan (`makeScanCrops`, section 18.2; image 1 the Address_Crop, image 2 the Street_Crop). A Page whose image or either crop cannot be produced is not submitted and is listed in the report as an image failure, the same outcome as `fetch_failed` at runtime (Req 3.11). The batch body grows by one thin JPEG per Page, so the 200 MB chunk limit is unchanged in practice.
- `data/cache/preread_batches.json` (gitignored) records submitted batch IDs per stage and selection hash. A re-run with the same selection resumes polling and does not resubmit.
- If submission is rejected, nothing is written (Req 13.18).
- Estimate (Req 13.9): `pages × costMicro(model, measuredIn, measuredOut, batch=true)`, with measured tokens of 2,950 / 900 for scan (the measured 2,700 plus about 250 for the Street_Crop) and 5,550 / 2,000 for read. 1,199 pages give $0.45 and 60 pages give $0.93, within the $0.80 and $1.50 bounds of Req 13.16.
- Pages scanned under the old Prompt_Version `scan-2026-11-22a` are not reused: the version is part of the key, so every Page is a miss and the scan stage selects it again (Req 13.4, 10.1). If a scan stage had already been run under the old version, it would have to be paid for again, so the owner should run the scan stage after this change. Old entries stay in the store unused (no expiry).
- Pages not pre-read take the normal lookup path (Req 13.15, 13.19). Nothing in the runtime treats showcase pages specially.

### 14. Reader_Harness (`app/scripts/eval-reader.ts`)

**Language:** TypeScript, because Req 14.1 scores the adapted results through the runtime post-processing (`parseScan`, `interpretPages`, `parseReading`, `postProcess`), and that code is TS. The scoring rules are ported from `score.py` and `run_households.py`. Equivalence is proven, not assumed:
- `pipeline/reader_reference.py` (free, offline) runs `score.score`, `score.lookups` and `run_households.score` on the four recordings and writes `tests/baselines/reader_python_reference.json`.
- `tests/test_reader_reference.py` asserts that the committed file equals a fresh Python run.
- A vitest test runs the TS scorer with the interpretation switched off (raw entries, as `score.py` reads them) and asserts identical counts (the scorer-parity test in the Testing Strategy).

The harness never calls Claude. `eval-reader.ts` keeps its header "never calls the Anthropic API" and imports no Anthropic client. A test enforces it (section 20.6).

Commands: `npm --prefix app run eval:reader [-- --update-baseline]`. Pytest wrapper `tests/test_reader_harness.py` runs the same CLI through `npx tsx` so that `.venv/bin/pytest -q` gates it too.

Run order:
1. Install the network guard (`installNetworkGuard` from `eval-resolver.ts`). Any attempt exits 1 naming the host, and the baseline is untouched (Req 14.2).
2. Hash both Answer_Keys (sha256 of bytes) and compare with `reader_baseline.json`. A mismatch exits 1 naming the key, before scoring (Req 14.10). If the NYC_Boston recordings file exists, also hash the NYC_Boston_Key and compare it with the `key_sha256` stored in that file. A mismatch exits 1 naming the NYC_Boston_Key, before any page is scored (Req 14.23). The NYC_Boston_Key is not added to `reader_baseline.json`.
3. For each Answer_Key page, check that a Recorded_Response exists and adapt it. A missing or bad recording exits 1 naming ED and page (Req 14.12). For the NYC_Boston_Key, no recordings file means "no recordings" (not an error, Req 14.21), one page of the two means exit 1 naming that ED and page (Req 14.22), and both pages are adapted.
4. Score:
   - House numbers: on the interpreted Scan_Entries (Unit_Split, then the carry-aware Apartment_Rule, before Carry_Forward of the street), using `score.py`'s rules (same line, or ±1 when that line has no key entry; denominator = matched non-excluded entries with a house; missed lines counted separately) (Req 14.3). The interpreted entries come from the same `interpretPages` function as the runtime (section 19.4), run per ED over the key's sheets in image order. The Carried_House_Number crosses from one recorded page to the next only when the two sheets are consecutive image indexes of the same ED (Req 14.1).
   - Households: by line. A missing person counts wrong in every field. Age is correct when `age_as_written === String(key.age)` (Req 14.4).
   - Lookup pairs (Req 5.11): run `carryForward` and `findLineMatches` per key ED with each key house and street, and count the (ED, house, page) pairs found. The count must be ≥ the Python `lookups()` pair count from the reference file.
   - NYC_Boston_Key (only when both recordings exist): house number, unit, street as written and street effective, reported with floor and baseline "none" (section 20.3, Req 14.19, 14.20, 14.25). Every key entry goes through the same interpretation function as the runtime, `interpretPages` with a context (the city of the page, the Alias_Table and the Known_Street_Set of the ED), so the scored numbers include the amended Apartment_Rule, Street_Continuity and Street_Snap (Req 14.25). The harness reads the Known_Street_Set inputs offline from the committed files (`data/outlines/*.geojson` through `loadDataset`, `data/ref/street_names.json`, `data/ref/aliases.json`). It makes no network request and calls no model.
5. Compare unrounded ratios. Equality passes (Req 14.5). Floors are Sonnet house 0.99, Haiku house 0.97, Sonnet surname close 0.95 and Sonnet given close 0.95 (Req 14.6). Baseline ratios for the same four measures are checked too (Req 14.7). The NYC_Boston measures are never part of these checks.
6. Print one line per measure. Write `tests/results/reader_eval/<page>.json` with per-page counts and wrong fields (Req 14.13), including the two NYC_Boston pages when they were scored. Exit 0 only when every gated check passes.
7. With `--update-baseline` and all floors passing, rewrite `reader_baseline.json` (counts for every measure plus key hashes). Otherwise the file is left byte-identical (Req 14.8, 14.9). The rewritten file holds no NYC_Boston entry (Req 14.20, 14.24).

Recordings are opened read-only, and hashes (the NYC_Boston_Key and its recordings included) are compared before and after (Req 14.11, 14.23). The target runtime is about 2 s, with a 30 s limit (Req 14.14).

**This amendment and the gated measures** (Req 5.18, 5.19, 14.30). The Chicago and Detroit scorers call `interpretPages` with **no** context, so they run the Unit_Split, the amended Apartment_Rule and the carry only. Street_Continuity and Street_Snap never touch a house number or a unit, and those scorers never see them. The amended Apartment_Rule adds a condition (an empty unit) to the previous rule, so it empties a subset of what the previous rule emptied: a house number that the previous interpretation kept is kept again. The carry follows the same direction. A kept 1–2 digit house becomes the carried house, and it has no more digits than the longer house it replaces, so a later lone number is, if anything, more likely to be kept. The gated house-number measures can therefore stay or rise on the recorded Chicago and Detroit scans, and cannot fall. The baseline file is expected to stay byte-identical, and the harness run before and after the change must print the same four gated ratios or higher. A rise is recorded only through `--update-baseline` (Req 14.8, 14.30). The ungated `apt_only_noinvent` count can move (a kept lone number on a line that the key marks apartment-only counts as an invented house). It is reported, not gated (Req 14.7). The answer keys, the existing recordings and the baseline entries are never edited (Req 14.24).

**Recording_Adapter** (`app/scripts/reader-eval/adapter.ts`, Req 14.15–14.18; only the harness imports it, checked by a test that greps `app/src`):
- **Scan:** `adaptScan(rec) = parseScan(JSON.stringify({ entries: rec.entries }))`. A `null` result means the conversion failed. A NYC_Boston recording (section 20.2) holds the raw model text, so `adaptNycBostonPage(page)` is `parseScan(page.response_text, page.stop_reason)`, the same runtime parser. Both paths end in `parseScan`, so both give what Requirement 4.2 gives from the same entries.
- **Household:** each person is copied field by field. `legibility` becomes `"unknown"` and `surname_from_ditto` becomes `false` when absent, and `age_as_written` becomes `String(age)`, or `""` when `age` is null or absent. A recorded `-1` becomes `"-1"`, which scores as wrong unless the key also says −1; this matches the prototype. Field types are checked, and a missing shared field fails the conversion. A runtime-shape recording from Paid_Eval passes through unchanged.
- **Harness parse:** adapted readings may hold `unknown`, which the runtime parser rejects. The harness therefore uses `parseReadingForEval`, a wrapper that accepts `unknown` and is defined in `reader-eval/`, not in `src`. Ditto post-processing runs as in the runtime, and legibility raising never touches `unknown`.

**Paid_Eval** (Req 15.1–15.8) prints the planned calls (29 scan pages per scan model re-recorded, 3 read pages), Prompt_Versions and the estimate, then exits 0 without `--confirm-spend`. `--update-recordings` without `--confirm-spend` exits 1. With confirmation, it calls the runtime `scanPage` (two images, as at runtime) and `readPage` functions with a FileKv in `tests/results/tmp/`, so nothing touches the shared cache. It writes raw outputs to `tests/results/paid_eval/`, prints the actual cost and scores. Failures keep what was recorded and exit 1. Committed recordings are replaced only with both flags and no failures. Not part of the plan of record. Because `eval-reader.ts` stays free of any Claude call (section 20.6), the Paid_Eval entry point is a separate script file, like `record-nyc-boston.ts`, and not a `--paid` flag of `eval-reader.ts`. Task 18.1 still describes `--paid` on `eval-reader.ts` and must be updated to match.

### 15. Test-time money guard

- **Vitest:** `app/tests/setup/noAnthropic.ts` (registered in `vitest.config.ts` `setupFiles`) wraps `globalThis.fetch`, `net.Socket.prototype.connect` and `tls.connect`. A request to `api.anthropic.com` throws before any byte is sent and is recorded with `expect.getState().currentTestName`. An `afterEach` fails that test, naming it (Req 16.2).
- **Pytest:** an autouse fixture in `tests/conftest.py` patches `socket.getaddrinfo` and `socket.create_connection` to raise for `api.anthropic.com` and fail the test.
- **Paid entry points** (`preread-showcase.ts`, the Paid_Eval script, `record-nyc-boston.ts`) are never run by tests, hooks or CI. `preread-showcase.ts` and the Paid_Eval script are not imported by tests at module level. `record-nyc-boston.ts` is imported by its own tests, because Req 15.17 requires them, but only to call its exported `runRecordNycBoston(args, deps)` with a mock model client; its `main()` runs only when the file is the entry point, as in `refresh-geocode-cache.ts`, and it is the only place that builds the real `anthropicClient`. The guard that covers it in every test run is `installNetworkGuard` (`app/tests/setup/anthropicGuard.ts`), installed for all vitest files by `app/tests/setup/noAnthropic.ts` (`setupFiles`), which wraps `globalThis.fetch`, `net.Socket.prototype.connect` and `tls.connect`. The SDK sends its requests through `fetch`, so a real SDK call from the script would throw before any byte left, and the test would fail by name (Req 15.17, 16.2). `tests/test_reader_paid_entrypoints.py` (task 18.2) is extended: no hook, CI file or `app/package.json` test script may reference `record:nyc-boston` or `record-nyc-boston`.
- **`ANTHROPIC_API_KEY`:** every test builds its deps with a mock `ModelClient`, so suites behave the same whether or not the key is set (Req 16.1).
- **Geometry and contact-sheet tests** (sections 22, 23) use generated rasters and the cached page images under `data/cache/pages/`. They make no network request and build no model client. The geometry code imports only `sharp`, never `model.ts`. The contact-sheet script reads no environment variable and no `.env` file (a source-text test asserts it names none of `process.env`, `dotenv`, `loadEnvConfig`, `fetch(`, `https:` or `anthropic`). Scratch output goes to `tests/results/tmp/` only, never to `/tmp` (Req 20.8, 20.10).

### 16. Logging (`log.ts`)

`ReaderLogger.event(e: LogEvent)`, where `LogEvent` is a closed type: `{ code: LogCode; lookup_id?: string; ed?: string; file?: string; count?: number; ms?: number; cost_micro?: number; source?: "detected" | "calibrated" }`. No field can hold a person value, a house number or a street (Req 12.7). The default sink writes `JSON.stringify(e)` with `console.info`. Model text is never logged, and errors carry only codes. This amendment adds the codes `line_geometry` (ED, file, `source`, `count` = rules located, `ms`; Req 19.16) and `street_names_unavailable` (ED only, no street text; Req 22.10). `source` is the only new field, and its type is a closed pair of strings.

### 17. Page header reading (`header.ts`, `handleHeaderCrop`)

Requirement 18 adds a premium record page: for each matched Page, the printed header block is read (date sheet started, sheet number, enumerator's name as signed) and a header crop is returned as evidence. It adds one small Haiku call per matched Page and changes no existing call.

**Crop box, verified on the cached sample pages.** The header block is at the **top right** of every sampled page. Its labels are printed (`f. DATE SHEET STARTED`, `g. ENUMERATOR'S SIGNATURE`, `h. CHECKED BY (Crew leader)`, a `SHEET NUMBER` box, and the line `Budget Bureau No. 41-4944` above it) and its entries are handwritten. I opened the pages with the image reader and cut them with PIL (scratch files in `tests/results/tmp/hdr/`, gitignored):

- Layout check: the top 30% of `Massachusetts-061177-0023.jpg` (4,082 × 4,691 px) at full width.
- Candidate box (x 68–100%, y 3–13%) on 8 pages: `Massachusetts-061177-0023`, `Massachusetts-176082-0002`, `New_York-009353-0003`, `New_York-163686-0013`, `Illinois-157517-0003`, `Michigan-099750-0005`, `Minnesota-072246-0012`, `District_of_Columbia-082620-0005`. The date, signature and sheet number were inside on all 8, but the "Checked by" row was cut off on at least 2 pages whose block sits lower, so y1 was raised.
- Candidate box (x 68–100%, y 3.5–14%) on every 5th file of the 116 cached pages (24 pages, from `District_of_Columbia-017884-0028` to `New_York-223368-0006`). On `Massachusetts-176548-0018` the handwritten date sits close to the top edge, so y0 was lowered to 3%.
- **Final box (x 68–100%, y 3–14%), checked on a different 23 pages** (files 3, 8, 13, … of the sorted list, 1 DC, 6 Illinois, 4 Massachusetts, 4 Michigan, 2 Minnesota and 6 New_York): the date, the signature and the sheet-number box were fully inside on all 23. Pages not looked at: the other 85 of the 116, and every page not in the cache.

Measured by eye on those crops, the block spans about x 70–94% and y 5–12% of the page. Scan offsets move the block by a couple of percent in each direction between pages, which is why the box is wider than the block. These bounds are read off the crops by eye, not measured by a program.

```ts
export const BOX_HEADER: Box = [68, 3, 32, 11];   // (x, y, w, h) in percent: fractional (0.68, 0.03, 1.00, 0.14)
```

`cropBox` gives, for example, 1,307 × 516 px (674,412 px) for a 4,082 × 4,691 page and 1,376 × 539 px (741,664 px) for 4,300 × 4,900. Both are under 2,576 px and 3,750,000 px, so there is no downscale. The estimated input is about 1,600 tokens.

Findings that shape the prompt:
- Some dates are written without the year or in numbers (`4-3-`, `4/6/50`, `Apr 4`), and some entries run over the printed label. The prompt asks for the text as written and never completes it.
- Sheet numbers are sometimes struck through and replaced (`20` → `21` on `New_York-012939-0022`, a struck-through number beside the correction on two Michigan pages). The prompt asks for the replacement, as the read prompt does for relationships.
- `District_of_Columbia-082656-0007` has a blank date entry. Blank entries must give `null`.
- A crew leader signature and a date fill the "Checked by" row of many pages. The prompt tells the model to ignore them, because that is a second person's name that this feature does not return.

**Prompt, schema and version** (`prompts.ts`; no whole-word `race`, `color` or `column 9` appears, even in comments):

```ts
export const HEADER_MODEL = "claude-haiku-5-5";
export const HEADER_PROMPT_VERSION = "header-2026-11-23a";
export const HEADER_MAX_TOKENS = 500;   // three short strings are about 60 tokens
export const HEADER_PROMPT = `This image shows the header block at the top right of a page of the handwritten 1950 United States census (Form P1).
Return three values, each exactly as written, or null if the entry is blank or cannot be read:
- date_started: the handwritten entry in "Date sheet started", for example "April 27" or "4/6/50". Copy it as written. Do not complete it, convert it or add a year.
- sheet_number: the handwritten entry in the "Sheet number" box, as text. If a number is crossed out and replaced, give the replacement.
- enumerator_name: the name handwritten in "Enumerator's signature", spelled exactly as the enumerator wrote it, even if unusual.
Ignore the "Checked by" entries and everything else on the page.
If a value cannot be read, return null for it. Never guess, complete or correct a value.`;
export const HEADER_SCHEMA = {
  type: "object",
  properties: {
    date_started: { anyOf: [{ type: "string" }, { type: "null" }] },
    sheet_number: { anyOf: [{ type: "string" }, { type: "null" }] },
    enumerator_name: { anyOf: [{ type: "string" }, { type: "null" }] },
  },
  required: ["date_started", "sheet_number", "enumerator_name"],
  additionalProperties: false,
} as const;
export const HEADER_REQUEST: ReaderRequestSpec;   // kind "header", effort "low", like SCAN_REQUEST
```

`prompts.lock.json` gains a `header` entry (`{version, sha256}`, hashed like the other two), and `ReaderCallKind` gains `"header"`. The `anyOf` form is used because it is the form structured outputs support most widely. No live call checks it in this plan, so the owner's smoke lookup (task 14) is its first real test.

**Parsing** (`header.ts`):

```ts
parseHeader(text: string | null, stopReason?: string | null): PageHeader | null
parseHeaderValue(value: unknown): PageHeader | null
isCanonicalHeader(value: unknown): PageHeader | null   // strict, for the cache (Req 10.9 style)
```

`parseHeader` returns `null` (a failed attempt) for a `max_tokens` stop, text that is not JSON, or a value that is not an object. Otherwise it rebuilds the header from exactly the three fields. Per field, a string that is empty or whitespace only becomes `null`, a missing field or a value that is neither string nor `null` becomes `null`, and every other string is kept **unchanged** (not trimmed). A header with three `null` fields is valid and is cached: it records that the page was read and the header was blank or illegible, so the call is not repeated. The cache check `isCanonicalHeader` requires `{kind: "header", v: 1, ...}` whose parse changes nothing (extra keys, wrong types or whitespace-only strings make it a miss).

**`readHeader(page, deps, deadline, imageMemo)`** follows `scanPage` and `readPage`:
1. `cache.getHeader(page)` hit → return it with no fetch and no call (Req 18.8).
2. Guards, in order: model present, `calls` cap, budget reservation through the same `CallGuard` (Req 18.10). A refusal returns `{ state: "unread", stop }`. Header calls reserve `calls` only, never `pages`.
3. Image bytes come from `imageMemo`, a per-request `Map<file, Promise<FetchPageResult>>` shared with `readPage`. The Page is fetched from S3 once per request even though two calls need it, and each call makes its own crop (BOX_TOP for the read, BOX_HEADER for the header). If the shared fetch failed, the header is unread.
4. `makeCrop(bytes, BOX_HEADER)`, then one call (30 s nominal, capped by the request deadline), parse, report usage to the guard.
5. A failed attempt (call error, timeout, `max_tokens`, structurally invalid output) is retried once if the request deadline allows. After the second failure, or when the deadline stops the retry, the result is `{ state: "failed" }`.
6. `await cache.putHeader(page, header)` before returning. Failures are never written (Req 18.9).

There is no `h:` attempt ledger. A header failure never changes a page state or an outcome, so nothing is derived from it, and a later read request or lookup simply tries again. Each try is bounded by the daily budget and the `calls` cap.

**Where it plugs in.** `handleRead` already calls `readPage` for up to 4 pages of the read plan in parallel. For each such page it starts `readPage` and `readHeader` together with `Promise.all`, with one `imageMemo` per request, under the same `t0` deadlines (Req 18.11). `assembleResult` attaches `header` from `cache.getHeader` to each segment of a page in the read plan, `null` to the others, and `header_crop_url` to every segment. A Page of a `not_read` match is not a Matched_Page (Req 18.2). A `failed` or `unread` header adds `header_failed` or the guard's notice to the response `notices` and changes nothing else. Because both `readPage` and `readHeader` write only to the cache, the result of the next `assembleResult` is the same whether it is computed in this request or a later one (decision D8).

**Header_Crop route** `GET /api/reader/header/:ed/:file` (Req 18.13–18.15), mirroring the line route:
1. 404 if the page is not in the Page_Index. No S3 request.
2. Fetch the image with an 8 s timeout and no retry. On failure, 502 `{error: "source_unavailable"}` with `Cache-Control: no-store`.
3. 200 `image/jpeg` with `Cache-Control: public, max-age=2592000, s-maxage=2592000, immutable`. The body is `makeCrop(bytes, BOX_HEADER).jpeg`, the same image the model saw (grayscale, q85), so it is byte-identical across requests with the pinned sharp version.

No model call is made. Step 1 also returns 404 when the Suppression_List holds a header entry for the (ed, file) (Req 18.19, owner decision; implemented by task 10). That check comes before any S3 request, so a suppressed header costs no fetch.

**Cost impact.** One header call per matched Page: about 1,600 tokens in and 80 out on Haiku, estimated at $0.0002 (200 micro-dollars). These token counts are estimates from the crop size and the measured Haiku scan prompt, not measurements; the owner's live smoke lookup gives the first real numbers. The worst-case reservation is `costMicro(haiku, ceil(1.25 · 1,587), 500)` ≈ 450 micro-dollars. A 43-page lookup with 2 matched pages adds about 400 micro-dollars to the 94,235 of the scans and reads in section 7 (94,635 in total), and the 8-page maximum adds at most about 1,600. The ledger ceiling of 150,000 micro-dollars (Req 11.8, 18.17) is far from either, but the cost scenario test is extended and the owner re-checks the ceiling (task 8.3).

**Header suppression (owner decision).** The enumerator's name is a person's name shown with the page, so the owner can honour any removal request for it. A Suppression_List header entry `{ed, file, added}` (no `line` field) hides that Page's header (Req 18.18, 18.19). It is applied at response time only, as for persons (decision D5): `assembleResult` returns `header: null` on every segment of the Page, and the route returns 404 with no S3 request. A cached Header_Reading stays in the Reader_Cache and a header call may still be made for the Page. Only the response is filtered, which keeps `readHeader` free of any suppression input. The `header_crop_url` stays on the segment and returns 404, so the type of `SegmentOut` is unchanged. A person entry hides no header and a header entry hides no person. The runtime code is task 10; task 5.15 changed only this text.

### 18. Street_Crop and the two-image scan (Req 3.4, 3.9–3.11, 4.1, 4.7–4.10)

Manhattan and Boston write street names vertically in column 1, and the one-image scan could not read them (74 E 7th St returned an empty `street` on every line). The scan call therefore sends the Address_Crop as image 1 and a Street_Crop as image 2, cut from the same fetched page.

**Alternatives considered.** (a) *Widen the Address_Crop to include column 1*: the street names stay vertical in the same image, and the model read none of them in the smoke test. (b) *A separate Haiku call that reads only the streets, merged in code*: a second call per Page (about double the scan cost and latency) and a merge rule between two readings of the same lines. (c) *Prompt changes only*: the smoke test shows the one-image prompt cannot find a street that is not in the image. The chosen design adds one thin image to the existing call, so a Page still costs one S3 fetch and one model call, and the extra input is about 254 tokens (section 18.5).

#### 18.1 BOX_STREET

`BOX_STREET = (x 7.4%, y 17%, w 1.9%, h 52%)`. It has the same vertical band as `BOX_STRIP`, so line positions in the two images line up. Because the top and bottom edges are computed by the same expressions (`trunc(H·17/100)` and `trunc(H·(17+52)/100)`), the two crops have identical pixel rows on every page size (Property 41).

Measured by eye on 8 cached pages (the 4 Manhattan and 4 Boston files listed in the research table): column 1 spans about 7.8–8.9% of the page width on Manhattan and 8.0–9.0% on Boston, the printed line numbers sit at about 6.8–7.7%, and column 2 starts at about 8.9–9.0%. The box covers 7.4–9.3%, which leaves 0.4–0.6% of margin on each side for scan offsets, may include the right edge of the line numbers, and takes only a sliver of column 2. It was not measured by a program and not on the pages outside those 8. The NYC_Boston_Paid_Eval (section 20) gives the first measure of how well the model reads it.

For the Manhattan sheet `43290879-New_York-009353-0008.jpg` (4,030 × 4,817 px) the integer box is (298, 818, 374, 3323), 76 × 2,505 px, and after rotation 2,505 × 76 px, which is about 254 image tokens (`w·h/750`; the requirements' 2,500 × 77 gives 257). A 4,300 × 4,900 page gives 2,548 × 81 px. A very large page (8,000 × 8,000) is downscaled to 2,576 × 94 px by the shared limits.

#### 18.2 Cutting and rotating (`images.ts`)

```ts
export const BOX_STREET: Box = [7.4, 17, 1.9, 52];
/** Street_Crop: BOX_STREET, grayscale, rotated 90° clockwise, then the shared downscale limits. */
async function makeStreetCrop(bytes: Uint8Array): Promise<CropResult>;
/** Both scan crops from one decode slot. Throws ImageDecodeError if either cannot be produced. */
async function makeScanCrops(bytes: Uint8Array): Promise<{ address: CropResult; street: CropResult }>;
```

- `geometry = cropBox(W, H, BOX_STREET)` is the unrotated box (the same function and rounding rule as the Address_Crop: Req 3.9). The rotated output size is `(geometry.height, geometry.width)`. The downscale factor is the one `cropBox` computes. Rotation keeps the long edge and the pixel count, so the limits (≤ 2,576 px on the long edge, ≤ 3,750,000 px) give the same factor as for the unrotated box.
- Pipeline: `sharp(bytes).extract(box).grayscale().rotate(90)`, then `.resize(geometry.height, geometry.width, { kernel: "lanczos3", fit: "fill" })` only when `cropBox` downscales, then `.toColourspace("b-w").jpeg({ quality: 85 })`. `extract` is called before `rotate`, so the box is cut from the unrotated page and `rotate(90)` turns it clockwise, which puts line 1 at the right end and line 30 at the left end (Req Glossary: Street_Crop). A test checks the output width and height against the geometry, and checks the orientation on a synthetic page with a dark mark at the top of column 1 and another at the bottom: the first must land in the right tenth of the output and the second in the left tenth.
- `makeCrop`, `makeStreetCrop` and `makeScanCrops` all cut through one internal function, `cropOnce(bytes, box, rotateClockwise)`. `makeScanCrops` takes one `decodeSemaphore` slot and cuts the two crops one after the other from the same input buffer, so the 4-decodes-at-once memory bound still holds and there is no second S3 request or fetch attempt (Req 3.10). It adds one more decode of the page per scanned Page. That time was not measured. The per-request deadlines (35 s start limit, 50 s end limit) are unchanged and a scan call has a 30 s timeout, which dominates.
- **Golden table.** `pipeline/crop_golden.py` gains `STREET_BOX = (7.4, 17, 1.9, 52)` (defined there, not in `lib.py`, which stays unchanged) and `build()` adds two new top-level keys to `tests/fixtures/crop_geometry_golden.json`: `street_box` and `street_rows`. Each street row is `{W, H, geometry: [left, top, right, bottom, out_width, out_height]}`, where the box comes from the real `lib.crop()` through the existing pixel-free stand-in, and `out_width`, `out_height` are the **rotated** output size (the stand-in's height and width, swapped). `street_rows` covers the existing size list plus every pair of multiples of 500 from 1,000 to 8,000 (so that `W·7.4/100` is an exact integer for some sizes). The existing `boxes` and `rows` values are not touched, so the existing assertions of `tests/test_crop_golden.py` and `cropParity.test.ts` keep passing. Both gain tests for the new keys. No network is involved.

#### 18.3 The request through the stack

- `ModelRequest.imageJpeg` becomes `imagesJpeg: readonly Uint8Array[]` (section 5). `callStructured(client, spec, imagesJpeg, timeoutMs)` forwards it. `anthropicClient` sends one image block per entry, in order, then the prompt text.
- `CallInfo` keeps `imageWidth`/`imageHeight` for the first image and adds optional `extraImages?: { width: number; height: number }[]` for the further images (not a new `images` list). `estIn(width, height, extraImages = [])` and `worstMicro(model, w, h, maxTokens, extraImages = [])` take them (section 7).
- `ModelPageConfig` has `makeCrops: (bytes) => Promise<readonly CropResult[]>` instead of `box`, and `runModelPage` calls it. Scan: `[address, street]` from `makeScanCrops`. Read: `[makeCrop(bytes, BOX_TOP)]`. Header: `[makeCrop(bytes, BOX_HEADER)]`. The loop admits the call with the sizes of all crops and sends all `jpeg` buffers. `read.ts` and `header.ts` pass one-element arrays and change nothing else.
- Test mocks that read `req.imageJpeg` read `req.imagesJpeg[0]` instead.

#### 18.4 Prompt, Prompt_Version and lock

The scan prompt is three parts joined by a blank line: a head block, the `PROMPT` of `pipeline/run_pages.py` kept **verbatim**, and a tail block. Keeping the measured text intact means the part of the prompt that was measured on Chicago and Detroit does not change.

```ts
export const SCAN_PROMPT_HEAD = `You are given two images of the same page of the handwritten 1950 United States census (Form P1).
Image 1 shows the address columns: the printed line numbers and column 2, the house numbers and units. It is the source of house numbers, units and line numbers.
Image 2 shows column 1, the street names, cut from the same page and rotated 90 degrees clockwise so that the vertical writing reads horizontally. Line 1 is at the right end and line 30 is at the left end. Read street names from image 2.
Both images cover the same lines: a line at a given height in image 1 is at the same distance from the right edge in image 2.
The text below describes image 1.`;

export const SCAN_PROMPT_BASE = /* the PROMPT of pipeline/run_pages.py, byte for byte (today's SCAN_PROMPT) */;

export const SCAN_PROMPT_TAIL = `In Manhattan and Boston, a number written above an apartment or floor designation in the same column-2 cell is the house number, and the designation below it is the unit. Examples: "74" over "1F" gives house_number "74" and unit "1F"; "1393" over "1st" gives house_number "1393" and unit "1st"; "1417" over "Apt 101" gives house_number "1417" and unit "Apt 101".
Street names: read each street name from image 2 and apply it to every line that it spans. A name written once, vertically, covers every line beside it until the next name.`;

export const SCAN_PROMPT = [SCAN_PROMPT_HEAD, SCAN_PROMPT_BASE, SCAN_PROMPT_TAIL].join("\n\n");
export const SCAN_PROMPT_VERSION = "scan-2026-11-24a";
```

This covers Req 4.7 (house number above unit, the three examples) and 4.8 (image 2 is the Street_Crop, line 1 at the right and line 30 at the left, street names apply to every line they span, image 1 is the source of house numbers and units). The text mentions neither race, colour nor column 9 (Req 12.1). Only the scan Prompt_Version changes: the read and header versions (`read-2026-11-22a`, `header-2026-11-23a`) stay as they are, because their prompts, schemas and images did not change.

`prompts.lock.json` gets the new `scan.version` and a new `scan.sha256`. The hash is `sha256(lockInput(SCAN_REQUEST))`, the same function the lock test uses. The implementer takes the value from the lock test's failure message or a one-off `tsx` call to `lockInput`, and never types or invents it. The `read` and `header` entries must stay byte-identical (a test compares them with the committed values). The hash covers prompt, schema, model and `max_tokens` and not the set of images. The image set is covered through the prompt text, which now names image 2, and by a test that the scan call sends exactly two images. Adding the image set to `lockInput` was rejected, because it would change the read and header hashes and force new versions for calls that did not change.

The Prompt_Version is part of the cache key (Req 10.1), so every Page_Scan cached under `scan-2026-11-22a` is a miss and is never read. The Page_Scan shape and its strict cache validation are unchanged.

#### 18.5 Cost

The scan input estimate counts both images (section 7). The cost scenario test (Req 11.8, 18.17) uses 2,950 in / 900 out per scan (the measured 2,700 plus about 250 for the Street_Crop) and also runs at 3,300 in to cover the longer prompt. The 43-page scenario then books 94,635 micro-dollars (43 scans at 745 = 32,035, plus the reads and header calls), against the 150,000 ceiling. The scan-stage estimate for 1,199 Pages is $0.45 (Req 13.16).

#### 18.6 Failure handling

If a Page image is fetched and decodes but either crop cannot be cut (the decode fails, or the box is empty), the Page is `fetch_failed`: the Page_Scanner makes no model call, caches nothing and continues with the other Pages. It does **not** send the Address_Crop alone (Req 3.11). In `runModelPage` this is the existing "crop threw" path, which already records a final failed fetch attempt (`attempts.fail("f", file, final)`) and returns `fetch_failed`, now covering the Street_Crop too. A one-image fallback was rejected: the one-image prompt gives empty streets on these pages, so a fallback would produce a confident-looking but street-less scan that matches by house number alone. An empty `street` from the model is not a failure: the lines become `street_unconfirmed` matches, labelled "street not legible on the page" (Req 9.4).

### 19. Interpretation: Unit_Split, Apartment_Rule, Carry_Forward, Street_Continuity and Street_Snap (Req 5.1, 5.12–5.20, 14.1, 21, 22)

All the steps of this section are interpretation functions in `match.ts` and `streets.ts`. They are pure, run on a copy, and never change the cached Page_Scan, which keeps the model's raw values (Req 5.1, 5.14, 21.6, 22.13). A change to any rule therefore needs no new Prompt_Version and no re-scan, and adds no model call. The cache holds what the model said, and the interpretation is applied again on every read. The order is fixed by Req 5.1: Unit_Split, Apartment_Rule, Carry_Forward, Street_Continuity, Street_Snap.

#### 19.1 Unit_Split

```ts
const APARTMENT_FLOOR_TOKEN = /^(?:[A-Za-z][A-Za-z0-9./-]*|[0-9]{1,3}[A-Za-z]{0,3})$/;
const SPLIT = /^([0-9]{2,5})[ \t]+(.+)$/;

function unitSplit(e: ScanEntry): ScanEntry {
  if (e.house_number.trim() !== "") return e;            // only when the house number is empty
  const m = SPLIT.exec(e.unit.trim());
  if (m === null) return e;                              // 1 digit, 6+ digits, no whitespace, no rest
  const firstWord = /^\S+/.exec(m[2])![0];
  if (!APARTMENT_FLOOR_TOKEN.test(firstWord)) return e;
  return { ...e, house_number: m[1], unit: m[2] };       // line, street, confidence untouched
}
```

Examples: `74 1F` gives (74, `1F`); `76 22` gives (76, `22`); `1393 1st` gives (1393, `1st`); `1417 Apt 101` gives (1417, `Apt 101`). `2 Fl` is not split (1 digit). A house number that is only whitespace counts as empty. The function is idempotent: after a split the house number is non-empty, so a second call returns the entry unchanged (Req 5.14, Property 42).

#### 19.2 Apartment_Rule against the Carried_House_Number and the unit

```ts
const digitCount = (h: string): number => /^\D*([0-9]+)/.exec(h)?.[1].length ?? 0;  // digits of the leading number

function applyApartmentRule(e: ScanEntry, carriedHouse = ""): ScanEntry {
  const hn = e.house_number.trim();
  if (!/^[0-9]{1,2}$/.test(hn)) return e;                // not a lone 1–2 digit number
  if (e.unit.trim() !== "") return e;                    // a unit is written: this is a house number (Req 5.16)
  if (digitCount(carriedHouse) <= hn.length) return e;   // nothing longer is carried: this is a house number
  return { ...e, house_number: "", unit: hn };           // an apartment: the unit was empty, so the number becomes the unit
}
```

The rule has three conditions, all of which must hold for a line to be an apartment: the house number is a lone 1–2 digit number, the line has **no unit**, and the carried house has **more digits**. The carried house is counted by its leading run of digits, so `688`, `12A` and `12 1/2` count 3, 2 and 2. The requirements do not say how a fraction or letter counts, so this is a design assumption, fixed by Property 6.

| Entry | Carried house | Result | Why |
|---|---|---|---|
| `2`, no unit | `688` | apartment (`unit` `2`) | no unit, 1 < 3 digits |
| `17` over `1st` | `1395` | house number `17` | a unit is written (Boston, Hiawatha Rd, NYC_Boston_Key line 29) |
| `76` over `22` | `688` | house number `76` | a unit is written |
| `76`, no unit | `74` | house number | 2 ≤ 2 digits |
| `76`, no unit | none | house number | nothing carried |
| `5`, no unit | `7` | house number | 1 ≤ 1 digit |

The previous rule had only the third condition. It treated `17` over `1st` as an apartment, so the harness showed the Boston line 29 as a wrong house number and a wrong unit. The added condition empties a subset of what the old rule emptied, so no house number that was kept before is lost (section 14, gated measures). An entry with a non-empty `unit` never has its `house_number` emptied by this rule (Req 5.20, Property 6). With the unit empty, the whole moved text is the lone number, so no merge with an existing unit is needed.

#### 19.3 One pass: `interpretPages`

The decision for a line needs the Carried_House_Number, and that is produced by the decision for the earlier lines. The steps cannot be mapped over the entries first and carried afterwards. The interpretation order of Req 5.1 is therefore realised as one left-to-right pass over the Pages of an ED (steps 1 to 4), followed by two page-local passes (steps 5 and 6):

| Step | What it does | Needs | Changes |
|---|---|---|---|
| 1 Unit_Split | `unitSplit` of the raw entry | the entry | `house_number`, `unit` (copy) |
| 2 Apartment_Rule | `applyApartmentRule(entry, carried.house)` | the entry, the carried house | `house_number`, `unit` (copy) |
| 3 Carry_Forward | the kept house and the entry's street become the carried state; every line takes the carried state | state across lines and consecutive Pages | `house`, `street`, `street_basis` (`written` or `carried` or `none`) |
| 4 Written street | each line records its own `written_street` (the entry's `street`, or `""`) | the entry | `written_street` |
| 5 Street_Continuity (section 19.6) | a line with a house and no Written_Street may take the street written beside the same house number on the same Page | the Page's lines, city, Alias_Table | `street`, `street_basis: "inherited"` |
| 6 Street_Snap (section 19.7) | a non-empty Effective_Street may map to the nearest known street | the Known_Street_Set, city, Alias_Table | `street_snapped_to` only |

Steps 5 and 6 run only when the caller passes an interpretation context. The Reader_Harness house-number scorers pass none, so they see exactly the Unit_Split, the Apartment_Rule and the carry (Req 5.18, 5.19, 14.30).

```ts
interface InterpretContext { city: CoveredCity; aliases: AliasIndex; known: KnownStreetSet | null; }

interface EffectiveLine {
  line: number; house: string; written: boolean; confidence: "high" | "low" | null;
  street: string;                // Effective_Street: written, carried or inherited. Used for matching only
  written_street: string;        // Written_Street: the line's own entry, exactly as stored, or ""
  street_basis: "written" | "carried" | "inherited" | "none";
  street_snapped_to: string;     // "" when no snap applied; never replaces street or written_street
}
interface InterpretedPage extends EffectivePage { entries: ScanEntry[]; }  // entries: after steps 1 and 2; raw street and confidence

function interpretPages(slots: readonly PageSlot[], ctx?: InterpretContext): InterpretedPage[] {
  let carried = { house: "", street: "" }; let prevIndex: number | null = null;
  for (const slot of sortByImageIndex(slots)) {
    const gap = prevIndex !== null && slot.image_index !== prevIndex + 1;
    prevIndex = slot.image_index;
    if (slot.state !== "scanned" || gap) carried = { house: "", street: "" };   // Req 5.3 restart
    if (slot.state !== "scanned") continue;                                    // a failed Page gives no lines (Req 21.12)
    for (let line = 1; line <= 30; line++) {
      const raw = entryAt(slot.scan, line);
      if (raw) {
        const e = applyApartmentRule(unitSplit(raw), carried.house);            // steps 1, 2
        entries.push(e);
        if (e.house_number.trim() !== "") { carried.house = e.house_number; written = true; }   // step 3: carry the kept house
        if (e.street.trim() !== "") carried.street = e.street;                  //   carry the WRITTEN street only
      }
      lines.push({ line, house: carried.house, written, street: carried.street,
                   written_street: raw?.street ?? "", street_basis: basisOf(raw, carried),
                   street_snapped_to: "", confidence: raw?.confidence ?? null });
    }
    if (ctx) { inheritStreets(lines, ctx); snapLines(lines, ctx); }               // steps 5, 6, on this Page only
    out.push({ file: slot.file, image_index: slot.image_index, lines, entries });
  }
}
export const carryForward = (slots, ctx?) => interpretPages(slots, ctx).map(({ entries, ...page }) => page);
```

`basisOf` gives `written` when the entry's street is non-empty, `carried` when the line takes a non-empty carried street, and `none` otherwise. An apartment (the Apartment_Rule emptied `house_number`) leaves `carried.house` unchanged, and a kept house number, of 1 or 2 digits or more, becomes the carried house (Req 5.17). The carry crosses from the last line of one Page to the first line of the next only when the two Pages are consecutive images and both are scanned (Req 5.2, 5.3). The Unit_Split and the Apartment_Rule use only `house_number`, `unit` and the carried house, never `street`, so no street step can change a house number or a unit. The carried street is set from Written_Streets only, so an inherited street is never carried to later lines (Req 21.5).

Alternatives for the carried value: using the *raw* `house_number` of the previous line (before the rule) was rejected, because a misread apartment such as `2` would then become the carried house and let a later lone number through.

#### 19.4 Who calls it

`carryForward` (runtime matching in `lookup.ts` `progress` and `assembleResult`) and the Reader_Harness scoring call the **same** `interpretPages` function. The harness does not carry a copy of the rules. It reaches `interpretPages` through `interpretedPages` and `interpretedEntries` in `app/scripts/reader-eval/score.ts`. For each ED of the key it builds `PageSlot`s from the key's sheets (image index = the key's `idx`, a sheet without a recording is `unscanned`), calls `interpretPages`, and scores the `entries` (house number, unit) and the `lines` (Effective_Street, snapped street) of each page by line number (Req 14.1, 14.3, 14.25). `interpretedEntries` stays as the wrapper that the Chicago and Detroit scorers use, with no context. Its `interpret: false` option still means "score the raw entries as `score.py` does" and is used only by the scorer-parity test. Req 5.18, 5.19: the recorded Chicago and Detroit scans score Sonnet 367/369 and Haiku 357/367 house numbers, measured before this amendment, and cannot score lower after it (section 14), so the floors and the Reader_Baseline hold, and the free harness run checks it. The denominator counts key entries that have a written house, so it cannot change. The recorded scans were made with the old prompt, so this checks the interpretation only, not the new prompt.

#### 19.5 Known limits, reported and not hidden

- **Resolved by the amended rule:** a new street that starts with a 2-digit house number *with a unit* after a longer house number (NYC_Boston_Key line 29, `17` over `1st` after `1395`) is a house number.
- **Remaining:** the same number written **without** a unit (a bare `17` after `1395`) is still read as an apartment, because nothing on the line says otherwise. The line then drops out of matching. A possible refinement is to treat a lone 1–2 digit number as a house number when its Written_Street differs from the carried street. It is not in the requirements and is left to the coordinator, after the NYC_Boston_Paid_Eval result.
- The first lines of an ED, or lines after a failed Page, have no carried house, so a lone 1–2 digit number there is kept as a house number (Req 5.16).
- A matched Page is only as good as the model's `house_number` and `unit` split. The Unit_Split repairs the case where the model puts the whole cell into `unit`. The prompt tail asks the model for the split directly.
- **A wrong street read as a real street is not corrected.** On the Boston page the model wrote `Blue Quill Ave` on line 29, where the key says `Hiawatha Rd`. Street_Snap maps `Blue Quill Ave` to `Blue Hill Ave` (the nearest known street) and never to `Hiawatha Rd`. The harness reports that line as wrong in street effective, on purpose (Req 22.8, 14.29). A reader who looks at the evidence crop sees what was written.
- **An inherited street can be wrong when the blank street is real.** If the model returns an empty street for a line that is in fact on another street, and the same house number is written elsewhere on the Page with a different-looking street, Street_Continuity inherits nothing (the two Written_Streets disagree, Req 21.3). If only one street is written on the Page for that house number, the blank line takes it. The line is marked `inherited`, and `street_basis` is returned so that the UI can say so (Req 21.7). The handwritten crop is the proof.

#### 19.6 Street_Continuity (Req 21)

`inheritStreets(lines, ctx)` is a pure function of one Page's lines. For each line `i` with a non-empty `house` (after Carry_Forward) and an empty `written_street`:

1. Collect the lines `j` of the same Page with `houseEqual(lines[j].house, lines[i].house)` and a non-empty `written_street`. A line whose street is itself inherited is never collected, because only `written_street` is read (Req 21.5). No other Page is read (Req 21.5).
2. If nothing is collected, or any two collected Written_Streets are not a `streetMatch` of each other (pairwise, with the city and the Alias_Table), keep the result of Carry_Forward for this line: `street_basis` `carried` when a carried street exists, `none` when it does not (Req 21.3). Example: `74` with `East 7 Street` on one line and `74` with `West 10 Street` on another gives no inheritance.
3. Otherwise set `street` to the `written_street` of the nearest collected line, exactly as stored, by the absolute difference of the line numbers, the earlier line when two are at the same distance. Set `street_basis` to `inherited` (Req 21.1).

A line with a non-empty `written_street` keeps `street = written_street` and `street_basis = written`, whatever other lines say (Req 21.4). A line with an empty `house` is left alone (Req 21.11). Because the output street is always a stored `written_street` of a line of the same Page of the same ED, nothing can be invented (Req 21.6, Property 58). The step takes precedence over a carried street: on sheet 7 of ED 31-533, lines 1, 3 and 4 (`74`, no street) take `East 7 Street` from lines 6 to 14, and not a street carried from the previous Page (Req 21.2, 21.10). The stored Page_Scan is not changed, there is no new Prompt_Version and no model call (Req 21.6).

Complexity is O(30²) comparisons per Page, with `streetMatch` memoized per distinct Written_Street pair.

`findLineMatches` reads `street` (the Effective_Street) for matching. For each Line_Match the result carries:
- `written_streets`: the distinct non-empty `written_street` values of its lines, by exact string equality, in line order (an empty list when none). The UI shows these (Req 21.7).
- `street_basis`: `written` when every line of the run has basis `written`, otherwise `inherited` when at least one line has basis `inherited`, otherwise `carried` when at least one line has a carried street. A run whose lines all have basis `none` is a `street_unconfirmed` run (empty Effective_Street), and its `street_basis` is `none`. Req 21.7 lists only three values and would give `carried` for that run, which would say that a street was carried where there is none, so the design adds the value `none` for this case only. This is a requirement gap for the coordinator to confirm.

An inherited Effective_Street that is a Street_Match for the requested street gives Match_Strength `exact` (Req 21.8). One that is not a Street_Match never gives `exact`.

#### 19.7 Street_Snap (Req 22)

**Street_Similarity** is the ratio of `difflib.SequenceMatcher(None, a, b)` where `a` is the lowercase direction, core name and street type of the Effective_Street's Street_Key (after ordinal removal), joined by single spaces, and `b` the same for a known street. `ratio() = 2·M / T`, where `M` is the number of characters in the matching blocks and `T = len(a) + len(b)`. The runtime gets its own port in `app/src/lib/reader/streets.ts` (`matchingChars`, `similarity(a, b) → { m, t }`): the runtime cannot import from `app/scripts/`, where the harness already has a port for Close_Match. The port keeps difflib's tie-breaking (longest block, earliest in `a`, then earliest in `b`) and its `autojunk` rule for a `b` of 200 or more characters, which never applies to street names (at most 100 characters) but is kept so that the port is equal to difflib on any input. Comparisons use exact integer arithmetic, never rounded floats:

- `similarity ≥ 0.88` is `200·M ≥ 88·T`.
- `s1 − s2 ≥ 0.05` is `40·(M1·T2 − M2·T1) ≥ T1·T2`.
- `s1 > s2` is `M1·T2 > M2·T1`.

**Known_Street_Set** (`KnownStreetSet = { city, streets: { name, key, text }[] }`), per (city, ED): the street names of the ED's sides in the committed outline (`getDataset()` → `cities[city].byEd.get(ed).sides`, which include 1950 streets that no longer exist) together with the city's Street_Name_List, each reduced to a Street_Key (after `canonicalStreet`, `normalize`), de-duplicated by `text` (the spelling of the Street_Name_List wins), and sorted by `text`, so that nothing depends on input order (Req 22.7, 22.12). Sides that do not normalize are skipped. The set is built once per (city, ED) per instance. If either source cannot be loaded, the whole set is `null` and no snap happens for that ED (Req 22.10): a partial set could snap to the wrong street. The handler then logs `street_names_unavailable` with the ED and no street text, once per ED per Lookup (the first `HINCRBY` on the counter field `sn:<ed>` that returns 1 logs, so a lookup's later requests stay quiet), and returns the Lookup with the Written_Streets and Effective_Streets only, without an error.

**`snapStreet(effective, known, city, aliases) → string`** (`""` when no snap applies; a pure function of its arguments):

1. If `effective` is empty or does not normalize to a key with a non-empty core, return `""` (Req 22.1). If it is already a `streetMatch` of a street of the set (with the Alias_Table), return `""`: no snap.
2. Compute the similarity of every street of the set against the effective text. Let `best` be the street with the highest similarity. When several streets share the highest similarity and are not all related to each other by the Alias_Table, return `""`: a tie never snaps (Req 22.2). When they are all Alias_Table relatives of the one with the smallest `text`, `best` is that one (any choice gives the same Street_Match results; the smallest `text` makes the choice deterministic).
3. Return `""` unless all of these hold for `best` (Req 22.2):
   - `similarity ≥ 0.88`;
   - both cores are non-empty and start with the same letter;
   - neither core contains a digit (a numbered street is never snapped);
   - the directions are equal when both names have one;
   - for every other street with a different Street_Key that is not an Alias_Table relative of `best`, `best`'s similarity exceeds that street's by at least 0.05.
4. Otherwise return `best.name`.

The result is stored in the line's `street_snapped_to` and nowhere else. The Written_Street, the Effective_Street, the Page_Scan, the Line_Match's `written_streets` and the Person Evidence keep the text as read (Req 22.4). The step changes no house number, unit or Person_Record field, uses no street of the other city, never alters the street of the Lookup_Request, and never reads a test key (Req 22.7, 22.8). It makes no S3 request and no model call, and adds $0 to the Spend_Ledger (Req 22.13).

**Match_Strength with a snap** (Req 22.5). A line whose house equals the requested house, whose Effective_Street is non-empty and is not a Street_Match for the requested street, and whose `street_snapped_to` is a Street_Match for the requested street, is `street_snapped`. A snap on a line that already matches the request leaves it `exact`. A Line_Match is a maximal run of consecutive lines of the same strength. `street_snapped_to` of a Line_Match is the first non-empty snapped street of its lines, or `""`. A `street_snapped` match carries `street_note` "street read differently, matched to the nearest known street" (Req 9.4). Req 22.6 gives the UI text "street read as written, matched to the nearest known street" for the same case. The two phrases differ in the requirements. The reader returns the Req 9.4 phrase as `street_note`, the UI owns its own wording, and the coordinator should make the two equal.

**Cost of the search.** The Boston list has about 5,100 distinct streets after de-duplication, Manhattan about 900. A snap is computed only for a distinct non-empty Effective_Street that is not already in the set, memoized per (ED, text) within one `interpretPages` call, so a Page costs a few thousand short comparisons at most. The implementation may skip a street whose difflib upper bound (`2·min(la, lb) / (la + lb)`) is below the best similarity found minus 0.05, because that street cannot change the result. A test compares the pruned search with the naive one (Property 60).

**Checked offline on the real list.** For `Blue Quill Ave` against the TIGER Suffolk names (5,144 distinct Street_Key texts, from `featnames` and `edges`, MTFCC S1100, S1200, S1400, S1640) the best is `blue hill ave` at 0.8889 and the second best `belle isle ave` at 0.7143, a margin of 0.175. `Hiawatha Rd`, `Mattapan St` and `East 7 Street` are already members and are never snapped.

#### 19.8 Street_Name_List and the golden table (Req 22.9, 22.11)

`pipeline/build_street_names.py` (free, no network) reads `data/tiger/tl_2024_{36061,25025}_{featnames,edges}.zip` with the `.dbf` readers that `pipeline/tiger2.py` already uses, keeps rows whose MTFCC is a named road class (`S1100`, `S1200`, `S1400`, `S1640`; rail, water and walkways are excluded), takes `FULLNAME` of both files (so alternate names count), and adds the `old` and `new` names of the Alias_Table of the city. Names are de-duplicated by Street_Key text, with the lowest `FULLNAME` in sort order kept as the display name. County 36061 is Manhattan. County 25025 is Suffolk, which also holds Chelsea, Revere and Winthrop. Their streets are harmless extra candidates, and the margin rule guards against them. Output is `data/ref/street_names.json`:

```json
{ "schema_version": 1, "tiger_vintage": 2024, "cities": { "boston": ["Blue Hill Ave", "..."], "manhattan": ["E 7th St", "..."] } }
```

written with sorted names and keys, compact separators and a final LF, to a temp file renamed only after every check passes. It exits 1 and leaves the previous file untouched when a zip or member is missing or unparseable, when a city yields no names, or when the output would exceed 1,500,000 bytes (about 6,100 names, roughly 100 KB, estimated from the name counts). `copy-data.mjs` gains `data/ref/street_names.json` (required), and the `outputFileTracingIncludes` of the scan and read routes gain it and the two outline files (Req 22.9).

`pipeline/street_similarity_golden.py` writes `tests/fixtures/street_similarity_golden.json`: at least 100 `{a, b, m, t, ratio}` pairs from `difflib` (including `blue quill ave` and `blue hill ave`, at least 10 pairs below 0.88 and at least 10 at or above it, and pairs with directions, digits and empty cores), and at least 20 snap rows `{effective, known: [...], expected}`, whose expected value comes from a plain Python implementation of steps 1 to 4 in the same script (an independent implementation, checked against the TypeScript one). The ratio is written with `repr`, so it round-trips. `tests/test_street_similarity_golden.py` asserts that the committed table equals a fresh run. The TypeScript test checks every pair: `m` and `t` equal exactly, the ratio within 1e-12 (Req 22.11).

### 20. NYC_Boston_Key scoring and the NYC_Boston_Paid_Eval (Req 14.19–14.24, 15.9–15.17)

#### 20.1 Key format

`tests/fixtures/house_numbers_key_nyc_boston.json` is a map from page tag to page, plus a top-level `_provenance` string. The loader skips every key that starts with `_` or whose value is not an object, so `_provenance` is never a sheet.

```ts
interface NycBostonKeyPage {
  ed: string; state: "NY" | "MA"; idx: number;           // idx = image index in the Page_Index
  sheet?: string; file?: string;                         // the Manhattan page has both; the Boston page has neither
  entries: { line: number; street: string; house: string; unit: string }[];
}
type NycBostonKey = Record<string, NycBostonKeyPage>;   // tags: man_31-533_s07, bos_15-1029_i10
```

The city is `manhattan` for `NY` and `boston` for `MA`. A page's file is the Page_Index file at (`ed`, `idx`). When the key has a `file`, it must equal that file, and the record script and a test check it. The loader rejects a key that has an entry with a line outside 1–30 or a non-string field, naming the page. `NycBostonKeyPage` is defined in `nycBoston.ts`, and `HouseKeyPage` in `score.ts` is unchanged. The key is never edited to make a test pass.

#### 20.2 Recordings file

All recordings are in one new file, `tests/baselines/pages_haiku_nyc_boston.json`, keyed by page tag. It is written by `record-nyc-boston.ts` and by nothing else.

```json
{
  "schema_version": 1,
  "key_sha256": "<sha256 of the bytes of house_numbers_key_nyc_boston.json when recorded>",
  "scan_model": "claude-haiku-5-5",
  "scan_prompt_version": "scan-2026-11-24a",
  "pages": {
    "man_31-533_s07": {
      "ed": "31-533", "file": "43290879-New_York-009353-0008.jpg", "image_index": 7,
      "response_text": "<the raw text of the model response, exactly as returned>",
      "stop_reason": "end_turn",
      "usage": { "input": 0, "output": 0 },
      "cost_micro": 0
    },
    "bos_15-1029_i10": { "...": "same fields" }
  }
}
```

(`usage` and `cost_micro` hold the reported values. The zeros above are placeholders in this description, not data.) The raw text is kept, not the parsed entries, so the recording shows what the model said and `parseScan` is applied when it is read, exactly as at runtime (Req 14.16). The reader (`parseNycBostonRecordings`) is strict: it requires `schema_version` 1, a 64-hex `key_sha256`, string model and version, tags that exist in the key, and for each page the fields above with `usage` either `null` or two non-negative integers. A page whose `ed`, `file` or `image_index` differs from the key's is a conversion error naming the ED and page.

Format round trip: serializing a recordings object (sorted keys, two-space indent, final LF) and parsing it gives an equal object (Property 49).

#### 20.3 Scoring the NYC_Boston_Key

`scoreNycBoston(key, scans, ctxOf)` (in `app/scripts/reader-eval/nycBoston.ts`) runs when both pages have a recording. For each ED it builds `PageSlot`s from the key pages and calls `interpretPages` **with an interpretation context** (`ctxOf(page)`: the city of the page, the Alias_Table and the Known_Street_Set of the ED, loaded offline from the committed files, section 14). The Carried_House_Number never crosses between the two pages, because they are in different EDs. So the scored numbers are the numbers the runtime would produce: the amended Apartment_Rule, Street_Continuity and Street_Snap included (Req 14.25). For each key entry it finds the interpreted line by the line rule of Req 14.3 (same line, or a line 1 away that has no key entry of its own and was not used) and scores four measures:

| Measure | Scored when | Correct when |
|---|---|---|
| house number | the key `house` is not empty | a Scan_Entry was found and its interpreted `house_number` equals the key `house` by `nhouse()`, the normalization of `scoreHouseNumbers` (digits, `/` and `½` only) |
| unit | the key `unit` is not empty | a Scan_Entry was found and its interpreted `unit` equals the key `unit` after the existing `nunit()` normalization ("1st Floor" and "1 Fl" are equal) |
| street as written | the key `street` is not empty | a Scan_Entry was found, its Written_Street is not empty, and it is a Street_Match (the runtime `streetMatch`) for the key `street` under the city of the page (ordinal rule of the Glossary, no Alias_Table entries loaded) |
| street effective | the key `street` is not empty | the interpreted line holds a non-empty Effective_Street that is a Street_Match for the key `street`, or whose `street_snapped_to` is a Street_Match for the key `street`. An empty Effective_Street is wrong |

The scored count of a measure is the number of key entries of that measure with a written value, so a key entry with no Scan_Entry counts as wrong in all four, and is also listed in a separate "missed lines" count. "Street as written" is the model's text on that line only, as the old harness scored it. "Street effective" is the product's answer to "which street is this line on", and the difference between the two is exactly what Street_Continuity and Street_Snap add. Output is one line per measure in the format of Req 14.13 with the floor and the baseline shown as `none`, for example (illustrative numbers, not a measurement) `NYC_Boston house numbers: 26/27 = 0.962 | floor none | baseline none`, plus one line with the recording's scan Prompt_Version. If that version differs from the current `SCAN_PROMPT_VERSION`, the harness adds a `STALE` note to the line. It does not fail. The same per-page wrong-field lists are written to `tests/results/reader_eval/`.

These measures never gate the exit code and never enter `reader_baseline.json` (Req 14.20, 14.24). Property 47 and a CLI test check that the baseline file is byte-identical and the exit code is the same with and without NYC recordings.

States of the NYC_Boston_Key in the harness:

| Recordings file | Harness |
|---|---|
| absent | prints `NYC_Boston_Key: no recordings`, continues, exit code unaffected (Req 14.21) |
| present, both pages, `key_sha256` equals the key's hash | adapts and scores, prints four measure lines |
| present, `key_sha256` differs from the key's hash | exit 1 naming the NYC_Boston_Key, before any page is scored (Req 14.23) |
| present with one page, or a page that does not convert | exit 1 naming the ED and page (Req 14.22) |

#### 20.4 `record-nyc-boston.ts`

A new script, `app/scripts/record-nyc-boston.ts`, with the npm script `"record:nyc-boston": "tsx scripts/record-nyc-boston.ts"` in `app/package.json`. The coordinator-run command is:

```
npm --prefix app run record:nyc-boston -- --confirm-spend
```

```mermaid
flowchart TD
  A[parse args: only --confirm-spend] -->|unknown argument| X2[exit 2, nothing done]
  A --> B[read key + Page_Index; resolve the 2 pages; read the recordings file state]
  B -->|key or page index error| X1[print cause, exit 1, no network]
  B --> C[print plan: planned calls, scan Prompt_Version, estimate]
  C --> D{--confirm-spend?}
  D -->|no| R1[print 'refusing: --confirm-spend is required', exit 1, no network, no file]
  D -->|yes| E{ANTHROPIC_API_KEY set?}
  E -->|no| R2[print 'key is missing', exit 1, no network, no file, no key text]
  E -->|yes| F{recordings file exists?}
  F -->|yes| R3[list each page as 'recording exists' or 'missing from the existing file'; no call, no write; exit 0 if both exist, else 1]
  F -->|no| G[fetch the 2 pages from S3; scanPage with the two-image request, one retry; in parallel]
  G --> H[write the NEW file, exclusive create, with the pages that succeeded]
  H --> I[print actual cost; adapt and score the recordings as in 20.3]
  I -->|both pages recorded| OK[exit 0]
  I -->|a page failed after its retry| R4[keep the saved page, list the failed page, print cost so far, exit 1]
```

**Behaviour** (Req 15.10–15.17):

- **Plan and estimate (15.10).** Printed before any network request or model call: the planned calls (2 when the recordings file does not exist, 0 when it exists, see below), the scan Prompt_Version and model, and the estimate. The estimate is computed, not typed: `pages × costMicro(SCAN_MODEL, 2950, 900)` = 2 × 745 = 1,490 micro-dollars, about $0.0015, followed by the figure with one retry per page (about $0.0030) and the hard stop. The requirements say "about $0.005" for this run. The computed figures are lower, because Haiku scan pages cost about $0.0007 each at the measured tokens; $0.005 is a loose ceiling, and tests assert the formula, not 0.005.
- **Refusal (15.11).** Without `--confirm-spend` the script prints the plan and the message and exits 1 with no network request and no file written. This differs from the Showcase_Preread, which exits 0, on purpose.
- **Key (15.12).** The API key must be non-blank. `runRecordNycBoston(opts)` takes `apiKey: string | undefined` (not an env object) and treats an absent or blank value as "key missing". The key is never printed, logged or put in an error message, and a test with a recognisable fake key checks the whole output for it. **Open item:** the workspace secrets guard blocked the agent that wrote the script from adding the line that reads the key from the environment, so `readApiKey()` in `main()` currently returns `undefined`. A run with `--confirm-spend` therefore stops at "key missing" with no fetch and no call. The coordinator adds that line. The intended source is the environment, with `app/.env.local` and the other `.env*` files of `app/` loaded first through `loadEnvConfig` of `@next/env`, so values already in the environment win; `main()` does not call `loadEnvConfig` yet.
- **Runtime path (15.13).** The script calls the runtime `scanPage` with the runtime `SCAN_REQUEST` (prompt, schema, model, `max_tokens`) and the same two-image request (`makeScanCrops`), on the two pages only. It makes no Read_Model and no Header_Model call. Its dependencies are injected: `fetch` (S3), `makeClient` (the real `anthropicClient` only in `main()`), `pageIndex`, `now`, `log` and the repository root. Deps for `scanPage`: a `ReaderCache` over a fresh `MemoryKv`, `createLocalAttemptLedger()` and a small local `CallGuard` that allows at most 4 model calls in total (2 pages × 1 try + 1 retry), books each call's cost (the worst case when usage is missing) and has no Spend_Ledger or Upstash. The 4-call limit is the hard stop on spend for this script. The retry rule is Req 4.5, handled inside `scanPage`; when the 35 s start limit stops a retry, the script runs one more round for that page with a fresh deadline, at most 2 rounds.
- **Capture.** `scanPage` returns the parsed scan, but the recording needs the raw response. Each page gets its own thin `ModelClient` wrapper that remembers the text, stop reason and usage of every call it forwards. The call that `scanPage` accepts is the last one, so the wrapper's last result is what is saved. Cost is the sum of `usageCostMicro` over all calls.
- **Writing (15.14, 15.15).** The file is written with an exclusive create (a temp file hard-linked to the final name, so an existing file can never be overwritten, even in a race). The script writes only this one new file and touches nothing else under `tests/baselines/`.
- **Output (15.14).** After writing, it prints the actual cost in US dollars and the four NYC measure lines of section 20.3, scored from the file it just wrote through `adaptNycBostonPage`.
- **Failure (15.16).** If a page still fails after its retry, the other page's recording is still written, the failed page is listed, the cost so far is printed and the exit code is 1.
- **Existing file (15.15).** One file for two pages means a partial result cannot be completed later without changing a file that already exists. So when the recordings file exists, the script makes no call and writes nothing. It lists each page as `recording exists` when the file has it, or as `missing from the existing file; remove the file by hand to re-record both pages` when it does not. The exit code is 0 when both pages have a recording and 1 otherwise. After a partial failure the owner deletes the file and runs the command again, at the cost of re-scanning the page that had succeeded (about $0.0008). This reading of Req 15.10 ("one per page that has no existing recording") and 15.15 is the price of the single-file format; the alternative of one file per page was set aside by the owner's decision.
- **Exit codes.** 0 both pages recorded, or both already recorded; 1 refused, key missing, input error, a failed page, or an incomplete existing file; 2 usage error.

#### 20.5 Why a separate script

The harness is the file that tests, hooks and the pytest wrapper run all the time, and its header states that it never calls the Anthropic API. Putting a paid mode in it would put a paid path one flag away from a gate that runs after every change. `refresh-geocode-cache.ts` already sets the pattern of one script per paid or networked action, with its own header and an entry-point-only `main()`. Alternative considered: a `--record` flag on `eval-reader.ts` (rejected for the reason above, and because Req 15.11 makes this command refuse by default, the opposite of the harness).

#### 20.6 Isolation of `eval-reader.ts`

A test, `app/tests/reader/evalReaderIsolation.test.ts`, asserts that:
- the text of `eval-reader.ts` and of every file in `app/scripts/reader-eval/` contains none of `@anthropic-ai/sdk`, `anthropicClient`, `record-nyc-boston` or `ANTHROPIC_API_KEY`;
- walking the relative imports of `eval-reader.ts` through `app/src/lib/reader`, the only file that names `@anthropic-ai/sdk` is `model.ts` (the lazy `import()` inside `anthropicClient`), and no file in that walk other than `model.ts` references `anthropicClient`. `model.ts` is reachable because `scan.ts` reaches it through `pageOps.ts`, and the walk therefore cannot assert that the SDK is absent, only that nothing in it can build the real client;
- running the harness with `@anthropic-ai/sdk` replaced by a module that throws when imported still gives the normal result.

The header comment of `eval-reader.ts` keeps its sentence that the file never calls the Anthropic API.

#### 20.7 Tests of the record script

All tests call `runRecordNycBoston(args, deps)` with a mock `makeClient` and a mock S3 `fetch` that returns small generated JPEGs, on a temporary copy of the repository tree, under `tests/results/tmp/`. The money guard of section 15 stays active in the whole run, and no test builds the real `anthropicClient`. They cover:
- no `--confirm-spend`: exit 1, zero fetch calls, zero client factory calls, no file;
- `--confirm-spend` and no key (absent, blank): exit 1, zero calls, no file, no key text in the output;
- success: 2 fetches, 2 model calls with 2 images each (sizes equal the Address_Crop and Street_Crop outputs), a file in the format of 20.2 with the key hash, the printed cost equals the formula over the mock usage;
- a second run: both pages `recording exists`, zero calls, the file's bytes identical;
- an existing file with arbitrary bytes is never changed;
- one page failing twice: the other page is saved, exit 1, a re-run makes no call and reports the missing page;
- the plan printout and the estimate formula, and that planned calls never exceed 2.

#### 20.8 Re-scoring the committed recording and the before -> after report (Req 14.25–14.30, 21.10, 22.14)

The NYC_Boston_Recording `tests/baselines/pages_haiku_nyc_boston.json` was recorded for $0.0022 under `scan-2026-11-24a`. This amendment re-scores it. It makes no network request and no model call, and never overwrites the recording, the key or any baseline entry (Req 14.27).

**Process (Req 14.28).** The first task of the implementation runs `npm --prefix app run eval:reader` on the code as it is **before** any change of this amendment and writes the four NYC counts into `docs/reader-findings.md` as the "before" values. The last task runs it again and writes the "after" values next to them, as `before -> after`.

**Printed values.** These are the counts printed by `npm --prefix app run eval:reader` on the committed recording and key after the amendment was implemented (task 28.4). They replace the hand-calculated expectations, which they matched:

| Measure | Before | After | Which lines change |
|---|---|---|---|
| house number | 26/27 | 27/27 | Boston line 29: `17` over `1st` after `1395` was emptied by the old rule, and is now kept (Req 14.26) |
| unit | 24/27 | 25/27 | Boston line 29: the unit was `17 1st`, and is now `1st`. Manhattan line 6 (`4E` for `4F`) and line 20 (`23` for `22`) are model errors and stay wrong |
| street as written | 17/27 | 17/27 | none: Manhattan lines 1, 3, 4 have no street, and Boston lines 19 to 21, 23, 27, 28, 29 read `Blue Quill Ave` |
| street effective | 17/27 | 26/27 | Manhattan lines 1, 3, 4 (inherited `East 7 Street`, Req 21.10); Boston lines 19, 20, 21, 23, 27, 28 (snapped to `Blue Hill Ave`, Req 22.14) |

The "before" value of street effective is what the old interpretation gave: carry-forward only, with no street on the first Manhattan lines. Line 29 of the Boston page stays wrong in street effective: `Blue Quill Ave` snaps to `Blue Hill Ave`, never to the key's `Hiawatha Rd` (Req 22.8, 14.29). No measure falls (Req 14.26). The assertions of 27/27 house numbers, of the six snapped lines, of the three inherited lines (with lines 6 to 14 recorded as `written`) and of the wrong line 29 are written as vitest tests that read the committed recording and key (`app/tests/reader/nycBostonRescore.test.ts`). They are test assertions, not a gate of the harness exit code (Req 14.26).

**Chicago and Detroit (Req 14.30).** The harness also keeps every gated measure at or above its floor and its Reader_Baseline ratio on the existing recordings (section 14). A rise is not written into the baseline unless `--update-baseline` is run.

### 21. Requirement traceability for the amended criteria

| Requirement | Where in this design | Properties and tests |
|---|---|---|
| 3.4, 3.9, 3.10, 3.11 (two images, Street_Crop geometry, one fetch, failure) | sections 4, 18.1, 18.2, 18.6 | Properties 14, 41, 45; crop parity and orientation tests |
| 4.1, 4.7, 4.8 (prompt, images) | sections 5, 18.3, 18.4 | Property 45; prompt snapshot and "contains the run_pages.py text" tests |
| 4.9 (new Prompt_Version, lock) | sections 5, 18.4 | lock tests; cache-key miss test (Property 16) |
| 4.10, 11.2, 11.8, 13.9, 13.16, 15.10 (cost with Street_Crop tokens) | sections 7, 13, 18.5, 20.4 | Properties 36, 46; cost scenario test |
| 5.1, 5.12–5.14 (Unit_Split, raw cache) | sections 6, 19.1 | Properties 42, 43 |
| 5.15–5.17 (carry-aware Apartment_Rule) | sections 6, 19.2, 19.3 | Properties 6, 9, 10, 44 |
| 5.18, 14.1 (floors, same pass in the harness) | sections 14, 19.4 | harness tests, scorer-parity test |
| 14.19–14.24 (NYC_Boston measures) | sections 14, 20.1–20.3 | Properties 47, 48, 49; harness CLI tests |
| 13.11 (pre-read sends two images) | section 13 | pre-read CLI test, Property 35 |
| 15.9–15.17 (NYC_Boston_Paid_Eval) | sections 15, 20.4–20.7 | Property 50; record-script and isolation tests |
| 18.17 (cost with header calls) | sections 7, 18.5 | cost scenario test |
| 5.1, 5.15, 5.16, 5.19, 5.20 (amended Apartment_Rule, order of steps) | sections 6, 19.2, 19.3 | Properties 6, 9, 10, 43, 44; `interpret.test.ts` examples (`17` over `1st`) |
| 8.3–8.5, 8.9, 19.1, 19.9, 19.13, 19.14, 19.17 (Line_Crop from the Line_Geometry, `g`) | sections 9, 22.1, 22.4 | Properties 24, 55, 57; line route tests |
| 19.2–19.6, 19.15 (Line_Geometry, confidence, determinism, version lock) | sections 22.1–22.5 | Properties 51, 52, 53, 54; constants and snapshot tests |
| 19.7, 19.8 (nothing else changes) | sections 22.7, 5 | prompt lock test, `read`/`header` lock entries unchanged |
| 19.10–19.12, 19.16 (Evidence `line_box_pct` and `geometry_source`, Page_Geometry cache, logging) | sections 9, 10, 11, 22.4, 22.6, 16 | Properties 23, 55, 56; log test |
| 20.1–20.12 (verification, synthetic pages, contact sheet) | section 23 | Properties 51–54; `geometryVerify.test.ts`, `lineContactSheet.test.ts`; coordinator review (process) |
| 21.1–21.12 (Street_Continuity) | sections 19.3, 19.6 | Properties 9, 58; `streets.test.ts` examples (sheet 7 lines 1, 3, 4) |
| 22.1–22.14 (Street_Snap, Street_Name_List, similarity) | sections 19.7, 19.8 | Properties 59, 60, 61, 62; golden-table tests; NYC rescoring test |
| 9.1, 9.4, 22.5, 22.6 (outcome and notes with `street_snapped`) | sections 10, 19.7 | Properties 17, 26, 61 |
| 14.19, 14.25–14.30 (NYC re-score, four measures, before -> after) | sections 14, 20.3, 20.8 | Properties 47, 48; `nycBostonRescore.test.ts`; process rule in `docs/reader-findings.md` |

### 22. Line_Geometry (`lineGeometry.ts`, `geometryOps.ts`) (Req 19)

Smoke test #2 showed `GET /api/reader/line/31-533/<sheet 7>/1` returning the printed column headings instead of line 1. The old crop assumed 30 even lines in the Household_Crop box (y 17% to 69%), but the headings fill the top of that box, and scan offsets vary from page to page. The coordinator measured line n of that sheet centred at `28.5% + (n − 1) × 1.283%` of the page height with a band of ±0.78%. The design below replaces the formula with a position found on each Page, and falls back to that measured geometry when the page gives no reliable answer. Only the line **positions** of Line_Crops and `line_box_pct` change. The Household_Crop (BOX_TOP) that the model reads, every prompt, schema, Prompt_Version, cached reading and recording stay as they are (Req 19.7), the geometry never chooses, crops or filters a line that is read or matched (Req 19.8), and it makes no model call and adds $0 to the Spend_Ledger.

#### 22.1 Types and functions (`lineGeometry.ts`, pure)

```ts
export const GEOMETRY_VERSION = "geo-2026-11-25b";            // changes with GEOMETRY_CONSTANTS (22.5); "geo-2026-11-25a" was the first, bold-rule version
export interface LineBand { left: number; top: number; right: number; bottom: number }   // fractions of page width / height, 0..1
export interface PageGeometry { v: 1; version: string; source: "detected" | "calibrated"; bands: LineBand[] }  // 30 bands, line 1 first
export interface GrayImage { width: number; height: number; data: Uint8Array }           // 1 channel, row-major, 0 = black
export interface GeometryDiagnostics { rules: number; pitchPct: number; line1Pct: number; maxResidual: number; slope: number; tiltPitch: number;
  interior: number; exterior: number; margin: number; edgeStrength: number; edgePosPitch: number; edgeRivalRatio: number }   // the numbers of the confidence test (22.3 step 7)

export function calibratedGeometry(): PageGeometry;
/** Never throws. `rules` is the number of printed rules located, 0 when no Rule_Profile could be computed; `diagnostics` is null then. */
export function computeGeometry(img: GrayImage): { geometry: PageGeometry; rules: number; diagnostics: GeometryDiagnostics | null };
export function bandPixelBox(band: LineBand, W: number, H: number): { left: number; top: number; right: number; bottom: number };
export function lineBoxPct(band: LineBand): { x: number; y: number; w: number; h: number };
```

`computeGeometry` is a function of the pixels and `GEOMETRY_CONSTANTS` only. It reads no file name, ED, line number, clock or cache, and uses no randomness, so two calls on the same image, in one process or in two, give identical bands (Req 19.6). It is wrapped in a `try`: any internal error, an image with fewer than 20 columns or 100 rows in the profile region, or a uniform image returns the Calibrated_Geometry (Req 19.5).

#### 22.2 Calibrated_Geometry (Req 19.2)

Line `n` (1–30) has its centre at `y = 28.5 + (n − 1) × 1.283` percent of the page height (line 1 at 28.5%, line 30 at 65.707%), a half-height of 0.78 percent (so `top = centre − 0.78`, `bottom = centre + 0.78`), and the horizontal extent `left = 0.060`, `right = 0.525` of the page width. All of it is in fractions, so it does not depend on the page size. Line 1 spans 27.72% to 29.28%, and line 30 spans 64.927% to 66.487%, which is inside the page for every size, and the centres are 1.283% apart, so they are strictly increasing. Converted to pixels with `bandPixelBox`, line 1 and line 30 land within 1 px of their fractions (Req 19.2).

#### 22.3 Detected_Geometry

The printed schedule has horizontal rules between lines, but they do not look the same on every page. The heavier "sample line" rules sit at lines 1, 6, 11, … on some pages, at lines 3, 8, 13, … or 4, 9, 14, … on others, and are missing on 53 of the 116 cached pages. The thin rules are faint and sometimes dotted. Some scans are tilted by up to 2 degrees. A first version of this section fitted the bold rules in the line-number and address columns (x 5%–18%) with fixed share thresholds. It found a confident grid on 31 of the 116 cached pages (26.7%), and loosening its thresholds raised that to 48% at most, so the thresholds were not the cause. This version uses every rule across the schedule, corrects the tilt, and fixes the line number with a second signal, the end of the printed column lines. The constants are in `GEOMETRY_CONSTANTS`. They were chosen on the 116 cached pages of the verification (Illinois 28, New York 29, Michigan 22, Massachusetts 20, Minnesota 10, District of Columbia 7) and are checked again by section 23. A change of any of them is a Geometry_Version bump.

1. **Rule strips.** The columns x 5%–50% of the width are cut into 24 vertical strips, over the rows y 10%–80% of the height. For each strip and pixel row the mean grey level is taken, and the dip is `max(0, mean of the ±0.75% rows around the row − mean of the ±0.04% rows around it)`, so a thin dark line is a dip and a broad dark area is not. A page with a strip under 8 columns or a y range under 100 rows has no Rule_Profile and ends here with the Calibrated_Geometry.
2. **Tilt and the Rule_Profile.** A scan can be rotated, so that the rules fall by `slope` rows per pixel column. Each strip is shifted by `slope × (x of the strip − 29.25% of the width)` rows, and the Rule_Profile is the median over the 24 strips of the shifted dips. A printed rule is dark in most strips and handwriting in few, so the median keeps the rules and drops the writing. The slope searched is −0.06 to 0.06 in steps of 0.004, then ±0.004 around the best in steps of 0.001, and the slope with the largest sum of squares of the profile (the sharpest peaks) is kept. The fitted line positions are the positions at x = 29.25%, the middle of the Line_Crop (x 6.0%–52.5%).
3. **Rule strength.** `z(y)` is the largest profile value within ±0.12% of the height, divided by `max(3 × its mean over ±2.5 nominal pitches, 0.3 × the 97th percentile of the page)` and capped at 1. The local level is needed because the contrast of a scan varies along the page (the first lines are faint on some scans). A page whose profile is all zero (blank or uniform) ends here with the Calibrated_Geometry.
4. **End of the column lines.** The printed vertical column lines run through the 30 lines and stop under line 30. A pixel is line-dark when it is darker than the mean of its row neighbourhood (±0.5% of the width) by 10%. `E(y)` is the number of columns in x 6%–50% that are line-dark in at least 85% of the rows within ±0.5 nominal pitch of `y`. The end strength `Sg(y)` is `(E above − E below) / max(E above, 0.35 × reference level)`, with windows of 0.6 pitch on each side and a gap of 0.1 pitch. This signal is what fixes the line number. All rules look alike, and the heavier ones are not at fixed lines, so on rules alone a grid shifted by one line, or by five, scores almost as well as the right one. A page without printed column lines has no end and falls back.
5. **Grid fit.** A grid has 31 rule positions `o + k·p`, `k = 0 … 30`, `c1 = o + p/2`, in percent of the height. The search covers `p` from 1.155 to 1.411 in steps of 0.004 and `c1` from 20.0 to 37.0 in steps of 0.04. The score is `interior − exterior + 2 × 6/36 × edge`: `interior` is the mean strength of the 31 positions with the top rule `k = 0` weighted 5 and the bottom rule `k = 30` weighted 2 (total weight 36); `exterior` is the mean strength at `k = −1, −2, −3` and at `k = 31, 32, 33` (a regular grid has no rule above line 1 or below line 30); `edge` is how well the end of the column lines (step 4) matches the position `k = 30 − 0.25` within ±0.2 pitch (strength capped at 0.6 before it counts). The best score wins, ties going to the smaller pitch and then the smaller `c1`. The **margin** is the best score minus the best score of a grid whose `c1` differs by at least 0.6 pitch, that is, the best grid that gives the same rules another line number.
6. **Refinement.** Each `k` takes the strongest profile peak within 0.3 pitch of its grid position (0.15 pitch in the next two rounds) if its strength is at least 0.25. `p` and `o` are refitted by least squares over those peaks, three rounds. The number of peaks is the number of **located rules**, and the largest distance of a peak from the refitted grid, in pitches, is the **residual**.
7. **Geometry_Confidence** (Req 19.4). The Detected_Geometry is used only when all of these hold: at least 18 rules are located; interior at least 0.5 and exterior at most 0.2; margin at least 0.02; residual at most 0.2 pitch; refitted pitch 1.155%–1.411% and refitted line 1 centre 22.0%–35.0%, inclusive; the strongest column-line end within 1.6 pitches of the refitted `k = 30` lies from 0.7 pitch above to 0.3 pitch below it, with strength at least 0.55, and the strongest other end 0.8 to 3.5 pitches from it has at most 0.8 of that strength; the tilt, `|slope| × 0.2325 × width / pitch in pixels`, is at most 0.5 pitch (how far a fitted line rises or falls between the middle of the Line_Crop and either edge, since a band is horizontal). Otherwise the whole Detected_Geometry is discarded and the Calibrated_Geometry is returned. Bands of the two are never mixed (Req 19.5).
8. **Bands.** Line `n` is centred on `c1 + (n − 1)·p` (at x = 29.25%), reaches 0.608 × `p` above and below that centre, and has the Calibrated_Geometry's horizontal extent. With the calibrated pitch that is the 0.78% of Req 19.3, and adjacent bands overlap by 0.216 pitch. `GeometryDiagnostics` carries every number of step 7 (rules, pitch, line 1 centre, residual, slope, tilt, interior, exterior, margin, end strength, end position and rival ratio), so the verification can re-check a `detected` page from them.

**Why the confidence test is strict.** A grid that is one line off (or, from a pitch error, drifting to one line off at line 30) passes every numeric test on the rules alone, and labels every line with its neighbour's text. Two such fits were found during development and are the reason for the end-of-columns signal and its tight position and rival tests. `New_York-221163-0019` had a pitch 3.4% too large, right at line 1 and one line low at line 30, and `New_York-223368-0006` the same. With the end-of-column score in the search both are fitted correctly. `Michigan-126351-0005` is still fitted one line high at the top, and falls back only because its rules are faint (interior 0.47 against 0.5). The interior limit of 0.5 is therefore a safety limit: below it the rules do not tell the grid from a shifted one. A fit that is right but weak (a page of faint dotted rules, interior 0.45 to 0.49) falls back, and that costs a rate of about 5 percentage points, which is accepted (the Evidence says `calibrated` and shows it as approximate).

**Why the search is wider than the confidence range.** Real pages start line 1 between 22.9% and 32.8% of the height (the 89 verified pages), depending on how the scan was framed. The search runs from 20.0% to 37.0% and the confidence range is 22.0% to 35.0%, so that the right grid of a page near the edge of the range is compared with the grids one and two lines beyond it and not forced to be the best grid inside the range. The old range of 25.5%–31.5% would have rejected 29 of those 89 correct fits, and the synthetic case of Req 20.6 "line 1 at 4.0% above or below 28.5%" is no longer a fall-back case, since 24.5% and 32.5% are inside the range. The out-of-range cases are line 1 at 18% and at 40%.

**What it found on the 116 cached pages** (all offline, `tests/results/tmp/geom/`). `detected` on 89 pages (76.7%): New York 26 of 29, Massachusetts 14 of 20, Michigan 18 of 22, Illinois 15 of 28, Minnesota 10 of 10, District of Columbia 6 of 7. For the four cities of the target (Manhattan, Boston, Chicago, Detroit, taken as the New York, Massachusetts, Illinois and Michigan pages) that is 73 of 99 (73.7%), below the 90% target. Every one of the 89 `detected` pages was looked at, line 1 and line 30 with the fitted band drawn, and the printed line number and the sample-line marker agree with the fitted line on all of them (no wrong fit among the 89). The 27 pages that fall back are: 11 tilted by more than 0.5 pitch at the crop edge (8 of them from one Illinois roll, `…-157517-…`), 13 whose rules are too faint or too few for the interior and rule-count limits (most of them are fitted correctly and would be right with a weaker limit, but so is the one wrong fit, see above), 2 that are not schedule pages (the "Pay-roll count" sheets, `Illinois-157517-0001` and `Michigan-099750-0001`), and 1 whose column-line end is too weak (strength 0.52 against 0.55). Sheet 7 of ED 31-533 gives `c1` 28.42%, pitch 1.278%, residual 0.06, worst difference of a line 1–14 centre from `28.5 + (n − 1) × 1.283` of 0.145 points (limit 0.4), and the top of line 1 at 27.64% (at or below 27.0%). On the Boston page of the NYC_Boston_Key (`…-Massachusetts-170358-0011.jpg`) it finds `c1` 26.90% and pitch 1.305%, where the calibrated geometry would be 1.6 points (1.2 lines) off.

**Target for the fit (coordinator decision, checked by task 24.16).** At least 90% `detected` on the cached Manhattan, Boston, Chicago and Detroit pages. This version reaches 73.7% on them without a wrong fit. What blocks the rest is stated above: tilt is a limit of the band shape (a horizontal band cannot follow a line that falls by more than half a pitch across the Line_Crop), and faint rules are a limit of the evidence. Neither is solved by lowering a threshold, because the pages just below the thresholds include the one wrong fit that was found (`Michigan-126351-0005`). Task 24.16 reports the share per state and warns when it is below 90% (a warning, never a failure: Req 20.4 sets no minimum).

**Cost.** `computeGeometry` takes a median of 136 ms (90th percentile 149 ms) on a 4,000 × 4,800 raster on the development machine, without the JPEG decode, and the first call in a process about 500 ms. The route's 10 s limit (Req 8.3) is far away.

#### 22.4 From a band to pixels

`bandPixelBox(band, W, H)` returns `left = floor(band.left × W)`, `top = floor(band.top × H)`, `right = ceil(band.right × W)`, `bottom = ceil(band.bottom × H)`, each clamped to the image, so the integer box contains the band and differs from it by less than one pixel on each edge. A band has a positive height and width on every image that has at least 100 rows and 20 columns, so the box is never empty there. On a smaller image `renderLineCrop` throws and the route answers like an undecodable image (502, `no-store`). The bands are never clamped into a different shape.

`lineBoxPct(band)` is `{ x: left·100, y: top·100, w: (right − left)·100, h: (bottom − top)·100 }`, rounded to 4 decimals. The Line_Crop route and the Evidence read the **same** `LineBand` of the **same** `computeGeometry` result. Req 19.10 requires the two boxes to agree within 0.001 percentage points on each of the four values. An integer pixel edge differs from a fraction of the page by up to one pixel, which is 0.02 to 0.03 percentage points on a 4,000 px page, so the check of Req 19.10 is made on the Line_Band the two code paths share (and the pixel box is checked to be that band rounded outward by less than one pixel, Property 55). It cannot be met by comparing pixel boxes.

#### 22.5 Geometry_Version and its lock (Req 19.15)

`GEOMETRY_CONSTANTS` (frozen) holds the calibrated values, the strip columns and rows, the thresholds and step sizes of 22.3, the algorithm id `"rule-strips-comb-2"` and the Line_Crop output settings (width 1,600, quality 80). `geometry.lock.json` stores `{ version, sha256 }` where the hash is over the canonical JSON of `GEOMETRY_CONSTANTS`, as `prompts.lock.json` does for prompts. Two tests guard it:

- the **constants test** fails when the hash changed and `GEOMETRY_VERSION` did not;
- the **snapshot test** recomputes the geometry of the six committed synthetic pages (section 23.3, `app/tests/reader/fixtures/geometry_snapshot.json`, `{ version, pages: [{ name, source, bands }] }`). It fails when the `source` of any of them changed, or any of the four edges of any band changed by more than 0.001 percentage points of the page size, while `GEOMETRY_VERSION` equals the snapshot's `version`.

A change of the detector therefore forces a new version, and a new version forces a new `g=` in every Line_Crop URL and a new key for every cached Page_Geometry. `app/scripts/geometry-snapshot.ts` (free, offline) rewrites the snapshot and the lock when a developer bumps the version on purpose.

#### 22.6 Read path: `ensurePageGeometry` (`geometryOps.ts`, Req 19.11, 19.12)

`handleRead` already starts `readPage` and `readHeader` for each Page of the request with one shared `imageMemo`. After both have settled, and before it assembles the result, it calls `ensurePageGeometry(page, deps, deadline)` for the same Page:

1. `cache.getGeometry(page)` returns a valid Page_Geometry: done, **0 S3 requests**. A read request served entirely from the cache with a cached geometry therefore makes no S3 request (Req 19.11).
2. Otherwise the image bytes come from `imageMemo` when `readPage` or `readHeader` fetched the Page in this request (no extra S3 request, Req 19.11). A memo entry that records a failed fetch means no geometry now.
3. If the memo has no entry (the reading and the header came from the cache), the function makes **one** S3 attempt with an 8 s timeout and no retry, only while `canStart(deadline)`. This fetch is **not** recorded in the attempt ledger and not put in the memo: a failed geometry fetch must never turn a Page into `fetch_failed`, which would change the progress and the outcome of the Lookup. It makes no model call, and adds $0 to the Spend_Ledger.
4. The bytes are decoded to a grayscale raster (`decodeGray`: `sharp(bytes).grayscale().raw()`, one channel, inside the 4-decode semaphore), `computeGeometry` runs on it, and the result is stored with `await cache.putGeometry(page, geometry)`, for `detected` and `calibrated` alike (Req 19.11).
5. Any failure (a skipped or failed fetch, a decode error, a store error) stores nothing, throws nothing and leaves the response intact: every Person_Record is still returned (Req 19.12).

`assembleResult` calls `cache.getGeometry` (no S3 request) for each Page of the read plan. A missing or invalid value gives the Calibrated_Geometry and `geometry_source: "calibrated"` in the Evidence of that Page's people (Req 19.12). Such a response may carry a calibrated `line_box_pct` while the Line_Crop route, which detects on its own decode, cuts a detected band for the same line. The crop is the better one, the Evidence says `calibrated`, and the next read request stores the geometry. The two agree again.

**Page_Geometry cache value** `{ kind: "geometry", v: 1, version, source, bands }`, key `rd:v1:pg:<GEOMETRY_VERSION>:<ed>:<file>`. `isCanonicalGeometry(value)` accepts a value only when: `kind` and `v` are right, `version` equals the current `GEOMETRY_VERSION`, `source` is `detected` or `calibrated`, `bands` has exactly 30 entries with exactly the four fields, all finite numbers with `0 ≤ left < right ≤ 1` and `0 ≤ top < bottom ≤ 1`, the same `left` and `right` in every band, strictly increasing centres, and no extra key. A value that fails is a miss, never repaired (Req 19.12, 10.9). The cache holds no person data and no image bytes.

#### 22.7 What this section does not change

- BOX_TOP, BOX_STRIP, BOX_STREET and BOX_HEADER, so the Household_Crop, Address_Crop, Street_Crop and Header_Crop images are byte-for-byte what they were (Req 19.7).
- `prompts.lock.json` and every Prompt_Version. Page_Scan, Household_Reading and Header_Reading keys are the same, so nothing cached is invalidated and nothing is re-read.
- The Reader_Harness measures and baseline (Req 20.10): the geometry takes no part in reading or scoring.
- The Showcase_Preread: pre-read Pages get their Page_Geometry on their first read request, from one 8 s fetch.

#### 22.8 Alternatives and residual risks

| Alternative | Why not |
|---|---|
| A Haiku call per Page that returns the line positions | Costs money on every Page, is not deterministic, and the answer is a read of pixels that a profile gives for free |
| Keep a fixed formula with a bigger box | The offset between pages of one ED varies: line 1 is at 27.50% on `…-009353-0003` and 28.91% on `…-009353-0005`. A box wide enough to contain both shows two lines |
| One calibration per ED | The same spread appears between sheets of one ED |
| Read the printed line numbers (OCR) | No OCR in the stack, and the line numbers share a column with the rules that are enough |
| Use the fitted geometry whenever a grid is found | A grid shifted by one line passes every numeric test on the rules alone (22.3). Only the end of the printed column lines, the margin to the best grid with another line number, and the interior limit stand between that and a crop with the wrong line |

Residual risks, stated plainly. (a) A detected grid can still be shifted by one line on a page whose rules are weak and whose column lines end unclearly. The confidence test makes this unlikely (interior, margin and end-of-columns tests, 22.3 step 7), and the 89 `detected` pages of the cached set were all checked by eye with no wrong fit, but a new kind of page may still pass. The coordinator reviews the contact sheet by eye (Req 20.11). (b) 27 of the 116 cached pages fall back to the calibrated geometry (tilt, faint rules), which can be off by about one line on pages whose offset is far from 28.5%, and the Evidence says `calibrated` for them. (c) The crops are thin (22.4 and section 9).

### 23. Verifying the geometry offline and the contact sheet (Req 20)

Nothing here calls the network or a model. Everything reads the cached page images under `data/cache/pages/` (local, gitignored) or generated rasters, and writes scratch files only under `tests/results/tmp/`, never `/tmp` (Req 20.8, 20.10).

#### 23.1 The page list

`tests/fixtures/geometry_pages.json`, committed: `{ "schema_version": 1, "pages": [{ "ed", "file", "note" }] }` with at least 10 distinct pages, in the order that the contact sheet uses (Req 20.3):

1. Manhattan ED 31-533 sheet 7, `43290879-New_York-009353-0008.jpg` (the page with the hand measurement);
2. the 3 pages of `tests/fixtures/households_key.json`: `il_01` (ED 103-4373 image 1), `mi_01` (ED 85-254 image 1), `mi_04` (ED 85-254 image 4);
3. 4 further pages, one each of Manhattan, Boston, Chicago and Detroit. The Boston one is `43290879-Massachusetts-170358-0011.jpg` (ED 15-1029 image 10, the second NYC_Boston_Key page);
4. at least 2 more cached pages.

The implementer resolves the file names of the Chicago and Detroit pages from the NARA metadata (`data/nara/*.json`, by ED and image index) and checks that each exists in `data/cache/pages/`. This is a free, offline step. The list is not an answer key and may be extended.

#### 23.2 `verify-geometry.ts` (`npm --prefix app run verify:geometry`)

`verifyGeometryPages({ listPath, cacheDir })` returns `{ pages, perState: { [state]: { detected, calibrated } }, skipped, failures, status }` and the CLI prints it. For every listed page that is present (a missing page is **skipped**, named in the output, never counted as passed, and no network request is made to obtain it, Req 20.5) it decodes the image, runs `computeGeometry`, and checks:

- **Check A** (Req 20.1), on the sheet of 23.1 item 1, on the result of `computeGeometry` and separately on the Calibrated_Geometry: for each line 1 to 14 the band centre (the mean of `top` and `bottom`) is within 0.4 percentage points of the page height of `28.5 + (n − 1) × 1.283`, and for line 1 the top edge is at or below 27.0% of the page height (y ≥ 27.0%), so the printed headings are not in the crop of line 1.
- **Check B** (Req 20.2), on every present page: 30 bands ordered from top to bottom with strictly increasing centres, all inside the page, the pitch of each of the 29 consecutive pairs from 1.155% to 1.411% of the page height, and the centre of line 1 within 3.0% of the page height of 28.5% when the Geometry_Source is `calibrated`, and within the Geometry_Confidence range of 22.0%–35.0% when it is `detected` (the detected fit of a correctly read page starts line 1 between 22.9% and 32.8%, 29 of the 89 detected cached pages are more than 3.0 points from 28.5%, and the confidence range of Req 19.4 is what makes those fits legitimate). When the Geometry_Source is `detected`, the Geometry_Confidence test is checked again from the diagnostics that `computeGeometry` returns (`rules`, `interior`, `exterior`, `margin`, `maxResidual`, `pitchPct`, `line1Pct`, `edgeStrength`, `edgePosPitch`, `edgeRivalRatio`, `tiltPitch`), with the thresholds imported from `GEOMETRY_CONSTANTS.confidence`. A page that cannot be decoded counts as failed.

A failed check writes a failure line with the ED, the file, the check, the line number, the expected value and the value found, continues with the other pages, and makes the exit status non-zero (Req 20.12). The status is `failed` when any check failed, `incomplete` (printed, exit status 0) when no check failed but fewer than 10 pages were verified because pages are missing (Req 20.5), and `passed` otherwise. The per-state counts of `detected` and `calibrated` count verified pages only, skipped pages in neither, and no minimum number of detected pages is required (Req 20.4). The state is read from the file name (`…-New_York-…`, `…-Massachusetts-…`). A vitest test (`geometryVerify.test.ts`) runs the same function and fails on `failed`, and logs `incomplete` without failing, so a fresh clone without the cache stays green.

#### 23.3 Synthetic pages (Req 20.6)

`app/tests/reader/helpers/syntheticPage.ts` draws a `GrayImage` on a white page: 31 horizontal rules across the profile columns (x 4%–52%) at known positions (thin regular rules a few rows thick, and optionally heavier rules, thicker and darker, on chosen positions), printed vertical column lines through the 30 lines that stop under line 30 (the end that fixes the line number; a grid is accepted only with them), optional decoy heavy rules above the schedule, optional tilt, optional uniform noise from a fixed seed, and optional rotation by 90 degrees. It also returns the drawn band centres. Because `computeGeometry` takes a raster, the tests need no JPEG and no sharp, except one test that encodes a page and decodes it again. The tests:

- a grid at the calibrated positions gives `detected`, every band centre within 0.1 pitch of the drawn centre;
- a property over at least 100 generated grids shifted by up to ±2.5% of the page height and scaled in pitch by up to ±8% gives `detected` and band centres within 0.1 pitch (Property 54). The test draws a fresh seed per run, prints it with `console.info` and passes it to fast-check, so a failure can be replayed;
- each of these gives `calibrated` with exactly the Calibrated_Geometry: a blank page, uniform noise (fixed seed), a grid with 17 rules (below the minimum of 18), a grid whose column lines are missing, end half a pitch above the rule under line 30 or have a rival end, a grid whose pitch is 12% above or 12% below the calibrated pitch, a grid whose line 1 is at 18% or at 40% of the page height, a grid tilted by more than 0.5 pitch across the half crop, and a grid rotated by 90 degrees;
- a grid whose line 1 is 4.0% of the page height above or below 28.5% (24.5% and 32.5%) is inside the confidence range and gives `detected`, not a fallback;
- decoy heavy rules above the schedule do not shift the result;
- two calls on the same page give identical results.

The six pages of the snapshot test (22.5) are: the calibrated grid (`detected`), a blank page, a rotated page, a page with fewer than 18 rules, a page with the pitch out of range, and a page with line 1 out of range. Together they cover both Geometry_Sources and the main ways to fall back.

#### 23.4 The Line_Contact_Sheet script (`npm --prefix app run contact-sheet [-- --lines 1,15,30]`)

`app/scripts/line-contact-sheet.ts` reads the list of 23.1 and the cached images, and nothing else. It imports `sharp`, `lineGeometry.ts` and the crop function of `evidence.ts` (so it uses the same Line_Geometry and the same cut and encoding as the route, Req 20.7). It reads no environment variable and no `.env` file, makes no network request and no model call.

- **Rows.** For each page in list order and each requested line in ascending order, one row: a 24 px label strip and the Line_Crop (1,600 px wide). The default lines are 1, 15 and 30. `--lines` takes a comma-separated list of integers 1 to 30. It is sorted and de-duplicated. Anything else writes no file and exits non-zero (Req 20.7).
- **Labels.** Each row's strip holds the ED ID, the file name, the line number, the Geometry_Source and the Geometry_Version, drawn as SVG text by sharp (Req 20.8).
- **Outputs.** `tests/results/tmp/line_contact_sheet.jpg` (JPEG, quality 85, fixed encoder options) and `tests/results/tmp/line_contact_sheet.txt`: per page, the ED, the file, the Geometry_Source, and the 30 band centres in percent of the page height with 3 decimals. Two runs on the same inputs give byte-identical files (the SVG label font comes from the machine, so the guarantee is per machine and per sharp version, like the other crops). Only these two files are written, nothing outside `tests/results/tmp/`, never `/tmp`. The run must finish in 60 s: about 12 pages at 0.5 s of decode and profile each, plus compositing.
- **Absent pages.** The other pages are rendered, each absent file name is printed, and the exit status is non-zero. When every page is absent, neither file is written, every name is printed, and the exit status is non-zero (Req 20.9).

#### 23.5 The coordinator's review (process, Req 20.11)

The coordinator compares the crops of lines 1 to 14 of the sheet of 23.1 item 1 with `docs/design-preview/assets/line_01.jpg` to `line_14.jpg` (cut by hand from the same page), reviews the contact sheet, including the lines that carry people in the three `households_key.json` pages, and records the pages reviewed and every page whose crop shows the wrong line, with its Geometry_Source (or that none did), in `docs/reader-findings.md`. The evidence defect is closed only after that. No test checks it.

#### 23.6 What the tests assert and do not

The tests check the geometry against drawn grids, against the one hand-measured sheet and against internal plausibility on the other cached pages. They do not know where line 1 is on any other page. A passing run says "the grid is regular and plausible", not "every line crop shows the right line". The contact sheet and the coordinator's review are what close that gap.

### 24. Zero-choice lookup: scan every candidate, one answer, nearby numbers (Req 23 to 28)

**[Added 25 Nov 2026 (zero-choice lookup)]** Owner's rule: one address, one answer, never a choice. The district-resolver now returns `multi_place` (at most 3 Places and 6 EDs in Scan_Order) instead of `needs_disambiguation`, and up to 4 `street_position` EDs for erased addresses. The page reader scans all of them in Scan_Order and ends with `found`, `found_unconfirmed`, `not_found`, `partial` or `budget_exhausted`, each with one message.

#### 24.1 Page cap and call cap (Req 23.3, 23.4)

Offline count, 25 Nov 2026, scratch script `tests/results/tmp/cap_check.py` over `app/data/page_index.json` and `app/data/{boston,manhattan}.geojson`. Page count of an ED = the total `files` of its volumes, as the script counts them. Adjacency = 2 or more shared outline vertices after rounding to 5 decimal places. A triple = an ED and 2 of its neighbours.

| City | EDs | Median | p95 | Max single ED | Largest adjacent pair | Adjacent pairs / triples | Triples > 150 | Triples > 200 |
|---|---|---|---|---|---|---|---|---|
| Boston | 1,307 | 24 | 41 | 166 (15-89) | 116 | 605 / 447 | 0 | 0 |
| Manhattan | 2,445 | 33 | 56 | 148 (31-2438) | 149 (31-455A + 31-455B) | 1,944 / 2,671 | 102 | 0 (largest 196: 31-1112, 31-1113, 31-1115) |

At the owner's proposed 150, one Boston ED cannot be read whole by itself, and 102 Manhattan triples (3.8%) do not fit. **Default page cap: 200.** It covers every single ED, every adjacent pair and every adjacent triple of both cities.

Known limits of the count. The shared-vertex test misses neighbours whose outlines were built from different edge sets: 206 Boston and 129 Manhattan outlines have no neighbour by this test. The real triple maxima may therefore be somewhat higher. The Req 23.4 test makes this a build check, so a later outline change that breaks the fit fails the build. The resolver can return non-adjacent sets (up to 4 `street_position` EDs, or up to 6 EDs across Places). Those can exceed 200 (the 6 largest Manhattan EDs sum to 675 pages). They end `partial` with honest counts (Req 23.5), and a repeat search continues from the cache (Req 24.5). For the incident, the Page_Index gives 15-974 = 38 and 15-975 = 33, 71 pages in total. The incident report said about 69. The Page_Index count is used.

**Call cap: 250 = 1.25 × the page cap.** The earlier defaults had a ratio of 1.2 (120 / 100). At 200 pages the extra 50 calls cover the 8 reads and 8 header calls of a full read plan, each with one retry (32), and 18 scan retries (9% of scans). At the old 1.2 ratio (240), a 200-page lookup with a full read plan would leave only 8 scan retries. The deployed `.env` sets `READER_MAX_PAGES=40` and `READER_MAX_CALLS=60`, which override these defaults. The incident came from that override. The `cap_below_candidates` log (Req 23.7) makes such a setting visible.

`parseCap` and the `HINCRBY` counters of section 7 are unchanged apart from the defaults.

#### 24.2 Cost per page and per lookup (Req 23.10, 23.11)

Prices come from the Price_Table (section 7, seeded from the prototype scan script's `PRICE` table): Haiku $0.10 / $0.50 per MTok, Sonnet $2.00 / $10.00 per MTok.

| Unit | Tokens (in / out) | Token source | Cost |
|---|---|---|---|
| Haiku scan, per Page | 2,950 / 900 | `tests/baselines/pages_haiku_strip.json` (about 2,700 in, about 900 out on average) plus about 250 for the Street_Crop (section 18.5) | 745 µ$ = $0.000745 (780 µ$ at 3,300 in for the longer prompt) |
| Sonnet household read, per Page read (one reading serves every household on the Page, section 8) | 5,550 / 2,000 | `tests/baselines/households_sonnet.json` | 31,100 µ$ = $0.0311 |
| Haiku header read, per Page read | about 1,600 / 80 (estimate, not measured) | section 17 | 200 µ$ = $0.0002 |
| Worst-case reservation per call (used by the guard, not the expected cost) | 1.25 × input estimate, `max_tokens` output | section 7 | $0.0084 per scan, $0.096 per read |

Per lookup, at the measured token counts with no retries:

| Case | Calculation | Cost |
|---|---|---|
| Incident, 2 EDs, 71 Pages, not found, 1 nearby Page (the 4 nearest numbers often share one sheet) | 71 × 745 + 1 × 31,300 | $0.084 |
| Incident, 4 nearby Pages | 71 × 745 + 4 × 31,300 | $0.178 (Req 23.10 bound: $0.20) |
| Worst not found: 200 Pages, 4 nearby Pages | 149,000 + 125,200 | $0.274 |
| Worst overall: 200 Pages, 8 read Pages | 149,000 + 250,400 | $0.399 ($0.406 at 3,300 in; Req 23.11 bound: $0.42) |
| Worst overall with every spare call used for a scan retry | + 34 × 780 | about $0.43 |
| Typical found, first ED only (stop-on-found), 1 to 2 read Pages | Boston 24 × 745 + 31,300 to 62,600; Manhattan 33 × 745 + the same | $0.049 to $0.080 (Boston), $0.056 to $0.087 (Manhattan) |
| Typical not found, 2 Boston EDs at the median (48 Pages), 2 nearby Pages | 35,760 + 62,600 | $0.098 |
| Typical not found, 3 Manhattan EDs at the median (99 Pages), 2 nearby Pages | 73,755 + 62,600 | $0.136 |
| Repeat lookup | everything cached | $0 |

The worst case is about 4 times the $0.10 per new lookup target, and a not-found lookup on 3 Manhattan districts is above it. The Sonnet reads cost the most: one read Page costs about 42 scanned Pages. Three things keep the average near $0.10. Stop-on-found means most found lookups scan one district. Every scan and reading is cached, so repeats are free, and neighbours of an earlier lookup reuse its pages. The showcase pre-read covers the West End and San Juan Hill at the Batch_Price. The Daily_Budget (unchanged) bounds the total per day. The deployed `READER_DAILY_BUDGET_USD=0.17` is less than one worst-case lookup. Such a lookup ends `partial` with `stop: "daily_budget"` and resumes from the cache the next UTC day.

#### 24.3 Daily_Budget mid-lookup (Req 23.8, 23.9)

The reservation and refusal logic of section 7 is unchanged. When a call is refused after at least one Page has a Page_Scan, the CallGuard sets `budget_stop`. The scan returns `finished`. `outcome` gives `partial` (or the match outcome), and `assembleResult` builds the Search_Report from the cache with `stop: "daily_budget"`, every unread Page with cause `daily_budget` (or its failure cause), and Nearby_Households read only when their Household_Reading is cached. The others are `not_read` with Evidence. `retry` is `same_search`. The result never shows a district list. `budget_exhausted` is still the outcome when no Page was scanned at all (Req 9.1).

#### 24.4 Nearby-numbers selection (`nearby.ts`, pure; Req 25)

`selectNearby(lines, request) → NearbySelection`, where `lines` are the interpreted lines of every scanned Page of the candidate EDs (section 19.3) with their Scan_Order position.
1. Keep Address_Lines: Effective_Street is a Street_Match for the request, or `street_snapped_to` is. The house number begins with 1 to 6 digits, and those digits give the Numeric_Value. Lines with an empty Effective_Street (`street_unconfirmed`) are excluded, because the street is not shown on the page.
2. Group maximal runs of consecutive Address_Lines on one Page with equal house numbers (Req 5 equality) into candidates.
3. Split them by side: `below` (value < target), `above` (value > target), `variant` (value = target and house number ≠ requested, for example `15A`).
4. Sort each side by `(parity ≠ target parity, |value − target|, scan position, image index, first line)`. Same-side-of-street numbers (same parity) come first, because in US numbering odd and even numbers face each other. Opposite parity fills the side only when fewer than 2 same-parity numbers exist.
5. Take the first 2 distinct house numbers per side. The first occurrence is the household, and later occurrences go to `also_on`.
6. The read plan is the distinct Pages of `variant`, then `below`, then `above`, nearest first, up to 4. It goes through the existing read route and `readPage` (section 8), header (section 17), Evidence and suppression (section 9). No Line_Match exists in this case, so the 8-Page plan of Req 7.12 is otherwise empty.

Alternatives considered: pure numeric distance without parity puts the house across the street ahead of the next-door house. A fixed ±10 window can return nothing on long blocks. Reading every household on the target's sheet costs the same Sonnet read, but this rule uses the same Page whenever the neighbours are on it and also covers neighbours that sit on other sheets.

#### 24.5 Absence_Reasons (`absence.ts`, pure; Req 26)

These are evaluated only for `not_found`, where every Page was read. Each predicate is a function over the Address_Lines (24.4 step 1) and the interpreted lines:

| Code | Predicate | Evidence |
|---|---|---|
| `street_not_on_pages` | no line has an Effective_Street or `street_snapped_to` matching the street | none |
| `number_gap` | Address_Lines a < t < b of t's parity on one Page or consecutive Pages of one ED, none of that parity strictly between on those Pages | a, b, ED, files |
| `above_highest_number` | Address_Lines exist and t > max value | max, ED, file |
| `below_lowest_number` | Address_Lines exist and t < min value | min, ED, file |
| `blank_address_lines` | a Page holding an Address_Line also holds a Blank_Address_Line | page count, line count, (ED, file, lines) |

`street_not_on_pages` excludes the other codes, because they all need an Address_Line. Renumbering, demolition and later construction are never emitted. A census page cannot show them, and an honest "possible renumbering" would need evidence from outside the pages (decision D30). The fragments are fixed templates (Req 26.2 to 26.6). The experience spec may reword them, but it may not add causes.

#### 24.6 Search_Report shape (Req 27)

```ts
type UnreadCause = "fetch_failed" | "scan_failed" | "cap_pages" | "cap_calls" | "daily_budget";
type AbsenceCode = "street_not_on_pages" | "number_gap" | "above_highest_number" | "below_lowest_number" | "blank_address_lines";
interface NearbyHousehold {
  relation: "variant" | "below" | "above"; house_number_as_written: string;
  numeric_distance: number; same_parity: boolean;
  ed: string; file: string; first_line: number; last_line: number;
  written_streets: string[]; street_snapped_to: string;
  line_status: LineStatus; persons: PersonOut[];            // Evidence per person (section 9)
  line_evidence: Evidence[];                                // one per line, Line_Crop URL unless suppressed
  suppressed_lines: number[]; header: PageHeader | null;
  also_on: { ed: string; file: string; first_line: number }[];
  label: "nearby number, not the address you asked for";
}
interface SearchReport {
  house_number: string; street: string;
  districts: { ed: string; place_id: string | null; total_pages: number; pages_read: number;
               unread: { file: string; cause: UnreadCause }[] }[];
  pages_read: number; total_pages: number;
  stop: null | "cap_pages" | "cap_calls" | "daily_budget";
  unread_by_cause: Record<UnreadCause, number>;
  nearby: NearbyHousehold[]; reasons: { code: AbsenceCode; evidence: Record<string, unknown> }[];
  retry: "none" | "same_search"; message: string;
}
```

`parseSearchReport` is strict: exact keys, `pages_read + unread.length = total_pages` per ED and in total, and `unread_by_cause` equal to the per-cause counts. It is used by tests and by the experience fixtures. `LookupResult.unchecked_pages` stays for compatibility and equals the flattened `districts[].unread`.

#### 24.7 What is retired and what replaces it (Req 28)

| Retired | Replacement | Survives outside the search flow? |
|---|---|---|
| Outcome `incomplete` | `partial` with Search_Report counts and causes | No. Only the unrelated geometry-verification result `incomplete` (Req 20.5) keeps the word |
| `not_found` with 2 to 4 candidates, which the UI turned into the District_Picker (the "not_found_candidates" path) | `not_found` with Search_Report, Nearby_Households and Absence_Reasons | Not from page-reader. A browsable 1950 map is the experience spec's decision and is not a search step |
| Lookup_Caps 100 Pages / 120 calls | 200 Pages / 250 calls | No |
| Req 9.2 "so that the UI can offer the map picker" | Req 9.2 amended | No |

#### 24.9 Place tag wire format (settled 25 Nov 2026)

The smallest change that works: `LookupRequest` gains an optional `places?: (string | null)[]`, the same length and order as `eds`. A tag is a Place_ID of 1 to 64 characters from `[A-Za-z0-9:_.-]`, or `null`. Absent means no Place. The record stores it, and `SearchReport.districts[i].place_id` is `places[i] ?? null`. The Place_ID is the resolver's Match id (`m_` plus 10 hex digits) for a `multi_place` answer. `MAX_EDS` is 6. The page-reader never interprets the tag: it only echoes it and counts distinct tags for the " in {p} neighbourhoods" clause (Req 24.2). A malformed `places` makes the request `invalid_request` on field `eds`.

#### 24.8 Traceability

| Requirement | Section | Properties |
|---|---|---|
| 1.1, 23.1 to 23.7 | 10, 24.1 | 11, 28, 63, 67 |
| 23.8, 23.9 | 7, 24.3 | 27, 63 |
| 23.10, 23.11 | 24.2 | cost scenario tests |
| 24 | 10, 24.6 | 17, 63, 67 |
| 25 | 24.4 | 64, 65 |
| 26 | 24.5 | 66 |
| 27 | 24.6 | 63, 68 |
| 28 | 24.7 | 67 |

## Data Models

```ts
// ---------- requests ----------
type CoveredCity = "manhattan" | "boston";               // from resolver types
interface LookupRequest { house_number: string; street: string; city: CoveredCity; eds: string[]; }
interface ScanRequest { lookup_id: string; pages: string[]; }      // file names, 1..16, current ED
interface ReadRequest { lookup_id: string; pages: string[]; }      // file names, 1..4, in read_plan

// ---------- scan ----------
interface ScanEntry { line: number; house_number: string; unit: string; street: string; confidence: "high" | "low"; }
interface PageScan { v: 1; entries: ScanEntry[]; }                 // sorted by line, lines 1..30 unique
type PageState = "scanned" | "fetch_failed" | "scan_failed" | "unscanned";
interface EffectiveLine {
  line: number; house: string; written: boolean; confidence: "high" | "low" | null;
  street: string;                                           // Effective_Street: written, carried or inherited. For matching only
  written_street: string;                                   // Written_Street: the line's own entry as stored, or ""
  street_basis: "written" | "carried" | "inherited" | "none";
  street_snapped_to: string;                                // "" when no snap applied (section 19.7)
}

interface LineSegment { file: string; image_index: number; first_line: number; last_line: number; }
interface LineMatch {
  ed: string; match_strength: "exact" | "street_snapped" | "street_unconfirmed"; low_confidence: boolean;
  house_number: string;                                     // Effective_Address house of the first line
  written_streets: string[];                                // distinct non-empty Written_Streets of its lines, as stored, in line order
  street_basis: "written" | "inherited" | "carried" | "none"; // Req 21.7; "none" only for a run with no street (section 19.6)
  street_snapped_to: string;                                // first non-empty snapped street of its lines, or ""
  segments: LineSegment[];                                  // one per Page, image order
}

// ---------- line geometry (section 22) ----------
interface LineBand { left: number; top: number; right: number; bottom: number }     // fractions of page width / height
interface PageGeometry { v: 1; version: string; source: "detected" | "calibrated"; bands: LineBand[] }  // 30 bands, line 1 first

// ---------- read ----------
type Legibility = "clear" | "unclear" | "illegible";       // runtime; harness adds "unknown"
interface PersonRecord {
  line: number; surname: string; given_name: string; surname_from_ditto: boolean;
  relationship: string; sex: string; age_as_written: string; birthplace: string;
  occupation: string; industry: string; legibility: Legibility;
}                                                           // exactly these 11 fields
interface HouseholdReading { v: 1; persons: PersonRecord[]; }

// ---------- page header (section 17) ----------
// Exactly three fields, each the string as written on the page or null. No other header field exists.
interface PageHeader { v: 1; date_started: string | null; sheet_number: string | null; enumerator_name: string | null; }

// ---------- progress and results ----------
type LookupOutcome = "found" | "found_unconfirmed" | "budget_exhausted" | "partial" | "not_found";   // amended 25 Nov 2026: "incomplete" retired
type LineStatus = "read" | "no_persons" | "not_read" | "suppressed" | "read_failed" | "pending";
type Notice = "budget_exhausted" | "cap_pages" | "cap_calls" | "reader_unavailable" | "header_failed";

interface EdProgress { ed: string; page_total: number; scanned: number; complete: boolean;
  failed: { file: string; status: "fetch_failed" | "scan_failed" }[]; }
interface Progress { eds: EdProgress[]; matches_found: number; current_ed: string | null; finished: boolean; }

interface LookupStarted {
  lookup_id: string; eds: { ed: string; place_id: string | null; page_count: number; pages: string[] }[];
  total_pages: number; page_cap: number;                    // Req 23.6 (amended 25 Nov 2026)
  next: { ed: string; pages: string[] } | null;
}
interface ScanResponse {
  lookup_id: string; progress: Progress; next: { ed: string; pages: string[] } | null;
  notices: Notice[]; read_plan?: string[];                  // present when finished with matches
  result?: LookupResult;                                    // present when finished
}
interface ReadResponse { lookup_id: string; remaining: string[]; notices: Notice[]; result: LookupResult; }

interface PersonOut { person: PersonRecord; evidence: Evidence; }
interface SegmentOut extends LineSegment {
  ed: string; status: LineStatus; persons: PersonOut[];
  suppressed_lines: number[];                               // line numbers only
  header: PageHeader | null;                                // per Page, repeated on each segment of the Page (section 17)
  header_crop_url: string;                                  // /api/reader/header/<ed>/<file>
}
interface MatchOut extends Omit<LineMatch, "segments"> {
  street_note?: "street not legible on the page" | "street read differently, matched to the nearest known street";  // unconfirmed | snapped
  segments: SegmentOut[];
}
interface LookupResult {
  outcome: LookupOutcome; message: string; candidate_eds: string[];
  matches: MatchOut[];
  unchecked_pages: { ed: string; file: string; status: "fetch_failed" | "scan_failed" | "unscanned" }[];
  report_link?: string;                                     // present whenever matches.length > 0 or search_report.nearby has a read line
  search_report?: SearchReport;                             // present for not_found, partial, budget_exhausted (section 24.5)
}

// ---------- store ----------
interface LookupRecord {
  v: 1; id: string; created_ms: number;
  request: LookupRequest; street_key: StreetKey;
  eds: { ed: string; pages: { file: string; image_index: number }[] }[];
}
```

No type, schema, prompt or cache value has a field for race. `PersonRecord` is the only person shape, and `parseReading` rebuilds it field by field.

**Committed data files**

| File | Shape | Writer |
|---|---|---|
| `data/ref/page_index.json` | section 3 | `build_page_index.py` |
| `data/ref/west_end_streets.json` | `{schema_version, streets: [{name, kind: "street"\|"other", source}]}` | hand-edited, reviewed |
| `data/ref/showcases.json` | section 12 | `select_showcases.py` |
| `data/ref/showcase_pages.json` | `{schema_version, pages: [{ed, file, note}]}` | coordinator |
| `data/ref/suppressions.json` | section 9 | owner |
| `tests/baselines/reader_baseline.json` | `{schema_version, key_hashes: {file: sha256}, measures: {name: {correct, scored}}}` | `eval-reader.ts --update-baseline` |
| `tests/baselines/reader_python_reference.json` | `{house: {...}, lookups: {...}, households: {...}}` per recording | `reader_reference.py` |
| `app/src/lib/reader/prompts.lock.json` | `{scan: {version, sha256}, read: {version, sha256}, header: {version, sha256}}`; `scan.version` is `scan-2026-11-24a`. Unchanged by the geometry, continuity and snap amendment | developer, on prompt change (section 18.4) |
| `app/src/lib/reader/geometry.lock.json` | `{version, sha256}` of `GEOMETRY_VERSION` and `GEOMETRY_CONSTANTS` (section 22.5) | `app/scripts/geometry-snapshot.ts`, on a deliberate version bump |
| `app/tests/reader/fixtures/geometry_snapshot.json` | `{version, pages: [{name, source, bands}]}` of the six synthetic pages (section 22.5, 23.3) | `app/scripts/geometry-snapshot.ts` |
| `data/ref/street_names.json` | `{schema_version, tiger_vintage, cities: {boston: string[], manhattan: string[]}}`, at most 1,500,000 bytes (section 19.8) | `pipeline/build_street_names.py` |
| `tests/fixtures/street_similarity_golden.json` | `{pairs: [{a, b, m, t, ratio}], snaps: [{effective, known, expected}]}` (section 19.8) | `pipeline/street_similarity_golden.py` |
| `tests/fixtures/geometry_pages.json` | `{schema_version, pages: [{ed, file, note}]}`, at least 10 cached pages (section 23.1) | coordinator / implementer, by hand |
| `tests/fixtures/crop_geometry_golden.json` | existing `boxes` and `rows`, plus new `street_box` and `street_rows` (section 18.2) | `pipeline/crop_golden.py` |
| `tests/fixtures/house_numbers_key_nyc_boston.json` | section 20.1; never edited | coordinator, by hand |
| `tests/baselines/pages_haiku_nyc_boston.json` | section 20.2; created once, never overwritten | `record-nyc-boston.ts` |

`copy-data.mjs` gains `data/ref/aliases.json`, `page_index.json`, `suppressions.json` and `street_names.json` (all required). No reader cache file is copied or committed: Page_Scans, Household_Readings and Page_Geometries live only in Upstash. `next.config.ts` adds `outputFileTracingIncludes` for the five reader routes, and the scan and read routes also include `manhattan.geojson`, `boston.geojson` and `street_names.json` for the Known_Street_Set.

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system-essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

TypeScript properties use fast-check (already in `app/devDependencies`). Python properties (Page_Index builder, Showcase_Selector, Street_Name_List builder) use hypothesis. Properties on images run on generated grayscale rasters (`GrayImage`), so they need no JPEG, no cached page and no network. The cached pages are used only by the verification of section 23, which is not a property. Lookup-level properties run the real handlers against `MemoryKv`, a mock `ModelClient` returning generated scans and readings with token counts, a mock image fetcher returning small generated JPEGs, and a fake clock.

Reflection notes. The criteria about caching a result, reusing it and making zero calls on a repeat lookup (1.5, 4.4, 6.3, 7.2, 7.11, 10.3) are one property, Property 13. The failure-not-cached criteria (3.7, 3.11, 4.5, 6.4, 7.9, 10.6) are one property, Property 14. The outcome criteria and their messages (3.8, 9.1–9.3) are one property, Property 17. The matcher's per-criterion rules (5.2–5.9) are one model-based property against a naive per-line reference, Property 9, which now also covers the Unit_Split, the unit-aware and carry-aware Apartment_Rule decisions (5.12–5.17), Street_Continuity (21.1, 21.8) and the `street_snapped` strength (22.5), because those decisions interact on one line and a reference that walks the lines catches the interaction. The Unit_Split alone (Property 42), the "interpretation only moves text between `house_number` and `unit`" invariant (Property 43) and the carry across Pages (Property 44) stay separate because each has its own generator and a failure points straight at one rule. Idempotence and soundness (5.10) stay separate in Property 10 because they need no reference implementation. The NYC_Boston criteria split into scoring (Property 48), never gating and never touching the baseline (Property 47), and the recordings format (Property 49). The paid-eval criteria 15.10–15.17 are one property over flag, environment and file states (Property 50). The geometry criteria split by what can go wrong: shape and never-throw (Property 51), determinism (52), the calibrated constants (53), detection against drawn grids and the fallback cases (54, with the examples of Req 20.6 as generator cases), the shared band of the crop and the Evidence (55), the cache and the fallback on a read (56) and the `g` parameter (57). Criteria 19.1 and 19.9 (one source of line positions, one decode) are structural and are checked by a source test, not a property. Criteria 20.1 to 20.5 and 20.7 to 20.9 check real cached pages and a script, so they are example and integration tests, and 20.11 is a process rule. The street criteria give Property 58 (Street_Continuity: criteria 21.1 to 21.6, 21.9, 21.11, 21.12 together, since each clause is one assertion over the same generator), Property 59 (Street_Snap purity and conditions: 22.1 to 22.3, 22.7, 22.8, 22.12), Property 60 (difflib parity, 22.11), Property 61 (strength and what the result shows, 21.7, 21.8, 22.4 to 22.6) and Property 62 (the list builder, 22.9). Criteria 22.10 (no snap when the set cannot be loaded), 22.13 (no stored change, no call) and 22.14 and 21.10 (the NYC lines) are example tests. Criterion 14.28 is a process rule.

### Property 1: Lookup_Request validation is exact and side-effect free

*For any* generated request (house numbers of 0–8 characters with optional letters and fractions, streets of 0–120 characters, any city string, ED lists of 0–6 items with duplicates and unknown IDs), the request is accepted if and only if all four rules of Req 1.1 hold. A rejection's `invalid_fields` equals exactly the set of failing fields, and the mocks record zero S3, model and store calls. An acceptance returns the EDs in request order, each with the Page_Index's page count and file list from image index 1.

**Validates: Requirements 1.1, 1.2, 1.3**

### Property 2: Rejected scan and read requests change nothing

*For any* lookup state and any scan request with 0 or more than 16 pages, a page of an ED the scan has not reached (or pages of more than one ED), or an unknown lookup ID (and likewise any read request outside the read plan or over 4 pages), the response is `invalid_request`, and the store contents and mock call logs are identical before and after.

**Validates: Requirements 6.9**

### Property 3: Crop geometry matches lib.py and respects limits

*For any* page size (W, H) with 1,000 ≤ W, H ≤ 8,000, `cropBox` for BOX_STRIP and BOX_TOP returns the same (left, top, right, bottom, width, height) as `pipeline/lib.py crop()`, as recorded in the Python-written golden table `tests/fixtures/crop_geometry_golden.json` (2,000 seeded random sizes plus all corner sizes). The output satisfies max(width, height) ≤ 2,576 and width·height ≤ 3,750,000. A generated JPEG run through `makeCrop` yields a single-channel image of exactly that width and height. (BOX_STREET and the rotated Street_Crop are Property 41.)

**Validates: Requirements 3.6**

### Property 4: S3 retry classification

*For any* sequence of fetch results (2xx, 4xx, 5xx, timeout, connection error, undecodable body), `fetchPage` makes at most 2 attempts. It retries only after a timeout, a connection error or a 5xx. A final failure marks the page `fetch_failed` with zero model calls. Every requested URL starts with `https://nara-1950-census.s3.us-east-2.amazonaws.com/`.

**Validates: Requirements 3.1, 3.2, 3.3, 3.7**

### Property 5: Page_Scan parsing keeps valid entries unchanged and round-trips

*For any* JSON value shaped like a scan response, with extra fields, lines outside 1–30, non-integer lines and repeated lines mixed in, `parseScan` keeps exactly the first entry of each line in 1–30. Each kept entry has exactly the five Scan_Entry fields with values identical to the input. Parsing the serialized result yields an equal Page_Scan, and `adaptScan` of a prototype recording yields the same Page_Scan as `parseScan` of its entries.

**Validates: Requirements 4.2, 4.6, 12.3, 14.16**

### Property 6: Apartment rule depends on the unit and the Carried_House_Number

*For any* Scan_Entry and any carried house number, `applyApartmentRule(e, carried)` empties `house_number` and moves it into `unit` exactly when all three hold: the trimmed `house_number` is 1 or 2 ASCII digits, the trimmed `unit` is empty, and the number of digits in the leading number of `carried` is greater than the number of digits of the lone number. Every other entry is returned unchanged. In particular an entry with a non-empty `unit` never has its `house_number` emptied (`17` over `1st` after `1395` stays a house number), and a lone 1–2 digit number with an empty carried house, or with a carried house of the same or fewer digits, stays a house number. The entry's `line`, `street` and `confidence` are never changed, and interpreting an already interpreted entry with the same carried house changes nothing.

**Validates: Requirements 5.15, 5.16, 5.19, 5.20**

### Property 7: House-number equality

*For any* two house-number strings, `houseEqual` is reflexive and symmetric. It is true exactly when the digit-and-fraction parts (with `½` read as `1/2`, other characters removed) are equal and the trailing letter suffixes are equal case-insensitively, where a suffix on only one side makes them unequal. Inserting spaces or punctuation between digits does not change the result.

**Validates: Requirements 5.4**

### Property 8: Street matching is symmetric and follows the type and alias rules

*For any* two street names and alias table, `streetMatch` is symmetric. It holds when the canonicalized Street_Keys have equal direction and core, and equal type or a missing type on either side. It also holds when an alias entry relates the two keys. It does not hold when the cores differ and no alias relates them. Adding or removing a street type on one side never turns a match into a non-match.

**Validates: Requirements 5.4, 5.6**

### Property 9: Line matching equals the per-line reference

*For any* ED of 1–6 Pages (each a generated Page_Scan, a `fetch_failed`/`scan_failed` slot, or a non-consecutive image index), any requested address drawn partly from the generated house numbers and streets, and any generated Known_Street_Set, Alias_Table and city, `findLineMatches(interpretPages(slots, ctx))` equals the output of a naive reference. The generated entries include empty `house_number` with a `unit` such as `74 1F`, lone 1–2 digit numbers with and without a unit after houses of fewer, equal and more digits, lines with no street beside a house number that is written with a street elsewhere on the Page, and streets that are one letter away from a known street. The reference walks lines one by one and holds the last kept house and street. It decides the Unit_Split and the apartment test with plain character scans (no regular expressions) against the held house and the unit, applies Street_Continuity by scanning the Page for the same house number, applies Street_Snap by a plain quadratic search, labels each line `exact`, `street_snapped`, `street_unconfirmed` or none, resets after a failed slot or index gap, and groups maximal consecutive runs of equal labels into Line_Matches. The comparison covers segments, line ranges, order by image index then line, Match_Strength, `written_streets`, `street_basis`, `street_snapped_to` and `low_confidence`. An ED with no matching line yields zero Line_Matches.

**Validates: Requirements 5.2, 5.3, 5.4, 5.5, 5.6, 5.7, 5.8, 5.9, 5.12, 5.15, 5.16, 5.17, 21.1, 21.8, 22.5**

### Property 10: Matching is sound and interpretation is idempotent

*For any* sequence of Page_Scans and requested address, every line in every Line_Match has an Effective_Address whose house equals the requested house. Interpreting the already interpreted entries again (the `entries` of `interpretPages`, with the same context) produces identical Line_Matches: a lone 1–2 digit house that the first pass kept is kept again, because its unit is not empty or the carried house has the same or fewer digits at that line, and an entry that the first pass emptied stays emptied.

**Validates: Requirements 5.10**

### Property 11: Scheduling follows ED order and stops early

*For any* lookup of 1–6 EDs with 1–200 Pages each (**[Amended 25 Nov 2026 (zero-choice lookup)]**), and any assignment of which Pages hold the address and which fail, a simulated client loop has these properties:
- It scans Pages of ED *k+1* only after ED *k* is complete, where complete means every Page is scanned, `fetch_failed` or `scan_failed`.
- It makes no scan call for EDs after the first complete ED that has a Line_Match.
- It reports `finished` with no matches only after every ED is complete.
- In every response, `progress` counts, the failed lists and `matches_found` equal values recomputed from the store.

**Validates: Requirements 1.4, 6.5, 6.6, 6.7, 6.8**

### Property 12: Requests respect the time budget

*For any* scan or read request of up to 16 (or 4) Pages with generated fetch and model durations from 0 to 60 s on a fake clock, no fetch or model attempt starts after 35 s, every attempt ends by 50 s, and the response lists every Page that is neither finished nor failed as still unscanned (or unread).

**Validates: Requirements 6.1, 6.2**

### Property 13: Everything parsed is cached, and a repeat lookup is free

*For any* lookup that finishes with no cap or budget stop, every Page_Scan and Household_Reading produced, including zero-entry scans, is in the Reader_Cache under its key before the producing response returns. No Page is read successfully more than once. Running the same Lookup_Request again makes 0 S3 requests for scanned Pages, 0 model calls, adds 0 micro-dollars to the Spend_Ledger, and returns an equal `LookupResult`.

**Validates: Requirements 1.5, 4.4, 6.3, 7.2, 7.11, 10.2, 10.3**

### Property 14: Failures are never cached and are retried later

*For any* page whose fetch, scan or read fails in any way (timeout, error, cut-off output, unparseable output, or a fetched and decoded image whose Street_Crop or Address_Crop cannot be cut) on both attempts, the Reader_Cache holds nothing for that page. A page whose crop cannot be cut is `fetch_failed` with zero model calls and no one-image request. When a later lookup needs the page, it makes a new fetch or model call.

**Validates: Requirements 3.7, 3.11, 4.5, 6.4, 7.9, 10.6**

### Property 15: Invalid cached values are misses and get replaced

*For any* stored value at a scan or reading key that fails strict validation (malformed JSON, wrong kind, missing or wrong-typed field, extra key, legibility `unknown`, line out of range or repeated), the cache returns a miss. A reading is never repaired on the way out of the cache. After the next successful model result for that key, the cache returns that result.

**Validates: Requirements 7.13, 10.9**

### Property 16: Cache keys separate every component

*For any* two (ED, file, model, Prompt_Version) tuples, including file names containing `:`, `/` and `%`, the scan keys are equal only if the tuples are equal. The same holds for reading keys. No reader key starts with `geo:`.

**Validates: Requirements 10.1, 10.4**

### Property 17: Outcome selection and honest messages

*For any* progress state (Page states, Line_Match strengths among `exact`, `street_snapped` and `street_unconfirmed`, budget and cap stop flags), `outcome` returns the first applicable rule of Req 9.1: `found` for any `exact` match, `found_unconfirmed` for no `exact` match and at least one `street_snapped` or `street_unconfirmed` match, then `budget_exhausted`, `partial` and `not_found`. **[Amended 25 Nov 2026 (zero-choice lookup)]** The message states that the number was not found only for `not_found`, and for `partial` only "on the pages we read". Results for `not_found`, `partial` and `budget_exhausted` hold no Person_Record at the requested address (Nearby_Households are separate, Property 64). Their Search_Report lists every failed or unscanned Page with one cause.

**Validates: Requirements 3.8, 9.1, 9.2, 9.3, 24.1, 24.3, 24.6**

### Property 18: Household_Reading parsing strips extras and round-trips

*For any* JSON value shaped like a read response, with extra fields (including arbitrary extra keys on persons), out-of-range lines and wrong-typed or missing person fields mixed in:
- `parseReading` returns `null` exactly when the value is structurally invalid (not an object, `persons` missing or not an array, an entry that is not an object, an entry whose `line` is not an integer, a `max_tokens` stop) or any entry has legibility `unknown`.
- Otherwise it returns persons with exactly the 11 Person_Record fields and runtime legibility values. A person whose field failed is kept with that field set to its uncertain value and legibility at least as high as `unclear`. Every field of every other person, and every passing field, is identical to the input.
- Serializing then parsing a returned reading yields an equal reading.

**Validates: Requirements 7.2, 7.9, 7.10, 7.13, 7.14, 12.2**

### Property 19: Ditto surnames come from the nearest earlier written surname

*For any* list of persons on a page, after `postProcess` every person with `surname_from_ditto` true has the surname of the nearest earlier person with `surname_from_ditto` false and a non-empty surname. When no such person exists, the surname is empty and legibility is at least `unclear`. Non-ditto surnames are unchanged.

**Validates: Requirements 7.4**

### Property 20: Legibility only rises and values are never altered

*For any* parsed reading, `postProcess` changes no field other than ditto surnames and `legibility`. Legibility never decreases in the order clear < unclear < illegible. A person with an empty given name, or an empty non-ditto surname, ends `illegible`. `postProcess` is idempotent.

**Validates: Requirements 7.5, 7.6, 9.5**

### Property 21: Only persons inside the matched lines are returned

*For any* reading and Line_Match segment, `selectPersons` returns exactly the persons whose line is within [first_line, last_line], in ascending line order. When there are none, the segment's status is `no_persons` and it keeps its Evidence.

**Validates: Requirements 7.7, 7.8**

### Property 22: At most 8 Pages are read per lookup

*For any* set of Line_Matches across EDs, the read plan is the first 8 distinct Pages in candidate-ED order, then image order. Cached Pages count toward the 8. Every segment on a later Page has status `not_read`, keeps its Evidence and has no persons.

**Validates: Requirements 7.12**

### Property 23: Evidence always points at the source line

*For any* returned person, its Evidence has a non-empty ED, file, image URL and crop URL, an image index ≥ 1, a line 1–30, and a `geometry_source` of `detected` or `calibrated`. The ED, file and line equal those of the Page and Person_Record it was read from, and both URLs encode that same Page and line, the crop URL with the current `g` parameter (`?g=<Geometry_Version>`). A person whose Evidence fails these checks is absent from the response while the others remain.

**Validates: Requirements 8.1, 8.2, 8.9, 19.13**

### Property 24: Line_Crop box is the page's Line_Band, rounded outward

*For any* page image and line 1–30, the Line_Crop route cuts the pixel box `bandPixelBox(band, W, H)` of the Line_Band that `computeGeometry` returns for that same decoded image, and nothing derived from the Household_Crop box or a fixed percentage. That box contains the band and differs from it by less than one pixel on each edge, is ordered from top to bottom as the lines are, and gives a JPEG of width 1,600. Two renders of the same image and line under the same Geometry_Version are byte-identical. *For any* line outside 1–30 or non-integer, or any ED or file not in the Page_Index, or any suppressed (ED, file, line), the route returns 404 with zero S3 requests.

**Validates: Requirements 8.4, 8.5, 8.7, 19.1, 19.9**

### Property 25: Suppressed people never appear

*For any* Suppression_List and lookup result, including results built entirely from cached readings, no returned person matches a suppressed (ED, file, line). Each suppressed line appears only as a line number in `suppressed_lines`. The Line_Crop route returns 404 for every suppressed triple without an S3 request. A header entry for an (ED, file) makes every segment of that Page carry `header: null` (cached headers included), makes the Header_Crop route return 404 without an S3 request, and changes no person; a person entry changes no header.

**Validates: Requirements 8.7, 9.6, 9.7, 18.18, 18.19**

### Property 26: Results carry strength, uncertainty and the report link

*For any* assembled result with at least one Line_Match, every match carries its `match_strength`, `low_confidence`, `written_streets` and `street_basis`. Every `street_unconfirmed` match carries the `street_note` "street not legible on the page" and every `street_snapped` match carries "street read differently, matched to the nearest known street". `street_snapped_to` is non-empty only on lines that were snapped. `report_link` is present even when every segment is `suppressed`, `no_persons` or `read_failed`. A result with no Line_Match has no `report_link`.

**Validates: Requirements 9.4, 9.5, 9.8, 21.7, 22.4, 22.6**

### Property 27: Spend accounting never exceeds the Daily_Budget

*For any* daily budget and any interleaving of concurrent model calls (with generated token usage, or none for timeouts), the following hold:
- Every completed call adds `costMicro(in, out)` to the day's ledger, or its worst case when usage is missing.
- No call starts unless the ledger total plus its worst case is ≤ the budget.
- The final ledger total never exceeds the budget.
- After a refusal, the lookup serves cached pages and returns the `budget_exhausted` notice.

**Validates: Requirements 4.3, 11.1, 11.2, 11.3, 11.4**

### Property 28: Lookup_Caps bound every lookup

*For any* caps (pages, calls) and lookup size, the number of Pages given a model scan never exceeds the page cap. Model calls, retries and reads included, never exceed the call cap. **[Amended 25 Nov 2026 (zero-choice lookup)]** Nearby_Household reads and header reads count as calls. When a cap stops a lookup with no Line_Match, the outcome is `partial` with `search_report.stop` naming that cap. Unset or invalid caps give 200 and 250.

**Validates: Requirements 11.6, 11.7, 23.3, 23.5**

### Property 29: Environment limits parse safely

*For any* string or absent value of `READER_DAILY_BUDGET_USD`, model calls are enabled only when it parses as a finite number > 0. *For any* value of `READER_MAX_PAGES` or `READER_MAX_CALLS`, the cap used is the value when it is a whole number > 0, and the default (100 or 120) otherwise.

**Validates: Requirements 11.5, 11.7**

### Property 30: Logs never hold person data or the address

*For any* lookup with generated names, occupations, birthplaces, house numbers and streets (made distinctive so that a substring check is meaningful), no captured log line contains any of those values, and every log line parses as a `LogEvent` with only whitelisted fields.

**Validates: Requirements 12.7**

### Property 31: Page_Index preserves metadata order and is deterministic

*For any* synthetic NARA metadata with 1–20 EDs per city, including EDs split across several records, the builder writes one entry per distinct ED. Expanding its runs reproduces every record's file list in metadata order, each with its own folder, so image index equals position. Two runs produce byte-identical files. (hypothesis)

**Validates: Requirements 2.1, 2.2, 2.3**

### Property 32: Ward 3 is matched exactly

*For any* district name and description containing "Ward" with optional "No." or "#" and a number from 0 to 99, embedded in random text, the selector's ward equals the first such number. The ED counts as ward 3 only when that number is 3. A ward metadata field, when present, takes precedence. (hypothesis)

**Validates: Requirements 17.3**

### Property 33: Showcase selection requires every boundary to be allowed

*For any* synthetic ED whose Bounded-by clause lists 1–6 boundaries drawn from the allowed list and from other street names, the ED is selected if and only if every boundary is allowed (and, for Boston, its ward is 3). EDs with no Bounded-by clause or an `N/A` description are reported and never selected. (hypothesis)

**Validates: Requirements 17.4, 17.5, 17.6**

### Property 34: Showcase output is ordered, unique and deterministic

*For any* synthetic metadata, `showcases.json` lists each selected ED once, sorted by (city, ed), with the description byte-identical to the metadata. Two runs produce byte-identical files. (hypothesis)

**Validates: Requirements 17.7, 17.8**

### Property 35: Pre-read selects exactly the missing pages

*For any* Showcase_EDs, Showcase_Pages and pre-populated cache, the scan stage selects exactly the Pages of Showcase_EDs with no cached scan. The read stage selects exactly the listed Pages with no cached reading and a cached scan, and reports the listed Pages with no cached scan as "scan missing".

**Validates: Requirements 13.4, 13.7, 13.8**

### Property 36: Pre-read estimate formula

*For any* selection size, the printed estimate equals the page count × (measured input tokens × batch input price + measured output tokens × batch output price) for that stage's model. The measured scan input is the measured Address_Crop tokens plus the Street_Crop tokens (2,700 + 250), so 1,199 Pages give at most $0.80.

**Validates: Requirements 13.9, 13.16**

### Property 37: Failed batch results are never written

*For any* mix of batch results (succeeded with valid output, succeeded with unparseable output, errored, canceled, expired), the cache gains entries exactly for the valid successes under the runtime keys. The report lists every other page with its failure type, and the exit status is non-zero exactly when that list is non-empty.

**Validates: Requirements 13.11, 13.12, 13.13**

### Property 38: Harness gates compare unrounded ratios

*For any* measured counts, floors and baseline counts, a measure passes exactly when correct/scored ≥ the floor and ≥ the baseline ratio, compared as exact fractions with cross-multiplication. The run exits 0 only when every gated measure passes. Without `--update-baseline`, or with any floor failing, the baseline file is byte-identical afterwards.

**Validates: Requirements 14.5, 14.6, 14.7, 14.9**

### Property 39: Recording_Adapter defaults and round trip

*For any* prototype household recording with integer, null or absent ages, adapting sets legibility `unknown` and `surname_from_ditto` false where absent, sets `age_as_written` to the decimal string (or `""`), and copies shared fields unchanged. Removing the defaulted fields and converting `age_as_written` back yields the original recorded fields and values.

**Validates: Requirements 14.15, 14.18**

### Property 40: Header fields are as written or null, one call per matched page, cached repeat is free

*For any* lookup with 1–8 matched Pages (plus unmatched Pages and a 9th `not_read` match), any generated Header_Model outputs (valid strings and `null`, whitespace-only strings, wrong-typed or missing fields, extra keys, unparseable text, `max_tokens` stops, call errors) and any cache state:
- The number of Header_Model calls equals the number of matched read-plan Pages with no cached header (plus one retry per failed attempt). There is no call for an unmatched or `not_read` Page and none in a scan request.
- Every returned header has exactly the three fields. Each equals the model's string unchanged, or `null` when the model gave `null`, a missing field, a non-string or a whitespace-only string. No field ever holds a string that the model did not return.
- The image sent has the BOX_HEADER output size.
- A header that fails on both attempts is `null` with the notice `header_failed` and is absent from the cache. The persons, matches and outcome equal those of the same lookup with header reading disabled.
- A valid header, including one with three `null` fields, is in the cache before the response returns. Repeating the lookup makes 0 header calls, adds $0 to the Spend_Ledger and returns equal headers.

**Validates: Requirements 18.1, 18.2, 18.3, 18.5, 18.6, 18.7, 18.8, 18.9, 18.16**

### Property 41: Street_Crop geometry, orientation and one fetch

*For any* page size (W, H) with 1,000 ≤ W, H ≤ 8,000, including every pair of multiples of 500 in that range:
- `cropBox(W, H, BOX_STREET)` equals the box of the golden `street_rows` written from `pipeline/lib.py crop()` with the same rounding rule as the Address_Crop. Its top and bottom equal those of BOX_STRIP at the same size.
- The Street_Crop output has width equal to the unrotated height and height equal to the unrotated width of that geometry, with max(width, height) ≤ 2,576 and width·height ≤ 3,750,000, and the aspect ratio of the rotated box.
- A generated JPEG run through `makeStreetCrop` gives a single-channel image of exactly that size, and a mark at height fraction f of column 1 (line 1 at f = 0) appears at distance fraction f from the right edge, within one output pixel.
- `makeScanCrops` makes no S3 request: a scan of one Page makes one image fetch for both crops.

**Validates: Requirements 3.9, 3.10**

### Property 42: Unit_Split applies exactly when the rule says, and is idempotent

*For any* Scan_Entry (house number empty or not, with or without whitespace; unit strings built from a leading number of 0–7 digits, a separator of spaces, tabs or none, a first word that is or is not an Apartment_Floor_Token, and a rest), `unitSplit` changes the entry exactly when the house number is empty, the trimmed unit starts with a number of 2 to 5 digits, that number is followed by whitespace and a rest, and the first word of the rest is an Apartment_Floor_Token. Then `house_number` is that number and `unit` is the rest, trimmed. A leading number of 1 digit or of 6 or more digits never splits. `line`, `street` and `confidence` are never changed. `unitSplit(unitSplit(e))` equals `unitSplit(e)`. The four examples of Req 5.12 (`74 1F`, `76 22`, `1393 1st`, `1417 Apt 101`) are in the generator and `2 Fl` stays.

**Validates: Requirements 5.12, 5.13, 5.14**

### Property 43: Interpretation only moves text between `house_number` and `unit`, and never changes the stored scan

*For any* sequence of Page_Scans, `interpretPages` leaves the input scans deep-equal to a copy taken before the call (the inputs are deep-frozen in the test). For every interpreted entry, `line`, `street` and `confidence` equal the raw entry's, and the whitespace-collapsed text `house_number + " " + unit` equals that of the raw entry, so no character is invented, dropped or changed. An entry whose `house_number` is non-empty and is not a lone 1–2 digit number is returned equal. After a lookup that scans, interprets and matches, `cache.getScan` returns the raw Page_Scan as the model gave it.

**Validates: Requirements 5.1, 5.14**

### Property 44: The Carried_House_Number crosses only consecutive scanned Pages

*For any* ED slots (scanned, `fetch_failed`, `scan_failed` or `unscanned` Pages, with image-index gaps), the Carried_House_Number at the first line of a scanned Page equals the last kept house of the previous Page when the previous slot is scanned and its image index is one less, and is empty otherwise. An entry the Apartment_Rule empties leaves the Carried_House_Number unchanged. A kept house number, of 1, 2 or more digits, becomes the Carried_House_Number. The result equals a per-line reference that holds the carried house as a string.

**Validates: Requirements 5.2, 5.3, 5.16, 5.17**

### Property 45: A scan call carries exactly two images from one fetch, or no call at all

*For any* page size and any generated failure of the two crops, `scanPage` on an uncached Page satisfies the following.
- It fetches the image from S3 at most twice (Property 4) and never fetches a second time for the Street_Crop.
- Every model call sent has `imagesJpeg` of length 2. The first image has the Address_Crop output size and the second the rotated Street_Crop output size. The request prompt is `SCAN_PROMPT` and the cache key uses `scan-2026-11-24a`.
- When `makeScanCrops` throws, the Page is `fetch_failed`, no model call is made (so no call with one image exists), and nothing is cached.
- A Page_Scan cached under the earlier Prompt_Version `scan-2026-11-22a` is a miss.

**Validates: Requirements 3.4, 3.10, 3.11, 4.1, 4.9, 10.1**

### Property 46: The scan input estimate counts both images

*For any* list of 1–2 image sizes, `estIn(width, height, extraImages)` equals `ceil(Σ width·height / 750) + 600`, and `worstMicro(model, width, height, maxTokens, extraImages)` is at least the `worstMicro` of the first image alone. For any scan with a Street_Crop, the booked worst-case reservation is greater than that of the Address_Crop alone, and the settled cost of a call that reported usage equals `usageCostMicro` of that usage.

**Validates: Requirements 4.10, 11.2**

### Property 47: NYC_Boston measures are reported, never gated, and never touch the baseline

*For any* NYC_Boston recordings (generated Page_Scans for both pages, including empty and all-wrong ones) and any state of the other measures, the harness exit code equals the exit code of the same run without the recordings. `reader_baseline.json` is byte-identical afterwards, and a baseline written with `--update-baseline` holds no NYC_Boston data. Each NYC measure is printed as one line with floor `none` and baseline `none`. With no recordings file, the output says `no recordings` and the run is not an error. With a recording for only one page, or a stored key hash that differs from the key's hash, the run exits non-zero naming the ED and page, or the NYC_Boston_Key, before any page is scored.

**Validates: Requirements 14.20, 14.21, 14.22, 14.23, 14.24**

### Property 48: NYC_Boston scoring equals a per-entry reference

*For any* generated key page (entries on lines 1–30 with empty and non-empty `street`, `house` and `unit`, and a top-level `_provenance` string) and any Page_Scan, `scoreNycBoston` gives, for each of house number, unit, street as written and street effective, a scored count equal to the number of key entries with a written value, and a correct count equal to a naive reference: the scan entry is found by the line rule of Req 14.3, the house number is compared after the Unit_Split and the amended Apartment_Rule by `nhouse()`, the unit by `nunit()`, the street as written by the runtime `streetMatch` on the Written_Street, and the street effective by `streetMatch` on the Effective_Street or its snapped street, with an empty Effective_Street wrong. A key entry with no scan entry counts as wrong in all four measures. `_provenance` is never scored as a page.

**Validates: Requirements 14.19, 14.25**

### Property 49: Recordings file round trip and key binding

*For any* valid recordings object, parsing its serialization gives an equal object. `adaptNycBostonPage(page)` equals `parseScan(page.response_text, page.stop_reason)` and passes the runtime Page_Scan parser. *For any* change of one byte of the key content, the stored `key_sha256` no longer equals the hash of the key and the harness refuses to score.

**Validates: Requirements 14.16, 14.23, 15.14**

### Property 50: The NYC_Boston_Paid_Eval gate, spend bound and no-overwrite rule

*For any* combination of the `--confirm-spend` flag (present or absent), the environment key (set, blank or absent), the recordings file (absent, complete, partial, or holding arbitrary bytes) and per-page model outcomes (success, one failure then success, two failures), run with a mock S3 fetch and a mock model client, the script satisfies all of the following.
- Without `--confirm-spend`: exit code 1, zero S3 requests, zero client constructions, zero model calls and no file written, and the plan and estimate were printed first.
- With `--confirm-spend` and no key: a non-zero exit code, zero S3 requests and model calls, no file written, and no part of any key value in the output.
- The planned call count printed is at most 2, and is 0 when the recordings file exists. The model calls made are at most 4. Every call has two images.
- The bytes of a file that existed before the run are identical after it. The only file the run can create is the recordings file, and only when it did not exist.
- The printed actual cost equals the sum of `usageCostMicro` over the mock calls, and the exit code is 0 exactly when both pages end recorded.

**Validates: Requirements 15.10, 15.11, 15.12, 15.13, 15.14, 15.15, 15.16**

### Property 51: Line_Geometry always returns 30 ordered, in-page bands and never throws

*For any* decodable grayscale image of any size (including sides below 1,000 px and above 8,000 px, blank images, uniform noise, random content, images with fewer than 20 columns or 100 rows in the profile region, and rotated grids), `computeGeometry` does not throw and returns exactly 30 bands, each with the four fields as fractions between 0 and 1 with `left < right` and `top < bottom`, with the same `left` and `right` in every band, with strictly increasing centres from top to bottom, and with a `source` that is `detected` or `calibrated` and the current Geometry_Version. A `calibrated` result equals the Calibrated_Geometry exactly (no band is mixed with a detected one).

**Validates: Requirements 19.1, 19.5**

### Property 52: Line_Geometry is a deterministic function of the pixels

*For any* image, two calls of `computeGeometry` on the same pixels return identical bands, source and located-rule count, and the result does not change with the ED, file name, line number or time of the call. Two decodes of the same JPEG bytes give identical results (a test runs the decode and the geometry twice, once in a child process).

**Validates: Requirements 19.6**

### Property 53: The Calibrated_Geometry has the measured shape on every page size

*For any* page size from 1,000 × 1,000 to 8,000 × 8,000 px, the Calibrated_Geometry converted to pixels with `bandPixelBox` has 30 bands ordered from top to bottom and inside the page, the centre of line 1 at 28.5% of the height and the centre of line 30 at 65.707% of the height (each within 1 px), the half-height 0.78% of the height (within 1 px), and the horizontal extent 6.0% to 52.5% of the width (within 1 px). The fractions do not depend on the size.

**Validates: Requirements 19.2**

### Property 54: Drawn grids are detected, and grids outside the tolerance fall back

*For any* synthetic page that draws the 31 rules of a grid with a line 1 centre shifted by up to ±2.5% of the page height from 28.5% and a pitch scaled by up to ±8% from 1.283%, with printed column lines that stop under line 30 and any decoy heavy rules above the schedule, `computeGeometry` returns `detected` and every band centre is within 0.1 pitch of the drawn centre. *For any* synthetic page that is blank, uniform noise, has 17 rules (below the minimum of 18), has column lines that are missing, end half a pitch above the rule under line 30 or have a rival end, has a pitch 12% above or below the calibrated pitch, has a line 1 centre at 18% or at 40% of the page height, or is rotated by 90 degrees, `computeGeometry` returns `calibrated` with the Calibrated_Geometry. A grid whose line 1 centre is 4.0% of the page height above or below 28.5% is inside the confidence range (22.0%–35.0%) and returns `detected`.

**Validates: Requirements 19.3, 19.4, 19.5, 20.6**

### Property 55: `line_box_pct` and the Line_Crop are cut from the same Line_Band

*For any* page image and line 1–30, the `line_box_pct` that the Evidence builder derives from the Page_Geometry of that image equals `lineBoxPct` of the band that the Line_Crop route uses for the same ED, file, line and Geometry_Version, within 0.001 percentage points on each of `x`, `y`, `w` and `h`, and the route's pixel box is that band rounded outward by less than one pixel on each edge. `geometry_source` in the Evidence equals the `source` of that geometry.

**Validates: Requirements 8.9, 19.1, 19.10**

### Property 56: The Page_Geometry cache accepts only valid values and never fails a read

*For any* stored value at a Page_Geometry key (valid, with another Geometry_Version, with 29 or 31 bands, with an unordered or out-of-page band, with a `source` that is neither `detected` nor `calibrated`, with an extra key, or not JSON), `getGeometry` returns the geometry only for the valid value of the current version, and a miss otherwise, without repairing it. *For any* read request whose Page_Geometry cannot be obtained (a missing cache entry with a failed, slow or skipped fetch, or undecodable bytes), the response still holds every Person_Record, the Evidence of those people holds the Calibrated_Geometry's `line_box_pct` with `geometry_source` `calibrated`, nothing is stored for the Page, the Page's fetch attempt count is unchanged, and the Lookup_Outcome and every Line_Status equal those of the same request with the geometry step disabled. A read request served entirely from the cache with a cached geometry makes 0 S3 requests and 0 model calls. A request for a Page whose readings are cached but whose geometry is not makes one S3 request, no model call, adds $0 to the Spend_Ledger, and stores the geometry before it returns.

**Validates: Requirements 19.11, 19.12**

### Property 57: The `g` parameter decides the caching headers, and nothing else

*For any* value of the `g` query parameter (absent, empty, equal to the current Geometry_Version, equal to it in another case, equal to an earlier version, or arbitrary text) and any valid ED, file and line, the Line_Crop route returns the same JPEG bytes, with the 30-day `Cache-Control` when `g` equals `GEOMETRY_VERSION` exactly and `Cache-Control: no-store` otherwise. For any `g`, a line outside 1–30, an unknown page or a suppressed line is a 404 with zero S3 requests (these checks come first), and an undecodable image or a failed fetch is a 502 with `no-store`, nothing stored and no model call.

**Validates: Requirements 8.5, 8.6, 8.7, 19.13, 19.14, 19.17**

### Property 58: Street_Continuity never invents a street, never chains and is idempotent

*For any* Page of generated lines (house numbers with repeats, Written_Streets drawn from a few spellings and streets, empty streets, lines with no entry, a carried street from the previous Page), after `inheritStreets`:
- every line with `street_basis` `inherited` has an Effective_Street equal, character for character, to the `written_street` of a line of the same Page that has the same house number and a non-empty `written_street`, and that line is the nearest such line by line number (the earlier one on a tie);
- a line gets an inherited street only when every pair of the collected Written_Streets is a Street_Match, and only when it has a non-empty house and an empty `written_street`;
- a line with a non-empty `written_street` keeps it as its Effective_Street with basis `written`;
- a line with no collected street keeps its carried street (basis `carried`), or has an empty Effective_Street with basis `none`;
- applying the step again to its own output, with the lines whose basis is `inherited` treated as lines with an empty `written_street`, gives the same Effective_Streets;
- the carried street handed to the next Page is the last Written_Street of this Page, never an inherited one.

**Validates: Requirements 21.1, 21.3, 21.4, 21.5, 21.6, 21.9, 21.11, 21.12**

### Property 59: Street_Snap is pure, order independent and snaps only when the rule says so

*For any* Effective_Street and any Known_Street_Set (including streets with directions, digits, empty cores, near-duplicates and Alias_Table pairs), `snapStreet` returns the same result for any ordering of the set and for a second call. It returns a street of the set or `""`, and `""` when the Effective_Street is empty or is already a Street_Match of a member. A non-empty result satisfies every condition of Req 22.2: similarity at least 0.88 (compared as an exact fraction), equal first letters of non-empty cores, no digit in either core, equal directions when both have one, and a lead over every other street of different Street_Key (Alias_Table relatives excepted) of at least 0.05; two or more unrelated streets at the highest similarity give `""`. Applying the snap to its own output (`applySnap(e) = snap(e) || e`) changes nothing. The pruned search equals the naive search over the whole set. The function reads no street of the other city, no test key and not the street of the request.

**Validates: Requirements 22.1, 22.2, 22.3, 22.7, 22.8, 22.12**

### Property 60: Street_Similarity equals difflib's ratio

*For any* pair of generated street texts (lowercase letters, digits and spaces, 0–100 characters, with repeated characters and shared prefixes), the runtime `similarity(a, b)` gives the same matching-character count `M` as the independent `matchingChars` port of the Reader_Harness for the same arguments, and `2·M/(len(a)+len(b))` equals the ratio of a straightforward quadratic implementation of difflib's longest-matching-block recursion written in the test. *For all* rows of the committed golden table `tests/fixtures/street_similarity_golden.json` (at least 100 pairs, including `blue quill ave` against `blue hill ave` at 0.8889, at least 10 pairs below 0.88 and at least 10 at or above it, and pairs with directions, digits and empty cores), `m` and `t` are equal and `ratio` is within 1e-12 of Python's. *For all* at least 20 snap rows of the table, `snapStreet` gives the expected street or none.

**Validates: Requirements 22.11**

### Property 61: Match_Strength with a snap, and what the result shows

*For any* Effective_Address line whose house equals the requested house: with an empty Effective_Street the run is `street_unconfirmed`; with an Effective_Street that is a Street_Match for the requested street it is `exact` (inherited streets included, snapped or not); with a non-empty Effective_Street that is not a Street_Match and a `street_snapped_to` that is a Street_Match it is `street_snapped`; otherwise it is no match. A run is a maximal sequence of consecutive lines of one strength. For every Line_Match, `written_streets` are exactly the distinct non-empty Written_Streets of its lines as stored, in line order, so no Effective_Street that was not written on a line appears as written, and `street_basis` is `written` when every line is `written`, else `inherited` when any line is `inherited`, else `carried` when any line is `carried`, and `none` only for a run with no street. The street of the Lookup_Request is never changed.

**Validates: Requirements 21.7, 21.8, 22.4, 22.5, 22.6**

### Property 62: The Street_Name_List is deterministic, bounded and name-complete (hypothesis)

*For any* synthetic TIGER `featnames` and `edges` rows (generated names, MTFCC classes with and without a named road class, alternate names, repeated names with different spellings and ordinal suffixes) for the two counties, two runs of the builder give byte-identical files. Every named-road `FULLNAME` of either file and every Alias_Table name of the city appears in its city's list (de-duplicated by Street_Key), no name of a non-road class does, the file is at most 1,500,000 bytes, and when a zip is missing or unparseable, a city has no names, or the output would exceed the limit, the builder exits non-zero, writes no partial file and leaves an existing file byte-identical. The builder makes no network request.

**Validates: Requirements 22.9**

### Property 63: Every not-found or partial outcome accounts for every page

*For any* lookup of 1–6 EDs with 1–200 Pages each, any failures, any cap values and any budget stop, with no Line_Match, the Search_Report satisfies `pages_read + Σ unread = total_pages` per ED and in total, and `total_pages` equals the Page_Index sum. `not_found` occurs only with `pages_read == total_pages`. `partial` occurs only with fewer Pages read, and `unread_by_cause` sums to the difference. Every unread Page has exactly one cause, and `stop` is the first limit hit.

**Validates: Requirements 9.1, 23.5, 23.9, 24.1, 27.2, 27.3, 27.4, 27.5, 28.2**

### Property 64: Every nearby household carries its source

*For any* generated Page_Scans and Household_Readings, every Nearby_Household has an ED, a file, `first_line ≤ last_line` within 1–30, one Evidence per line (Line_Crop URL unless suppressed) and only persons the reading holds on those lines. A household without a usable reading is `not_read` or `read_failed` with no persons. At most 4 distinct Pages are read.

**Validates: Requirements 25.6, 25.7, 25.8, 25.9, 28.3**

### Property 65: Nearby selection is the nearest, parity first, and stable

*For any* Address_Lines and target, the selection equals a brute-force reference (sort by the key of section 24.4, take 2 distinct numbers per side and 2 variants). Adding a same-parity number farther than every selected number on its side changes nothing. Removing a selected number promotes the next by the key. Only lines of the requested street in the candidate EDs are selected.

**Validates: Requirements 25.1, 25.2, 25.3, 25.4, 25.5, 25.11, 28.3, 28.4**

### Property 66: Reason codes appear exactly when their page evidence holds

*For any* generated interpreted Page_Scans and requested house number with outcome `not_found`, each Absence_Reason is emitted if and only if a direct reference implementation of its predicate holds. `street_not_on_pages` never appears with another code. `partial` has no codes, and no message holds renumbering, demolition or construction wording.

**Validates: Requirements 26.1, 26.2, 26.3, 26.4, 26.5, 26.6, 26.7, 26.9, 28.5**

### Property 67: No outcome asks for a choice, and the page cap fits adjacent districts

*For any* lookup state, the result has `retry ∈ {none, same_search}` (`same_search` only for `partial`), exactly one message, and no field listing EDs, Places or Candidates as options. The default caps are 200 Pages and 250 calls. The offline cap-fit test (Req 23.4) passes on the committed Page_Index and outlines: every single ED and every Adjacent_ED_Set of 2 or 3 EDs holds at most 200 Pages.

**Validates: Requirements 23.3, 23.4, 24.4, 24.5, 28.1**

### Property 68: Search_Report round trip

*For any* valid Search_Report, `parseSearchReport(JSON.parse(JSON.stringify(r)))` equals `r`. Any value with a count mismatch, an unknown key, an unknown cause or an unknown code is rejected.

**Validates: Requirements 27.1, 27.6, 27.7, 27.9**

## Error Handling

| Condition | Where | Behaviour | Requirement |
|---|---|---|---|
| Invalid lookup, scan or read body | validate.ts | 400 `invalid_request` + `invalid_fields`; no store, S3 or model access | 1.2, 6.9 |
| Page_Index missing or unparseable | pageIndex loader | 503 `reader_unavailable`; load retried on next request | 2.4 |
| Upstash credentials missing or malformed | route files | 503 `reader_unavailable` for lookup, scan and read; message names no value | 12.6 |
| Anthropic key missing | route files | `model = null`; cached pages served; uncached pages return `notice: "reader_unavailable"` | 12.6 |
| S3 timeout, connection error or 5xx | images.ts | One retry; then `fetch_failed` (not cached) | 3.2, 3.7 |
| S3 4xx or undecodable image | images.ts | `fetch_failed` immediately | 3.2, 3.7 |
| Page decodes but the Street_Crop (or Address_Crop) cannot be cut | images.ts, pageOps.ts | `fetch_failed` at once (final failed fetch attempt), no model call, nothing cached, no one-image request | 3.11 |
| Model error, timeout, `max_tokens` stop, structurally invalid output (scan: schema failure; read: see section 8, including a `unknown` legibility) | scan.ts / read.ts | One retry (same or next request); then `scan_failed` / `read_failed`; nothing cached; cost booked | 4.5, 7.9, 11.1, 11.2 |
| Request deadline reached | scan.ts / read.ts | Attempt counted; page returned unscanned; client re-sends it | 6.2 |
| Daily_Budget refused or unset | cost.ts | Cache-only; `notice: "budget_exhausted"`; `budget_stop` set | 11.4, 11.5 |
| Spend_Ledger read or write error | cost.ts | Refuse calls (fail closed); cache-only | 11.9 |
| Lookup cap reached | cost.ts | No more calls; outcome `partial` unless matched; Search_Report `stop` names the cap, unread Pages counted by cause (amended 25 Nov 2026) | 11.6, 23.5, 27.4 |
| Daily_Budget refuses a call mid-lookup | cost.ts, lookup.ts | No more calls; `partial` (or the match outcome) with `stop: "daily_budget"`, pages read and unread per ED; Nearby_Households from cached readings only; `retry: "same_search"`; never a picker | 23.9, 24.5 |
| Configured page cap below the candidates' total Pages | lookup.ts | Lookup proceeds; `cap_below_candidates` logged with counts only | 23.7 |
| Cache read error or invalid value | kv/upstash.ts, cache.ts | Miss; continue; invalid value overwritten by next good result | 10.7, 10.9 |
| Cache write error | kv/upstash.ts | Log `cache_write_failed` with key only; return the result | 10.8 |
| One bad field on one person in a structurally valid reading | read.ts | Person kept; that field becomes its uncertain value (`""`, `false`, `unclear`); legibility raised to at least `unclear`; nothing guessed | 7.14 |
| Header call fails twice, times out, or its output is structurally invalid | header.ts | `header: null` for that Page, notice `header_failed`; nothing cached; persons, matches and outcome unchanged; a later request retries | 18.9 |
| Header call refused by the guard (budget, cap, no key, ledger error) | header.ts, cost.ts | `header: null` with the guard's notice; persons unchanged | 18.10 |
| Header_Crop: unknown page | header route | 404, no S3 request | 18.14 |
| Header_Crop: S3 fails or > 8 s | header route | 502 `source_unavailable`, `no-store` | 18.15 |
| Header suppressed (header entry on the Suppression_List) | assembleResult, header route | `header: null` on every segment of the Page; Header_Crop route 404 with no S3 request. Persons unchanged | 18.18, 18.19 |
| Person Evidence invalid | evidence.ts | Drop that person; log `evidence_invalid` | 8.2 |
| Line_Crop: unknown page, bad line, suppressed | line route | 404, no S3 request | 8.5, 8.7 |
| Line_Crop: S3 fails or > 8 s | line route | 502 `source_unavailable`, `no-store` | 8.6 |
| Line_Crop: the fetched bytes cannot be decoded, or the band box is empty | line route | Same 502 as a failed fetch, `no-store`, nothing stored, no model call | 19.17 |
| Line_Crop: `g` missing, empty or not the current Geometry_Version | line route | Not an error: the crop of the current geometry with `Cache-Control: no-store` | 19.14 |
| Line_Geometry: blank, uniform, rotated, damaged or too small image; any internal error | lineGeometry.ts | Never throws; returns the Calibrated_Geometry with `source: "calibrated"` and 0 rules located | 19.5 |
| Detected grid fails any test of the Geometry_Confidence | lineGeometry.ts | The whole Detected_Geometry is discarded; the Calibrated_Geometry is used. No band is mixed | 19.4, 19.5 |
| Page_Geometry fetch fails, is slow (8 s) or is skipped by the deadline, or the bytes do not decode | geometryOps.ts | Nothing stored, no error, no attempt-ledger entry; the Evidence of the Page's people holds the Calibrated_Geometry and `geometry_source: "calibrated"`; every Person_Record is still returned | 19.12 |
| Cached Page_Geometry invalid (not 30 ordered in-page bands, another Geometry_Version, unknown source, extra key) | cache.ts | Miss; computed again on the next read request that has the image | 19.12, 10.9 |
| Known_Street_Set cannot be loaded (street list or outlines missing or unparseable) | streetNames.ts, handlers.ts | No Street_Snap for that ED; the Lookup returns the Written_Streets and Effective_Streets; log `street_names_unavailable` with the ED and no street text, once per ED per Lookup; no error to the user | 22.10 |
| Written street is not similar enough to any known street, is more similar to another street, or two streets tie | streets.ts | No snap (`street_snapped_to` is `""`); never corrected to the true street | 22.2, 22.3, 22.8 |
| Two Written_Streets of one house number on a Page disagree, or none is written | streets.ts | No inherited street; the carried street stays (basis `carried`) or none (basis `none`) | 21.3 |
| `build_street_names.py`: a TIGER zip or member missing or unparseable, a city with no names, or output over 1,500,000 bytes | pipeline script | Exit 1 naming the cause; no partial file; the previous file is untouched | 22.9 |
| Line_Contact_Sheet: `--lines` not a comma-separated list of integers 1–30 | line-contact-sheet.ts | No file written, exit non-zero | 20.7 |
| Line_Contact_Sheet or verification: some listed pages absent from `data/cache/pages/` | scripts | Contact sheet: other pages rendered, absent names listed, exit non-zero (all absent: no file). Verification: pages skipped, not counted as passed, `incomplete` when fewer than 10 verified, no network | 20.5, 20.9 |
| Verification: a check of 20.1 or 20.2 fails on a page | verify-geometry.ts | Failure line with ED, file, check, line, expected and found; continue with the other pages; exit non-zero | 20.12 |
| Builder / selector input errors | Python tools | Exit 1 naming the cause and IDs; existing output untouched (temp file + rename) | 2.5, 2.6, 17.10 |
| Pre-read validation, rejected batch, missing key or Upstash pair | preread script | Exit 1, nothing written, key and credentials never printed | 13.2, 13.6, 13.18 |
| Pre-read per-page batch failure | preread script | Page not written, listed in report, exit 1 after keeping successes | 13.12, 13.13 |
| Harness network attempt, key hash change, missing recording | eval-reader.ts | Exit 1 naming host / key / page; baseline untouched | 14.2, 14.10, 14.12 |
| NYC_Boston recordings: absent / one page only / key hash differs / page does not convert | eval-reader.ts | Absent: `no recordings`, no error. One page, a hash mismatch or a bad page: exit 1 naming the ED and page or the NYC_Boston_Key, before scoring. Baseline untouched | 14.21, 14.22, 14.23 |
| NYC_Boston_Paid_Eval without `--confirm-spend` | record-nyc-boston.ts | Print plan and estimate, message, exit 1; no network, no model call, no file | 15.11 |
| NYC_Boston_Paid_Eval without a key | record-nyc-boston.ts | Exit 1, "key is missing", no call, no file, no key text | 15.12 |
| NYC_Boston_Paid_Eval: recordings file already exists | record-nyc-boston.ts | No call, no write. Pages listed `recording exists` or `missing from the existing file`; exit 0 if both exist, else 1 | 15.15 |
| NYC_Boston_Paid_Eval: a page fails after its retry | record-nyc-boston.ts | Keep the saved page, list the failed page, print cost so far, exit 1 | 15.16 |

Unexpected exceptions in a handler return 500 `{error: "internal"}`, with the stack logged as a code only.

## Testing Strategy

Every component has a free offline test. No test calls the Claude API (section 15 guard). The two commands that gate changes are `.venv/bin/pytest -q` and `npm --prefix app test -- --run`.

**Property-based tests.** Each correctness property is implemented by a single property test with at least 100 iterations (`fc.assert(..., { numRuns: 100 })`; hypothesis `@settings(max_examples=100)`). Each test carries the tag comment `// Feature: page-reader, Property <n>: <property title>` (or `#` in Python). fast-check covers Properties 1–30 and 35–61, and hypothesis covers 31–34 and 62. Generators include the edge cases the prework marked: zero-entry scans, failed slots between pages, callback pages at the end of an ED, empty streets, `½` fractions, letter suffixes, `N/A` descriptions, Ward 13 and Ward 30, and, for the Manhattan and Boston layout, empty `house_number` with `74 1F`-style units, lone 1–2 digit numbers after houses of fewer, equal and more digits, 1-digit and 6-digit leading numbers, and crop failures, and, for the geometry and street rules, synthetic grids with decoy rules, shifted and rescaled grids, lines with no street beside a house that is written with a street elsewhere on the Page, and streets one letter away from a known street.

**Example and integration tests** (vitest unless noted):

| Area | Tests |
|---|---|
| Prompts | Snapshot of the scan and read requests (model, `max_tokens`, effort, schema, prompt text); the scan prompt starts with `SCAN_PROMPT_HEAD`, contains the `pipeline/run_pages.py` PROMPT byte for byte, ends with `SCAN_PROMPT_TAIL`, names image 2 and the three examples `74/1F`, `1393/1st`, `1417/Apt 101` (the old "equals run_pages.py PROMPT" check becomes "contains"); `SCAN_PROMPT_VERSION` is `scan-2026-11-24a` and differs from `scan-2026-11-22a`; prompt-lock hash check, and the `read` and `header` lock entries equal their committed values (4.1, 4.7–4.9, 7.1, 7.3) |
| Privacy | pytest `tests/test_reader_privacy.py`: whole-word `race` / `color` and `column 9` absent from `prompts.ts`, `types.ts`, `cache.ts`, schemas and the response types (12.1, 12.4) |
| Secrets | Static check: only the route files (the resolver's and the five reader routes) read `process.env` (extends the resolver test); responses and logs from a run with fake secret values contain none of them (12.5, 12.6) |
| Crop parity | pytest asserts `crop_geometry_golden.json` equals fresh `lib.py` output, including the new `street_box` and `street_rows` keys, and that the existing `boxes` and `rows` values are unchanged; vitest Properties 3 and 41 read it; a sharp test on a synthetic page checks the Street_Crop orientation (3.6, 3.9) |
| Crops sent | Mock model records the images it receives: a scan call has two images, the first with the BOX_STRIP output size and the second with the rotated BOX_STREET output size; read images equal BOX_TOP size; a page whose Street_Crop cannot be cut makes no call (3.4, 3.5, 3.11) |
| Scorer parity | pytest `test_reader_reference.py` checks the committed Python reference; vitest checks that the TS scorer with the interpretation off (`apartmentRule: false`, raw entries) equals it; recordings give lookup pairs ≥ `lookups()` (5.11, 14.3, 14.4) |
| Interpretation | Examples: `74`/`1F`, `76`/`22`, `1393`/`1st`, `1417`/`Apt 101` split; `2 Fl` does not; `2` after `688` is an apartment; `76` after `74`, `76` with nothing carried and `5` after `7` stay houses; the Boston line 29 case (`17` over `1st` after `1395`) stays a house number, and the same `17` with no unit after `1395` is an apartment (19.2, 19.5, 5.15, 5.16). `harness.test.ts` runs the recorded Chicago and Detroit scans through `interpretPages` and checks the house-number measures stay at or above the committed baseline (Sonnet 367/369, Haiku 357/367) and the floors (5.18) |
| Harness CLI | Temp repo copies: network attempt, key hash change, missing recording, `--update-baseline` pass and fail, inputs unchanged, summary format, under 30 s (14.1–14.14); NYC_Boston cases with synthetic recordings made from the key: no file, both pages, one page, key hash mismatch, stale Prompt_Version note, baseline bytes unchanged, exit code unchanged (14.19–14.24); pytest wrapper runs the real CLI |
| Isolation of the harness | `evalReaderIsolation.test.ts` (section 20.6): `eval-reader.ts` and `reader-eval/*` name no SDK or Claude client; no other file reachable from them builds one |
| Adapter isolation | No file under `app/src` imports `scripts/reader-eval` (14.17) |
| Cost scenario | 2 EDs, 43 uncached pages, 2 matched pages and 2 header calls, scan tokens 2,950 in / 900 out (measured 2,700 plus the Street_Crop's 250), read 5,550 / 2,000 → ledger ≤ 150,000 micro-dollars (about 94,635), and the same at 3,300 scan input for the longer prompt (11.8, 4.10, 18.17); ledger store failure → no calls (11.9) |
| Stores | Upstash binding with mocked `fetch`: prefix, MGET, INCRBY, error-as-miss, write-failure log without value (10.4, 10.7, 10.8); routes and the Showcase_Preread bind Upstash under the same `rd:v1:` key functions; tests bind memory; harness and Paid_Eval bind memory or file under `tests/results/`; no git-tracked file under `data/` or `app/data/` holds an `rd:v1:` key (10.5) |
| Line_Crop route | 200 JPEG + cache headers when `g` is current; `g` absent, empty or old → same bytes with `no-store`; S3 failure or undecodable bytes → 502 `no-store`; no model client in deps; one S3 request and one decode per request; a suppressed line is a 404 before the `g` check (8.3, 8.6, 8.8, 19.9, 19.14, 19.17) |
| Line_Geometry | `lineGeometry.test.ts` on generated rasters (Properties 51–54 and the examples of Req 20.6); `geometryLock.test.ts` (constants hash against `geometry.lock.json`, snapshot of the six synthetic pages, Req 19.15); a source test that only `lineGeometry.ts` holds the calibrated constants and no file holds the old 17%/69% rows (19.1); a JPEG round trip of a synthetic page through `decodeGray` gives the same bands as the raster (19.5, 19.6) |
| Geometry on the read path | `geometryOps.test.ts` with `MemoryKv`, a mock fetcher and a mock model: the geometry is computed from the image that the read fetched (one S3 request per Page), stored for `detected` and `calibrated`, served from the cache with 0 S3 requests, fetched once when only the geometry is missing, never recorded in the attempt ledger, and a failure leaves every person and every status unchanged (19.11, 19.12; Property 56) |
| Evidence and results | `evidence.test.ts` and `lookup.test.ts`: `line_box_pct` and `geometry_source` from the Page_Geometry, the `?g=` URL, `validEvidence` rejects a URL without `g` or with another ED, file or line; a lookup with no cached geometry shows `calibrated` (8.9, 19.10, 19.12, 19.13) |
| Street continuity and snap | `streets.test.ts`: sheet 7 lines 1, 3, 4 inherit `East 7 Street` from lines 6 to 14 and lines 6 to 14 stay `written`; two disagreeing streets inherit nothing; no chaining across Pages; `Blue Quill Ave` snaps to `Blue Hill Ave` on a fixture set of the real names and `Blue Quill Ave` for `Hiawatha Rd` stays wrong; a numbered street is never snapped; a tie never snaps; a set that cannot be loaded gives no snap and one log line per ED per Lookup (21.1–21.12, 22.1–22.10) |
| Similarity and golden table | `streetSimilarityGolden.test.ts` reads `street_similarity_golden.json` (pairs: `m`, `t`, ratio within 1e-12; snap rows); pytest `tests/test_street_similarity_golden.py` asserts the committed table equals a fresh run (22.11) |
| NYC_Boston re-score | `nycBostonRescore.test.ts` reads the committed recording and key: house number 27/27, the six snapped lines and the three inherited lines (lines 6 to 14 `written`) street-effective correct, line 29 wrong, no measure lower than the previous interpretation (14.25–14.27, 14.29, 21.10, 22.14). It never writes the recording, the key or the baseline, whose hashes it compares before and after (14.27) |
| Geometry verification and contact sheet | `geometryVerify.test.ts` runs `verifyGeometryPages` on the committed list and the local page cache: `failed` fails the test, `incomplete` and skipped pages are logged (20.1–20.5, 20.12). `lineContactSheet.test.ts` runs the script on a small copy of the list with two generated pages under `tests/results/tmp/`: row order, `--lines` validation, absent pages, two byte-identical runs, only the two output files written, a source test that names no `process.env`, `.env`, network or model code (20.7–20.9, 20.10). Hash checks of every Answer_Key, Recorded_Response and baseline entry before and after (20.10) |
| Header reading | `header.test.ts`, mocks only: one call per matched Page, none for unmatched or `not_read` Pages, cached repeat makes 0 calls, an illegible header is all-`null` and cached, a failing model gives `header: null` with `header_failed` and is not cached and does not fail the lookup, the image sent has the BOX_HEADER size, the Header_Crop route statuses, and the e2e flow includes the header (18.1–18.16) |
| Start timing | `handleLookup` with in-memory deps returns in < 2 s with zero S3 or model calls (1.3) |
| Pre-read CLI | Mock batch client and `MemoryKv` bound in place of Upstash: validation failures, counts and warnings, no-confirm exit, zero-selection exit, missing key, missing Upstash pair, rejected submission; scan and read estimates for 1,199 and 60 pages ≤ $0.80 / $1.50 (about $0.45 and $0.93); a scan-stage batch request carries two images and the runtime prompt and Prompt_Version; after a mocked run, a runtime lookup sharing the same `MemoryKv` on a pre-read page makes 0 calls, proving the pre-read writes runtime keys (13.1–13.3, 13.5, 13.6, 13.10, 13.11, 13.13–13.19) |
| Paid_Eval CLI | Mock client, in the Paid_Eval entry script (not `eval-reader.ts`): plan printout, flag combinations, missing key, failure handling, recordings replaced only with both flags (15.1–15.8) |
| NYC_Boston_Paid_Eval CLI | `runRecordNycBoston` with a mock client and mock S3 fetch on a temp tree (section 20.7): refusal without `--confirm-spend`, missing key, success with two images per call, second run skipped as `recording exists`, existing file untouched, one page failing, plan and estimate formula; Property 50 (15.10–15.17) |
| Money guard | A test that deliberately fetches `https://api.anthropic.com` is marked failed by the setup file and named in the output (meta-test via `vitest` API); hook files, CI files and `package.json` test scripts never reference `--paid`, `preread`, `record:nyc-boston` or `record-nyc-boston`, and no test imports `preread-showcase.ts` at module level (`record-nyc-boston.ts` is imported by its own tests only, with a mock client, and `main()` never runs on import); the money guard of section 15 is active while those tests run (15.9, 15.17, 16.1, 16.2, 16.4) |
| Python tools | pytest on synthetic metadata: builder errors and outline coverage (2.5, 2.6); selector prints criteria, reads no network, count warnings, error exits, synthetic IDs only (17.1, 17.2, 17.9–17.11). `tests/test_street_names.py` (hypothesis, Property 62) on synthetic TIGER rows built in memory (no real zip is needed): determinism, name completeness, size limit, error exits with the previous file untouched; plus one test that reads the committed `data/ref/street_names.json` and checks that it holds `Blue Hill Ave`, `Hiawatha Rd`, `Mattapan St` in Boston and `E 7th St` in Manhattan (22.9) |

**Manual, free checks before the demo**: run `npm --prefix app run contact-sheet` and review `tests/results/tmp/line_contact_sheet.jpg` (the coordinator's review of Req 20.11, recorded in `docs/reader-findings.md`), and compare lines 1 to 14 of the Manhattan sheet with `docs/design-preview/assets/line_01.jpg` to `line_14.jpg`. No paid run is part of this plan, and none of this amendment's code calls the Claude API. Stage 1 and Stage 2 pre-reads run once each, by the owner, after the coordinator reviews the showcase files.

## Decisions and trade-offs

| # | Decision | Alternatives | Why |
|---|---|---|---|
| D1 | Runtime, harness, pre-read and paid eval share one TS implementation; Python keeps the data builders | Python harness extending `score.py` | The scored post-processing must be the runtime one (Req 14.1). Python-to-TS scorer parity is proven by a committed reference file instead of duplicating the post-processing |
| D2 | Lookup state in Upstash (record + `HINCRBY` counters), everything else derived | Signed stateless token | Caps and attempt counts must not be client-controlled; Upstash is already required; derivation makes every request idempotent and retryable |
| D3 | `canonicalStreet` strips ordinal suffixes (`61st` → `61`) before the Street_Normalizer, for both sides | Use the normalizer unchanged | Handwritten "W 61 St" and typed "W 61st St" must match. **Accepted by the owner.** The ordinal suffix (`st`, `nd`, `rd`, `th`, case-insensitive) is removed on both sides before normalizing, as the glossary's Street_Match now states |
| D4 | A Line_Match is a maximal run of consecutive matching lines, so adjacent dwellings at the same address merge | One Line_Match per Dwelling_Range | One building's apartments are one list for the user, and the rule makes carry-forward idempotent (Req 5.10). Separate runs (original vs callback sheet) stay separate |
| D5 | The Showcase_Preread writes to the same Upstash store and `rd:v1:` key prefix as the route handlers. **Resolved by the owner** | A committed pre-read cache file layered under Upstash | Req 10.5 requires it. One cache path for runtime and pre-read, and no person data in git. Trade-off: about 1,260 Upstash writes per full pre-read, plus reads during selection, counted against the free-tier command allowance; removals are honoured by the suppression list at response time as for any cached page |
| D6 | Read `max_tokens` 8,000 (prototype 20,000) | Keep 20,000 | Lowers the worst-case reservation from $0.21 to $0.096 per read; 30 people need about 3,600 tokens; a cut-off output is retried |
| D7 | Retries can span requests (attempt ledger) | Retry only inside one request | A 30 s scan or 45 s read plus its retry does not fit the 50 s request budget |
| D8 | Read requests of ≤ 4 pages, result reassembled from the cache on every response | A separate `/result` route | One route fewer; the client always holds the latest full result; no model call is needed to rebuild it |
| D9 | Line crops served by a CDN-cached route at width 1,600 px | Pre-render crops into storage | No storage needed; the first view costs one S3 fetch; a redeploy (needed for any removal) clears the CDN cache |
| D11 | One Haiku header call per matched Page, from one small crop at BOX_HEADER (68, 3, 32, 11); the header crop returned as evidence is that same image. **Owner-approved** | Read the header inside the Sonnet household call; read it for every scanned Page | A separate small Haiku call costs about $0.0002 and cannot change the measured household accuracy or the read prompt version. Reading it only for matched Pages keeps cost proportional to what the user sees |
| D10 | A bad field on one person keeps the person: the field becomes `""` (string fields), `false` (`surname_from_ditto`) or `unclear` (legibility), and legibility rises to at least `unclear`. Only structural failure or legibility `unknown` rejects the whole reading. **Owner decision** | Reject the reading on any bad field (the old rule); a `null` field with widened types | The old rule lost good people for one bad field. `""` is already the spec's "cannot be read" form, so the types, schema and UI stay unchanged. `false` for the ditto flag never fills a surname. `unknown` stays a hard reject because the Recording_Adapter defaults old recordings to it, and those must never reach users |
| D12 | The scan sends two images in one call: the Address_Crop (image 1) and a rotated Street_Crop (image 2), cut from the same fetched page | A second Haiku call that reads only the streets, merged in code; widening the Address_Crop to include column 1; prompt changes only | The smoke test showed that the one-image prompt cannot find a street that is not in the image. A second call doubles scan calls and needs a merge rule. A wider crop keeps the street names vertical and adds more of column 1 to an image the model already reads at the measured accuracy. One extra thin image adds about 254 input tokens per Page and no S3 request |
| D13 | BOX_STREET = (x 7.4%, y 17%, w 1.9%, h 52%), the same vertical band as BOX_STRIP | A wider box (x 7–10%) that takes more of column 2; a box centred exactly on column 1 (7.8–8.9%) with no margin | Measured on 8 cached pages: column 1 spans 7.8–9.0%, the line numbers 6.8–7.7%, column 2 starts at 8.9–9.0%. The chosen box leaves 0.4–0.6% on each side for scan offsets and takes only a sliver of column 2, so the street image does not hold house numbers. The same rows as BOX_STRIP let the model match lines across the two images |
| D14 | New scan Prompt_Version `scan-2026-11-24a`; the prompt is head block + the `run_pages.py` PROMPT verbatim + tail block; the read and header versions stay | Edit the measured prompt in place; bump all three versions | The measured text stays inside the new prompt unchanged. A new version invalidates old Page_Scans (nothing can be served from the one-image prompt). Read and header prompts, schemas and images did not change, so their caches stay valid |
| D15 | Unit_Split and the unit-aware, carry-aware Apartment_Rule run at read time on a copy, in one left-to-right pass (`interpretPages`), shared by the runtime and the harness. The cache keeps the model's raw values | Apply them before caching; two separate passes; carry the house number from the raw entries | A rule change then needs no re-scan and no new Prompt_Version. The Apartment_Rule needs the Carried_House_Number that the earlier lines' decisions produce, so it cannot run as a separate map. Carrying the raw number would let a misread apartment become the carried house. One shared function means the harness scores exactly what the runtime does |
| D16 | A Page whose Street_Crop cannot be cut is `fetch_failed`, with no model call and no one-image fallback | Fall back to the Address_Crop alone | On Manhattan and Boston pages a one-image scan gives empty streets, so the fallback would match by house number alone and show a street-less possible match as if it were a normal result. An honest `partial` (formerly `incomplete`, amended 25 Nov 2026) is better (steering rule 3) |
| D17 | NYC_Boston measures (house number, unit, street as written, street effective) are reported only. "No recordings" is a pass. Nothing is added to `reader_baseline.json` | Gate on them with floors; add them to the baseline | There is no measurement of the new prompt yet, so any floor would be invented. The key has 27 entries on 2 pages, and one of them (Hiawatha Rd line 29) is expected to stay wrong in street effective, by design (section 20.8). The owner can turn them into gates after the first recording |
| D18 | The NYC_Boston_Paid_Eval is its own script `record-nyc-boston.ts` (npm script `record:nyc-boston`), refuses by default (exit 1), writes one new file `pages_haiku_nyc_boston.json` by exclusive create, and never touches an existing file. `eval-reader.ts` stays free of any Claude call | A `--record` flag on `eval-reader.ts`; one file per page; append to the existing file | The harness runs after every change and must not be one flag away from spending money. Exclusive create makes "never overwrite" a property of the code, not of care. Cost of the single file: a partial failure cannot be completed without deleting the file by hand (section 20.4) |
| D19 | Line positions come from a per-Page rule detector, with the hand-calibrated geometry as the fallback. A Detected_Geometry is accepted only when the whole confidence test passes, and it is never mixed with the calibrated one | Keep the fixed formula with a bigger box; one calibration per ED; a model call per Page; use any grid that is found | The line offset varies by about a point between Pages of one ED (27.50% and 28.91% on two sheets of ED 31-533) and by a point between Manhattan and Boston. A model call costs money on every Page and is not deterministic. A partial or doubtful grid is worse than the calibrated one, because it can be off by a whole line without any test noticing |
| D20 | The grid search runs over a wider range (line 1 at 20.0%–37.0%) than the confidence range (22.0%–35.0%), and the end of the printed column lines at line 30 adds to the score | Search only the accepted range | The profile has strong rules above the schedule. If the right grid is outside the accepted range, a search limited to that range returns a grid shifted by one line that passes every numeric test, and every crop is labelled with the wrong line. Finding the true grid and rejecting it is safe. The cost is a larger search (about 21,000 grids) that still ran in 0.4 s per page in the prototype |
| D21 | The Line_Crop route computes the geometry from the image it decodes and never reads the Page_Geometry cache. The read path stores the geometry for the Evidence | Route reads the cache; Evidence reads the route | Req 19.9: one decode, one source, so the crop and the geometry of one Geometry_Version cannot disagree. The read path needs the geometry only to give `line_box_pct` and `geometry_source` without a later fetch. When it is missing, the Evidence says `calibrated` and the next read request stores it |
| D22 | A geometry fetch on the read path is one 8 s attempt that is not counted in the attempt ledger and not put in the image memo | Count it as a fetch attempt; share the 20 s memo fetch | A failed geometry fetch must not turn a Page into `fetch_failed`, which would change the progress, the outcome and the read plan of the Lookup for a purely cosmetic reason |
| D23 | The `g` query parameter carries `GEOMETRY_VERSION`; a stale or missing `g` is served with `no-store`, not rejected | Reject a stale `g`; ignore `g` | A CDN keeps old URLs for 30 days. Rejecting breaks old links, and ignoring `g` would let an old crop be renewed for 30 days under the new geometry's URL. Serving the current crop with `no-store` is correct for the user and cheap |
| D24 | The Apartment_Rule needs an empty unit as well as a longer carried house | Keep the carried-house rule and add a street-change test | A unit is written exactly where the enumerator wrote a floor or apartment under a house number, so it separates `17` over `1st` from a bare `2`. A street-change test needs the street, which is read from a separate image and is the least reliable field. The remaining case (a bare 2-digit house after a longer one) is reported in section 19.5 |
| D25 | Street_Continuity and Street_Snap run at read time, page-locally, on a copy, and only when the caller passes a context. The stored Page_Scan is raw | Fix the street when the scan is cached; make them always run | No re-scan and no new Prompt_Version when a rule changes. The house-number scorers pass no context, so the Chicago and Detroit measures cannot move for a street reason |
| D26 | Written and Effective streets are two fields, and the result returns `written_streets`, `street_basis` and `street_snapped_to`; `street_as_written` is removed | Keep `street_as_written` holding the Effective_Street | Its old value was the Effective_Street, which can be carried, inherited or snapped, and Req 21.7 and 22.4 forbid showing it as if it had been written. The UI shows `written_streets` as written and uses `street_basis` and `street_snapped_to` for the labels |
| D27 | Street_Snap uses `difflib` ratio at 0.88 with a 0.05 lead, compared as exact fractions, against the ED sides plus a committed list of TIGER street names | A Levenshtein distance; an OSM street list; a larger margin | `0.88` admits `Blue Quill Ave` for `Blue Hill Ave` (0.889) and, on the real Suffolk names, leaves a lead of 0.175 over the next street. The ratio is what the harness already uses for names. OSM must not be used at runtime. Exact fractions remove a float edge case at the threshold. The first-letter, digit and direction conditions keep numbered streets and short names out of reach |
| D28 | A snapped line whose snap does not match the request is not a Line_Match, and a snap on a line that already matches leaves it `exact` | Count any snap as a match; downgrade exact matches that were also snapped | Req 5.6 and 22.5: a street that matches neither as written nor snapped is not offered. An `exact` match stays `exact`, because the written street was the one asked for |
| D29 | Default page cap 200 and call cap 250 (1.25 per page), added 25 Nov 2026 | Owner's 150 pages; 240 calls at the old 1.2 ratio | 150 leaves ED 15-89 (166 pages) and 102 adjacent Manhattan triples unreadable in one lookup; 200 fits every adjacent pair and triple found by the offline count (section 24.1). 250 leaves room for a full read plan with retries |
| D30 | Absence_Reasons come only from page evidence; renumbering, demolition and later construction are never emitted, even as "possible" | Emit "possibly renumbered" when numbers skip | The pages cannot show events after 1950; a skip is already reported as `number_gap`, which says what the page shows without a cause (evidence rule 2) |
| D31 | Nearby numbers: 2 either side, same parity first, at most 4 Pages read, sharing the 8-Page read plan | Pure numeric distance; a ±N window; every household of the nearest sheet | Parity puts next-door houses before the house across the street; the 4-Page bound keeps the Sonnet cost of a miss at most $0.125 |
| D32 | `partial` replaces `incomplete`, and `not_found` ends in an answer, never a District_Picker | Keep the picker as a fallback | Owner's rule of 25 Nov 2026: one answer, never a choice. A miss is stated with counts, nearby households and page-evidence reasons |
