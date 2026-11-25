# Implementation Plan: page-reader

## Overview

The plan builds the reader in TypeScript under `app/src/lib/reader/` and keeps the Python data builders in `pipeline/`. Tasks run in this order:

1. The test-time money guard comes first, so no later test can reach the Claude API.
2. Pure logic follows: validation, crops, prompts, scan parsing, matching, household post-processing and evidence.
3. The end-to-end lookup (resolver result → lookup → scan → read → line crop) then works against an in-memory store, a mocked `ModelClient` and a mocked image fetcher.
4. Next come the real Anthropic client (code only), cost controls, the Upstash binding with route files, and suppression with the report link.
5. The offline tools come last: Reader_Harness, Page_Index builder, Showcase_Selector, two-stage pre-read and Paid_Eval.

Every task carries its own free offline test. TS tests run with `npm --prefix app test -- --run` and Python tests with `.venv/bin/pytest -q`. No test, hook or CI step calls the Anthropic API. Paid runs (live smoke, pre-read Stage 1, pre-read Stage 2) appear only as owner-approval checkpoints at the points where they become possible. A coding agent must stop at those checkpoints and never run them on its own.

Smoke test #2 (74 E 7th St, Manhattan, `found` in 61 s) added tasks 24 to 29, in this priority order:

1. Task 24 (critical): a per-page Line_Geometry, so that the evidence line crop shows the line it names and not the column headings. It also covers the Page_Geometry cache, `line_box_pct` and `geometry_source` on Evidence, the offline verification on cached pages and the free contact-sheet script.
2. Task 25: the Apartment_Rule applies only when the line has no unit.
3. Task 26: Street_Continuity, an inherited street marked as inherited.
4. Task 27: Street_Snap, with the street-name list, the difflib golden table, the `street_snapped` strength and `street_snapped_to`.
5. Task 28: the NYC_Boston_Key is re-scored offline from the committed recording, with before -> after counts printed by the harness.
6. Task 29: a final checkpoint that runs every offline suite and records the real counts.

None of tasks 24 to 29 calls the Claude API, uses the network in tests, writes outside `tests/results/tmp/` for scratch, edits an answer key or baseline, or commits.

## Tasks

- [x] 1. Reader scaffolding and the test money guard
  - [x] 1.1 Add dependencies, shared types and config
    - Add pinned `sharp` and `@anthropic-ai/sdk` to `app/package.json` dependencies
    - Create `app/src/lib/reader/types.ts` with every type from the design's Data Models section. `PersonRecord` gets exactly the 11 fields and no race or color field
    - Create `app/src/lib/reader/config.ts` with the `REPORT_LINK` constant and the default caps (100 pages, 120 calls)
    - Add `app/tests/reader/scaffold.test.ts`, which checks that the modules import and that `PersonRecord` keys equal the 11 Person_Record fields
    - _Requirements: 12.1, 16.3_

  - [x] 1.2 Block `api.anthropic.com` in every test run (required)
    - Create `app/tests/setup/noAnthropic.ts`. It wraps `globalThis.fetch`, `net.Socket.prototype.connect` and `tls.connect`, throws before any byte is sent, records the current test name, and fails that test in `afterEach`
    - Register the file in `app/vitest.config.ts` `setupFiles`, creating or extending the config without breaking the resolver tests
    - Add an autouse fixture to `tests/conftest.py` that patches `socket.getaddrinfo` and `socket.create_connection` for `api.anthropic.com`
    - Write the meta-tests `app/tests/reader/moneyGuard.test.ts` and `tests/test_reader_money_guard.py`. Each makes a deliberate attempt, asserts it is blocked before sending, and asserts that the test name appears in the failure
    - _Requirements: 16.1, 16.2, 16.4_

- [x] 2. Scan-side pure logic
  - [x] 2.1 Implement request validation and the Page_Index loader
    - `app/src/lib/reader/validate.ts`: `validateLookupRequest`, `validateScanRequest`, `validateReadRequest`, plus `canonicalStreet` (ordinal stripping, decision D3), used here for street validation
    - `app/src/lib/reader/pageIndex.ts`: load the prefix-compressed format, expand runs to `Page { ed, file, folder, image_index ≥ 1 }`, retry a failed load on the next call, and throw a typed `reader_unavailable` error when the file is missing or unparseable
    - Add the synthetic fixture `app/tests/reader/fixtures/page_index.small.json`, with a split-roll ED, a cover sheet and callback sheets
    - Unit tests in `app/tests/reader/validate.test.ts`: every failing field is named; `W 61st St` passes; 5 EDs, duplicate EDs and unknown EDs fail; the loader handles a missing or corrupt file
    - _Requirements: 1.1, 1.2, 1.3, 2.4, 6.9_

  - [ ] 2.2 Write property test for Lookup_Request validation
    - **Property 1: Lookup_Request validation is exact and side-effect free**
    - **Validates: Requirements 1.1, 1.2, 1.3**

  - [x] 2.3 Implement image fetch and crops
    - `app/src/lib/reader/images.ts`: `fetchPage` (S3 URL with encoded segments, `AbortSignal.timeout`, retry only after a timeout, connection error or 5xx, at most 2 attempts, no IIIF path), `cropBox`, `BOX_STRIP`, `BOX_TOP`, `makeCrop` (sharp grayscale, lanczos3, JPEG q85, single channel), and a decode semaphore of 4
    - Unit tests in `app/tests/reader/images.test.ts` use an injected fetch: 4xx gives no retry; an undecodable body gives `fetch_failed`; every URL has the S3 prefix
    - _Requirements: 3.1, 3.2, 3.3, 3.7_

  - [x] 2.4 Crop geometry parity with `pipeline/lib.py` (required)
    - Add `pipeline/crop_golden.py`, a free offline script that writes `tests/fixtures/crop_geometry_golden.json` with 2,000 seeded sizes plus corner sizes, for both boxes, using `lib.crop()` geometry. Run it once to commit the table
    - Add `tests/test_crop_golden.py`, which asserts that the committed table equals a fresh Python computation
    - Add `app/tests/reader/cropParity.test.ts`. It checks every row against `cropBox`, checks the 2,576 px and 3,750,000 px limits, and checks that `makeCrop` on a generated JPEG gives a single-channel image of that size
    - **Property 3: Crop geometry matches lib.py and respects limits**
    - **Validates: Requirements 3.6**

  - [ ] 2.5 Write property test for S3 retry classification
    - **Property 4: S3 retry classification**
    - **Validates: Requirements 3.1, 3.2, 3.3, 3.7**

  - [x] 2.6 Implement prompts, schemas, the prompt lock and the no-race check (required)
    - `app/src/lib/reader/prompts.ts`: model IDs, Prompt_Versions, `max_tokens` (scan 16000, read 8000), effort `low`, the scan prompt and schema copied verbatim from `pipeline/run_pages.py`, and the extended read prompt and schema from the design
    - `app/src/lib/reader/prompts.lock.json`, plus `app/tests/reader/prompts.test.ts`, which snapshots both requests, checks that the scan prompt equals the `run_pages.py` PROMPT text, and fails when a hash changes but its version does not
    - `tests/test_reader_privacy.py`: fails if whole-word `race` or `color`, or `column 9`, appears (case-insensitive) in `prompts.ts`, `types.ts`, `cache.ts` (once it exists) or the schemas
    - _Requirements: 4.1, 7.1, 7.2, 7.3, 7.13, 10.1, 12.1, 12.4_

  - [x] 2.7 Implement Page_Scan parsing
    - `parseScan` in `app/src/lib/reader/scan.ts`: rebuild each entry from exactly the 5 fields, keep lines 1–30, keep the first entry of a repeated line, sort by line, and return `null` on a schema failure or a `max_tokens` stop
    - Unit tests in `app/tests/reader/scanParse.test.ts`: extra fields are dropped, values are left unchanged, a zero-entry scan is accepted
    - _Requirements: 4.2, 4.5, 4.6, 12.3_

  - [ ] 2.8 Write property test for Page_Scan parsing
    - **Property 5: Page_Scan parsing keeps valid entries unchanged and round-trips**
    - **Validates: Requirements 4.2, 4.6, 12.3, 14.16**

  - [x] 2.9 Implement the matcher
    - `app/src/lib/reader/match.ts`: `applyApartmentRule`, `houseEqual`, `streetMatch` (Street_Normalizer + `canonicalStreet` + Alias_Table), `carryForward` (reset after a failed slot or an index gap), and `findLineMatches` (maximal runs, per-Page segments, `low_confidence`, ordering)
    - Example tests in `app/tests/reader/match.test.ts`:
      - `W 61st St` matches `W 61 St`;
      - `12½` equals `12 1/2`, and `12A` does not equal `12`;
      - an apartment number moves to `unit`;
      - a run continues onto the next Page;
      - an original sheet and its callback sheet give 2 separate matches;
      - a failed slot resets the carried state;
      - a written mismatched street gives no match;
      - an empty street gives `street_unconfirmed`
    - _Requirements: 5.1, 5.2, 5.3, 5.4, 5.5, 5.6, 5.7, 5.8, 5.9_

  - [ ] 2.10 Write property test for the apartment rule
    - **Property 6: Apartment rule depends on the unit and the Carried_House_Number**
    - Amended: the final Property 6 (unit empty, carried house longer, Req 5.15, 5.16, 5.19, 5.20) is written in task 25.2 against the amended rule. Write this one against the rule as it exists when this task runs, and let 25.2 replace it
    - Guardrails: no live Claude call; no network in tests; scratch in `tests/results/tmp/`; answer keys, recordings and baselines untouched; no commit
    - **Validates: Requirements 5.1**

  - [ ] 2.11 Write property test for house-number equality
    - **Property 7: House-number equality**
    - **Validates: Requirements 5.4**

  - [ ] 2.12 Write property test for street matching
    - **Property 8: Street matching is symmetric and follows the type and alias rules**
    - **Validates: Requirements 5.4, 5.6**

  - [ ] 2.13 Write model-based property test for line matching
    - **Property 9: Line matching equals the per-line reference**
    - Amended: the reference model and generators are extended with the Unit_Split, the unit-aware Apartment_Rule, Street_Continuity and Street_Snap in tasks 25.3 and 27.9. Write this one against `carryForward` as it exists when this task runs
    - **Validates: Requirements 5.2, 5.3, 5.4, 5.5, 5.6, 5.7, 5.8, 5.9**

  - [ ] 2.14 Write property test for matcher soundness and idempotence
    - **Property 10: Matching is sound and carry-forward is idempotent**
    - Amended: re-run against the unit-aware, carry-aware interpretation in task 25.3
    - **Validates: Requirements 5.10**

