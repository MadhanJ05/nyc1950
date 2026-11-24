# Implementation Plan: page-reader

## Overview

The plan builds the reader in TypeScript under `app/src/lib/reader/` and keeps the Python data builders in `pipeline/`. Tasks run in this order:

1. The test-time money guard comes first, so no later test can reach the Claude API.
2. Pure logic follows: validation, crops, prompts, scan parsing, matching, household post-processing and evidence.
3. The end-to-end lookup (resolver result → lookup → scan → read → line crop) then works against an in-memory store, a mocked `ModelClient` and a mocked image fetcher.
4. Next come the real Anthropic client (code only), cost controls, the Upstash binding with route files, and suppression with the report link.
5. The offline tools come last: Reader_Harness, Page_Index builder, Showcase_Selector, two-stage pre-read and Paid_Eval.

Every task carries its own free offline test. TS tests run with `npm --prefix app test -- --run` and Python tests with `.venv/bin/pytest -q`. No test, hook or CI step calls the Anthropic API. Paid runs (live smoke, pre-read Stage 1, pre-read Stage 2) appear only as owner-approval checkpoints at the points where they become possible. A coding agent must stop at those checkpoints and never run them on its own.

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

  - [ ]* 2.2 Write property test for Lookup_Request validation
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

  - [ ]* 2.5 Write property test for S3 retry classification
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

  - [ ]* 2.8 Write property test for Page_Scan parsing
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

  - [ ]* 2.10 Write property test for the apartment rule
    - **Property 6: Apartment rule**
    - **Validates: Requirements 5.1**

  - [ ]* 2.11 Write property test for house-number equality
    - **Property 7: House-number equality**
    - **Validates: Requirements 5.4**

  - [ ]* 2.12 Write property test for street matching
    - **Property 8: Street matching is symmetric and follows the type and alias rules**
    - **Validates: Requirements 5.4, 5.6**

  - [ ]* 2.13 Write model-based property test for line matching
    - **Property 9: Line matching equals the per-line reference**
    - **Validates: Requirements 5.2, 5.3, 5.4, 5.5, 5.6, 5.7, 5.8, 5.9**

  - [ ]* 2.14 Write property test for matcher soundness and idempotence
    - **Property 10: Matching is sound and carry-forward is idempotent**
    - **Validates: Requirements 5.10**

- [x] 3. Household reading and evidence logic
  - [x] 3.1 Implement Household_Reading parsing and post-processing
    - `app/src/lib/reader/read.ts`: `parseReading` (exactly 11 fields, lines 1–30, first entry per line; returns `null` only for a structurally invalid reply or any legibility `unknown`; a person with one bad field is kept with that field set to its uncertain value and legibility raised to at least `unclear`, decision D10), `postProcess` (ditto surnames, legibility that only rises, never fills or corrects a value) and `selectPersons`
    - Example tests in `app/tests/reader/readParse.test.ts`: a ditto with no earlier surname; an empty given name becomes `illegible`; `unknown` rejects the whole reading; one person with a bad field is kept with that field uncertain while good persons are unchanged; a structurally invalid reply gives `null`; an extra field is dropped; a segment with no persons
    - _Requirements: 7.2, 7.4, 7.5, 7.6, 7.7, 7.8, 7.9, 7.10, 7.13, 7.14, 9.5, 12.2_

  - [ ]* 3.2 Write property test for Household_Reading parsing
    - **Property 18: Household_Reading parsing strips extras and round-trips**
    - **Validates: Requirements 7.2, 7.9, 7.10, 7.13, 7.14, 12.2**

  - [ ]* 3.3 Write property test for ditto surnames
    - **Property 19: Ditto surnames come from the nearest earlier written surname**
    - **Validates: Requirements 7.4**

  - [ ]* 3.4 Write property test for legibility post-processing
    - **Property 20: Legibility only rises and values are never altered**
    - **Validates: Requirements 7.5, 7.6, 9.5**

  - [ ]* 3.5 Write property test for person selection
    - **Property 21: Only persons inside the matched lines are returned**
    - **Validates: Requirements 7.7, 7.8**

  - [x] 3.6 Implement Evidence and Line_Crop geometry
    - `app/src/lib/reader/evidence.ts`: `buildEvidence`, `validEvidence`, `lineCropBox(W, H, n)` (evenly spaced rows, x from 5% to 93%, ±1.25 pitch) and `renderLineCrop` (grayscale, width 1600, JPEG q80, no metadata)
    - Unit tests in `app/tests/reader/evidence.test.ts`: box values for a 4,300 × 4,900 page; two renders of the same line are byte-identical
    - _Requirements: 8.1, 8.2, 8.4_

  - [x] 3.7 Write property test for Evidence (required)
    - **Property 23: Evidence always points at the source line**
    - **Validates: Requirements 8.1, 8.2**

  - [ ]* 3.8 Write property test for Line_Crop geometry
    - **Property 24: Line_Crop geometry is fixed by the line number**
    - **Validates: Requirements 8.4, 8.5**

