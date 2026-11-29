# Implementation Plan: district-resolver

## Overview

The plan builds the offline Outline_Builder (Python, extending `pipeline/tiger2.py`) and the Evaluation_Harness early, so that every later change is measured against the 64 Fixture_Set addresses. Work proceeds in this order:

1. Shared foundations: the street-name golden file, the Python normalizer, and the Coverage_Table and Alias_Table.
2. A minimal outline builder that commits `data/outlines/*.geojson`.
3. A minimal TypeScript resolver core.
4. The geocode cache and the Geocode_Refresh_Command.
5. The harness and the initial Baseline.
6. Incremental improvements. Each one ends with a harness run, and floors and Baseline must still pass.

Python tests use pytest and hypothesis (`.venv/bin/pytest -q`). TypeScript tests use vitest and fast-check (`npm --prefix app run test -- --run`). The harness is `npm --prefix app run eval:resolver`.

No task calls the Anthropic API. Three steps touch the network. All are free Census or TIGER downloads, and the **user must run each one explicitly**: `npm --prefix app run geocode:refresh`, `pipeline/build_outlines.py --geocode`, and `data/fetch_data.sh`. Tests for them are offline and use mocks. The agent never runs these commands. It stops and asks the user instead.

The Baseline changes only through an explicit `--update-baseline` run that the user has approved (Requirements 20.9, 21.7).

## Tasks

- [x] 1. Shared foundations: street names and reference data
  - [x] 1.1 Create the street-name golden file and the Python Street_Normalizer
    - Create `tests/fixtures/street_keys_golden.json` with a `types` table and at least 40 entries, following the design's "Street-name golden file" section. Include at least 8 direction-only pairs, at least 8 `St`/`Saint`/abbreviation cases, and at least 4 invalid inputs (empty, whitespace only, punctuation only, 201 characters)
    - Create `pipeline/street_key.py` with `normalize()` (design §1.2, including reading a trailing direction) and `format()`
    - Make `tiger2.nd()` delegate to `street_key.normalize()`. Existing `tests/test_parsing.py` and `tests/test_scoring.py` must keep passing
    - Test: `tests/test_street_key.py`. It checks every golden entry, the round trip `normalize(format(k)) == k` on every valid entry, and that the `TYPES` table equals the golden `types`
    - _Requirements: 2.1, 2.2, 2.3, 2.4, 2.5, 2.6, 3.2_

  - [ ]* 1.2 Write property test for normalizer output shape (Python)
    - **Property 4: Normalizer output is well formed**
    - **Validates: Requirements 2.1, 2.6**
    - hypothesis, in `tests/test_street_key.py`

  - [ ]* 1.3 Write property test for normalizer invariances (Python)
    - **Property 5: Normalizer invariances and direction sensitivity**
    - **Validates: Requirements 2.2, 2.3, 3.2**
    - hypothesis, in `tests/test_street_key.py`

  - [ ]* 1.4 Write property test for normalizer round trip (Python)
    - **Property 6: Normalizer round trip**
    - **Validates: Requirements 2.5**
    - hypothesis, in `tests/test_street_key.py`

  - [x] 1.5 Create the Coverage_Table and Alias_Table with validation
    - Create `data/ref/coverage.json` and `data/ref/aliases.json` in the shapes given in the design's Data Models section
    - The Alias_Table holds at least the `4th Ave` → `Park Ave S` and `6th Ave` → `Avenue of the Americas` entries. Each entry has exactly one of `new` or `vanished`, and a `source` of 1 to 500 characters
    - Create `pipeline/ref_data.py` with `load_aliases(path)`. It raises an error naming the file, the city and the `old` key for a missing file, invalid JSON, or a missing, empty or invalid field (normalizer INVALID counts as invalid)
    - Test: `tests/test_ref_data.py`. It covers the required alias entries, the required coverage aliases and ZIP ranges, and each error case of 5.6, using temp files
    - _Requirements: 5.1, 5.2, 5.6, 10.3_