- [x] 3. Household reading and evidence logic
  - [x] 3.1 Implement Household_Reading parsing and post-processing
    - `app/src/lib/reader/read.ts`: `parseReading` (exactly 11 fields, lines 1–30, first entry per line; returns `null` only for a structurally invalid reply or any legibility `unknown`; a person with one bad field is kept with that field set to its uncertain value and legibility raised to at least `unclear`, decision D10), `postProcess` (ditto surnames, legibility that only rises, never fills or corrects a value) and `selectPersons`
    - Example tests in `app/tests/reader/readParse.test.ts`: a ditto with no earlier surname; an empty given name becomes `illegible`; `unknown` rejects the whole reading; one person with a bad field is kept with that field uncertain while good persons are unchanged; a structurally invalid reply gives `null`; an extra field is dropped; a segment with no persons
    - _Requirements: 7.2, 7.4, 7.5, 7.6, 7.7, 7.8, 7.9, 7.10, 7.13, 7.14, 9.5, 12.2_

  - [ ] 3.2 Write property test for Household_Reading parsing
    - **Property 18: Household_Reading parsing strips extras and round-trips**
    - **Validates: Requirements 7.2, 7.9, 7.10, 7.13, 7.14, 12.2**

  - [ ] 3.3 Write property test for ditto surnames
    - **Property 19: Ditto surnames come from the nearest earlier written surname**
    - **Validates: Requirements 7.4**

  - [ ] 3.4 Write property test for legibility post-processing
    - **Property 20: Legibility only rises and values are never altered**
    - **Validates: Requirements 7.5, 7.6, 9.5**

  - [ ] 3.5 Write property test for person selection
    - **Property 21: Only persons inside the matched lines are returned**
    - **Validates: Requirements 7.7, 7.8**

  - [x] 3.6 Implement Evidence and Line_Crop geometry
    - `app/src/lib/reader/evidence.ts`: `buildEvidence`, `validEvidence`, `lineCropBox(W, H, n)` (evenly spaced rows, x from 5% to 93%, ±1.25 pitch) and `renderLineCrop` (grayscale, width 1600, JPEG q80, no metadata)
    - Unit tests in `app/tests/reader/evidence.test.ts`: box values for a 4,300 × 4,900 page; two renders of the same line are byte-identical
    - _Requirements: 8.1, 8.2, 8.4_
    - Superseded in part by task 24 (smoke test #2): the `lineCropBox` formula (30 even rows inside the 17%–69% Household_Crop box) put the printed column headings in the crop of line 1. Task 24.10 removes it and `renderLineCrop` takes its Line_Band from the per-page Line_Geometry. The checkbox of this task is unchanged

  - [x] 3.7 Write property test for Evidence (required)
    - **Property 23: Evidence always points at the source line**
    - Amended: the Evidence now also holds `geometry_source` and a `?g=` Line_Crop URL (Req 8.9, 19.10, 19.13). The extended property is task 24.11; this checkbox is unchanged
    - **Validates: Requirements 8.1, 8.2**

  - [ ] 3.8 Write property test for Line_Crop geometry
    - **Property 24: Line_Crop box is the page's Line_Band, rounded outward**
    - SUPERSEDED: the old Property 24 (geometry fixed by the line number) is wrong after smoke test #2. Do not implement it here. The final Property 24 is written in task 24.12 against the Line_Geometry, and this item is satisfied by that task
    - **Validates: Requirements 8.4, 8.5**

- [x] 4. Checkpoint: pure logic
  - Run `npm --prefix app test -- --run` and `.venv/bin/pytest -q`. Ensure all tests pass, ask the user if questions arise.

- [x] 5. End-to-end lookup with mocked Claude and a mocked image fetcher
  - [x] 5.1 Implement the KvStore, the memory binding and the Reader_Cache
    - `app/src/lib/reader/kv/memory.ts` (`MemoryKv` with get, mget, set with TTL, incrBy, hincrBy, hgetall) and `app/src/lib/reader/cache.ts` (`rd:v1:` key functions with percent-encoded file names; `ReaderCache` whose invalid or unreadable values are misses; puts that never throw and log only the key)
    - Unit tests in `app/tests/reader/cache.test.ts`: round trip, invalid value counts as a miss, put failure logs the key only
    - _Requirements: 10.1, 10.2, 10.6, 10.7, 10.8, 10.9_

  - [ ] 5.2 Write property test for invalid cached values
    - **Property 15: Invalid cached values are misses and get replaced**
    - **Validates: Requirements 7.13, 10.9**

  - [ ] 5.3 Write property test for cache key separation
    - **Property 16: Cache keys separate every component**
    - **Validates: Requirements 10.1, 10.4**

  - [x] 5.4 Implement `scanPage` and `readPage` with deadlines and the attempt ledger
    - `app/src/lib/reader/model.ts`: the `ModelClient`, `ModelRequest` and `ModelResult` interfaces, plus `callStructured`
    - In `scan.ts` and `read.ts`, `scanPage` and `readPage` run cache check → guard → fetch (1 retry) → crop (BOX_STRIP or BOX_TOP) → call (1 retry) → parse → put. Each nominal timeout is capped at `t0 + 50 s`, nothing starts after 35 s, and the `f:`, `s:` and `r:` attempt counters are kept in the store
    - Usage and outcome of every call are reported to an injected `CallGuard` dependency. Until task 8 the guard allows every call
    - Add test helpers in `app/tests/reader/helpers/mocks.ts`: a mock `ModelClient` that records image sizes and returns scripted results with token counts, a mock fetcher that returns small generated JPEGs, and a fake clock
    - Unit tests in `app/tests/reader/pageOps.test.ts`:
      - a cached page makes 0 fetches and 0 calls;
      - a failure after 2 attempts is not cached;
      - a deadline-cut attempt is counted and the page returned unscanned;
      - scan images sent to the model have the BOX_STRIP size and read images the BOX_TOP size
    - _Requirements: 3.4, 3.5, 3.7, 4.3, 4.4, 4.5, 6.1, 6.2, 6.3, 6.4, 7.1, 7.9, 7.11, 10.2, 10.6, 16.3_

  - [ ] 5.5 Write property test for request time budgets
    - **Property 12: Requests respect the time budget**
    - **Validates: Requirements 6.1, 6.2**

  - [ ] 5.6 Write property test for failures not being cached
    - **Property 14: Failures are never cached and are retried later**
    - **Validates: Requirements 3.7, 4.5, 6.4, 7.9, 10.6**

  - [x] 5.7 Implement lookup orchestration and outcomes
    - `app/src/lib/reader/lookup.ts`:
      - the Lookup store (`rd:v1:lk:<id>`, `:n`, `:att`, 24 h TTL, 128-bit base64url IDs);
      - `progress` (ED order, early stop, next ≤16 pages);
      - `outcome` (first applicable rule) with fixed message templates;
      - the read plan (≤8 pages);
      - `assembleResult` (match strength, `street_note`, `low_confidence`, Line_Statuses, Evidence check, `report_link` from `config.ts` whenever a match exists, and a suppression-set parameter that defaults to empty until task 10)
    - Unit tests in `app/tests/reader/lookup.test.ts` cover each outcome rule:
      - `found`, `found_unconfirmed`, `budget_exhausted`, `incomplete` and `not_found`;
      - the "not found on the census pages" message appears only for `not_found`;
      - `incomplete` lists the unchecked pages;
      - a 9th matched page is `not_read`
    - _Requirements: 1.4, 3.8, 6.5, 6.6, 6.7, 6.8, 7.12, 8.2, 9.1, 9.2, 9.3, 9.4, 9.8_

  - [ ] 5.8 Write property test for scheduling
    - **Property 11: Scheduling follows ED order and stops early**
    - **Validates: Requirements 1.4, 6.5, 6.6, 6.7, 6.8**

  - [ ] 5.9 Write property test for outcome selection
    - **Property 17: Outcome selection and honest messages**
    - Amended: the generator adds `street_snapped` matches and the `found_unconfirmed` rule (Req 9.1). Extended in task 27.9
    - **Validates: Requirements 3.8, 9.1, 9.2, 9.3**

  - [ ] 5.10 Write property test for the read limit
    - **Property 22: At most 8 Pages are read per lookup**
    - **Validates: Requirements 7.12**

  - [x] 5.11 Implement the logger and the request handlers
    - `app/src/lib/reader/log.ts`: closed `LogEvent` type and `console.info` sink
    - `app/src/lib/reader/handlers.ts`: `ReaderDeps`, plus `handleLookup`, `handleScan`, `handleRead` and `handleLineCrop`
      - error bodies, `Cache-Control: no-store` and 500 `internal`;
      - the line route returns 404 for a bad line, an unknown page or a suppressed line, all with no S3 request;
      - the line route returns 502 `source_unavailable` with `no-store` after an S3 failure or 8 s, 200 JPEG with 30-day headers otherwise, and makes no model call
    - Unit tests in `app/tests/reader/handlers.test.ts`:
      - `handleLookup` returns in under 2 s with 0 S3 and 0 model calls;
      - invalid scan and read requests leave the store unchanged;
      - the line route covers all its status cases
    - _Requirements: 1.2, 1.3, 6.9, 8.3, 8.5, 8.6, 8.8, 12.7_

  - [ ] 5.12 Write property test for rejected scan and read requests
    - **Property 2: Rejected scan and read requests change nothing**
    - **Validates: Requirements 6.9**

  - [ ] 5.13 Write property test for log content
    - **Property 30: Logs never hold person data or the address**
    - **Validates: Requirements 12.7**

  - [x] 5.14 Write the end-to-end lookup test (required)
    - `app/tests/reader/e2e.test.ts` starts from a Resolve_Response fixture with 2 candidate EDs. It runs `splitAddress` → `handleLookup` → the client loop of `handleScan` → `handleRead` → `handleLineCrop` with `MemoryKv`, mock models, a mock fetcher and a fake clock
    - Assertions:
      - an original line and its callback-sheet line are both found;
      - the second ED is never scanned;
      - every person carries valid Evidence and a working crop URL;
      - an address absent from every page gives `not_found` and offers no family;
      - repeating the same Lookup_Request makes 0 model calls and 0 S3 fetches for scanned pages, and returns an equal result
    - **Property 13: Everything parsed is cached, and a repeat lookup is free**
    - **Validates: Requirements 1.4, 1.5, 4.4, 6.3, 6.6, 7.2, 7.11, 8.1, 8.3, 9.2, 10.2, 10.3**

  - [x] 5.15 Implement header reading and the header evidence crop (required)
    - Owner-approved addition (Requirement 18, design section 17). One small Haiku call per matched Page, never for unmatched or `not_read` Pages
    - `app/src/lib/reader/images.ts`: add `BOX_HEADER: Box = [68, 3, 32, 11]` (x, y, w, h in percent). It is not part of the `lib.py` golden table, so extend `cropParity.test.ts` only with a check that `cropBox` of `BOX_HEADER` stays within 2,576 px and 3,750,000 px for sizes 1,000 to 8,000 px
    - `app/src/lib/reader/prompts.ts`: `HEADER_MODEL`, `HEADER_PROMPT_VERSION`, `HEADER_MAX_TOKENS`, `HEADER_PROMPT`, `HEADER_SCHEMA` and `HEADER_REQUEST` as in the design (no whole-word `race`, `color` or `column 9`, even in comments). Add a `header` entry to `prompts.lock.json`, and extend `app/tests/reader/prompts.test.ts` with a header request snapshot, the lock check and a check that the schema has exactly the 3 fields. Update the stored snapshot
    - `app/src/lib/reader/types.ts`: `PageHeader` (exactly `v`, `date_started`, `sheet_number`, `enumerator_name`), `header` and `header_crop_url` on `SegmentOut`, and the `header_failed` notice
    - `app/src/lib/reader/cache.ts`: `headerKey` (`rd:v1:hd:<model>:<version>:<ed>:<file>`, file percent-encoded) and `ReaderCache.getHeader` and `putHeader` (strict validity, misses on invalid values, puts that never throw and log only the key)
    - `app/src/lib/reader/header.ts`: `parseHeader`, `isCanonicalHeader` and `readHeader` (cache check, guard, fetch through the per-request `imageMemo` shared with `readPage`, crop with `BOX_HEADER`, one call, one retry, parse, put). Header calls reserve `calls` but not `pages`. No attempt ledger
    - Integration: `handleRead` starts `readPage` and `readHeader` together for each page of the read plan; `assembleResult` attaches `header` and `header_crop_url` to every segment; a failed or refused header adds its notice and changes nothing else
    - `app/src/lib/reader/handlers.ts`: `handleHeaderCrop(req, deps, { ed, file })`, with the status rules of the line route (404 with no S3 request, 502 `no-store` after an S3 failure or 8 s, 200 JPEG with 30-day headers, no model call). The route file is created in task 9.2
    - `app/tests/reader/header.test.ts` (mocks only; the money guard stays active):
      - one header call per matched Page, none for unmatched Pages and none for a `not_read` Page or a scan request;
      - a cached repeat makes 0 calls and 0 header fetches and adds $0;
      - an illegible header gives 3 `null` fields and is cached;
      - a whitespace-only, wrong-typed or missing field becomes `null`, and every other string is unchanged;
      - a failing model (two failures) gives `header: null` with the `header_failed` notice, writes nothing to the cache and does not fail the lookup (persons, matches and outcome unchanged);
      - the image sent to the model has the `BOX_HEADER` output size, and the Page is fetched once per request for the household and the header together;
      - `handleHeaderCrop` statuses: 200 with 30-day headers and identical bytes on a repeat, 404 for an unknown page with no S3 request, 502 `no-store` after an S3 failure, no model call;
      - the e2e flow of task 5.14 is extended: both matched Pages carry a `header` and a working `header_crop_url`, and repeating the lookup makes 0 header calls
    - Extend `tests/test_reader_privacy.py` so that the whole-word `race`, `color` and `column 9` check also covers the header prompt and the header schema in `prompts.ts` and `header.ts`
    - **Property 40: Header fields are as written or null, one call per matched page, cached repeat is free** (fast-check, in `header.test.ts`)
    - **Validates: Requirements 18.1, 18.2, 18.3, 18.5, 18.6, 18.7, 18.8, 18.9, 18.16**
    - _Requirements: 18.1, 18.2, 18.3, 18.4, 18.5, 18.6, 18.7, 18.8, 18.9, 18.10, 18.11, 18.12, 18.13, 18.14, 18.15, 18.16, 18.17, 10.1, 12.1, 12.4_

- [x] 6. Wire the real Claude client (code only, no live call)
  - [x] 6.1 Implement `anthropicClient(apiKey)` in `model.ts`
    - Wrap `@anthropic-ai/sdk` `messages.create` with `output_config` (effort `low`, `json_schema` format), an image plus text content block, `maxRetries: 0` and an abort timeout. The wrapper never throws and maps usage, stop reason and `timeout`, `network` and `api` errors into `ModelResult`
    - Unit tests in `app/tests/reader/anthropicClient.test.ts` inject a fake SDK object. They check the exact request shape, the mapping of a `max_tokens` stop, and that usage is `null` on a timeout. No network is used, and the money guard stays active
    - _Requirements: 4.1, 4.3, 7.1, 11.1, 11.2, 16.1, 16.3_

- [x] 7. Checkpoint: end-to-end with mocks
  - Run `npm --prefix app test -- --run` and `.venv/bin/pytest -q`. Ensure all tests pass, ask the user if questions arise.

- [x] 8. Cost controls, Lookup_Caps and the Spend_Ledger
  - [x] 8.1 Implement `cost.ts` and replace the allow-all guard
    - `app/src/lib/reader/cost.ts` holds:
      - the Price_Table in micro-dollars, `costMicro` (with batch option), `estIn` and `worstMicro`;
      - `parseBudget` and `parseCap`;
      - the Spend_Ledger `rd:v1:spend:<UTC day>`: reserve with `INCRBY` and roll back if over budget, settle with the actual cost minus the worst case, keep the worst case when usage is missing, fail closed on store errors;
      - cap reservation with `HINCRBY` on `pages` and `calls`
    - Wire the guard into `scanPage` and `readPage`. Refusals set the `budget_exhausted`, `cap_pages` or `cap_calls` notices and `budget_stop`
    - Unit tests in `app/tests/reader/cost.test.ts`:
      - an unset or invalid budget means cache-only mode;
      - a ledger error means no calls;
      - a cap stop with no match gives `incomplete` with a notice naming the cap
    - _Requirements: 4.3, 11.1, 11.2, 11.3, 11.4, 11.5, 11.6, 11.7, 11.9_

  - [x] 8.2 Write property test for spend accounting (required)
    - **Property 27: Spend accounting never exceeds the Daily_Budget**
    - **Validates: Requirements 4.3, 11.1, 11.2, 11.3, 11.4**

  - [x] 8.3 Write the 43-page cost scenario test (required)
    - `app/tests/reader/costScenario.test.ts`: 2 EDs, 43 uncached pages, 2 matched pages, mock usage at the measured tokens (scan 2,700 / 900, read 5,550 / 2,000). The scenario must include the header calls (task 5.15): 2 matched pages = 2 Haiku header calls at a small token count (estimated 1,600 in / 80 out, not measured). The ledger total must be ≤ 150,000 micro-dollars. The owner must re-check that 150,000 micro-dollar ceiling now that header calls are in the scenario; the coding agent does not change it
    - _Requirements: 11.8, 18.10, 18.17_

  - [ ] 8.4 Write property test for Lookup_Caps
    - **Property 28: Lookup_Caps bound every lookup**
    - **Validates: Requirements 11.6**

  - [ ] 8.5 Write property test for environment limit parsing
    - **Property 29: Environment limits parse safely**
    - **Validates: Requirements 11.5, 11.7**

- [x] 9. Upstash binding and route files
  - [x] 9.1 Implement `kv/upstash.ts`
    - REST over `fetch` in the same style as the resolver's `UpstashGeocodeCache`, with a 3 s timeout:
      - `get` and `mget` errors become misses;
      - `set` errors log `cache_write_failed` with the key only;
      - `incrBy` and `hincrBy` errors throw
    - Unit tests in `app/tests/reader/upstashKv.test.ts` mock `fetch`. They check the `rd:v1:` prefix, that no reader key starts with `geo:`, the MGET and INCRBY bodies, and that a logged failure holds no value
    - _Requirements: 10.4, 10.7, 10.8_

  - [x] 9.2 Create the reader route files and bind real dependencies
    - Create `app/src/app/api/reader/{lookup,scan,read}/route.ts` and `app/src/app/api/reader/line/[ed]/[file]/[line]/route.ts` and the header route file `app/src/app/api/reader/header/[ed]/[file]/route.ts` (which calls `handleHeaderCrop` from task 5.15). Each reads env (`ANTHROPIC_API_KEY`, `upstashCredentials()`, `READER_DAILY_BUDGET_USD`, `READER_MAX_PAGES`, `READER_MAX_CALLS`), binds `UpstashKv`, `anthropicClient` (or `null`) and the S3 fetcher, sets `maxDuration = 60`, and calls the handlers
    - A missing Upstash pair gives 503 `reader_unavailable`. A missing Page_Index gives `reader_unavailable` until task 13 commits the index
    - Add `aliases.json` and `suppressions.json` to `app/scripts/copy-data.mjs`, and `outputFileTracingIncludes` to `app/next.config.ts`
    - Extend the env-reader allowlist in `app/tests/resolver/route.test.ts` to the 5 reader route files
    - Add `app/tests/reader/secrets.test.ts`: with fake secret values, no response body or log line contains them, and a missing key or credentials gives a reader-unavailable error that names no value
    - _Requirements: 2.4, 10.4, 10.5, 12.5, 12.6, 18.13, 18.14, 18.15_

  - [x] 9.3 Write the cache-binding and no-committed-cache test
    - `app/tests/reader/bindings.test.ts`:
      - the routes bind Upstash under the `rd:v1:` key functions;
      - test deps bind `MemoryKv`;
      - no git-tracked file under `data/` or `app/data/` contains an `rd:v1:` key
    - _Requirements: 10.4, 10.5_

- [x] 10. Suppression list and report link
  - [x] 10.1 Implement the Suppression_List and apply it
    - Add `data/ref/suppressions.json` (`{schema_version: 1, entries: []}`) and its loader in `evidence.ts`
    - Pass the loaded set into `assembleResult`, so cached readings are filtered too and a suppressed line becomes `suppressed_lines` holding only its line number
    - `handleLineCrop` returns 404 for a suppressed triple with no S3 request
    - Header entries (owner decision): an entry with no `line` names an ED and a Page image file name and hides that Page's header. The loader keeps person keys `"${ed}|${file}|${line}"` and header keys `"${ed}|${file}|header"` in one set. `assembleResult` returns `header: null` on every segment of that Page, cached headers included, and changes no person. `handleHeaderCrop` returns 404 with no S3 request for a suppressed header. A person entry hides no header and a header entry hides no person. Response-time filtering only: `readHeader` takes no suppression input
    - Unit tests in `app/tests/reader/suppression.test.ts` (person entries and header entries)
    - _Requirements: 8.7, 9.6, 9.7, 9.8, 18.18, 18.19_

  - [x] 10.2 Write property test for suppression (required)
    - **Property 25: Suppressed people never appear**
    - Includes header entries: a suppressed (ED, file) gives `header: null` on every segment of the Page and a 404 from `handleHeaderCrop` with no S3 request, and no person changes
    - **Validates: Requirements 8.7, 9.6, 9.7, 18.18, 18.19**

  - [ ] 10.3 Write property test for result flags and the report link
    - **Property 26: Results carry strength, uncertainty and the report link**
    - Amended: also `written_streets`, `street_basis`, `street_snapped_to` and the `street_snapped` note (Req 9.4, 21.7, 22.4, 22.6). Extended in task 27.9
    - **Validates: Requirements 9.4, 9.5, 9.8**

- [x] 11. Checkpoint: runtime complete
  - Run `npm --prefix app test -- --run` and `.venv/bin/pytest -q`. Ensure all tests pass, ask the user if questions arise.

- [x] 12. Offline Reader_Harness with the Recording_Adapter and baselines
  - [x] 12.1 Write the Python reference counts
    - Add `pipeline/reader_reference.py` (free, offline). It runs `score.score`, `score.lookups` and `run_households.score` on the 4 committed recordings and writes `tests/baselines/reader_python_reference.json`
    - Add `tests/test_reader_reference.py`, which asserts that the committed file equals a fresh run
    - _Requirements: 5.11, 14.3, 14.4_

  - [x] 12.2 Implement the Recording_Adapter
    - `app/scripts/reader-eval/adapter.ts`: `adaptScan` through `parseScan`; household defaults (`unknown`, `surname_from_ditto` false, `age_as_written` from `age`); type checks that report the ED and page on failure; `parseReadingForEval`
    - Tests in `app/tests/reader/adapter.test.ts`, including an isolation check that no file under `app/src` imports `scripts/reader-eval`
    - _Requirements: 14.12, 14.15, 14.16, 14.17_

  - [ ] 12.3 Write property test for the Recording_Adapter
    - **Property 39: Recording_Adapter defaults and round trip**
    - **Validates: Requirements 14.15, 14.18**

  - [x] 12.4 Implement the scorer with Python parity (required)
    - `app/scripts/reader-eval/score.ts`:
      - house numbers after the apartment rule, matched on the same line or ±1, with a missed-lines count;
      - household fields with Close_Match, `"?"` skipped and missing persons counted wrong;
      - lookup pairs through `carryForward` and `findLineMatches`;
      - exact-fraction comparison
    - `app/tests/reader/scoreParity.test.ts`: with the apartment rule off, counts equal `reader_python_reference.json`. With the rule on, lookup pairs are ≥ the Python `lookups()` count for both scan recordings
    - _Requirements: 5.11, 14.1, 14.3, 14.4, 14.5_

  - [x] 12.5 Implement the `eval-reader.ts` CLI and commit the baseline (required: accuracy floors)
    - `app/scripts/eval-reader.ts` runs in this order:
      1. installs `installNetworkGuard`;
      2. checks the Answer_Key hashes against the baseline;
      3. adapts and scores every recording;
      4. enforces the floors (Sonnet house 0.99, Haiku house 0.97, Sonnet surname and given name 0.95) and the baseline ratios;
      5. prints the summary lines and writes `tests/results/reader_eval/<page>.json`;
      6. rewrites the baseline only on `--update-baseline` with every floor passing;
      7. hashes the inputs before and after to confirm they are unchanged
    - Add the `eval:reader` script to `app/package.json`. Run it once offline with `--update-baseline` to create `tests/baselines/reader_baseline.json` (expected Sonnet house 367/369, Haiku house 357/367)
    - CLI tests in `app/tests/reader/harness.test.ts` on temp copies:
      - a network attempt exits non-zero naming the host;
      - a key hash change or a missing recording exits non-zero;
      - a floor failure leaves the baseline byte-identical;
      - the run finishes in under 30 s
    - _Requirements: 14.1, 14.2, 14.5, 14.6, 14.7, 14.8, 14.9, 14.10, 14.11, 14.12, 14.13, 14.14_

  - [x] 12.6 Add the pytest gate for the harness (required)
    - `tests/test_reader_harness.py` runs `npx tsx app/scripts/eval-reader.ts` in offline mode and fails on a non-zero exit, so `.venv/bin/pytest -q` enforces the accuracy floors
    - _Requirements: 14.6, 14.7, 16.4_

  - [ ] 12.7 Write property test for harness gating
    - **Property 38: Harness gates compare unrounded ratios**
    - **Validates: Requirements 14.5, 14.6, 14.7, 14.9**

- [x] 13. Page_Index builder
  - [x] 13.1 Implement `pipeline/build_page_index.py` and commit the index
    - Read `ny.json` (place `New York`) and `ma.json` (place `Boston, Suffolk`) with `lib.eds()`, write one run per record with prefix compression, and keep the cover sheet at index 0
    - Write `sort_keys` compact JSON plus LF through a temp file and rename. The builder exits 1 for a missing or corrupt input, for output over 5,000,000 bytes, or for an outline ED with no entry or a cover sheet only, and lists every such ED ID
    - Run it once offline to commit `data/ref/page_index.json`, and add the file to `app/scripts/copy-data.mjs`
    - Tests in `tests/test_page_index_builder.py` use synthetic metadata: a split-roll ED, each error exit, the old file left unchanged, and a check that the TS loader expands the Python output the same way (a shared fixture read by `app/tests/reader/validate.test.ts`)
    - _Requirements: 2.1, 2.2, 2.3, 2.5, 2.6_

  - [ ] 13.2 Write property test for the Page_Index builder
    - **Property 31: Page_Index preserves metadata order and is deterministic**
    - **Validates: Requirements 2.1, 2.2, 2.3**

- [~] 14. OWNER-APPROVAL CHECKPOINT (paid, never automatic): live smoke lookup
  - Stop and ask the owner. Do not run anything in this step without explicit approval of this specific run. A live smoke lookup needs task 13's Page_Index, `READER_DAILY_BUDGET_USD` set to a small value, and the owner's own terminal and environment
  - Expected spend is about $0.10 for one cold lookup. The coding agent must not start it; it records only the owner's go or no-go.

- [x] 15. Showcase_Selector
  - [x] 15.1 Implement `pipeline/select_showcases.py`, its criteria and the street list
    - Add `data/ref/west_end_streets.json` and `pipeline/showcases_criteria.md`, which hold the criteria and the San Juan Hill allowed set with spelled-out variants
    - The selector:
      - finds the ward from a metadata field, otherwise from the name, then the description;
      - parses the Bounded-by clause with `tiger2.parse_sides()`, with split points removed;
      - applies the West End rule (ward 3 and every boundary allowed) and the San Juan Hill rule;
      - reports EDs it cannot place;
      - writes sorted, deterministic output by temp file and rename;
      - warns on count mismatches (exit 0) and exits 1 on input errors or an ED missing from the Page_Index;
      - prints the criteria and the list on every run, with no network access
    - Tests in `tests/test_select_showcases.py` use synthetic metadata and synthetic ED IDs only:
      - a ward from the metadata field, and a ward from name or description text;
      - "Ward 13" does not match;
      - one boundary outside the allowed list blocks selection;
      - an `N/A` description is reported;
      - the count warning, the error exits and the unchanged old file;
      - the criteria are printed and the socket is never touched
    - _Requirements: 17.1, 17.2, 17.3, 17.4, 17.5, 17.6, 17.7, 17.8, 17.9, 17.10, 17.11_

  - [ ]* 15.2 Write property test for ward matching
    - **Property 32: Ward 3 is matched exactly**
    - **Validates: Requirements 17.3**

  - [ ]* 15.3 Write property test for boundary-based selection
    - **Property 33: Showcase selection requires every boundary to be allowed**
    - **Validates: Requirements 17.4, 17.5, 17.6**

  - [ ]* 15.4 Write property test for showcase output
    - **Property 34: Showcase output is ordered, unique and deterministic**
    - **Validates: Requirements 17.7, 17.8**

- [-] 16. Checkpoint: offline tools, then coordinator review of `data/ref/showcases.json`
  - Run `npm --prefix app test -- --run` and `.venv/bin/pytest -q`. Ensure all tests pass, ask the user if questions arise.
  - Run the free, offline selector to write `data/ref/showcases.json`, report the counts against 21 and 20 (San Juan Hill amended to 20 by the coordinator, Req 17.13), and stop so the coordinator can review the file before any paid pre-read (Requirement 17.12).

- [x] 17. Two-stage Showcase_Preread (code and mocked tests only)
  - [x] 17.1 Implement the batch client
    - `app/scripts/preread/batch.ts`: a `BatchClient` interface (submit, poll, stream results) and an Anthropic Message Batches binding built only from an injected SDK. `custom_id` is `p<index>`, and bodies are chunked at ≤200 MB
    - Tests in `app/tests/reader/batchClient.test.ts` use a fake SDK: the request shape uses the runtime `prompts.ts` and crops, chunking works, and a rejected submission surfaces its cause without the key
    - _Requirements: 13.11, 13.12, 13.18_

  - [x] 17.2 Implement `app/scripts/preread-showcase.ts` with `scan` and `read` stages
    - Validate `showcases.json` and, for the read stage, `showcase_pages.json` (1–60 Pages, unique, Showcase_EDs only)
    - Print the counts against 21 and 20 and warn on a mismatch. Exit 1 without values printed when the Upstash pair is missing
    - Selection: the scan stage takes every Page of every Showcase_ED with no cached scan. The read stage takes listed Pages with no cached reading, and reports Pages with no cached scan as "scan missing"
    - Print the count and Batch_Price estimate before anything else. Without `--confirm-spend`, exit 0. With 0 Pages selected, exit 0. A missing key exits 1
    - With `--confirm-spend`, submit, poll, parse plus `postProcess`, and write to `UpstashKv` under the runtime `rd:v1:` keys. Record batch IDs in the gitignored `data/cache/preread_batches.json` so a re-run resumes. Report the actual cost and exit 1 if any Page failed
    - `main()` runs only when the file is the entry point. Add the `preread` script to `app/package.json`
    - CLI tests in `app/tests/reader/preread.test.ts` bind a mock batch client and `MemoryKv`:
      - every validation and exit path;
      - estimates for 1,199 and 60 pages are ≤ $0.80 and ≤ $1.50;
      - after a mocked run, a runtime lookup on a pre-read page sharing the same `MemoryKv` makes 0 model calls
    - _Requirements: 10.5, 13.1, 13.2, 13.3, 13.4, 13.5, 13.6, 13.7, 13.8, 13.9, 13.10, 13.11, 13.12, 13.13, 13.14, 13.15, 13.16, 13.17, 13.18, 13.19_

  - [ ]* 17.3 Write property test for pre-read selection
    - **Property 35: Pre-read selects exactly the missing pages**
    - **Validates: Requirements 13.4, 13.7, 13.8**

  - [ ]* 17.4 Write property test for the pre-read estimate
    - **Property 36: Pre-read estimate formula**
    - **Validates: Requirements 13.9**

  - [x] 17.5 Write property test for failed batch results
    - **Property 37: Failed batch results are never written**
    - **Validates: Requirements 13.11, 13.12, 13.13**

- [x] 18. Paid_Eval mode (opt-in, not part of the plan of record)
  - [x] 18.1 Add the Paid_Eval entry point as a separate script (not a flag of `eval-reader.ts`)
    - Create a separate paid script file (for example `app/scripts/paid-eval-reader.ts`, with its own npm script and an entry-point-only `main()`), as in design sections 14 and 20.5. `eval-reader.ts` never gets a `--paid` flag, never imports an Anthropic client and keeps its "never calls the Anthropic API" header (isolation test in task 23.5)
    - Print the planned calls, the Prompt_Versions and the estimate. Without `--confirm-spend`, exit 0. `--update-recordings` without `--confirm-spend` exits 1. A missing key exits 1 without printing a value
    - With confirmation, call the runtime `scanPage` (two images, as at runtime) and `readPage` with a FileKv under `tests/results/tmp/`, write the raw outputs to `tests/results/paid_eval/`, print the actual cost and score the outputs
    - On failure, keep the outputs already written, list the failed pages and exit 1. Replace the committed recordings only when both flags are given and every call succeeded
    - Tests in `app/tests/reader/paidEval.test.ts` use a mock client for every flag combination
    - _Requirements: 15.1, 15.2, 15.3, 15.4, 15.5, 15.6, 15.7, 15.8_

  - [x] 18.2 Write the guard test that keeps paid entry points out of tests, hooks and CI (required)
    - `tests/test_reader_paid_entrypoints.py` fails when any `.kiro/hooks/*` file, any `app/package.json` test script or any CI config references `paid-eval-reader` (the separate Paid_Eval script of 18.1; there is no `--paid` flag anywhere), `preread`, `--confirm-spend`, `record:nyc-boston` or `record-nyc-boston`, or when a test file imports `preread-showcase.ts` or `paid-eval-reader.ts` at module level
    - Guardrails: no live Claude call; no network in tests; scratch in `tests/results/tmp/`; answer keys, recordings and baselines untouched; no commit
    - _Requirements: 15.9, 16.1, 16.4_

- [x] 19. Final checkpoint: all offline suites
  - Run `npm --prefix app test -- --run`, `npm --prefix app run typecheck` and `.venv/bin/pytest -q`. Ensure all tests pass, ask the user if questions arise.

- [~] 20. OWNER-APPROVAL CHECKPOINT (paid, never automatic): pre-read Stage 1, scan every showcase page
  - Stop and ask the owner. This step requires that the coordinator has reviewed `data/ref/showcases.json` (task 16)
  - The owner runs `npm --prefix app run preread -- scan` without the flag to see the estimate (about $0.55), then with `--confirm-spend` in their own terminal. The coding agent does not run either command.

- [~] 21. COORDINATOR CHECKPOINT: curate and review `data/ref/showcase_pages.json`
  - Stop and ask the coordinator to choose at most 60 Showcase_Pages from the warm Stage 1 scans and to review the file before Stage 2 (Requirement 17.12). Validation runs in Stage 2's dry run (Requirement 13.5).

- [~] 22. OWNER-APPROVAL CHECKPOINT (paid, never automatic): pre-read Stage 2, read the curated pages
  - Stop and ask the owner. The owner runs `npm --prefix app run preread -- read` without the flag to see the estimate (about $1), then with `--confirm-spend`. The coding agent does not run either command.

- [ ] 23. Manhattan and Boston address format fix (smoke-test findings)
  - Applies design sections 18 to 21. Rules for every sub-task of this group: no live Claude call and no network; scratch files go in `tests/results/tmp/`, never `/tmp` and never `tests/baselines/`; no commits; the money guard of task 1.2 stays active; every sub-task below is required (none is marked `*`). Write the test first, or together with the code. Run `npm --prefix app test -- --run` and `.venv/bin/pytest -q` after each sub-task

  - [ ] 23.1 Add the Street_Crop (`BOX_STREET`) and extend the crop geometry golden fixture
    - `app/src/lib/reader/images.ts`: add `BOX_STREET: Box = [7.4, 17, 1.9, 52]`, `makeStreetCrop` (`extract` then grayscale then `rotate(90)` clockwise, then the shared downscale limits, single channel JPEG q85) and `makeScanCrops` (both crops from one decode-semaphore slot and one fetched buffer; throws `ImageDecodeError` if either crop cannot be produced). `cropBox` and the Address_Crop stay unchanged
    - `pipeline/crop_golden.py`: add `STREET_BOX` and write two NEW top-level keys, `street_box` and `street_rows`, into `tests/fixtures/crop_geometry_golden.json` (rows `{W, H, geometry: [left, top, right, bottom, out_width, out_height]}` with the rotated output size, covering the existing sizes plus every pair of multiples of 500 from 1,000 to 8,000). Add new entries only: the existing `boxes` and `rows` values must stay byte-identical, so the existing assertions keep passing. `lib.py` is not edited
    - Extend `tests/test_crop_golden.py` (committed table equals a fresh Python computation, new keys included) and `app/tests/reader/cropParity.test.ts`:
      - every `street_rows` entry equals `cropBox(W, H, BOX_STREET)`, and its top and bottom equal those of `BOX_STRIP` at the same size;
      - output width and height are the unrotated height and width; both limits (2,576 px long edge, 3,750,000 px) hold for every size from 1,000 to 8,000;
      - `makeStreetCrop` on a generated JPEG gives a single-channel image of exactly the golden size;
      - orientation: a mark at height fraction f of column 1 lands at distance fraction f from the right edge, within one output pixel (a mark at line 1 in the right tenth, one at line 30 in the left tenth);
      - `makeScanCrops` makes no S3 request (an injected fetch counts 1 fetch per scan of one Page)
    - **Property 41: Street_Crop geometry, orientation and one fetch** (fast-check over sizes 1,000 to 8,000, required)
    - **Validates: Requirements 3.9, 3.10**
    - _Requirements: 3.9, 3.10, 3.11_

  - [ ] 23.2 Scan prompt `scan-2026-11-24a`, the two-image model request and the cost estimate
    - `app/src/lib/reader/prompts.ts`: add `SCAN_PROMPT_HEAD`, `SCAN_PROMPT_BASE` (the `pipeline/run_pages.py` PROMPT byte for byte), `SCAN_PROMPT_TAIL` (house number above unit with the 3 examples `74`/`1F`, `1393`/`1st`, `1417`/`Apt 101`; image 2 street instructions: rotated 90° clockwise, line 1 at the right end, line 30 at the left end, a street name applies to every line it spans, image 1 is the source of house numbers and units), `SCAN_PROMPT` (the three parts joined by a blank line) and `SCAN_PROMPT_VERSION = "scan-2026-11-24a"`. Only the scan version changes: `read-2026-11-22a` and `header-2026-11-23a` stay. No whole-word `race`, `color` or `column 9`, even in comments
    - `model.ts`, `scan.ts`, `pageOps.ts`: `ModelRequest.imageJpeg` becomes `imagesJpeg: readonly Uint8Array[]`; `callStructured` forwards it; `anthropicClient` sends one image block per entry in order, then the prompt text; `CallInfo` carries `images: { width, height }[]`; `runModelPage` takes `makeCrops` in place of `box` (scan: `[address, street]` from `makeScanCrops`; read: `[makeCrop(bytes, BOX_TOP)]`; header: `[makeCrop(bytes, BOX_HEADER)]`). A crop that throws (Street_Crop included) is the existing `fetch_failed` path: no model call, nothing cached, no one-image fallback. Update the test mocks in `app/tests/reader/helpers/mocks.ts` and every test that reads `req.imageJpeg` to `req.imagesJpeg[0]`
    - `cost.ts`: `estIn(images)` equals `ceil(Σ width·height / 750) + 600` over 1 or 2 images, and `worstMicro` takes the list, so the scan reservation counts the Street_Crop tokens. Extend `costScenario.test.ts` with 2,950 in / 900 out per scan and a 3,300 in run, and check the 150,000 micro-dollar ceiling is still met (the coding agent does not change the ceiling)
    - `prompts.lock.json`: update the `scan` entry (version and sha256) through the existing lock helper (`lockInput` in `prompts.ts`, hash taken from the lock test's output, never typed or invented). The `read` and `header` entries stay byte-identical, and a test compares them with the committed values. Update the stored request snapshot
    - Tests (mock `ModelClient` only):
      - prompt snapshot; the scan prompt contains the `run_pages.py` text; the prompt names image 2 and the 3 examples; no whole-word `race`, `color` or `column 9` (extend `tests/test_reader_privacy.py`);
      - the scan cache key changes with the version: a Page_Scan cached under `scan-2026-11-22a` is a miss and a put under `scan-2026-11-24a` hits;
      - mock-client tests assert that every scan call carries exactly 2 images (sizes equal the Address_Crop and the rotated Street_Crop outputs), that read and header calls carry 1 image, and that a scan makes one S3 fetch;
      - a Street_Crop failure (a mocked `makeScanCrops` that throws) gives `fetch_failed` with 0 model calls and nothing cached;
      - `anthropicClient` test with a fake SDK: one image block per entry, in order, before the text block
    - **Property 45: A scan call carries exactly two images from one fetch, or no call at all** (required)
    - **Property 46: The scan input estimate counts both images** (required)
    - **Validates: Requirements 3.4, 3.10, 3.11, 4.1, 4.9, 4.10, 10.1, 11.2**
    - _Requirements: 3.4, 3.10, 3.11, 4.1, 4.7, 4.8, 4.9, 4.10, 10.1, 11.2, 11.8_

  - [ ] 23.3 Interpretation pass in `match.ts`: Unit_Split, carry-aware Apartment_Rule and carry-forward
    - `app/src/lib/reader/match.ts`: add `unitSplit` (design 19.1), change `applyApartmentRule(e, carried)` to compare the digit count of the leading number of the Carried_House_Number (design 19.2), and implement `interpretPages(slots)` as the single left-to-right pass (design 19.3: Unit_Split, then the carry-aware Apartment_Rule, then carrying the kept house and the street; the carry restarts after a non-scanned slot or an image-index gap). `carryForward` becomes a projection of `interpretPages`. The cached Page_Scan is never changed (the pass works on copies), so there is no new Prompt_Version for it
    - Use `interpretPages` in the lookup path (`lookup.ts` `assembleResult`) and expose it for the harness (task 23.4), so that the harness does not carry a copy of the rule. Update the callers of the old one-argument `applyApartmentRule`; keep `scoreHouseNumbers`'s `apartmentRule: false` meaning "score raw entries as `score.py` does"
    - Table-driven unit tests in `app/tests/reader/match.test.ts`:
      - `74` over `1F` (empty house, unit `74 1F`) gives house `74`, unit `1F`; `76 22` gives `76`, `22`; `1393 1st` gives `1393`, `1st`; `1417 Apt 101` gives `1417`, `Apt 101`;
      - `2 Fl` is not split (1 digit); a 6-digit leading number is not split; a non-token first word is not split;
      - `2` after carried `688` becomes an apartment (house empty, unit `2`);
      - `76` after carried `74` stays; `76` with no carried house stays; `5` after carried `7` stays;
      - a failed Page or an image-index gap resets the carried house; a kept house of any digit count becomes the carried house; an apartment leaves it unchanged;
      - the existing match tests are updated for the new signature and still pass
    - Amended by the second smoke test: this sub-task implements the carried-digits condition only. The added condition "the line has no unit" (Req 5.15, 5.16) is task 25.1, which also changes the examples that depend on it (for example `17` over `1st` after `1395`). `interpretPages(slots)` gets its optional context argument in task 26.1
    - Guardrails: no live Claude call; no network in tests; scratch in `tests/results/tmp/`; answer keys, recordings and baselines untouched; no commit
    - Property tests in `app/tests/reader/interpret.test.ts` (fast-check, 100 runs or more, deep-frozen inputs):
      - **Property 42: Unit_Split applies exactly when the rule says, and is idempotent** (required)
      - **Property 43: Interpretation only moves text between `house_number` and `unit`, and never changes the stored scan** (required; includes `cache.getScan` returning the raw scan after a lookup)
      - **Property 44: The Carried_House_Number crosses only consecutive scanned Pages** (required; against a per-line reference)
    - **Validates: Requirements 5.1, 5.2, 5.3, 5.12, 5.13, 5.14, 5.16, 5.17**
    - _Requirements: 5.1, 5.12, 5.13, 5.14, 5.15, 5.16, 5.17, 5.18_

  - [ ] 23.4 Harness: score the NYC_Boston_Key when recordings exist (reported only)
    - `app/scripts/reader-eval/adapter.ts`: add `adaptNycBostonPage(page) = parseScan(page.response_text, page.stop_reason)` and `parseNycBostonRecordings` (strict: `schema_version` 1, 64-hex `key_sha256`, string model and version, tags that exist in the key, `usage` `null` or two non-negative integers, `ed`, `file` and `image_index` equal to the key's). The key loader skips `_provenance` and every key starting with `_`, and rejects a line outside 1 to 30 or a non-string field, naming the page
    - `app/scripts/reader-eval/score.ts`: `NycBostonKeyPage` type and `scoreNycBoston(key, scans)` (design 20.3): per ED it builds `PageSlot`s and calls the same `interpretPages` as the runtime; house number, unit (trimmed, case-insensitive) and street (Street_Match, no Alias_Table), with a key entry that has no scan entry counted wrong in all three and in a missed-lines count. `scoreHouseNumbers` for the Chicago and Detroit key now scores the interpreted entries from `interpretPages` over the key's sheets in image order
    - `app/scripts/eval-reader.ts`: when `tests/baselines/pages_haiku_nyc_boston.json` exists, hash the NYC_Boston_Key against its `key_sha256` (mismatch: exit 1 naming the NYC_Boston_Key, before any page is scored), require both pages (one page only: exit 1 naming that ED and page), score them and print one line per measure with floor `none` and baseline `none`, plus one line with the recording's scan Prompt_Version (a `STALE` note when it differs from `SCAN_PROMPT_VERSION`, no failure). No recordings file prints `NYC_Boston_Key: no recordings`, exit code unaffected. Write the NYC pages to `tests/results/reader_eval/`. Never write NYC data to `reader_baseline.json`, and `--update-baseline` leaves it free of NYC data. `eval-reader.ts` imports no Anthropic client and gets no paid flag
    - Tests in `app/tests/reader/nycBoston.test.ts` and `harness.test.ts`, on temp copies of the repository tree under `tests/results/tmp/` with a synthetic recordings file written there (never in `tests/baselines/`):
      - no recordings: output says `no recordings`, exit code equals that of the same run without the feature;
      - a synthetic recording of both pages: three measure lines, floor `none`, baseline `none`, exit code unchanged, `reader_baseline.json` byte-identical (also after `--update-baseline`, which writes no NYC entry);
      - a recording for one page only: exit non-zero naming that ED and page;
      - a changed key byte, or a wrong `key_sha256`: exit non-zero naming the NYC_Boston_Key before scoring;
      - recordings, keys and baselines are byte-identical after the run;
      - the known Boston limit (design 19.5): line 29 `17` over `1st` after carried `1395`. While only the carried-digits rule exists (task 23.3) it becomes an apartment and the test records it as such; task 25.1 changes this expectation to "stays a house number"
    - Amended by the second smoke test: the NYC_Boston_Recording `tests/baselines/pages_haiku_nyc_boston.json` is already committed, so the "recordings exist" path is the real one on this repository. This sub-task prints three measure lines (house number, unit, street as written). Task 28.2 adds the fourth, street effective, and passes the interpretation context. Property 48 is updated there to four measures
    - Guardrails: no live Claude call; no network in tests; scratch in `tests/results/tmp/`; answer keys, recordings and baselines untouched (including `pages_haiku_nyc_boston.json`); no commit
    - Free offline check, report the real numbers: the committed floors and the Reader_Baseline are unchanged (`tests/baselines/reader_baseline.json` byte-identical, Sonnet house 0.99, Haiku house 0.97, Sonnet surname and given name 0.95 still met), and the Chicago and Detroit house numbers are at least 367/369 (Sonnet) and 357/367 (Haiku) with the new interpretation (Req 5.18). `scoreParity.test.ts` keeps passing with the interpretation switched off
    - **Property 47: NYC_Boston measures are reported, never gated, and never touch the baseline** (required)
    - **Property 48: NYC_Boston scoring equals a per-entry reference** (required)
    - **Property 49: Recordings file round trip and key binding** (required)
    - **Validates: Requirements 14.16, 14.19, 14.20, 14.21, 14.22, 14.23, 14.24**
    - _Requirements: 5.18, 14.1, 14.6, 14.7, 14.19, 14.20, 14.21, 14.22, 14.23, 14.24_

  - [ ] 23.5 Paid command `record-nyc-boston.ts` (code and mocked tests only, DO NOT RUN)
    - `app/scripts/record-nyc-boston.ts` and the npm script `"record:nyc-boston": "tsx scripts/record-nyc-boston.ts"` in `app/package.json`. Export `runRecordNycBoston(args, deps)` with injected `fetch`, `makeClient`, `pageIndex`, `now`, `log`, `env` and repository root; `main()` runs only when the file is the entry point (it loads `app/.env.local` through `loadEnvConfig` and is the only place that builds the real `anthropicClient`)
    - Behaviour as in design 20.4:
      - the plan and the computed estimate (`pages × costMicro(SCAN_MODEL, 2950, 900)`, not a typed figure) print first;
      - without `--confirm-spend`: exit 1, no network, no file; with it and no or blank key: exit 1, no network, no file, no key text in any output; an unknown argument exits 2;
      - an existing recordings file: no call, no write, each page listed as `recording exists` or `missing from the existing file`, exit 0 only when both exist;
      - otherwise fetch the 2 pages, run the runtime `scanPage` (two images) with a `MemoryKv` cache, a local attempt ledger and a local guard that allows at most 4 model calls, capture each page's raw text, stop reason and usage through a thin `ModelClient` wrapper, and write ONE NEW file `tests/baselines/pages_haiku_nyc_boston.json` by exclusive create (never overwrite); print the actual cost and the NYC measure lines (three here, four after task 28.2) scored through `adaptNycBostonPage`;
      - a page that fails after its retry keeps the other page's recording, lists the failed page, prints the cost so far and exits 1
    - Tests in `app/tests/reader/recordNycBoston.test.ts` call `runRecordNycBoston` with a mock `makeClient` and a mock S3 fetch that returns small generated JPEGs, on a temporary copy of the repository tree under `tests/results/tmp/`; no test builds the real client, and the money guard stays active:
      - no `--confirm-spend`, no key, blank key (0 fetches, 0 client constructions, no file);
      - success: 2 fetches, 2 model calls with 2 images each, a file in the format of design 20.2 with the key hash, printed cost equals the formula over the mock usage;
      - a second run: `recording exists` for both, 0 calls, file bytes identical; a file with arbitrary bytes is never changed;
      - one page failing twice: the other page is saved, exit 1, a re-run makes 0 calls;
      - planned calls never exceed 2 and model calls never exceed 4
    - `app/tests/reader/evalReaderIsolation.test.ts` (design 20.6): `eval-reader.ts` and every file of `app/scripts/reader-eval/` contain none of `@anthropic-ai/sdk`, `anthropicClient`, `record-nyc-boston` or `ANTHROPIC_API_KEY`; walking the relative imports of `eval-reader.ts`, only `model.ts` names the SDK and nothing else references `anthropicClient`; the harness gives its normal result with `@anthropic-ai/sdk` replaced by a module that throws on import
    - Extend `tests/test_reader_paid_entrypoints.py`: no hook, CI file or `app/package.json` test script references `record:nyc-boston` or `record-nyc-boston`. The command is NOT run in this task
    - **Property 50: The NYC_Boston_Paid_Eval gate, spend bound and no-overwrite rule** (required; mock fetch and mock client over flag, key, file and outcome combinations)
    - **Validates: Requirements 15.10, 15.11, 15.12, 15.13, 15.14, 15.15, 15.16, 15.17**
    - _Requirements: 15.9, 15.10, 15.11, 15.12, 15.13, 15.14, 15.15, 15.16, 15.17, 16.1_

  - [ ] 23.6 Final offline verification (no live call)
    - Run `bash scripts/regression-check.sh`, `npm --prefix app test -- --run` and `.venv/bin/pytest -q`, and report the real pass counts and any failure. Run `npm --prefix app run typecheck` as well
    - Confirm, with the real numbers: the Reader_Baseline (`tests/baselines/reader_baseline.json`), `reader_python_reference.json` and the four committed recordings are byte-identical to the last commit (`git diff --stat` shows none of them), the existing accuracy floors still hold, Chicago and Detroit house numbers are at least 367/369 (Sonnet) and 357/367 (Haiku), and `crop_geometry_golden.json` differs only by the new `street_box` and `street_rows` keys
    - Confirm that `tests/baselines/pages_haiku_nyc_boston.json` (already recorded, scan Prompt_Version `scan-2026-11-24a`, about $0.0022) is byte-identical to the last commit and was not re-recorded, that no test, hook or CI file references `record:nyc-boston`, and that nothing was committed. (Corrected: an earlier version of this line said the file did not exist yet.) The last full verification of this repository is task 29
    - Guardrails: no live Claude call; no network in tests; scratch in `tests/results/tmp/`; answer keys, recordings and baselines untouched; no commit
    - _Requirements: 5.18, 14.6, 14.7, 14.24, 15.17, 16.1, 16.4_

  - [x] 23.7 OWNER-APPROVAL CHECKPOINT (paid, never automatic): record the NYC_Boston pages
    - Already satisfied: the recording `tests/baselines/pages_haiku_nyc_boston.json` is committed (scan Prompt_Version `scan-2026-11-24a`, about $0.0022, recorded by the coordinator). No further paid run is part of this plan, and the existing file must never be overwritten or re-recorded (Req 15.15, 14.27). Marked done for that reason; the coordinator can reopen it if the file turns out not to be the owner's run
    - The coding agent does not run `npm --prefix app run record:nyc-boston`, with or without `--confirm-spend`. The NYC_Boston_Key is scored offline from the committed recording with `npm --prefix app run eval:reader` (free); see tasks 28.1 to 28.4
    - _Requirements: 15.10, 15.11, 15.12, 15.13, 15.14, 14.19_

- [x] 24. CRITICAL (smoke test #2, priority 1): per-page Line_Geometry for evidence line crops
  - Applies design sections 9, 22 and 23 and Requirements 8.3 to 8.9, 19 and 20. The evidence line crop of line 1 showed the printed column headings, because the old formula assumed 30 even lines inside the 17%–69% Household_Crop box. Line positions now come from one place only, `lineGeometry.ts`, which detects the printed rules of each Page and falls back to the geometry measured by hand on sheet 7 of ED 31-533
  - The read-time crop `BOX_TOP` (Household_Crop), the Address_Crop, the Street_Crop, the Header_Crop, every prompt, schema, Prompt_Version and every cached Page_Scan, Household_Reading and Header_Reading stay as they are (Req 19.7). The geometry never chooses, crops or filters a line that is read or matched (Req 19.8)
  - Guardrails for every sub-task of tasks 24 to 29: no live Claude call (no model client is built, the money guard of task 1.2 stays active); no network in tests; scratch files only in `tests/results/tmp/`, never `/tmp` and never `tests/baselines/`; answer keys, Recorded_Responses and baselines stay byte-identical (`reader_baseline.json`, `reader_python_reference.json` and `pages_haiku_nyc_boston.json` are never rewritten); no commit. Run `npm --prefix app test -- --run` and `.venv/bin/pytest -q` after each sub-task

  - [x] 24.1 Line_Geometry core: constants, Calibrated_Geometry, band-to-pixels and the version lock
    - Create `app/src/lib/reader/lineGeometry.ts` (pure, imports no `sharp`, no I/O): `GEOMETRY_VERSION = "geo-2026-11-25a"`, frozen `GEOMETRY_CONSTANTS` (calibrated centre of line 1 at 28.5%, pitch 1.283%, half-height 0.78%, x 6.0%–52.5%; Rule_Profile columns x 5%–18% and rows y 10%–80%; the thresholds `MIN_SHARE` 0.30 and `BOLD_SHARE` 0.85; the pitch and offset search steps; the bold slots; the band half-height factor 0.608; the algorithm id `rule-profile-comb-1`; the Line_Crop output width 1,600 and quality 80), the types `LineBand`, `PageGeometry`, `GrayImage` and `GeometryDiagnostics`, `calibratedGeometry()`, `bandPixelBox(band, W, H)` (floor for `left` and `top`, ceil for `right` and `bottom`, clamped to the page) and `lineBoxPct(band)` (percentages rounded to 4 decimals)
    - Export `computeGeometry(img)` that returns the Calibrated_Geometry with 0 rules until task 24.2 replaces its body, so that nothing is left unwired
    - Create `app/src/lib/reader/geometry.lock.json` (`{version, sha256}` where the hash is over the canonical JSON of `GEOMETRY_CONSTANTS`, taken from the lock test's output, never typed or invented), in the same way as `prompts.lock.json`
    - Unit tests in `app/tests/reader/geometryConstants.test.ts`: the Calibrated_Geometry for 4,030 × 4,817 px gives line 1 centred at 28.5% and line 30 at 65.707%; `bandPixelBox` contains the band and differs from it by less than one pixel on each edge; `lineBoxPct` equals `(left × 100, top × 100, (right − left) × 100, (bottom − top) × 100)`; the lock test fails when the constants hash changes and `GEOMETRY_VERSION` does not
    - Guardrails: no live Claude call; no network in tests; scratch in `tests/results/tmp/`; answer keys, recordings and baselines untouched; no commit
    - _Requirements: 19.1, 19.2, 19.15_

  - [x] 24.2 Detected_Geometry: rule strips, tilt, grid fit and the confidence test
    - In `lineGeometry.ts`, implement `computeGeometry(img)` as in design 22.3 (algorithm id `rule-strips-comb-2`, Geometry_Version `geo-2026-11-25b`): 24 vertical strips over x 5%–50% and rows y 10%–80%, dip of each strip row against its ±0.75% neighbourhood, tilt search (slope −0.06 to 0.06) with the Rule_Profile as the median of the shifted strips, local rule strength, the end of the printed column lines as the signal that fixes the line number, a grid search over the pitch 1.155–1.411% and the line 1 centre 20.0%–37.0% scored by interior − exterior + edge (ties go to the smaller pitch, then the smaller centre) with a margin against the best grid of another line number, and refinement by least squares over the strongest peaks, three rounds. The heavier "sample line" rules are not used as a requirement (they are missing on 53 of the 116 cached pages and sit at other lines on others)
    - Geometry_Confidence (Req 19.4), all of: at least 18 rules located, interior strength at least 0.5 and exterior at most 0.2, margin at least 0.02, every located rule within 0.2 pitch of its fitted position, fitted pitch 1.155%–1.411% and fitted line 1 centre 22.0%–35.0% inclusive, the end of the column lines found at line 30 with strength at least 0.55 and no rival end above 0.8 of it, and a tilt of at most 0.5 pitch between the middle and either edge of the Line_Crop. Any failure discards the whole Detected_Geometry and returns the Calibrated_Geometry (no band is ever mixed). Detected bands are centred on the fitted centre of each line, reach 0.608 × the fitted pitch above and below, and use the horizontal extent of the Calibrated_Geometry. Return `{ geometry, rules, diagnostics }` with `diagnostics` `null` when no Rule_Profile could be computed
    - The fit is a joint phase-and-pitch search against the whole Rule_Profile, not a search on isolated peaks. Target (checked in task 24.16): `detected` on at least 90% of the cached Manhattan, Boston, Chicago and Detroit pages of the verification list. The measured rate is 89 of 116 cached pages (73 of 99 on the four target cities) with no wrong fit among the 89 checked by eye; the target is not lowered, the shortfall and its reasons are reported in task 24.16, and a page that falls back is flagged `calibrated` (approximate), because a confident wrong line is worse than a fallback (Req 19.5)
    - `computeGeometry` never throws (wrapped in `try`, images with a strip under 8 columns or fewer than 100 rows in the profile region give the Calibrated_Geometry) and reads only the pixels and `GEOMETRY_CONSTANTS`: no file name, ED, line number, clock, cache or randomness. After this change update `geometry.lock.json` through the lock helper
    - Tests are in task 24.3 and the property tests 24.4 to 24.7
    - Guardrails: no live Claude call; no network in tests; scratch in `tests/results/tmp/`; answer keys, recordings and baselines untouched; no commit
    - _Requirements: 19.3, 19.4, 19.5, 19.6, 19.8_

  - [x] 24.3 Synthetic pages, unit tests and the six-page snapshot
    - `app/tests/reader/helpers/syntheticPage.ts`: draws a `GrayImage` on a white page with 31 horizontal rules across the profile columns (x 4%–52%) at known positions (thin regular rules a few rows thick, and optionally heavier rules, thicker and darker, on chosen positions), printed vertical column lines through the 30 lines that stop under line 30 (a grid is accepted only with them), optional decoy heavy rules above the schedule, optional tilt, optional uniform noise from a fixed seed, optional 90 degree rotation; it also returns the drawn band centres
    - `app/tests/reader/lineGeometry.test.ts`, examples of Req 20.6: a grid at the calibrated positions gives `detected` with every band centre within 0.1 pitch of the drawn centre; each of these gives `calibrated` with exactly the Calibrated_Geometry: a blank page, uniform noise (fixed seed), a grid with 17 rules (below the minimum of 18), a grid whose column lines are missing, end half a pitch above the rule under line 30 or have a rival end, a pitch 12% above and 12% below the calibrated pitch, line 1 at 18% and at 40% of the page height, a grid tilted by more than 0.5 pitch across the half crop, and a page rotated by 90 degrees; a grid whose line 1 is 4.0% of the page height above or below 28.5% (24.5% and 32.5%) is inside the confidence range (22.0%–35.0%) and gives `detected`, not a fallback; decoy heavy rules above the schedule do not shift the result; two calls on the same page give identical results
    - `app/scripts/geometry-snapshot.ts` (free, offline; writes only `geometry.lock.json` and the snapshot) and `app/tests/reader/fixtures/geometry_snapshot.json` for six synthetic pages (calibrated grid detected, blank, rotated, fewer than 18 rules, pitch out of range, line 1 out of range). `app/tests/reader/geometryLock.test.ts` fails when the `source` of any of them changes, or any edge of any band changes by more than 0.001 percentage points of the page size, while `GEOMETRY_VERSION` equals the snapshot's version. The test runs the script only against a temp copy under `tests/results/tmp/`
    - Guardrails: no live Claude call; no network in tests; scratch in `tests/results/tmp/`; answer keys, recordings and baselines untouched; no commit
    - _Requirements: 19.3, 19.4, 19.5, 19.6, 19.15, 20.6_

  - [ ]* 24.4 Write property test for the shape of the Line_Geometry (optional)
    - **Property 51: Line_Geometry always returns 30 ordered, in-page bands and never throws**
    - Generate grayscale images of any size, including sides below 1,000 px and above 8,000 px, blank images, uniform noise, random content, images under 20 columns or 100 rows, and rotated grids. At least 100 runs
    - **Validates: Requirements 19.1, 19.5**
    - Guardrails: no live Claude call; no network in tests; scratch in `tests/results/tmp/`; answer keys, recordings and baselines untouched; no commit

  - [ ]* 24.5 Write property test for determinism (optional)
    - **Property 52: Line_Geometry is a deterministic function of the pixels**
    - Two calls on the same pixels give identical bands, source and rule count, whatever the ED, file name, line number or time. One case decodes the same JPEG twice, once in a child process, and compares
    - **Validates: Requirements 19.6**
    - Guardrails: no live Claude call; no network in tests; scratch in `tests/results/tmp/`; answer keys, recordings and baselines untouched; no commit

  - [ ]* 24.6 Write property test for the Calibrated_Geometry (optional)
    - **Property 53: The Calibrated_Geometry has the measured shape on every page size**
    - Page sizes from 1,000 × 1,000 to 8,000 × 8,000 px: 30 bands ordered and inside the page, centre of line 1 at 28.5% and of line 30 at 65.707% (each within 1 px), half-height 0.78%, x 6.0%–52.5%
    - **Validates: Requirements 19.2**
    - Guardrails: no live Claude call; no network in tests; scratch in `tests/results/tmp/`; answer keys, recordings and baselines untouched; no commit

  - [x] 24.7 Write property test for detection and fallback (required)
    - **Property 54: Drawn grids are detected, and grids outside the tolerance fall back**
    - At least 100 generated grids shifted by up to ±2.5% of the page height and scaled in pitch by up to ±8%, with printed column lines that stop under line 30 and decoy heavy rules above the schedule: `detected`, centres within 0.1 pitch. The out-of-tolerance cases of Req 20.6 are generator cases: `calibrated` with the Calibrated_Geometry. The test prints its seed with `console.info` and passes it to fast-check so that a failure can be replayed
    - **Validates: Requirements 19.3, 19.4, 19.5, 20.6**
    - Guardrails: no live Claude call; no network in tests; scratch in `tests/results/tmp/`; answer keys, recordings and baselines untouched; no commit

  - [x] 24.8 Page_Geometry in the Reader_Cache
    - `types.ts`: export `PageGeometry`. `cache.ts`: `geometryKey` = `rd:v1:pg:<GEOMETRY_VERSION>:<ed>:<file>` (file percent-encoded; prefix `pg`, never `geo:`), `ReaderCache.getGeometry` and `putGeometry`, strict `isCanonicalGeometry` (`kind` `"geometry"`, `v` 1, `version` equal to the current `GEOMETRY_VERSION`, `source` `detected` or `calibrated`, exactly 30 bands with exactly the four fields, finite numbers with `0 ≤ left < right ≤ 1` and `0 ≤ top < bottom ≤ 1`, the same `left` and `right` in every band, strictly increasing centres, no extra key). An invalid value is a miss and is never repaired. Puts never throw and log only the key. No expiry. The value holds no person data
    - Extend `app/tests/reader/cache.test.ts`: round trip, each kind of invalid value is a miss, another Geometry_Version is a miss, put failure logs the key only. Extend the key-separation test of task 5.3 with the `pg` keys. Extend `tests/test_reader_privacy.py` so that `cache.ts` still holds no whole-word `race`, `color` or `column 9`
    - Guardrails: no live Claude call; no network in tests; scratch in `tests/results/tmp/`; answer keys, recordings and baselines untouched; no commit
    - _Requirements: 19.11, 19.12, 10.1, 10.4, 10.9_

  - [x] 24.9 Read path: `ensurePageGeometry`, Evidence with `line_box_pct` and `geometry_source`
    - `app/src/lib/reader/geometryOps.ts`: `decodeGray(bytes)` (sharp, grayscale, raw single channel, inside the 4-decode semaphore) and `ensurePageGeometry(page, deps, deadline, imageMemo)` as in design 22.6: a valid cached Page_Geometry makes 0 S3 requests; otherwise use the bytes already fetched by `readPage` or `readHeader` in this request (no extra S3 request); otherwise one 8 s attempt, no retry, only while `canStart(deadline)`, not recorded in the attempt ledger, not put in the memo, no model call, $0 added to the Spend_Ledger; compute with `computeGeometry` and `await cache.putGeometry` for `detected` and `calibrated`; any failure stores nothing, throws nothing and changes no page state
    - `handlers.ts` `handleRead`: after `readPage` and `readHeader` settle for a Page, call `ensurePageGeometry` for it. `lookup.ts` `assembleResult`: read the Page_Geometry with `cache.getGeometry` only (no S3 request); a missing or invalid value gives `calibratedGeometry()` and `geometry_source: "calibrated"`
    - `evidence.ts`: `buildEvidence(page, line, geometry)` with `line_box_pct = lineBoxPct(band of the line)`, `geometry_source`, and `line_crop_url = /api/reader/line/<ed>/<file>/<line>?g=<GEOMETRY_VERSION>`; `validEvidence` also checks `geometry_source` and the `g` token. `types.ts`: `Evidence.geometry_source`. `log.ts`: closed code `line_geometry` with the closed field `source`
    - Add a test that `BOX_TOP`, `BOX_STRIP`, `BOX_STREET` and `BOX_HEADER` still give the golden crop boxes and that the `read` and `header` entries of `prompts.lock.json` equal their committed values (Req 19.7)
    - Tests in `app/tests/reader/geometryOps.test.ts` (`MemoryKv`, mock fetcher, mock model): one S3 request per Page when the read fetched it; a fully cached request with cached geometry makes 0 S3 requests and 0 model calls; cached readings with no cached geometry make exactly one S3 request, no model call, $0 added, and store the geometry; a failed, slow, skipped or undecodable fetch stores nothing, leaves the attempt ledger, every Person_Record, the outcome and every Line_Status unchanged, and gives Evidence with `calibrated`; both sources are stored; a synthetic JPEG decoded by `decodeGray` gives the same bands as the raster; the logged line holds only whitelisted fields
    - Guardrails: no live Claude call; no network in tests; scratch in `tests/results/tmp/`; answer keys, recordings and baselines untouched; no commit
    - _Requirements: 8.1, 8.2, 8.9, 19.7, 19.8, 19.10, 19.11, 19.12, 19.13, 19.16_

  - [x] 24.10 Line_Crop route cut at the Line_Band; remove the fixed formula
    - `evidence.ts` `renderLineCrop(bytes, line)`: decode once with `decodeGray`, call `computeGeometry` on that raster, take the band of the line, convert with `bandPixelBox`, cut that box from the same raster, resize to width 1,600 (lanczos3), grayscale JPEG quality 80, no metadata; return the JPEG, the Page_Geometry and the pixel box. It never reads the Page_Geometry cache (Req 19.9)
    - `handlers.ts` `handleLineCrop`, in this order: 404 with no S3 request for a bad line, an unknown page or a suppressed triple; compare the `g` query parameter with `GEOMETRY_VERSION` case-sensitively (missing, empty or different is not an error); one S3 request, 8 s, no retry; 502 `source_unavailable` with `Cache-Control: no-store` for a failed fetch, undecodable bytes or an empty band box, with nothing stored; 200 `image/jpeg` with the 30-day headers only when `g` is current and `no-store` otherwise; log `line_geometry` (ED, file, source, rules located, ms); no model call
    - Delete `lineCropBox` and the constants `ROWS_TOP_PCT`, `ROWS_BOTTOM_PCT`, `X_LEFT_PCT`, `X_RIGHT_PCT` and `MARGIN_PITCHES`. A source test asserts that no file under `app/src/lib/reader/` other than `lineGeometry.ts` holds the calibrated constants `28.5` and `1.283` or the old row percentages (Req 19.1)
    - Update `evidence.test.ts` and `handlers.test.ts` (line route: 200 with `g` current, same bytes with `no-store` for a stale or missing `g`, 502 for a failed fetch and for undecodable bytes, 404 before the `g` check, one S3 request and one decode per request, no model client in deps)
    - Guardrails: no live Claude call; no network in tests; scratch in `tests/results/tmp/`; answer keys, recordings and baselines untouched; no commit
    - _Requirements: 8.3, 8.4, 8.5, 8.6, 8.7, 8.8, 19.1, 19.9, 19.13, 19.14, 19.17_

  - [ ]* 24.11 Write property test for Evidence (optional)
    - **Property 23: Evidence always points at the source line**
    - Replaces the version of task 3.7: also checks `geometry_source` and that both URLs encode the same ED, file and line, the crop URL with the current `g`
    - **Validates: Requirements 8.1, 8.2, 8.9, 19.13**
    - Guardrails: no live Claude call; no network in tests; scratch in `tests/results/tmp/`; answer keys, recordings and baselines untouched; no commit

  - [x] 24.12 Write property test for the Line_Crop box (required)
    - **Property 24: Line_Crop box is the page's Line_Band, rounded outward**
    - Generated page images and lines 1–30: the route's pixel box is `bandPixelBox` of the band from `computeGeometry` on the same decoded image, within one pixel of the band, ordered like the lines, width 1,600, two renders byte-identical; invalid lines, unknown pages and suppressed triples give 404 with 0 S3 requests. This is the task that satisfies 3.8
    - **Validates: Requirements 8.4, 8.5, 8.7, 19.1, 19.9**
    - Guardrails: no live Claude call; no network in tests; scratch in `tests/results/tmp/`; answer keys, recordings and baselines untouched; no commit

  - [ ]* 24.13 Write property test for one band for crop and Evidence (optional)
    - **Property 55: `line_box_pct` and the Line_Crop are cut from the same Line_Band**
    - **Validates: Requirements 8.9, 19.1, 19.10**
    - Guardrails: no live Claude call; no network in tests; scratch in `tests/results/tmp/`; answer keys, recordings and baselines untouched; no commit

  - [ ]* 24.14 Write property test for the Page_Geometry cache and the fallback (optional)
    - **Property 56: The Page_Geometry cache accepts only valid values and never fails a read**
    - **Validates: Requirements 19.11, 19.12**
    - Guardrails: no live Claude call; no network in tests; scratch in `tests/results/tmp/`; answer keys, recordings and baselines untouched; no commit

  - [ ]* 24.15 Write property test for the `g` parameter (optional)
    - **Property 57: The `g` parameter decides the caching headers, and nothing else**
    - **Validates: Requirements 8.5, 8.6, 8.7, 19.13, 19.14, 19.17**
    - Guardrails: no live Claude call; no network in tests; scratch in `tests/results/tmp/`; answer keys, recordings and baselines untouched; no commit

  - [x] 24.16 Offline geometry verification on cached pages
    - `tests/fixtures/geometry_pages.json` (`{schema_version: 1, pages: [{ed, file, note}]}`, at least 10 distinct pages, in the order the contact sheet uses): Manhattan ED 31-533 sheet 7 `43290879-New_York-009353-0008.jpg`; the 3 pages of `tests/fixtures/households_key.json` (`il_01`, `mi_01`, `mi_04`, file names resolved offline from `data/nara/*.json` by ED and image index); the Boston page `43290879-Massachusetts-170358-0011.jpg`; at least one more cached page each of Manhattan, Boston, Chicago and Detroit; and at least 2 more cached pages. Every file must exist in `data/cache/pages/`. This is not an answer key
    - `app/scripts/verify-geometry.ts` (npm script `verify:geometry`) with exported `verifyGeometryPages({ listPath, cacheDir })`: Check A on sheet 7, on both the result of `computeGeometry` and the Calibrated_Geometry (lines 1 to 14 have a centre within 0.4 percentage points of `28.5 + (n − 1) × 1.283`, and line 1 has its top at or below 27.0% of the page height); Check B on every present page (30 ordered bands, pitch 1.155%–1.411% for all 29 pairs, line 1 centre within 3.0% of 28.5% when `calibrated` and within 22.0%–35.0% when `detected`, the confidence test re-checked from the diagnostics when `detected`, an undecodable image counts as failed). A missing page is skipped, named, never counted as passed, and no network request is made. It reports per state the verified pages with `detected` and with `calibrated`, and the share of `detected` over the verified Manhattan, Boston, Chicago and Detroit pages with a warning line when that share is below the 90% target of design 22.3 (a warning, never a failure: Req 20.4 sets no minimum), and a status `failed`, `incomplete` (fewer than 10 verified, exit 0) or `passed`. A failure line names the ED, file, check, line, expected and found value, the run continues, and the exit status is non-zero
    - `app/tests/reader/geometryVerify.test.ts`: runs `verifyGeometryPages` on the committed list and the local page cache (`failed` fails the test, `incomplete` is logged), plus tests on a temp cache directory under `tests/results/tmp/` with generated pages (a page with a deliberately wrong geometry gives the failure line; a missing page is skipped). Hash checks of every Answer_Key, Recorded_Response and baseline before and after
    - Guardrails: no live Claude call; no network in tests; scratch in `tests/results/tmp/`; answer keys, recordings and baselines untouched; no commit
    - _Requirements: 20.1, 20.2, 20.3, 20.4, 20.5, 20.10, 20.12_

  - [x] 24.17 Free Line_Contact_Sheet script
    - `app/scripts/line-contact-sheet.ts` (npm script `contact-sheet`): reads only `tests/fixtures/geometry_pages.json` and the cached images; no environment variable, no `.env`, no network, no model; uses `computeGeometry` and the same crop and encoding function as the route. Rows in list order and ascending line order (default lines 1, 15 and 30; `--lines` takes a comma-separated list of integers 1–30, sorted and de-duplicated, anything else writes no file and exits non-zero); each row has a label strip with the ED, file, line, Geometry_Source and Geometry_Version
    - Writes only `tests/results/tmp/line_contact_sheet.jpg` and `tests/results/tmp/line_contact_sheet.txt` (per page: the source and the 30 band centres in percent of the page height with 3 decimals), byte-identical on a second run, never `/tmp`, within 60 s. Absent pages: the others are rendered, the absent names are listed and the exit status is non-zero; all absent: no file written, non-zero
    - `app/tests/reader/lineContactSheet.test.ts` on a copy of the list with generated pages under `tests/results/tmp/`: row order, `--lines` validation, absent pages, two byte-identical runs, only the two files written, and a source test that the script contains none of `process.env`, `dotenv`, `loadEnvConfig`, `fetch(`, `https:` or `anthropic`
    - Guardrails: no live Claude call; no network in tests; scratch in `tests/results/tmp/`; answer keys, recordings and baselines untouched; no commit
    - _Requirements: 20.7, 20.8, 20.9, 20.10_

  - [x] 24.18 COORDINATOR CHECKPOINT (process, not for a coding agent): review the line crops
    - Stop and ask the coordinator. The coordinator runs `npm --prefix app run contact-sheet`, compares the Line_Crops of lines 1 to 14 of sheet 7 of ED 31-533 with `docs/design-preview/assets/line_01.jpg` to `line_14.jpg`, reviews the contact sheet including the people lines of the 3 `households_key.json` pages, and records in `docs/reader-findings.md` the pages reviewed and every page whose crop shows the wrong line with its Geometry_Source, or that none did. The evidence defect is closed only after that
    - The agent does not edit the review result and does not commit anything
    - _Requirements: 20.11_

- [x] 25. Apartment-rule refinement (smoke test #2, priority 2): a lone 1–2 digit number is an apartment only when the line has no unit
  - Applies design 19.2, 19.3 and 19.5, Requirements 5.15 to 5.20. `17` over `1st` after `1395` (Boston, Hiawatha Rd, NYC_Boston_Key line 29) is a house number. The change runs at read time on a copy: no new Prompt_Version, no re-scan, no model call, the cached Page_Scan keeps the raw values

  - [x] 25.1 Unit-aware, carry-aware `applyApartmentRule`
    - `app/src/lib/reader/match.ts`: `applyApartmentRule(e, carriedHouse = "")` empties `house_number` into `unit` only when all three hold: the trimmed `house_number` is 1 or 2 ASCII digits, the trimmed `unit` is empty, and the digit count of the leading number of `carriedHouse` is greater than the lone number's. `interpretPages` passes the carried house. An apartment leaves the Carried_House_Number unchanged and a kept house number becomes the carried house. The scorer option `apartmentRule: false` keeps its meaning (raw entries as `score.py` reads them)
    - Update `match.test.ts` (table-driven): `2` with no unit after `688` is an apartment; `17` over `1st` after `1395` stays a house number; a bare `17` after `1395` is an apartment (the known limit of design 19.5); `76` over `22` after `688` stays; `76` after `74` stays; `76` with nothing carried stays; `5` after `7` stays; a carried `12A` and `12 1/2` count 2 digits; an entry with a non-empty unit never has its house number emptied. Update the expectation of the Boston line 29 test of task 23.4 from "becomes an apartment" to "stays a house number"
    - Guardrails: no live Claude call; no network in tests; scratch in `tests/results/tmp/`; answer keys, recordings and baselines untouched; no commit
    - _Requirements: 5.15, 5.16, 5.17, 5.19, 5.20_

  - [ ]* 25.2 Write property test for the apartment rule (optional)
    - **Property 6: Apartment rule depends on the unit and the Carried_House_Number**
    - Replaces the older version written for task 2.10. Empties `house_number` exactly when the three conditions of 25.1 hold; never changes `line`, `street` or `confidence`; idempotent with the same carried house
    - **Validates: Requirements 5.15, 5.16, 5.19, 5.20**
    - Guardrails: no live Claude call; no network in tests; scratch in `tests/results/tmp/`; answer keys, recordings and baselines untouched; no commit

  - [ ]* 25.3 Update the interpretation properties to the unit-aware rule (optional)
    - Update the generators and references of the tests from tasks 2.13 (Property 9), 2.14 (Property 10), and 23.3 (Properties 42, 43, 44) so that entries include lone 1–2 digit numbers with and without a unit after houses of fewer, equal and more digits. Property 10 must still hold: a lone house that the first pass kept is kept again
    - **Property 9: Line matching equals the per-line reference** (apartment part)
    - **Property 10: Matching is sound and carry-forward is idempotent**
    - **Validates: Requirements 5.2, 5.3, 5.10, 5.15, 5.16, 5.17**
    - Guardrails: no live Claude call; no network in tests; scratch in `tests/results/tmp/`; answer keys, recordings and baselines untouched; no commit

  - [x] 25.4 Check that the gated accuracy floors still hold (offline, free)
    - Run `npm --prefix app run eval:reader` (never `--update-baseline`) and `.venv/bin/pytest -q tests/test_reader_harness.py`. Add an assertion to `app/tests/reader/harness.test.ts` that, with the amended rule, the gated measures are at or above their floors and the committed Reader_Baseline ratios (Sonnet house 367/369, Haiku house 357/367) and that `reader_baseline.json` is byte-identical afterwards. Report the real printed counts. A gated measure that rose is only reported, never written into the baseline
    - Guardrails: no live Claude call; no network in tests; scratch in `tests/results/tmp/`; answer keys, recordings and baselines untouched; no commit
    - _Requirements: 5.18, 5.19, 14.6, 14.7, 14.30_

- [x] 26. Street_Continuity (smoke test #2, priority 3): a line with a house number and no street takes the street written beside the same house number on the same Page
  - Applies design 19.3 and 19.6, Requirements 21.1 to 21.12. The street is marked `inherited`, never invented, and the Written_Street is never replaced. Page-local, read time, on a copy: no new Prompt_Version, no model call

  - [x] 26.1 `interpretPages(slots, ctx?)` and `inheritStreets`
    - `types.ts` and `match.ts`: `InterpretContext { city, aliases, known }`; `EffectiveLine` gains `written_street`, `street_basis` (`written`, `carried`, `inherited`, `none`) and `street_snapped_to` (always `""` until task 27.5). `interpretPages(slots, ctx?)` carries only Written_Streets to later lines. Without `ctx` it behaves exactly as before (the Chicago and Detroit scorers pass none). `carryForward` stays a projection of it
    - New `app/src/lib/reader/streets.ts` with `inheritStreets(lines, ctx)` as in design 19.6: for a line with a non-empty house and an empty Written_Street, collect lines of the same Page with an equal house (Req 5.4) and a non-empty Written_Street; inherit only when every collected pair is a `streetMatch`; take the Written_Street of the nearest collected line (the earlier on a tie) as the Effective_Street with basis `inherited`; otherwise keep the carried street (`carried`) or none (`none`). Precedence over a carried street, no chaining (inherited lines are never collected nor carried), no other Page, nothing from a `fetch_failed` or `scan_failed` Page, no step for a line with an empty house
    - Declare the `KnownStreetSet` type used by the context in `streets.ts`; its content is filled in task 27.4
    - Example tests in `app/tests/reader/streets.test.ts`: lines 1, 3 and 4 with `74` and no street take `East 7 Street` from lines 6 to 14 (`74`, `East 7 Street`), which stay `written`; the inherited street wins over a carried street from the previous Page; two disagreeing Written_Streets for one house inherit nothing; the nearest line wins and the earlier one on a tie; an inherited street is not carried to later lines; no inheritance for an empty house; applying the step to its own output changes nothing
    - Guardrails: no live Claude call; no network in tests; scratch in `tests/results/tmp/`; answer keys, recordings and baselines untouched; no commit
    - _Requirements: 21.1, 21.2, 21.3, 21.4, 21.5, 21.6, 21.9, 21.11, 21.12_

  - [x] 26.2 Line_Match fields `written_streets`, `street_basis`; remove `street_as_written`
    - `match.ts` `findLineMatches` matches on the Effective_Street. Each run carries `written_streets` (the distinct non-empty Written_Streets of its lines, exact equality, line order, `[]` when none), `street_basis` (`written` when every line is `written`, else `inherited` when any is, else `carried`, and `none` for a run with no street) and `street_snapped_to: ""` for now. An inherited street that is a Street_Match for the request gives `exact`; one that is not never gives `exact`
    - `types.ts` (`LineMatch`, `MatchOut`), `lookup.ts` (`progress`, `assembleResult`) and `handlers.ts` build the `InterpretContext` from the city, `deps.aliases` and `known: null` (no snap yet). Remove `street_as_written` everywhere; a test greps `app/src` and `app/tests` for it. Update the end-to-end test and `lookup.test.ts`
    - Design note to confirm with the coordinator: Req 21.7 lists three `street_basis` values, the design adds `none` for a run with no street at all. Keep the design's value and report the gap in the final message
    - Guardrails: no live Claude call; no network in tests; scratch in `tests/results/tmp/`; answer keys, recordings and baselines untouched; no commit
    - _Requirements: 21.7, 21.8, 9.4_

  - [ ]* 26.3 Write property test for Street_Continuity (optional)
    - **Property 58: Street_Continuity never invents a street, never chains and is idempotent**
    - **Validates: Requirements 21.1, 21.3, 21.4, 21.5, 21.6, 21.9, 21.11, 21.12**
    - Guardrails: no live Claude call; no network in tests; scratch in `tests/results/tmp/`; answer keys, recordings and baselines untouched; no commit

- [x] 27. Street_Snap (smoke test #2, priority 4): a slightly misread street name snaps to the nearest known street, and the handwritten text is kept
  - Applies design 19.7 and 19.8, Requirements 22.1 to 22.14, 5.6, 9.1, 9.4. Read time, on a copy, no new Prompt_Version, no model call, no S3 request, $0 added to the Spend_Ledger

  - [x] 27.1 Street_Name_List builder and the committed list
    - `pipeline/build_street_names.py` (free, no network, no model): read `data/tiger/tl_2024_36061_{featnames,edges}.zip` (Manhattan) and `tl_2024_25025_{featnames,edges}.zip` (Suffolk, Boston) with the `.dbf` readers of `pipeline/tiger2.py`; keep named-road MTFCC S1100, S1200, S1400 and S1640; take `FULLNAME` of both files (alternate names included) plus the `old` and `new` names of the Alias_Table of the city; de-duplicate by Street_Key text; write `data/ref/street_names.json` (`{schema_version, tiger_vintage, cities: {boston, manhattan}}`, sorted, compact, final LF) through a temp file and rename; exit 1 and leave the old file untouched when a zip or member is missing or unparseable, a city has no names, or the output exceeds 1,500,000 bytes
    - Run it once offline to write `data/ref/street_names.json`. Leave it uncommitted for the user
    - `tests/test_street_names.py` example tests: exit codes and untouched old file, size limit, the committed file holds `Blue Hill Ave`, `Hiawatha Rd` and `Mattapan St` for Boston and `E 7th St` for Manhattan, no network
    - Guardrails: no live Claude call; no network in tests; scratch in `tests/results/tmp/`; answer keys, recordings and baselines untouched; no commit
    - _Requirements: 22.9_

  - [ ]* 27.2 Write property test for the Street_Name_List builder (optional, hypothesis)
    - **Property 62: The Street_Name_List is deterministic, bounded and name-complete**
    - Synthetic TIGER rows built in memory (no real zip is needed), in `tests/test_street_names.py`
    - **Validates: Requirements 22.9**
    - Guardrails: no live Claude call; no network in tests; scratch in `tests/results/tmp/`; answer keys, recordings and baselines untouched; no commit

  - [x] 27.3 difflib golden table
    - `pipeline/street_similarity_golden.py` writes `tests/fixtures/street_similarity_golden.json`: at least 100 `{a, b, m, t, ratio}` pairs from Python's `difflib.SequenceMatcher(None, a, b)` (including `blue quill ave` against `blue hill ave` at 0.8889, at least 10 pairs below 0.88 and at least 10 at or above it, and pairs with directions, digits and empty cores; ratio written with `repr`), and at least 20 snap rows `{effective, known, expected}` whose expected value comes from an independent plain-Python implementation of the snap rule in the same script
    - `tests/test_street_similarity_golden.py` asserts that the committed table equals a fresh run. Run the script once offline to write the file; leave it uncommitted
    - Guardrails: no live Claude call; no network in tests; scratch in `tests/results/tmp/`; answer keys, recordings and baselines untouched; no commit
    - _Requirements: 22.11_

  - [x] 27.4 Street_Similarity, `snapStreet` and the Known_Street_Set loader
    - `streets.ts`: a port of the longest-matching-block recursion of difflib (`matchingChars`, `similarity(a, b) → { m, t }`, with difflib's tie-breaking), the `KnownStreetSet` (ED sides plus the city's Street_Name_List, as Street_Keys, de-duplicated by text, sorted), and `snapStreet(effective, known, city, aliases)` as in design 19.7 (exact integer comparisons: `200·M ≥ 88·T`, lead `40·(M1·T2 − M2·T1) ≥ T1·T2`; first letters equal; no digit in either core; directions equal when both exist; ties and unrelated close seconds give no snap; the pruned search equals the naive one)
    - `streetNames.ts`: build one set per (city, ED) from `getDataset()` ED sides and `data/street_names.json`; `null` when either cannot be loaded. `ReaderDeps.knownStreets`; when the set is `null`, no snap and a `street_names_unavailable` log with the ED only, once per ED per Lookup (first `HINCRBY` on `sn:<ed>` that returns 1)
    - `app/scripts/copy-data.mjs`: add `data/ref/street_names.json` (required); `app/next.config.ts` `outputFileTracingIncludes` for the scan and read routes: `manhattan.geojson`, `boston.geojson`, `street_names.json`
    - Tests: `streetSimilarityGolden.test.ts` (every pair: `m` and `t` exact, ratio within 1e-12; every snap row), and examples in `streets.test.ts`: `Blue Quill Ave` snaps to `Blue Hill Ave`; a `Blue Quill Ave` written for `Hiawatha Rd` is not corrected to it; `Hiawatha Rd` and `East 7 Street` are members and never snap; a numbered street never snaps; a tie never snaps; a set that cannot be loaded gives no snap and one log line per ED
    - Guardrails: no live Claude call; no network in tests; scratch in `tests/results/tmp/`; answer keys, recordings and baselines untouched; no commit
    - _Requirements: 22.1, 22.2, 22.3, 22.7, 22.8, 22.9, 22.10, 22.11, 22.13_

  - [x] 27.5 `street_snapped` strength, `street_snapped_to` and the outcome
    - `interpretPages` runs `snapLines` after Street_Continuity when `ctx.known` is set and stores the result in `street_snapped_to` only (the Written_Street and the Effective_Street are never replaced). `findLineMatches`: house equal, non-empty Effective_Street that is not a Street_Match, and `street_snapped_to` a Street_Match for the request gives `street_snapped`; a snap on a line that already matches stays `exact`; a snap that does not match gives no Line_Match. A run carries `street_snapped_to` (first non-empty snapped street of its lines, or `""`)
    - `lookup.ts` and `handlers.ts` pass the Known_Street_Set of each ED in scope into `progress` and `assembleResult`. The outcome rule `found_unconfirmed` covers `street_snapped` and `street_unconfirmed`; `street_note` is "street read differently, matched to the nearest known street" for `street_snapped`. Report to the coordinator that Req 22.6 words the UI text slightly differently
    - Tests: an end-to-end lookup with a mock scan that reads `Blue Quill Ave` returns `street_snapped` and `found_unconfirmed` with `written_streets` `["Blue Quill Ave"]` and `street_snapped_to` `Blue Hill Ave`; a snapped street that does not match the request gives no match; the cached Page_Scan is unchanged; 0 model calls, 0 S3 requests and $0 added by the snap
    - Guardrails: no live Claude call; no network in tests; scratch in `tests/results/tmp/`; answer keys, recordings and baselines untouched; no commit
    - _Requirements: 5.6, 9.1, 9.4, 22.4, 22.5, 22.6, 22.13_

  - [ ]* 27.6 Write property test for Street_Snap (optional)
    - **Property 59: Street_Snap is pure, order independent and snaps only when the rule says so**
    - **Validates: Requirements 22.1, 22.2, 22.3, 22.7, 22.8, 22.12**
    - Guardrails: no live Claude call; no network in tests; scratch in `tests/results/tmp/`; answer keys, recordings and baselines untouched; no commit

  - [ ]* 27.7 Write property test for Street_Similarity (optional)
    - **Property 60: Street_Similarity equals difflib's ratio**
    - Includes the committed golden table rows and the independent quadratic reference in the test
    - **Validates: Requirements 22.11**
    - Guardrails: no live Claude call; no network in tests; scratch in `tests/results/tmp/`; answer keys, recordings and baselines untouched; no commit

  - [ ]* 27.8 Write property test for strength and what the result shows (optional)
    - **Property 61: Match_Strength with a snap, and what the result shows**
    - **Validates: Requirements 21.7, 21.8, 22.4, 22.5, 22.6**
    - Guardrails: no live Claude call; no network in tests; scratch in `tests/results/tmp/`; answer keys, recordings and baselines untouched; no commit

  - [ ]* 27.9 Extend the earlier property tests to continuity and snap (optional)
    - Extend the reference model and generators of Property 9 (task 2.13) with Street_Continuity, Street_Snap, `written_streets`, `street_basis` and `street_snapped_to`; Property 17 (task 5.9) with `street_snapped` matches; Property 26 (task 10.3) with the `street_snapped` note and the new fields
    - **Property 9: Line matching equals the per-line reference**
    - **Property 17: Outcome selection and honest messages**
    - **Property 26: Results carry strength, uncertainty and the report link**
    - **Validates: Requirements 5.2, 5.3, 5.4, 5.5, 5.6, 5.7, 5.8, 5.9, 9.1, 9.4, 21.1, 21.8, 22.5**
    - Guardrails: no live Claude call; no network in tests; scratch in `tests/results/tmp/`; answer keys, recordings and baselines untouched; no commit

- [x] 28. Offline re-scoring of the NYC_Boston_Key from the committed recording (priority 5), with before -> after in `docs/reader-findings.md`
  - Applies design 20.8, Requirements 14.25 to 14.30, 21.10, 22.14. The recording `tests/baselines/pages_haiku_nyc_boston.json` is read only, never re-recorded or overwritten. The numbers in design 20.8 were worked out by hand: they are expectations, not measurements, and are replaced by counts that the harness prints

  - [x] 28.1 Record the "before" counts (run before task 25.1)
    - After task 23.4 and before the first code change of tasks 25 to 27, run `npm --prefix app run eval:reader` (free, offline, never `--update-baseline`) and write the printed NYC_Boston counts for house number, unit and street as written. Street effective does not exist yet: compute its "before" value with a scratch script `tests/results/tmp/nyc_before.ts` that scores the street carried by the current `interpretPages` with `streetMatch` (never committed)
    - Create `tests/fixtures/nyc_boston_rescore_before.json` (`{measure: {correct, scored}}` with the date and a note; a new file that is neither an answer key nor a baseline and is never edited afterwards) and a section "NYC_Boston_Key before -> after" in `docs/reader-findings.md` that holds the "before" counts. Do not copy the hand-calculated numbers of the design
    - Guardrails: no live Claude call; no network in tests; scratch in `tests/results/tmp/`; answer keys, recordings and baselines untouched; no commit
    - _Requirements: 14.25, 14.28_

  - [x] 28.2 Harness: interpretation context and four measures
    - `app/scripts/reader-eval/nycBoston.ts` and `score.ts`: `scoreNycBoston(key, scans, ctxOf)` passes an `InterpretContext` (the city of the page, the Alias_Table, and the Known_Street_Set of the ED loaded offline from `data/outlines/*.geojson` through `loadDataset`, `data/ref/street_names.json` and `data/ref/aliases.json`) to `interpretPages`, and scores four measures: house number, unit, street as written (Street_Match of the Written_Street) and street effective (Street_Match of the Effective_Street or of its snapped street; an empty Effective_Street is wrong). A key entry with no Scan_Entry is wrong in all four. `eval-reader.ts` prints four lines with floor `none` and baseline `none`; the NYC measures never gate the exit code and never enter `reader_baseline.json`
    - Update `nycBoston.test.ts` and `harness.test.ts` to four measure lines and update Properties 47 and 48 to four measures. The Chicago and Detroit scorers still pass no context. No network, no model client
    - **Property 47: NYC_Boston measures are reported, never gated, and never touch the baseline** (required)
    - **Property 48: NYC_Boston scoring equals a per-entry reference** (required)
    - **Validates: Requirements 14.19, 14.20, 14.25, 14.29**
    - Guardrails: no live Claude call; no network in tests; scratch in `tests/results/tmp/`; answer keys, recordings and baselines untouched; no commit
    - _Requirements: 14.19, 14.20, 14.21, 14.22, 14.23, 14.24, 14.25, 14.27, 14.29_

  - [x] 28.3 Re-score test on the committed recording
    - `app/tests/reader/nycBostonRescore.test.ts` reads the committed recording and key and asserts: house number 27/27 (Req 14.26); Boston lines 19, 20, 21, 23, 27 and 28 are street-effective correct through a snap to `Blue Hill Ave`; Boston line 29 stays wrong (Req 22.8); Manhattan lines 1, 3 and 4 are street-effective correct with basis `inherited` and lines 6 to 14 have basis `written` (Req 21.10); no measure is lower than in `tests/fixtures/nyc_boston_rescore_before.json`; the recording, the key, the baseline and the before fixture are byte-identical before and after the test. If an assertion fails because the recording differs from what the requirements state, report it and do not edit the key, the recording or the expectation
    - Guardrails: no live Claude call; no network in tests; scratch in `tests/results/tmp/`; answer keys, recordings and baselines untouched; no commit
    - _Requirements: 14.26, 14.27, 14.29, 21.10, 22.8, 22.14_

  - [x] 28.4 Record "after" and replace the hand-calculated numbers
    - Run `npm --prefix app run eval:reader` (free, never `--update-baseline`) after tasks 25 to 28.3. In `docs/reader-findings.md` write `before -> after` for house number, unit, street as written and street effective with the printed counts, plus the Chicago and Detroit gated measures (these must not fall). In `design.md` section 20.8 replace the "Expected values" table by the printed counts and delete the hand-calculated figures. Report any difference from the earlier expectations to the user. This is the process rule of Req 14.28
    - Guardrails: no live Claude call; no network in tests; scratch in `tests/results/tmp/`; answer keys, recordings and baselines untouched; no commit
    - _Requirements: 14.26, 14.28, 14.30_

- [x] 29. Final checkpoint (priority 6): full offline regression with real counts
  - Run, in this order: `bash scripts/regression-check.sh`, `npm --prefix app test -- --run` (single run, not watch mode), `npm --prefix app run typecheck`, `.venv/bin/pytest -q`, `npm --prefix app run verify:geometry`. Write the real pass and fail counts of each (files, tests, skipped), the `verify:geometry` status with its per-state `detected` and `calibrated` counts, and any failure, into a section "Final verification" of `docs/reader-findings.md`. Do not report a count that was not printed
  - Confirm with `git status` and `git diff --stat`, and report: the answer keys, `tests/baselines/reader_baseline.json`, `reader_python_reference.json` and every committed recording (including `pages_haiku_nyc_boston.json`) are byte-identical to the last commit; `crop_geometry_golden.json` differs only by the `street_box` and `street_rows` keys; no hook, CI file or `app/package.json` test script references a paid command (`preread`, `--confirm-spend`, `paid-eval-reader`, `record:nyc-boston`); no live Claude call and no network request was made (money guard active); scratch files are only under `tests/results/tmp/`; nothing was committed
  - Ensure all tests pass, ask the user if questions arise.

## Notes

- Scope trim (coordinator decision for tasks 24 to 29): the property-test sub-tasks marked `[ ]*` are optional and skipped. Only 24.7 (detection and fallback) and 24.12 (Line_Crop box) stay required. The example and unit tests inside the required sub-tasks are still written.
- Property-based tests are required, not optional, wherever the design defines a correctness property. The `*` marks were removed from every property sub-task of this plan (checkboxes were not changed). Tests that are not property tests keep their usual role as part of the task that owns them.
- Each property test uses at least 100 runs and carries the tag `Feature: page-reader, Property <n>: <title>`.
- Tasks 14, 20, 21, 22 and 24.18 are approval or review gates, not work for a coding agent. Paid_Eval (task 18) is built and tested with mocks only. No paid re-recording is in the plan.
- Task 23 (smoke-test findings, design sections 18 to 21) has no `*` sub-tasks: its property tests (41 to 50) are required. Its sub-tasks 23.1 to 23.6 are free and offline. Task 23.7 is already satisfied: the NYC_Boston recording is committed, and the coding agent never runs `record:nyc-boston` and never overwrites that file. Some code of task 23 may already be in the working tree while its checkboxes are open: check what exists and add only what is missing.
- Tasks 24 to 29 (smoke test #2) apply to every sub-task: no live Claude call, no network in tests, scratch only in `tests/results/tmp/`, answer keys, Recorded_Responses and baselines untouched (including `reader_baseline.json`, `reader_python_reference.json` and `pages_haiku_nyc_boston.json`), and no commit. The same guardrails line is repeated in each sub-task and in the sub-tasks of task 23 and the amended tasks.
- Priority order of smoke test #2: 24 (Line_Geometry, critical), 25 (apartment rule), 26 (Street_Continuity), 27 (Street_Snap), 28 (NYC_Boston re-score and before -> after), 29 (final checkpoint). The dependency graph places tasks 25 to 28 after task 23.3, 23.4 and 24.x as needed, and puts task 28.1 (the "before" counts) before task 25.1.
- Amended earlier tasks: 2.10, 2.13, 2.14, 5.9 and 10.3 are written against the rule or generator that exists when they run, and the final versions come from 25.2, 25.3, 27.9. Task 3.8 is superseded by 24.12 and has no work of its own. Task 3.6 and 3.7 keep their checkboxes and are updated by 24.10 and 24.11.
- The design (section 22) notes that most cached pages may fall back to the Calibrated_Geometry, and that a calibrated crop can be about one line off on pages whose offset is far from 28.5%. The Evidence returns `geometry_source` so that the UI can show the position as estimated. Req 20.11 (coordinator review, task 24.18) is the check that no crop shows the wrong line.
- Task dependency graph: new tasks are placed before the paid and owner gates (14, 20, 21, 22), which do not block them.
- Task 23 changes the scan request to two images. Tasks 17.1, 17.2 and 18.1 build their requests from the runtime `SCAN_REQUEST` and `scanPage` (Requirements 13.11, 15.1). If they are done before 23.2, task 23.2 must update their callers and mocks to the two-image request (`imagesJpeg`); if they are done after, they use it directly.
- Task 23.3 changes interpretation only. The cached Page_Scan keeps the raw model values, so no new Prompt_Version and no re-scan is needed for it. Only 23.2 changes the scan Prompt_Version (`scan-2026-11-24a`), which makes every earlier cached scan a miss.
- Free offline generation steps run by the coding agent are the golden crop table (2.4, extended in 23.1), the Python reference (12.1), the harness baseline (12.5), the Page_Index (13.1) and `showcases.json` (16). None of them calls Claude.
- The NYC_Boston measures (23.4, extended to four in 28.2) are reported with floor and baseline `none`. They never gate the exit code and never enter `reader_baseline.json`.
- Free offline generation steps added by tasks 24 to 28: `geometry.lock.json` and the geometry snapshot (24.1, 24.3), `tests/fixtures/geometry_pages.json` (24.16), `data/ref/street_names.json` (27.1), `tests/fixtures/street_similarity_golden.json` (27.3) and `tests/fixtures/nyc_boston_rescore_before.json` (28.1). None of them calls Claude or the network. They are left uncommitted.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1"] },
    { "id": 1, "tasks": ["1.2"] },
    { "id": 2, "tasks": ["2.1", "2.3", "2.6", "2.7", "2.9", "3.1", "3.6"] },
    { "id": 3, "tasks": ["2.2", "2.4", "2.5", "2.8", "2.10", "2.11", "2.12", "2.13", "2.14", "3.2", "3.3", "3.4", "3.5", "3.7", "3.8"] },
    { "id": 4, "tasks": ["4"] },
    { "id": 5, "tasks": ["5.1"] },
    { "id": 6, "tasks": ["5.2", "5.3", "5.4"] },
    { "id": 7, "tasks": ["5.5", "5.6", "5.7"] },
    { "id": 8, "tasks": ["5.8", "5.9", "5.10", "5.11"] },
    { "id": 9, "tasks": ["5.12", "5.13", "5.14"] },
    { "id": 10, "tasks": ["5.15", "6.1"] },
    { "id": 11, "tasks": ["7"] },
    { "id": 12, "tasks": ["8.1"] },
    { "id": 13, "tasks": ["8.2", "8.3", "8.4", "8.5"] },
    { "id": 14, "tasks": ["9.1"] },
    { "id": 15, "tasks": ["9.2"] },
    { "id": 16, "tasks": ["9.3", "10.1"] },
    { "id": 17, "tasks": ["10.2", "10.3"] },
    { "id": 18, "tasks": ["11"] },
    { "id": 19, "tasks": ["12.1", "12.2", "13.1"] },
    { "id": 20, "tasks": ["12.3", "12.4", "13.2"] },
    { "id": 21, "tasks": ["12.5"] },
    { "id": 22, "tasks": ["12.6", "12.7"] },
    { "id": 23, "tasks": ["23.1", "23.3", "24.1"] },
    { "id": 24, "tasks": ["23.2", "24.2"] },
    { "id": 25, "tasks": ["23.4", "24.3", "24.8"] },
    { "id": 26, "tasks": ["28.1", "24.4", "24.5", "24.6", "24.7", "24.16"] },
    { "id": 27, "tasks": ["24.9", "25.1", "27.1", "27.3"] },
    { "id": 28, "tasks": ["24.10", "25.2", "25.3", "25.4", "27.2"] },
    { "id": 29, "tasks": ["24.11", "24.12", "24.13", "24.14", "24.15", "26.1"] },
    { "id": 30, "tasks": ["24.17", "26.2", "26.3"] },
    { "id": 31, "tasks": ["24.18", "27.4"] },
    { "id": 32, "tasks": ["27.5", "27.6", "27.7"] },
    { "id": 33, "tasks": ["27.8", "27.9", "28.2"] },
    { "id": 34, "tasks": ["23.5", "28.3"] },
    { "id": 35, "tasks": ["23.6", "23.7", "28.4"] },
    { "id": 36, "tasks": ["14"] },
    { "id": 37, "tasks": ["15.1"] },
    { "id": 38, "tasks": ["15.2", "15.3", "15.4"] },
    { "id": 39, "tasks": ["16"] },
    { "id": 40, "tasks": ["17.1"] },
    { "id": 41, "tasks": ["17.2"] },
    { "id": 42, "tasks": ["17.3", "17.4", "17.5", "18.1"] },
    { "id": 43, "tasks": ["18.2"] },
    { "id": 44, "tasks": ["19"] },
    { "id": 45, "tasks": ["29"] },
    { "id": 46, "tasks": ["20"] },
    { "id": 47, "tasks": ["21"] },
    { "id": 48, "tasks": ["22"] }
  ]
}
```