- [x] 4. Checkpoint: pure logic
  - Run `npm --prefix app test -- --run` and `.venv/bin/pytest -q`. Ensure all tests pass, ask the user if questions arise.

- [x] 5. End-to-end lookup with mocked Claude and a mocked image fetcher
  - [x] 5.1 Implement the KvStore, the memory binding and the Reader_Cache
    - `app/src/lib/reader/kv/memory.ts` (`MemoryKv` with get, mget, set with TTL, incrBy, hincrBy, hgetall) and `app/src/lib/reader/cache.ts` (`rd:v1:` key functions with percent-encoded file names; `ReaderCache` whose invalid or unreadable values are misses; puts that never throw and log only the key)
    - Unit tests in `app/tests/reader/cache.test.ts`: round trip, invalid value counts as a miss, put failure logs the key only
    - _Requirements: 10.1, 10.2, 10.6, 10.7, 10.8, 10.9_

  - [ ]* 5.2 Write property test for invalid cached values
    - **Property 15: Invalid cached values are misses and get replaced**
    - **Validates: Requirements 7.13, 10.9**

  - [ ]* 5.3 Write property test for cache key separation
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

  - [ ]* 5.5 Write property test for request time budgets
    - **Property 12: Requests respect the time budget**
    - **Validates: Requirements 6.1, 6.2**

  - [ ]* 5.6 Write property test for failures not being cached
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

  - [ ]* 5.8 Write property test for scheduling
    - **Property 11: Scheduling follows ED order and stops early**
    - **Validates: Requirements 1.4, 6.5, 6.6, 6.7, 6.8**

  - [ ]* 5.9 Write property test for outcome selection
    - **Property 17: Outcome selection and honest messages**
    - **Validates: Requirements 3.8, 9.1, 9.2, 9.3**

  - [ ]* 5.10 Write property test for the read limit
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

  - [ ]* 5.12 Write property test for rejected scan and read requests
    - **Property 2: Rejected scan and read requests change nothing**
    - **Validates: Requirements 6.9**

  - [ ]* 5.13 Write property test for log content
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

- [ ] 8. Cost controls, Lookup_Caps and the Spend_Ledger
  - [ ] 8.1 Implement `cost.ts` and replace the allow-all guard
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

  - [ ] 8.2 Write property test for spend accounting (required)
    - **Property 27: Spend accounting never exceeds the Daily_Budget**
    - **Validates: Requirements 4.3, 11.1, 11.2, 11.3, 11.4**

  - [ ] 8.3 Write the 43-page cost scenario test (required)
    - `app/tests/reader/costScenario.test.ts`: 2 EDs, 43 uncached pages, 2 matched pages, mock usage at the measured tokens (scan 2,700 / 900, read 5,550 / 2,000). The scenario must include the header calls (task 5.15): 2 matched pages = 2 Haiku header calls at a small token count (estimated 1,600 in / 80 out, not measured). The ledger total must be ≤ 150,000 micro-dollars. The owner must re-check that 150,000 micro-dollar ceiling now that header calls are in the scenario; the coding agent does not change it
    - _Requirements: 11.8, 18.10, 18.17_

  - [ ]* 8.4 Write property test for Lookup_Caps
    - **Property 28: Lookup_Caps bound every lookup**
    - **Validates: Requirements 11.6**

  - [ ]* 8.5 Write property test for environment limit parsing
    - **Property 29: Environment limits parse safely**
    - **Validates: Requirements 11.5, 11.7**