- [x] 2. Minimal outline builder, end to end
  - [x] 2.1 Extend the Boundary_Parser with keyword pairs and Reason_Codes
    - Change `tiger2.parse_sides(desc)` to return `ParseResult(sides, reason)`, with `from_kw`/`to_kw` per Side, following the algorithm in design §1.1 (`N/A`, `VOID`, non-text, `institution_only` precedence, `no_streets_parsed`)
    - Update the existing call sites to use `.sides`
    - Test: extend `tests/test_parsing.py` with examples for each Reason_Code, the keyword pairs, the compass-word strip, merge and closing-side drop. Existing examples keep passing
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.7, 1.8_

  - [ ]* 2.2 Write property test for boundary-text round trip
    - **Property 1: Boundary text round trip**
    - **Validates: Requirements 1.1, 1.2, 1.3**
    - hypothesis, in `tests/test_parsing.py`

  - [ ]* 2.3 Write property test for boundary noise
    - **Property 2: Boundary noise is a no-op**
    - **Validates: Requirements 1.3, 1.4, 1.5**
    - hypothesis, in `tests/test_parsing.py`

  - [ ]* 2.4 Write property test for parser totality
    - **Property 3: Parser totality**
    - **Validates: Requirements 1.6, 1.8**
    - hypothesis, in `tests/test_parsing.py`

  - [x] 2.5 Add the real-metadata parser coverage check
    - Test: `tests/test_parsing_metadata.py`, skipped when `data/nara/ny.json` or `ma.json` is absent. It parses all 2,445 Manhattan EDs and the 1,308 Boston metadata records (1,307 distinct EDs; 15-346 is listed twice), asserts no exception, asserts Sides for every `Bounded by` text not covered by 1.8 (at least 2,297 and 1,215 minus the 1.8 cases), and asserts a Reason_Code for every zero-Side ED
    - _Requirements: 1.9_

  - [x] 2.6 Index the TIGER network and add the builder preflight
    - Extend `tiger2.load()` per design §1.3: `node_xy` from `TNIDF`/`TNIDT`, `street[key]` from primary and featnames alternate names, `edges[key]`, and separate `rail` and `water` collections. Street lookups never consult the `rail` or `water` collections, except that R and H edges whose own name has a street type (uptown Park Ave is `R1011` "Park Ave") are also indexed in `street_line[key]` and merged into street lookups (Requirement 3.3, design §1.3)
    - Create `pipeline/build_outlines.py` with `preflight(tiger_dir)`. It checks that the 4 edges and featnames zips exist and open as archives, and exits with code 2 naming each bad file and `data/fetch_data.sh`
    - Test: `tests/test_outline_builder.py`. It uses a synthetic in-memory network of 5 to 30 edges covering alternate names and E/W keys, and checks the preflight against missing and corrupt zips in a temp dir
    - _Requirements: 3.1, 3.2, 3.3, 3.4, 3.5_

  - [ ]* 2.7 Write property test for street lookups excluding rail and water
    - **Property 7: Street lookups return rail or water only when street-named**
    - **Validates: Requirements 3.3**
    - hypothesis, in `tests/test_outline_builder.py`

  - [x] 2.8 Resolve corners from intersections and the offline Corner_Cache
    - Create `pipeline/corners.py` with the Corner_Cache key function (4.4), read-only cache lookup (all statuses count as present; offline miss gives `corner_not_cached`), intersection corners (`corner_no_intersection`, or `corner_near_miss` with the midpoint of the closest node pair when the nodes are at most 150 m apart, Requirement 4.12), and node choice by centroid distance with lowest-TNID tie-break (`corner_ambiguous` when there is no centroid). Follow design §1.7
    - Create `pipeline/migrate_corner_cache.py` (offline). It converts the old `tests/fixtures/geocode_cache.json` entries into `data/ref/corner_cache.json` (`matched`/`direction_flip`/`no_match`, sorted keys, LF). Run it once and commit the output
    - Add the adapter so `tiger2.GCACHE_PATH` and `tests/test_resolver_regression.py` read legacy entries from `data/ref/corner_cache.json`
    - Test: `tests/test_corners.py`. It checks the key format, cache hits make 0 network calls (a socket guard fixture), offline misses, the no-intersection case, and migration of a small sample
    - _Requirements: 4.1, 4.2, 4.4, 4.6, 4.7, 4.8, 4.9, 4.11, 4.12_

  - [ ]* 2.9 Write property test for corner node choice
    - **Property 10: Corner node choice**
    - **Validates: Requirements 4.8, 4.11**
    - hypothesis, in `tests/test_corners.py`

  - [x] 2.10 Implement outline assembly, quality classification and geometry validation
    - In `pipeline/build_outlines.py`, add `classify()`, `validate_ring()` and `house_number_ranges()` per design §1.9. These cover the distinct-corner 1 m rule, convex hull for `approximate`, a self-intersecting `exact` ring becoming `approximate` with `invalid_geometry`, 6-dp rounding before checks, and the city bounding boxes
    - Test: examples in `tests/test_outline_builder.py` for each branch of 8.2 to 8.6, and for ranges with one or two Split_Points
    - _Requirements: 8.2, 8.3, 8.4, 8.5, 8.6, 8.7, 9.6_

  - [ ]* 2.11 Write property test for the quality-flag and reason rule
    - **Property 14: Quality flag and reason rule**
    - **Validates: Requirements 7.5, 7.6, 8.2, 8.3, 8.4, 8.5, 8.7**
    - hypothesis, in `tests/test_outline_builder.py`

  - [ ]* 2.12 Write property test for geometry validation
    - **Property 15: Geometry validation**
    - **Validates: Requirements 8.6, 9.6**
    - hypothesis, in `tests/test_outline_builder.py`

  - [x] 2.13 Write the GeoJSON files, the build report and the CLI
    - Add the CLI `build_outlines.py [--city] [--out]`, offline by default. It writes one Feature per ED with the 7 properties, the top-level metadata and `quality_counts`, ED ordering, compact one-Feature-per-line UTF-8/LF serialization, and `build_report.json` (per-city quality counts, all 17 Reason_Codes, street misses as an empty list for now, Boston fixture check "N of 18", no timestamps or paths)
    - The Boston fixture check reads the new Geocode_Cache shape and falls back to the legacy shape until the refresh has been run. Fixtures with no geocode are listed as `no_geocode`
    - Write to a temp dir, validate 9.1 to 9.4, 9.6 and 9.7, then `os.replace` into place. Exit 4 naming the file and criterion on failure, leaving committed files unchanged. On an ED-count mismatch, emit everything, print the counts and exit 3
    - Test: `tests/test_outline_builder.py`. It builds a tiny synthetic city into a temp dir, then checks feature count and properties, the null geometry rule, the forced 9.9 failure leaving the old files intact, the 8.9 exit code, and a report with no run-dependent values
    - _Requirements: 8.1, 8.8, 8.9, 9.1, 9.2, 9.3, 9.4, 9.6, 9.7, 9.9_

  - [x] 2.14 Write property test for byte-identical output (required)
    - **Property 16: Outline file invariants and byte-identical output**
    - **Validates: Requirements 8.1, 9.1, 9.2, 9.3, 9.5, 9.6**
    - hypothesis, in `tests/test_outline_builder.py`. Also add `tests/test_outline_build_slow.py` (`RUN_SLOW=1`). It runs the full offline build twice into temp dirs with network blocked and compares the bytes of all three files

  - [x] 2.15 Generate and commit the first Outline_Dataset
    - Run `.venv/bin/python pipeline/build_outlines.py --city all` offline. This makes no network calls, and uncached corners become `corner_not_cached`. Commit `data/outlines/manhattan.geojson`, `boston.geojson` and `build_report.json`
    - Test: `tests/test_outline_dataset.py` (fast, reads the committed files). It checks 2,445 and 1,307 Features, ordering, the 9.2 properties, the 9.3 metadata, the 9.4 report shape, and that each file is at most 5,000,000 bytes
    - _Requirements: 8.1, 9.1, 9.2, 9.3, 9.4, 9.7_

- [x] 3. Checkpoint: outline builder
  - Ensure all tests pass (`.venv/bin/pytest -q`, still about 2 s), ask the user if questions arise.