- [ ] 9. Upstash binding and route files
  - [ ] 9.1 Implement `kv/upstash.ts`
    - REST over `fetch` in the same style as the resolver's `UpstashGeocodeCache`, with a 3 s timeout:
      - `get` and `mget` errors become misses;
      - `set` errors log `cache_write_failed` with the key only;
      - `incrBy` and `hincrBy` errors throw
    - Unit tests in `app/tests/reader/upstashKv.test.ts` mock `fetch`. They check the `rd:v1:` prefix, that no reader key starts with `geo:`, the MGET and INCRBY bodies, and that a logged failure holds no value
    - _Requirements: 10.4, 10.7, 10.8_

  - [ ] 9.2 Create the reader route files and bind real dependencies
    - Create `app/src/app/api/reader/{lookup,scan,read}/route.ts` and `app/src/app/api/reader/line/[ed]/[file]/[line]/route.ts` and the header route file `app/src/app/api/reader/header/[ed]/[file]/route.ts` (which calls `handleHeaderCrop` from task 5.15). Each reads env (`ANTHROPIC_API_KEY`, `upstashCredentials()`, `READER_DAILY_BUDGET_USD`, `READER_MAX_PAGES`, `READER_MAX_CALLS`), binds `UpstashKv`, `anthropicClient` (or `null`) and the S3 fetcher, sets `maxDuration = 60`, and calls the handlers
    - A missing Upstash pair gives 503 `reader_unavailable`. A missing Page_Index gives `reader_unavailable` until task 13 commits the index
    - Add `aliases.json` and `suppressions.json` to `app/scripts/copy-data.mjs`, and `outputFileTracingIncludes` to `app/next.config.ts`
    - Extend the env-reader allowlist in `app/tests/resolver/route.test.ts` to the 5 reader route files
    - Add `app/tests/reader/secrets.test.ts`: with fake secret values, no response body or log line contains them, and a missing key or credentials gives a reader-unavailable error that names no value
    - _Requirements: 2.4, 10.4, 10.5, 12.5, 12.6, 18.13, 18.14, 18.15_

  - [ ] 9.3 Write the cache-binding and no-committed-cache test
    - `app/tests/reader/bindings.test.ts`:
      - the routes bind Upstash under the `rd:v1:` key functions;
      - test deps bind `MemoryKv`;
      - no git-tracked file under `data/` or `app/data/` contains an `rd:v1:` key
    - _Requirements: 10.4, 10.5_

- [ ] 10. Suppression list and report link
  - [ ] 10.1 Implement the Suppression_List and apply it
    - Add `data/ref/suppressions.json` (`{schema_version: 1, entries: []}`) and its loader in `evidence.ts`
    - Pass the loaded set into `assembleResult`, so cached readings are filtered too and a suppressed line becomes `suppressed_lines` holding only its line number
    - `handleLineCrop` returns 404 for a suppressed triple with no S3 request
    - Header entries (owner decision): an entry with no `line` names an ED and a Page image file name and hides that Page's header. The loader keeps person keys `"${ed}|${file}|${line}"` and header keys `"${ed}|${file}|header"` in one set. `assembleResult` returns `header: null` on every segment of that Page, cached headers included, and changes no person. `handleHeaderCrop` returns 404 with no S3 request for a suppressed header. A person entry hides no header and a header entry hides no person. Response-time filtering only: `readHeader` takes no suppression input
    - Unit tests in `app/tests/reader/suppression.test.ts` (person entries and header entries)
    - _Requirements: 8.7, 9.6, 9.7, 9.8, 18.18, 18.19_

  - [ ] 10.2 Write property test for suppression (required)
    - **Property 25: Suppressed people never appear**
    - Includes header entries: a suppressed (ED, file) gives `header: null` on every segment of the Page and a 404 from `handleHeaderCrop` with no S3 request, and no person changes
    - **Validates: Requirements 8.7, 9.6, 9.7, 18.18, 18.19**

  - [ ]* 10.3 Write property test for result flags and the report link
    - **Property 26: Results carry strength, uncertainty and the report link**
    - **Validates: Requirements 9.4, 9.5, 9.8**

- [ ] 11. Checkpoint: runtime complete
  - Run `npm --prefix app test -- --run` and `.venv/bin/pytest -q`. Ensure all tests pass, ask the user if questions arise.

- [ ] 12. Offline Reader_Harness with the Recording_Adapter and baselines
  - [ ] 12.1 Write the Python reference counts
    - Add `pipeline/reader_reference.py` (free, offline). It runs `score.score`, `score.lookups` and `run_households.score` on the 4 committed recordings and writes `tests/baselines/reader_python_reference.json`
    - Add `tests/test_reader_reference.py`, which asserts that the committed file equals a fresh run
    - _Requirements: 5.11, 14.3, 14.4_

  - [ ] 12.2 Implement the Recording_Adapter
    - `app/scripts/reader-eval/adapter.ts`: `adaptScan` through `parseScan`; household defaults (`unknown`, `surname_from_ditto` false, `age_as_written` from `age`); type checks that report the ED and page on failure; `parseReadingForEval`
    - Tests in `app/tests/reader/adapter.test.ts`, including an isolation check that no file under `app/src` imports `scripts/reader-eval`
    - _Requirements: 14.12, 14.15, 14.16, 14.17_

  - [ ]* 12.3 Write property test for the Recording_Adapter
    - **Property 39: Recording_Adapter defaults and round trip**
    - **Validates: Requirements 14.15, 14.18**

  - [ ] 12.4 Implement the scorer with Python parity (required)
    - `app/scripts/reader-eval/score.ts`:
      - house numbers after the apartment rule, matched on the same line or ±1, with a missed-lines count;
      - household fields with Close_Match, `"?"` skipped and missing persons counted wrong;
      - lookup pairs through `carryForward` and `findLineMatches`;
      - exact-fraction comparison
    - `app/tests/reader/scoreParity.test.ts`: with the apartment rule off, counts equal `reader_python_reference.json`. With the rule on, lookup pairs are ≥ the Python `lookups()` count for both scan recordings
    - _Requirements: 5.11, 14.1, 14.3, 14.4, 14.5_

  - [ ] 12.5 Implement the `eval-reader.ts` CLI and commit the baseline (required: accuracy floors)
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

  - [ ] 12.6 Add the pytest gate for the harness (required)
    - `tests/test_reader_harness.py` runs `npx tsx app/scripts/eval-reader.ts` in offline mode and fails on a non-zero exit, so `.venv/bin/pytest -q` enforces the accuracy floors
    - _Requirements: 14.6, 14.7, 16.4_

  - [ ]* 12.7 Write property test for harness gating
    - **Property 38: Harness gates compare unrounded ratios**
    - **Validates: Requirements 14.5, 14.6, 14.7, 14.9**

- [ ] 13. Page_Index builder
  - [ ] 13.1 Implement `pipeline/build_page_index.py` and commit the index
    - Read `ny.json` (place `New York`) and `ma.json` (place `Boston, Suffolk`) with `lib.eds()`, write one run per record with prefix compression, and keep the cover sheet at index 0
    - Write `sort_keys` compact JSON plus LF through a temp file and rename. The builder exits 1 for a missing or corrupt input, for output over 5,000,000 bytes, or for an outline ED with no entry or a cover sheet only, and lists every such ED ID
    - Run it once offline to commit `data/ref/page_index.json`, and add the file to `app/scripts/copy-data.mjs`
    - Tests in `tests/test_page_index_builder.py` use synthetic metadata: a split-roll ED, each error exit, the old file left unchanged, and a check that the TS loader expands the Python output the same way (a shared fixture read by `app/tests/reader/validate.test.ts`)
    - _Requirements: 2.1, 2.2, 2.3, 2.5, 2.6_

  - [ ]* 13.2 Write property test for the Page_Index builder
    - **Property 31: Page_Index preserves metadata order and is deterministic**
    - **Validates: Requirements 2.1, 2.2, 2.3**

- [ ] 14. OWNER-APPROVAL CHECKPOINT (paid, never automatic): live smoke lookup
  - Stop and ask the owner. Do not run anything in this step without explicit approval of this specific run. A live smoke lookup needs task 13's Page_Index, `READER_DAILY_BUDGET_USD` set to a small value, and the owner's own terminal and environment
  - Expected spend is about $0.10 for one cold lookup. The coding agent must not start it; it records only the owner's go or no-go.

- [ ] 15. Showcase_Selector
  - [ ] 15.1 Implement `pipeline/select_showcases.py`, its criteria and the street list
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

- [ ] 16. Checkpoint: offline tools, then coordinator review of `data/ref/showcases.json`
  - Run `npm --prefix app test -- --run` and `.venv/bin/pytest -q`. Ensure all tests pass, ask the user if questions arise.
  - Run the free, offline selector to write `data/ref/showcases.json`, report the counts against 21 and 19, and stop so the coordinator can review the file before any paid pre-read (Requirement 17.12).

- [ ] 17. Two-stage Showcase_Preread (code and mocked tests only)
  - [ ] 17.1 Implement the batch client
    - `app/scripts/preread/batch.ts`: a `BatchClient` interface (submit, poll, stream results) and an Anthropic Message Batches binding built only from an injected SDK. `custom_id` is `p<index>`, and bodies are chunked at ≤200 MB
    - Tests in `app/tests/reader/batchClient.test.ts` use a fake SDK: the request shape uses the runtime `prompts.ts` and crops, chunking works, and a rejected submission surfaces its cause without the key
    - _Requirements: 13.11, 13.12, 13.18_

  - [ ] 17.2 Implement `app/scripts/preread-showcase.ts` with `scan` and `read` stages
    - Validate `showcases.json` and, for the read stage, `showcase_pages.json` (1–60 Pages, unique, Showcase_EDs only)
    - Print the counts against 21 and 19 and warn on a mismatch. Exit 1 without values printed when the Upstash pair is missing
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

  - [ ]* 17.5 Write property test for failed batch results
    - **Property 37: Failed batch results are never written**
    - **Validates: Requirements 13.11, 13.12, 13.13**