- [x] 4. Minimal TypeScript resolver core
  - [x] 4.1 Scaffold the minimal Next.js app (no UI)
    - Create `app/` with `package.json` (next, react, react-dom, typescript, flatbush; dev: vitest, fast-check, tsx, @types/node), `tsconfig.json`, `next.config.ts` (`outputFileTracingIncludes: {"/api/resolve": ["./data/**"]}`), `vitest.config.ts`, and a bare `src/app/layout.tsx` required by the App Router, with no UI pages
    - Create `scripts/copy-data.mjs` as `prebuild`. It copies the outlines, `coverage.json` and the block-rule file when present into `app/data/`. Add `app/data/` and `app/node_modules/` to `.gitignore`
    - Add npm scripts `test`, `eval:resolver` and `geocode:refresh` (the last two point at scripts created later)
    - Test: `app/tests/resolver/scaffold.test.ts`. It runs one trivial assertion, plus a check that `copy-data.mjs` copies the files into a temp dir
    - _Requirements: 19.7, 19.8_

  - [x] 4.2 Implement the types and the TypeScript Street_Normalizer
    - Create `app/src/lib/resolver/types.ts` (all types in the design's TypeScript types section) and `streetKey.ts` (same algorithm and `TYPES` table as Python)
    - Test (required, normalizer parity): `app/tests/resolver/streetKey.test.ts`. It runs every golden entry, the round trip on every valid entry, and the `TYPES` table equal to the golden `types`. A mismatch fails the build
    - _Requirements: 2.1, 2.2, 2.3, 2.4, 2.5, 2.6_

  - [ ]* 4.3 Write property test for normalizer output shape (TypeScript)
    - **Property 4: Normalizer output is well formed**
    - **Validates: Requirements 2.1, 2.6**
    - fast-check, in `streetKey.test.ts`

  - [ ]* 4.4 Write property test for normalizer invariances (TypeScript)
    - **Property 5: Normalizer invariances and direction sensitivity**
    - **Validates: Requirements 2.2, 2.3**
    - fast-check, in `streetKey.test.ts`

  - [ ]* 4.5 Write property test for normalizer round trip (TypeScript)
    - **Property 6: Normalizer round trip**
    - **Validates: Requirements 2.5**
    - fast-check, in `streetKey.test.ts`

  - [x] 4.6 Load and index the Outline_Dataset
    - Create `app/src/lib/resolver/dataset.ts`. It loads once per instance from a data root, supports schema version `[1]` (any other or a missing version throws `DatasetError` naming the file and version), builds a Flatbush index of non-null Outlines expanded by 60 m, computes the per-city union bbox and the `sides` index, and retries after a failed load
    - Test: `app/tests/resolver/dataset.test.ts`. It checks load-once with a read counter, rejection of a bad schema, missing file and invalid JSON, and that a retry succeeds after a failure
    - _Requirements: 9.8, 9.10, 19.3, 19.10_

  - [x] 4.7 Implement geometry and candidate search
    - Create `app/src/lib/resolver/geometry.ts`. It provides local metric projection, point-in-polygon with boundary counted as inside, point-to-boundary distance and haversine
    - Create `search.ts` with `search(p)` (Basis `contains` with distance 0; `within_tolerance` at 20 m for `exact` and 60 m for `approximate`; `unresolved` skipped; 13.5 ordering) and `nearby(p)` (400 m, by distance then ED)
    - Test: `app/tests/resolver/search.test.ts`. It covers examples for the inclusive tolerance edges, a point on the boundary, a hidden `unresolved` outline, ordering ties, and `candidate_total` before the top-4 cut
    - _Requirements: 13.1, 13.2, 13.3, 13.4, 13.5, 13.6, 13.7, 13.9, 13.11_

  - [ ]* 4.8 Write property test for candidate search
    - **Property 24: Candidate search soundness and completeness**
    - **Validates: Requirements 13.1, 13.2, 13.3, 13.4, 13.5, 13.6, 13.7, 13.9, 13.11**
    - fast-check against a brute-force model, in `search.test.ts`

  - [x] 4.9 Implement request validation and minimal coverage
    - Create `app/src/lib/resolver/validate.ts` (10.1 rules, `invalid_fields`) and `coverage.ts`. `coverage.ts` loads the Coverage_Table (missing or invalid throws `CoverageTableError`), normalizes aliases per 10.4, and makes the city-alias decision or `not_covered`
    - Test: `app/tests/resolver/validate.test.ts`. It covers each failing field, alias variants such as `N.Y.C.` and ` NYC `, `Chicago` giving `not_covered`, and a coverage failure that never yields `not_covered`
    - _Requirements: 10.1, 10.2, 10.3, 10.4, 10.5, 10.9, 10.13, 10.14_

  - [x] 4.10 Implement the direction-flip filter, status/confidence rule and minimal response
    - In `geocoder.ts`, add `flipFilter(matches, requestedDir)`. When the requested direction is `e` or `w`, keep matches with the same or empty pre-direction, in order. Otherwise keep all
    - Create `decide.ts` with the design §3.7 rule (confident only for a single `exact` `contains` Candidate with no other Outline within tolerance; `medium`/`low`; padding with the nearest other Outline; `not_placed`; a single Candidate when the city has no other Outline)
    - Create a minimal `shape.ts`. It provides the envelope with every field, fixed messages, a fixed key order, `not_covered` when all matches fall outside the union bbox, and `not_placed` with no ED in the message
    - Create a pure `decideFromGeocode()` in `resolve.ts` that chains flip filter → bbox → first remaining match → search/nearby → decide → shape
    - Test: `app/tests/resolver/decide.test.ts` and `geocoder.test.ts`. They cover examples per status branch and per flip-filter case
    - _Requirements: 10.11, 10.13, 11.2, 11.3, 13.8, 15.1, 15.2, 15.3, 15.4, 15.5, 15.6, 15.7, 15.8, 15.9_

  - [x] 4.11 Write property test for the direction-flip filter (TypeScript, required)
    - **Property 20: Direction-flip filter**
    - **Validates: Requirements 11.2, 11.3, 11.8**
    - fast-check, in `geocoder.test.ts`. Idempotence `filter(filter(x)) == filter(x)` is part of the property

  - [x] 4.12 Write property test for status and confidence invariants (required)
    - **Property 28: Status and confidence invariants**
    - **Validates: Requirements 15.1, 15.2, 15.3, 15.4, 15.5, 15.6, 15.7, 15.8, 15.9, 18.5**
    - fast-check, in `decide.test.ts`. It includes "Status `confident` iff exactly one Candidate with Confidence `high`"

  - [x] 4.13 Write property test for determinism (required)
    - **Property 25: Determinism**
    - **Validates: Requirements 13.8, 21.10**
    - fast-check, in `decide.test.ts`. It calls twice and with shuffled Feature order, and compares the serialized bytes

- [x] 5. Checkpoint: TypeScript core
  - Ensure all tests pass (pytest and `npm --prefix app run test -- --run`), ask the user if questions arise.

- [x] 6. Geocode cache and Geocode_Refresh_Command
  - [x] 6.1 Implement the GeocodeCache interface and bindings
    - Create `app/src/lib/resolver/geocodeCache.ts` (`GeographiesEntry`, `GeocodeCache`, `cacheKey()`), `cache/memory.ts`, and `cache/file.ts`. `cache/file.ts` reads `tests/fixtures/geocode_cache.json` once and has a read-only mode in which `put` throws, plus a writable mode with sorted keys and LF
    - Test: `app/tests/resolver/cache.test.ts`. It covers the key format, read-only `put` throwing, writable round trip, and that a non-`geographies` entry is reported as such
    - _Requirements: 11.5, 11.7_

  - [x] 6.2 Implement the Census geographies URL builder, response parser and fetch
    - In `geocoder.ts`, add `buildGeocodeUrl()` (URLSearchParams, the parameters of design §3.2), `parseGeographies()` (GeocodeMatch fields, Side_Point from `2020 Census Blocks[0]` with the regex and range check, `tigerLine` side and id or null), and `fetchGeographies(url, fetch)` (10 s `AbortSignal.timeout`, 2 attempts, failure on non-2xx, network error or missing `result.addressMatches`)
    - Test: `geocoder.test.ts` with a committed sample response in `app/tests/resolver/samples/geographies_74_e_7th.json` (hand-written in the documented shape, not fetched) and a mocked `fetch` with fake timers. It checks the attempt count, timeouts and parameters
    - _Requirements: 10.12, 11.1, 11.4, 14.1_

  - [ ]* 6.3 Write property test for URL injection safety
    - **Property 18: Geocoder URL cannot be injected**
    - **Validates: Requirements 10.12**
    - fast-check, in `geocoder.test.ts`

  - [ ]* 6.4 Write property test for Side_Point parsing
    - **Property 22: Side_Point parsing**
    - **Validates: Requirements 14.1**
    - fast-check, in `geocoder.test.ts`

  - [x] 6.5 Implement `resolve(req, deps)` orchestration
    - In `resolve.ts`, add `resolve()` and `ResolverDeps` per design §3. It chains validate → coverage → dataset → `cache.get` → on a miss, `fetchGeographies` through `deps.fetchGeocode` → `decideFromGeocode`. `DatasetError` and `CoverageTableError` propagate to the caller
    - Test: `app/tests/resolver/resolve.test.ts`. It checks that a cache hit makes 0 fetch calls, that `invalid_request` and `not_covered` make 0 fetch calls, and that dataset and coverage errors propagate
    - _Requirements: 10.2, 10.9, 10.10, 11.5, 19.10_

  - [x] 6.6 Implement the Geocode_Refresh_Command (network; the user runs it)
    - Create `app/scripts/refresh-geocode-cache.ts`. For each of the 64 fixtures, it builds the request with `buildGeocodeUrl` (city and state from `"City, ST"`, no ZIP), calls `fetchGeographies`, replaces the entry on success, keeps the old entry and lists the address on failure, waits 250 ms between requests, and exits 1 on any failure. It writes the `schema_version: 2` file
    - It is not imported by the harness, vitest or pytest. Add a header comment and a README line saying the user runs it explicitly
    - Test: `app/tests/resolver/refresh.test.ts`. It uses a mocked fetch and a temp cache file to check replacement, keeping an entry on failure, the exit code and 64 requests. No real network
    - **User action after this task:** run `npm --prefix app run geocode:refresh` once (64 free Census requests). The agent does not run it
    - _Requirements: 20.12, 20.13, 20.14_

- [x] 7. Evaluation_Harness and initial Baseline
  - [x] 7.1 Implement the pure scoring function
    - Create `app/src/lib/resolver/eval/score.ts` with `score(results, baseline) -> Report`. A hit means the true ED is in `candidates`. It computes the per-city counts of 20.4 (confident, confident hits, confident-wrong, `side_point`, `side_point_conflict`, `side_point`→`confident`, hits with 4 or fewer Candidates, per-miss Reason_Code or `no_outline`), the out-of-scope checks, floors 15/17 and 7/18, the Boston 13/18 target reported only, confident-wrong failure, Baseline regression, the `man10`/`man19` section, and a list of failed checks with fixture ids
    - Test: `app/tests/resolver/score.test.ts`. It has one example per failed-check type and checks that the target and the vanished section never change the verdict
    - _Requirements: 20.3, 20.4, 20.5, 20.8, 21.1, 21.2, 21.3, 21.4, 21.5, 21.8, 21.9_

  - [ ]* 7.2 Write property test for harness scoring
    - **Property 32: Harness scoring verdict**
    - **Validates: Requirements 20.2, 20.3, 20.4, 20.5, 20.8, 21.1, 21.2, 21.3, 21.4, 21.5, 21.8, 21.9**
    - fast-check, in `score.test.ts`

  - [x] 7.3 Implement the harness command
    - Create `app/scripts/eval-resolver.ts`, run order per design §5:
      - Block the network first: `fetch`, `http`, `https` and `net.Socket.connect` throw, naming the fixture id.
      - Check fixture SHA-256 hashes against the Baseline.
      - On a missing or unparseable Baseline, fail without creating one.
      - Check the dataset (load failure or zero outlines means no addresses are run).
      - Run the 64 addresses sequentially with a read-only `FileGeocodeCache` and a 10 s timeout each. Report `not_cached` and `error`.
      - Write `tests/results/resolver_eval.json` and `resolver_eval_summary.txt`.
      - Print the summary table. On a write failure, still print and exit 1.
      - Exit codes: 0, 1 or 2.
      - `--update-baseline` writes `tests/baselines/resolver_runtime.json` with fresh hashes.
    - Test: `app/tests/resolver/harness.test.ts`. It runs the harness function on temp fixtures, cache, baseline and dataset, and covers: a network attempt failing the run, a hash mismatch stopping before any address, a missing Baseline, `not_cached`, `error` on timeout, an unwritable results dir, and that update mode is the only writer of the Baseline
    - _Requirements: 20.1, 20.2, 20.6, 20.7, 20.8, 20.9, 20.10, 20.11, 21.6, 21.7, 21.10_

  - [x] 7.4 Create the initial Baseline
    - Prerequisite: the user has run `geocode:refresh` (task 6.6). If `tests/fixtures/geocode_cache.json` is not yet in the `schema_version: 2` shape for all 64 fixtures, stop and ask the user
    - Run `npm --prefix app run eval:resolver`. If Manhattan ≥ 15/17 and Boston ≥ 7/18 hold, with no confident-wrong and no out-of-scope failure, ask the user to approve one `-- --update-baseline` run, then commit `tests/baselines/resolver_runtime.json`
    - If a floor fails, fix the minimal core (tasks 2 and 4) until it passes before creating the Baseline. Do not weaken floors or edit fixtures
    - _Requirements: 20.8, 20.9, 21.1, 21.2, 21.7_

- [x] 8. Checkpoint: the harness passes the floors
  - Ensure all tests pass and `npm --prefix app run eval:resolver` exits 0 (Manhattan ≥ 15/17, Boston ≥ 7/18, 29/29 `not_covered`, no confident-wrong), ask the user if questions arise.

- [ ] 9. Runtime improvements (each ends with a harness run; floors and Baseline must still pass)
  - [x] 9.1 Implement the side-of-street tie-break
    - Create `app/src/lib/resolver/tieBreak.ts` per design §3.6: the 14.2 reorder with `tie_break: side_point`, the 14.3 side-point choice (`exact` and ≤ 150 m), the 14.4 `side_point_conflict` (adds B as `nearby`/`low`, forces `candidates`), and 14.5 `none`
    - Wire it into `decideFromGeocode` and `decide.ts`. Shape `side_point` and `tie_break` per 14.7. In `shape.ts`, keep the tie-break Candidate first
    - Test: `app/tests/resolver/tieBreak.test.ts` with fixed examples for each branch, including 14.8 (`approximate` winner, or more than 150 m)
    - Run `npm --prefix app run eval:resolver`. Floors and Baseline must still pass, and the `side_point` counts are reported
    - _Requirements: 14.2, 14.3, 14.4, 14.5, 14.7, 14.8, 15.1_

  - [x] 9.2 Write property test for side-point permutation and no-op (required)
    - **Property 26: Side-point tie-break permutes and never invents**
    - **Validates: Requirements 14.2, 14.5, 14.6**
    - fast-check, in `tieBreak.test.ts`

  - [ ]* 9.3 Write property test for side-point choice and conflict outcomes
    - **Property 27: Side-point choice and conflict outcomes**
    - **Validates: Requirements 14.3, 14.4, 14.8**
    - fast-check, in `tieBreak.test.ts`

  - [x] 9.4 Implement multi-match disambiguation
    - Create `app/src/lib/resolver/disambiguate.ts` per design §3.4: the ZIP filter with the `zipMissed` flag, ED sets (falling back to nearby IDs when the search is empty), `needs_disambiguation` with sorted `matches` (at most 10, stable `m_` ids, `match_total`), union Candidates (2 to 4, `medium`/`low`, `candidate_total`), and `chooseResolved` for equal ED sets
    - Wire it into `decideFromGeocode`, replacing "first remaining match"
    - Test: `app/tests/resolver/disambiguate.test.ts` with examples for Boston-style Green St duplicates, the ZIP match, a ZIP missing all matches, equal ED sets and more than 10 matches
    - Run the harness. Floors and Baseline must still pass
    - _Requirements: 12.1, 12.2, 12.3, 12.4, 12.5, 12.6, 12.7, 12.8_

  - [ ]* 9.5 Write property test for disambiguation
    - **Property 23: Disambiguation**
    - **Validates: Requirements 12.1, 12.2, 12.3, 12.4, 12.5, 12.6, 12.7, 12.8**
    - fast-check, in `disambiguate.test.ts`

  - [x] 9.6 Complete the coverage decision with ZIPs
    - In `coverage.ts`, add the ZIP decision (first 5 digits, ranges and single values), the city/ZIP conflict giving `invalid_request` with `city` and `zip`, and a city with an unknown ZIP passing the ZIP through
    - In `geocoder.ts`, omit `city` from the URL when coverage came from the ZIP
    - Test: extend `validate.test.ts` with examples for each of 10.6 to 10.8 and the URL city omission
    - Run the harness. Floors and Baseline must still pass
    - _Requirements: 10.6, 10.7, 10.8, 10.10, 10.12, 11.1_

  - [ ]* 9.7 Write property test for validation and coverage
    - **Property 17: Request validation and coverage decision**
    - **Validates: Requirements 10.1, 10.2, 10.4, 10.5, 10.6, 10.7, 10.8, 10.9**
    - fast-check with a mocked geocoder call counter, in `validate.test.ts`

  - [x] 9.8 Complete the Census geocoder client path in `resolve()`
    - On a cache miss, write every parseable response (including zero matches) to the cache before returning. Never cache failures. Map two failed attempts to `geocoder_unavailable` (never `not_placed`). Worst case is 2 × 10 s, well within 30 s
    - Test: extend `resolve.test.ts` with fake timers. It covers both attempts timing out (status `geocoder_unavailable`, total under 30 s, no cache write), a zero-match response being cached, and a repeat lookup making 0 calls
    - Run the harness. Floors and Baseline must still pass
    - _Requirements: 11.1, 11.4, 11.5, 11.6, 19.6_

  - [ ]* 9.9 Write property test for geocode cache reuse
    - **Property 21: Geocode cache reuse**
    - **Validates: Requirements 11.4, 11.5, 11.6**
    - fast-check, in `cache.test.ts`

- [x] 10. Checkpoint: runtime improvements
  - Ensure all tests pass and the harness exits 0 with the Baseline unchanged or improved, ask the user if questions arise. If hits improved, ask the user whether to approve a `--update-baseline` run.

- [x] 11. Outline builder improvements (each ends with an offline rebuild and a harness run)
  - [x] 11.1 Add split-point batch geocoding to the Corner_Cache (network mode; the user runs it)
    - In `pipeline/corners.py`, add the batch planner (sorted, de-duplicated, chunks of 1,000), a multipart CSV client for `locations/addressbatch` (300 s timeout, 3 retries, 10 s backoff), and CSV row parsing (`Match` with a flip check through the Street_Normalizer, `No_Match`/`Tie`, chunk failure → `failed`). Add `--geocode` and `--retry-failed` to `build_outlines.py`
    - Test: `tests/test_corners.py` with a mocked HTTP client and canned CSV. It covers each outcome, retry counting, and that the build continues after a failed chunk. No real network
    - **User action after this task:** run `.venv/bin/python pipeline/build_outlines.py --geocode` once (free Census batch). Then the agent rebuilds offline, commits `data/ref/corner_cache.json` and `data/outlines/`, and runs the harness. Floors and Baseline must still pass
    - _Requirements: 4.3, 4.5, 4.10_

  - [ ]* 11.2 Write property test for batch chunking
    - **Property 8: Batch chunking covers every key once**
    - **Validates: Requirements 4.3**
    - hypothesis, in `tests/test_corners.py`

  - [ ]* 11.3 Write property test for Corner_Cache outcomes
    - **Property 9: Corner cache outcomes and zero-network reuse**
    - **Validates: Requirements 4.4, 4.5, 4.6, 4.7, 4.10**
    - hypothesis with a mocked batch client, in `tests/test_corners.py`

  - [x] 11.4 Write property test for the Python direction-flip filter (required)
    - **Property 20: Direction-flip filter**
    - **Validates: Requirements 4.5, 11.8**
    - hypothesis, in `tests/test_corners.py`. Idempotence is part of the property

  - [x] 11.5 Apply the Alias_Table and report street misses
    - **Alias part done early (outline-builder review fix):** `build_outlines.street_nodes(net, name, aliases)`, `alias_entries()` and `vanished_alias()` apply `data/ref/aliases.json` per city: the union of the old and new key node sets, and vanished → `street_vanished` once per ED with the build continuing from the remaining Sides. `LocalSources.aliases()` loads the table and `build()` passes it on; an `AliasTableError` aborts before any output. Tests for the union and the vanished street are in `tests/test_outline_builder.py`. Remaining here: collect misses and fill `street_misses` in `build_report.json`, sorted by `(-ed_count, name)` with vanished names excluded
    - In `tiger2.py`/`build_outlines.py`, add `lookup(side_name, city)` per design §1.4 (the alias part above), misses collected. Fill `street_misses` in `build_report.json`, sorted by `(-ed_count, name)` with vanished names excluded
    - Test: examples in `tests/test_outline_builder.py` (a miss report; the `4th Ave`/`Park Ave S` union and a vanished street are already tested)
    - Rebuild outlines offline, commit, and run the harness. Floors and Baseline must still pass
    - _Requirements: 5.3, 5.4, 5.5_

  - [ ]* 11.6 Write property test for alias lookup
    - **Property 11: Alias lookup is a union**
    - **Validates: Requirements 5.3, 5.4**
    - hypothesis, in `tests/test_outline_builder.py`

  - [ ]* 11.7 Write property test for the street-miss report
    - **Property 12: Street-miss report**
    - **Validates: Requirements 5.5**
    - hypothesis, in `tests/test_outline_builder.py`

  - [x] 11.8 Select clusters for duplicate street names
    - Per design §1.5, add 1,000 m single-linkage clustering with a grid hash (TIGER gaps of a few hundred metres must not split a street), single-cluster Sides, unambiguous corners, the reference-point fallbacks (cluster distance = minimum over the reference points, not a centroid), and the < 200 m or no-reference rule giving `unresolved`/`ambiguous_street`. Add the build notes of 6.3 and 6.4. Also: `Mt.`/`Mt` and `Mount` normalize to one core word (Python and TypeScript, golden file), a trailing `Extended`/`Ext.` on a Side name is dropped before lookup, and the `Amsterdan Ave` alias
    - Test: examples in `tests/test_outline_builder.py` with a synthetic two-Green-St network (selected, ambiguous, no reference point, a few-hundred-metre gap that does not split a street) and the note text
    - Rebuild outlines offline, commit, and run the harness. Floors and Baseline must still pass
    - _Requirements: 6.1, 6.2, 6.3, 6.4_

  - [ ]* 11.9 Write property test for cluster selection
    - **Property 13: Duplicate-street cluster selection**
    - **Validates: Requirements 6.1, 6.2**
    - hypothesis, in `tests/test_outline_builder.py`

  - [x] 11.10 Support non-street boundaries and the landmark downloads
    - Extend `data/fetch_data.sh` to download `tl_2024_25_cousub.zip`, `tl_2024_36_cousub.zip`, `tl_2024_25_arealm.zip` and `tl_2024_36_arealm.zip`. It exits non-zero naming any failed file
    - Create `pipeline/landmarks.py` (cousub city ring and shared town boundary, arealm by exact name) and add the Side classification table of design §1.6 (city limits, town line, rail, water, landmark, street). Corners against boundary polylines use the 15 m rule. Unresolved boundaries give `city_limits_unresolved` or `non_street_boundary_unresolved`. Extend `preflight()` to require the 4 landmark files and leave the dataset unchanged when one is missing
    - Test: `tests/test_outline_builder.py` with synthetic in-memory polygons and lines for each kind and each unresolved case, and the preflight with a missing landmark file. Also `tests/test_fetch_data.py`, which statically checks that the script lists the 4 files and uses `set -e` or a per-file check (it does not execute downloads)
    - **User action after this task:** run `data/fetch_data.sh` (free TIGER downloads). Then the agent rebuilds outlines offline, commits, and runs the harness. Floors and Baseline must still pass, and the Boston hit count is reported against the 13/18 target
    - _Requirements: 7.1, 7.2, 7.3, 7.4, 7.5, 7.6, 7.7, 7.8, 7.9_

- [x] 12. Checkpoint: outline builder improvements
  - Ensure all tests pass, the harness exits 0, and `build_report.json` shows the Boston fixture count. Ask the user if questions arise, and whether to approve a `--update-baseline` run if hits improved.

- [x] 13. Vanished addresses, fallback, response shaping and route handler
  - [x] 13.1 Create the Block_Rule data and its intersection filler
    - Create `data/ref/manhattan_block_rule.json` with the hand-written `rules` of the design. Create `pipeline/block_rule.py`, which computes each needed (street, avenue) intersection from the local TIGER network and rewrites only `intersections` (offline). Run it and commit the file. Add the file to `copy-data.mjs`
    - Test: `tests/test_block_rule.py`. It checks the schema, that rules do not overlap per side and street range, and that filling on a synthetic network writes only `intersections`
    - _Requirements: 16.2_

  - [x] 13.2 Implement the vanished-address block rule at runtime
    - Create `app/src/lib/resolver/blockRule.ts` and the `noMatchPath` in `resolve.ts` per design §3.8: Manhattan numbered E/W streets with zero matches after the flip filter, outlines intersecting the segment, Basis `block_rule`, range ordering with `range_conflict`, confident only for a single `exact` with no conflict, `address_exists_today: false`, the vanished message, and a segment `map_position`. A missing or unparseable file, no rule, or no intersecting outline falls through
    - Add the 16.9 block-rule agreement report (agreeing, evaluated, percent, disagreeing ids, excluded count) to `score.ts` and `eval-resolver.ts`
    - Test: `app/tests/resolver/vanished.test.ts`. It covers `man10`-style (118 W 103rd St) and `man19`-style examples on a synthetic dataset, a missing file, and no rule. Extend `score.test.ts` for the agreement report
    - Run the harness. Floors and Baseline must still pass, and the `man10`/`man19` section is reported
    - _Requirements: 16.1, 16.2, 16.3, 16.4, 16.5, 16.6, 16.7, 16.8, 16.9_

  - [ ]* 13.3 Write property test for the block rule
    - **Property 29: Vanished-address block rule**
    - **Validates: Requirements 16.3, 16.4, 16.5, 16.6, 16.7**
    - fast-check, in `vanished.test.ts`

  - [x] 13.4 Implement the street-name fallback
    - Create `app/src/lib/resolver/streetFallback.ts` per design §3.9. It does an exact Street_Key match on the `sides` index (unresolved included): 0 or more than 4 gives `not_placed` with the 17.2 or 17.3 message, 2 to 4 gives ascending ED and `low`, and 1 gives the district plus the nearest other. Distances are null and `address_exists_today` is false. Wire it after the block rule
    - Test: extend `vanished.test.ts` with an example per row of the design table
    - Run the harness. Floors and Baseline must still pass
    - _Requirements: 16.8, 17.1, 17.2, 17.3, 17.4, 17.5, 17.6_

  - [ ]* 13.5 Write property test for the street-name fallback
    - **Property 30: Street-name fallback**
    - **Validates: Requirements 17.1, 17.2, 17.3, 17.4, 17.5, 17.6**
    - fast-check, in `vanished.test.ts`

  - [x] 13.6 Complete response shaping for the page scan and map-picker backup
    - In `shape.ts`, add the full Candidate fields of 18.1 (reason, whole-metre distance, `sides`), the final ordering (stable sort by Confidence then distance with nulls last, with tie-break, 16.4 and 17.4 orders kept), point, segment or null `map_position`, Douglas-Peucker simplification (1 m doubling to 32 m, rejecting invalid rings), the ≤ 51,200-byte check, and null geometry for `unresolved`
    - Test: `app/tests/resolver/shape.test.ts`. It covers ordering examples, null map position, a 4-Candidate size check on real committed outlines, and the absence of person-data fields
    - Run the harness. Floors and Baseline must still pass
    - _Requirements: 18.1, 18.2, 18.3, 18.4, 18.5, 18.6_

  - [ ]* 13.7 Write property test for simplification
    - **Property 31: Simplification keeps a valid polygon within budget**
    - **Validates: Requirements 18.3**
    - fast-check, in `shape.test.ts`

  - [ ]* 13.8 Write property test for the response envelope
    - **Property 19: Response envelope**
    - **Validates: Requirements 10.11, 10.13, 14.7, 18.1, 18.4, 18.6**
    - fast-check, in `decide.test.ts`

  - [x] 13.9 Implement the route handler and runtime constraints
    - Create `app/src/lib/resolver/cache/upstash.ts` (Upstash REST over `fetch`, no `@upstash/redis` package, `geo:v1:` prefix, `get` error treated as a miss, `put` error logged without the value). Create `app/src/app/api/resolve/route.ts` with `runtime = "nodejs"`, `maxDuration = 30`, and POST only. It reads `UPSTASH_REDIS_REST_URL`/`UPSTASH_REDIS_REST_TOKEN` (else `KV_REST_API_URL`/`KV_REST_API_TOKEN`) only here and falls back to `MemoryGeocodeCache` when neither pair is complete. It maps statuses to HTTP 200/400/503/500/405, enforces a 4 KB body limit, and logs only status, timing and codes
    - Test: `app/tests/resolver/route.test.ts`. It uses a mocked fetch and Upstash and covers each HTTP mapping, that no env value appears in any body, and that dataset or coverage failure gives 500 with no Candidates. Extend `dataset.test.ts` with performance checks that run when the committed GeoJSON exists: cold load plus a cached resolve under 2 s, and 1,000 points each under 100 ms for search and ranking
    - Run the harness. Floors and Baseline must still pass
    - _Requirements: 11.7, 13.10, 19.1, 19.2, 19.3, 19.4, 19.5, 19.6, 19.7, 19.9, 19.10_

- [x] 14. Final harness checks and automation
  - [x] 14.1 Add the static smoke checks
    - Test: `app/tests/resolver/static.test.ts`. It checks that no file in `app/src/lib/resolver/` imports `@anthropic-ai/sdk` or references `overpass`, that the resolver reads only the allowed data files (a grep for `readFile` paths), that the runtime data files total well under 250 MB, and that the Coverage_Table and Alias_Table contain their required entries
    - Run the harness. Floors and Baseline must still pass
    - _Requirements: 3.5, 5.2, 10.3, 19.1, 19.2, 19.8_

  - [x] 14.2 Create the offline regression hook
    - Create `.kiro/hooks/resolver-regression.json`, a `PostFileSave` hook with matcher `^(pipeline/|app/src/lib/resolver/|data/(outlines|ref)/)` that runs `.venv/bin/pytest -q && npm --prefix app run test -- --run && npm --prefix app run eval:resolver`. All three are offline and free
    - Test: `tests/test_hooks.py`. It checks that the hook JSON parses and its command contains none of `geocode:refresh`, `--geocode`, `fetch_data.sh` or any Anthropic-calling script
    - _Requirements: 20.8, 20.14_

- [x] 15. Final checkpoint
  - Ensure all tests pass, ask the user if questions arise:
    - `.venv/bin/pytest -q` (offline, about 2 s)
    - `npm --prefix app run test -- --run`
    - `npm --prefix app run eval:resolver` exits 0
    - `RUN_SLOW=1 .venv/bin/pytest -q tests/test_resolver_regression.py tests/test_outline_build_slow.py` (free: Census geocoder plus cache)

- [x] 16. Trailing state in the city (smoke-test finding: `New York, NY` rejected)
  - [x] 16.1 Implement `stripTrailingState` and the `aliasCity` wrapper, with unit tests
    - In `app/src/lib/resolver/coverage.ts`, add the exported pure `stripTrailingState(city, table)` returning `absent`, `accepted` (with `city` and `name`) or `rejected`, and the `aliasCity(city, table)` wrapper, per design §3.1.1. `coverageDecision` replaces `table.aliasIndex.get(normalizeCity(req.city))` with `aliasCity(req.city, table)` and nothing else in it changes. `normalizeCity` and the alias indexing stay as they are. The geocoder `state` always comes from the Coverage_Table of the decided Covered_City
    - Unit tests in `app/tests/resolver/validate.test.ts`: a table of the 10.18 cases
      - `manhattan`: `New York, NY`, `New York City, NY`, `Manhattan, NY`, `NYC`, `NYC, NY`, `NY`, `NY, NY`, `N.Y.C., N.Y.`, `new york, ny`;
      - `boston`: `Boston, MA`, `Dorchester, ma`, `Jamaica Plain, MA`;
      - no Covered_City from the city alone: `New York, CA`, `Boston, NY`, `Manhattan, MA`, `Chicago, IL`, `Springfield, MA`, `, NY`, `New York NY`;
      - direct `stripTrailingState` results (`absent`, `accepted` with `name`, `rejected`), and `normalizeCity` still giving `nyc` for `N.Y.C.` and ` NYC `
    - Unit tests in `app/tests/resolver/resolve.test.ts`: `New York, NY` with a Boston ZIP gives Status `invalid_request` and a fetch stub called 0 times (10.17, 10.18). Also `New York, NY` with a Manhattan ZIP or no ZIP reaches the geocoder with `state=NY`, and `Chicago, IL` gives `not_covered` with 0 fetch calls
    - No network and no Claude call. The tests build the Coverage_Table with `parseCoverageTable` from an in-memory object, or read the committed `coverage.json`
    - _Requirements: 10.4, 10.5, 10.7, 10.15, 10.16, 10.17, 10.18_

  - [x] 16.2 Write property test for a Trailing_State of the city's own or the other state
    - **Property 33: Trailing_State of the city's own state is a no-op, of the other state is no match**
    - **Validates: Requirements 10.4, 10.15, 10.16, 10.17, 10.18**
    - fast-check, in `app/tests/resolver/validate.test.ts`. Generators: the table's aliases, the two state codes and a random 2-letter code, random case, optional periods, random whitespace around the comma, and a ZIP that is absent, in either city's entry or in none. The table comes from `parseCoverageTable` on an in-memory object. Tag comment `Feature: district-resolver, Property 33: ...`

  - [x] 16.3 Write property test for one final comma-separated code only
    - **Property 34: Trailing_State removal is confined to one final comma-separated code**
    - **Validates: Requirements 10.15, 10.16, 10.17, 10.18**
    - fast-check, in `app/tests/resolver/validate.test.ts`. Covers `absent` for non-matching strings, `rejected` for `"<a>, <v1>, <v2>"`, no match for `"<a> <v>"` (no comma), and `rejected` for an empty remaining name with every code. Tag comment `Feature: district-resolver, Property 34: ...`

  - [x] 16.4 Add the `cityStateCoverage` check to the offline resolver evaluation
    - In `app/scripts/eval-resolver.ts` (and the pure scoring part in `app/src/lib/resolver/eval/score.ts` if the check is scored there), add `cityStateCoverage`. For each of the 64 fixtures it runs `coverageDecision({city: <"City, ST" value>, zip: null}, table)` with no geocoder, cache or network access. The 35 in-scope rows (17 Manhattan, 18 Boston) must give their Covered_City, and the 29 out-of-scope rows none
    - Print `city_state_coverage: 64/64` and the mismatching fixture ids. A mismatch is a failed check and makes the run exit 1. The harness keeps passing only the `City` part to `resolve()`, so the geocode cache keys, the hit counts and the Baseline do not change. Floors stay Manhattan ≥ 15/17 and Boston ≥ 7/18. Do not run `--update-baseline`, and do not edit fixtures
    - Test: extend `app/tests/resolver/harness.test.ts` and `score.test.ts`. They cover a passing run on temp fixtures, a mismatch listing its ids and failing the run, and that the block-network guard sees no network call from the check
    - Run `npm --prefix app run eval:resolver` offline. It uses the committed geocode cache, and any scratch output goes in `tests/results/tmp/`
    - _Requirements: 10.18, 20.2, 20.8_

  - [x] 16.5 Verify the whole suite and report the real counts
    - Run, in this order, and report the real pass counts from each output (never an assumed number):
      - `.venv/bin/pytest -q`
      - `npm --prefix app test -- --run`
      - `bash scripts/regression-check.sh`
    - All three must pass with the floors and the Baseline unchanged (Manhattan ≥ 15/17, Boston ≥ 7/18, `city_state_coverage: 64/64`). Fix failures in code introduced by this group. Do not weaken a floor, a test or a fixture
    - No live Claude call, no network (the resolver evaluation uses the committed geocode cache), scratch files in `tests/results/tmp/`, and no commits
    - _Requirements: 10.18, 20.8, 21.1, 21.2_

## Notes

- Tasks marked with `*` are optional property tests and can be skipped for a faster MVP. These property tests are required and have no `*`, as the owner asked:
  - normalizer parity: the golden file in 1.1 and 4.2;
  - byte-identical output: 2.14;
  - direction-flip idempotence: 4.11 and 11.4;
  - the confident invariant: 4.12;
  - determinism: 4.13;
  - side-point permutation and no-op: 9.2.
- Every implementation task carries its own example tests, which are required.
- The direction-flip filter is implemented early (4.10) instead of with the geocoder client, because without it the harness would score confident-wrong answers on Manhattan E/W flips.
- Network steps for the user only:
  - `npm --prefix app run geocode:refresh` (task 6.6);
  - `pipeline/build_outlines.py --geocode` (task 11.1);
  - `data/fetch_data.sh` (task 11.10).

  The agent stops and asks instead of running them.
- No task calls the Anthropic API.
- Baseline updates happen only through an approved `--update-baseline` run. Fixtures and answer keys are never edited.
- Each property test carries a tag comment `Feature: district-resolver, Property N: <title>`.
- Task 16 (trailing state in the city) comes from a smoke-test finding. Its example tests and Properties 33 and 34 (16.2, 16.3) are required, with no `*`, because the bug rejected a valid city. The check runs offline: the `cityStateCoverage` harness check (16.4) reads only the fixtures and the Coverage_Table, with no geocoder or cache access. Floors and Baseline do not change, and no `--update-baseline` run is needed.
- Task 16 follows the global rules: no live Claude call, no network, scratch in `tests/results/tmp/`, no commits.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1"] },
    { "id": 1, "tasks": ["1.2", "1.5", "2.1"] },
    { "id": 2, "tasks": ["1.3", "2.2", "2.5"] },
    { "id": 3, "tasks": ["1.4", "2.3", "2.6"] },
    { "id": 4, "tasks": ["2.4", "2.7", "2.8"] },
    { "id": 5, "tasks": ["2.9", "2.10"] },
    { "id": 6, "tasks": ["2.11"] },
    { "id": 7, "tasks": ["2.12"] },
    { "id": 8, "tasks": ["2.13"] },
    { "id": 9, "tasks": ["2.14"] },
    { "id": 10, "tasks": ["2.15"] },
    { "id": 11, "tasks": ["3"] },
    { "id": 12, "tasks": ["4.1"] },
    { "id": 13, "tasks": ["4.2"] },
    { "id": 14, "tasks": ["4.3", "4.6", "4.9"] },
    { "id": 15, "tasks": ["4.4", "4.7"] },
    { "id": 16, "tasks": ["4.5", "4.8", "4.10"] },
    { "id": 17, "tasks": ["4.11", "4.12"] },
    { "id": 18, "tasks": ["4.13"] },
    { "id": 19, "tasks": ["5"] },
    { "id": 20, "tasks": ["6.1", "6.2"] },
    { "id": 21, "tasks": ["6.3", "6.5"] },
    { "id": 22, "tasks": ["6.4", "6.6"] },
    { "id": 23, "tasks": ["7.1"] },
    { "id": 24, "tasks": ["7.2", "7.3"] },
    { "id": 25, "tasks": ["7.4"] },
    { "id": 26, "tasks": ["8"] },
    { "id": 27, "tasks": ["9.1"] },
    { "id": 28, "tasks": ["9.2", "9.4"] },
    { "id": 29, "tasks": ["9.3", "9.5", "9.6"] },
    { "id": 30, "tasks": ["9.7", "9.8"] },
    { "id": 31, "tasks": ["9.9"] },
    { "id": 32, "tasks": ["10"] },
    { "id": 33, "tasks": ["11.1"] },
    { "id": 34, "tasks": ["11.2"] },
    { "id": 35, "tasks": ["11.3", "11.5"] },
    { "id": 36, "tasks": ["11.4", "11.6"] },
    { "id": 37, "tasks": ["11.7"] },
    { "id": 38, "tasks": ["11.8"] },
    { "id": 39, "tasks": ["11.9"] },
    { "id": 40, "tasks": ["11.10"] },
    { "id": 41, "tasks": ["12"] },
    { "id": 42, "tasks": ["13.1"] },
    { "id": 43, "tasks": ["13.2"] },
    { "id": 44, "tasks": ["13.3"] },
    { "id": 45, "tasks": ["13.4"] },
    { "id": 46, "tasks": ["13.5", "13.6"] },
    { "id": 47, "tasks": ["13.7", "13.8"] },
    { "id": 48, "tasks": ["13.9"] },
    { "id": 49, "tasks": ["14.1", "14.2"] },
    { "id": 50, "tasks": ["15"] },
    { "id": 51, "tasks": ["16.1"] },
    { "id": 52, "tasks": ["16.2", "16.4"] },
    { "id": 53, "tasks": ["16.3"] },
    { "id": 54, "tasks": ["16.5"] }
  ]
}
```

  - As built: task 16 shipped in commit d137c49 (24 Nov 2026) with `stripTrailingState`, `aliasCity`, Properties 33 and 34 in `app/tests/resolver/validate.test.ts` and `cityStateCoverage` in `app/scripts/eval-resolver.ts`. Its unit tests were missing and were added on 29 Nov 2026 in `app/tests/resolver/harness.test.ts` (a passing set and a set whose ids are listed); the boxes were ticked then, when task 17 was added.

- [x] 17. Census place name for Manhattan (deploy finding, 29 Nov 2026: every live Manhattan search fell to the street-name fallback)
  - The first Vercel deployment answered `74 E 7th St, Manhattan` with `street_position` and "This address no longer exists". The Map_App always searches with the city `Manhattan`, the resolver sent it as typed, and the Census_Geocoder finds no match for `74 E 7th St, Manhattan, NY` (it finds `74 E 7TH ST, NEW YORK, NY, 10003` for `New York`, and every other alias as written). Fixture_Mode hid it: its geocode cache retried a `|MANHATTAN|` miss under `|NEW YORK|`.
  - [x] 17.1 Add `geocoder_names` to the Coverage_Table and use it in `geocoderCity`
    - `data/ref/coverage.json`: `"geocoder_names": {"Manhattan": "New York"}` on `manhattan`; `parseCoverageTable` builds `geocoderNames` and rejects a key that is not an alias of the same city, an empty or non-string value, or a non-object; `geocoderCity` returns the listed Census place name (Req 10.19)
    - Tests: `validate.test.ts` (the geocoder city of `Manhattan`, `manhattan`, ` MANHATTAN `, `Manhattan, NY`, `manhattan, n.y.`, `New York`, `NYC`, `Dorchester`, `Boston, MA`, `Manhattan, MA`, `Chicago`; the committed table; five invalid tables), `resolve.test.ts` (`Manhattan` reaches the geocoder as `New York` and shares the `New York` cache entry; `NYC` as typed), `tests/test_ref_data.py`
    - _Requirements: 10.14, 10.17, 10.19_
  - [x] 17.2 Remove the Fixture_Mode key rewriting
    - `lib/fixtures/resolve.ts`: `manhattanFallbackKey` and its wrapper removed; the Fixture_Mode cache is the read-only `FileGeocodeCache` of the recording, so the E2E_Suite asks for the key production sends
    - _Requirements: 10.19_
  - [x] 17.3 Verify offline and once live
    - Offline: the resolver unit tests, `bash scripts/regression-check.sh` and `bash scripts/e2e.sh`. Live (free, one Census_Geocoder request): `74 E 7th St, Manhattan` resolves `confident` to ED 31-533 (`contains`), `address_exists_today` true
    - _Requirements: 10.19, 20.8_