- [ ] 18. Paid_Eval mode (opt-in, not part of the plan of record)
  - [ ] 18.1 Add `--paid` to `eval-reader.ts`
    - Print the planned calls, the Prompt_Versions and the estimate. Without `--confirm-spend`, exit 0. `--update-recordings` without `--confirm-spend` exits 1. A missing key exits 1 without printing a value
    - With confirmation, call the runtime `scanPage` and `readPage` with a FileKv under `tests/results/tmp/`, write the raw outputs to `tests/results/paid_eval/`, print the actual cost and score the outputs
    - On failure, keep the outputs already written, list the failed pages and exit 1. Replace the committed recordings only when both flags are given and every call succeeded
    - Tests in `app/tests/reader/paidEval.test.ts` use a mock client for every flag combination
    - _Requirements: 15.1, 15.2, 15.3, 15.4, 15.5, 15.6, 15.7, 15.8_

  - [ ] 18.2 Write the guard test that keeps paid entry points out of tests, hooks and CI (required)
    - `tests/test_reader_paid_entrypoints.py` fails when any `.kiro/hooks/*` file, any `app/package.json` test script or any CI config references `--paid`, `preread` or `--confirm-spend`, or when a test file imports `preread-showcase.ts` at module level
    - _Requirements: 15.9, 16.1, 16.4_

- [ ] 19. Final checkpoint: all offline suites
  - Run `npm --prefix app test -- --run`, `npm --prefix app run typecheck` and `.venv/bin/pytest -q`. Ensure all tests pass, ask the user if questions arise.

- [ ] 20. OWNER-APPROVAL CHECKPOINT (paid, never automatic): pre-read Stage 1, scan every showcase page
  - Stop and ask the owner. This step requires that the coordinator has reviewed `data/ref/showcases.json` (task 16)
  - The owner runs `npm --prefix app run preread -- scan` without the flag to see the estimate (about $0.55), then with `--confirm-spend` in their own terminal. The coding agent does not run either command.

- [ ] 21. COORDINATOR CHECKPOINT: curate and review `data/ref/showcase_pages.json`
  - Stop and ask the coordinator to choose at most 60 Showcase_Pages from the warm Stage 1 scans and to review the file before Stage 2 (Requirement 17.12). Validation runs in Stage 2's dry run (Requirement 13.5).

- [ ] 22. OWNER-APPROVAL CHECKPOINT (paid, never automatic): pre-read Stage 2, read the curated pages
  - Stop and ask the owner. The owner runs `npm --prefix app run preread -- read` without the flag to see the estimate (about $1), then with `--confirm-spend`. The coding agent does not run either command.

## Notes

- Tasks marked `*` are optional property tests that can be skipped to save time. These sub-tasks are required: the no-race check (2.6), the money guard (1.2, 18.2), Evidence (3.7), crop parity (2.4), the end-to-end lookup (5.14), spend accounting and the cost scenario (8.2, 8.3), suppression (10.2), and the harness with its accuracy floors (12.4–12.6).
- Each property test uses at least 100 runs and carries the tag `Feature: page-reader, Property <n>: <title>`.
- Tasks 14, 20, 21 and 22 are approval gates, not work for a coding agent. Paid_Eval (task 18) is built and tested with mocks only. No paid re-recording is in the plan.
- Free offline generation steps run by the coding agent are the golden crop table (2.4), the Python reference (12.1), the harness baseline (12.5), the Page_Index (13.1) and `showcases.json` (16). None of them calls Claude.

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
    { "id": 23, "tasks": ["14"] },
    { "id": 24, "tasks": ["15.1"] },
    { "id": 25, "tasks": ["15.2", "15.3", "15.4"] },
    { "id": 26, "tasks": ["16"] },
    { "id": 27, "tasks": ["17.1"] },
    { "id": 28, "tasks": ["17.2"] },
    { "id": 29, "tasks": ["17.3", "17.4", "17.5", "18.1"] },
    { "id": 30, "tasks": ["18.2"] },
    { "id": 31, "tasks": ["19"] },
    { "id": 32, "tasks": ["20"] },
    { "id": 33, "tasks": ["21"] },
    { "id": 34, "tasks": ["22"] }
  ]
}
```
