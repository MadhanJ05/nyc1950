# Implementation Plan: nyc-map

## Overview

The plan builds "1950 New York" in fifteen groups. Group 1 lands the experience group-12 carry-over (commit `d969262`, Requirements 1–6) before any map code, so the Record_Page gains Lighthouse headroom and the Regression_Check gains margin first. Groups 2–4 lay the offline foundations (Lot_Index, Manhattan_Tile_Bounds, the Tile_Proxy, the recorded Fixture_Tile_Set and the Hero_Image). Groups 5–11 build the map surfaces one at a time, each visible in screenshots at its checkpoint. Groups 12–15 finish accessibility, performance, the MCP tool, the cross-spec notes and the final pass.

All code is TypeScript (Next.js 16, React 19, CSS Modules, `sharp`, MapLibre GL JS). Existing modules are reused wherever the design names them (`SearchApp`, `Lookup_Orchestrator` in `lib/ui/orchestrator.ts`, `RecordView`, `MatchSection`, `PersonRow`, `EvidenceFigure`, `components/answer/*`, `Combobox`, `ExhibitionView`, `cachedRecord`, `lib/fixtures/*`, `lib/reader/streets.ts` Street_Normalizer, `lib/ui/mapLabels.ts`).

Rules for every task:

- No task calls the Anthropic API. The vitest `noAnthropic` guard stays on, and Fixture_Mode drops `ANTHROPIC_API_KEY`. The one paid step this feature touches (the San Juan Hill showcase pre-read, task 11.2) is not approved: the owner decides later, and the Map_Exhibition is built without markers.
- No test, hook or checkpoint touches the network. The only networked steps are approved and run by the coordinator, never by the executing session: the Tile_Recorder (task 4.4, a free download keyed with `NYC_API_KEY` from the NYC GeoServer, run by the coordinator so the key never enters an agent session) and the one free Census geocoder lookup for the post-1950 fixture address (task 8.6). The executing session stops at task 4.4, after task 4.3's `--dry` plan, and reports; at task 8.6 it stops and reports if the geocode entry is missing.
- `NYC_API_KEY` is read only from the environment. It goes into no file, fixture, log, response or client bundle.
- Scratch output goes to `tests/results/tmp/`, never `/tmp`.
- Each group ends with a checkpoint: `bash scripts/regression-check.sh` (at most 50 s, and at most 42 s from the end of group 1 on), `bash scripts/e2e.sh` (Budget_Check, Lighthouse_Check, E2E_Suite, screenshots), and a one-time review of that group's screenshots at 390×844 and 1440×900 in `tests/results/tmp/ui/`. Tests this feature adds after group 1 may add at most 5 s with `PROPERTY_QUICK=1`.

Property tests use `fast-check`, start with `// Feature: nyc-map, Property N: <title>`, and use `numRuns: QUICK ? 20 : 100` with the `PROPERTY_QUICK`/`PROPERTY_SEED` pattern; sharp-backed properties cap at 20 runs. Required property tests (not optional): Properties 1, 2, 4, 5, 6, 10, 11, 12, 13, 14, 16, 17 and 18. Properties 3, 7, 8, 9 and 15 are optional (`*`). Example tests that a requirement names explicitly (Req 1.4, 3.3, 4.4, 6.2, 19.10, 34.3, 32.4) and the E2E flows of Requirement 35 are required.

## Tasks

- [ ] 1. Carry-over from experience group 12
  - Requirements 1–6. The Washington St multi-place Boston fixture stays deferred (Assumption A9). No task in this group calls the Anthropic API
  - [x] 1.1 Implement Line_Accounting for shown segments and Nearby_Households
    - New pure helper `app/src/lib/ui/lineAccounting.ts` `lineAccounting(input)`: for a Line_Match segment or a Nearby_Household (first/last line, Person_Records, suppressed lines, Line_Status, Geometry_Source, lines covered by the Household_Reading) return the partition into `person`, `withheld`, `no_person`, `unread` and `cannot_show`, each with its line numbers and whether Line_Crops are shown (`detected` only)
    - `components/answer/NearbyHouseholds.tsx`: render Person_Rows for read lines, "These lines weren't read: lines …" naming the line numbers with their crops, "No person recorded on line(s) …" for `no_persons`, "N line(s) withheld on request", "N line(s) couldn't be shown"; no Line_Crop without a Person_Row or a statement beside it
    - `components/MatchSection` (Record_Page) uses the same helper. For the `found` scenario (74 E 7th St, world `main`) line 12 is "1 line withheld on request", and each of lines 11, 13 and 14 gets, with its crop, the statement that the Household_Reading's coverage data supports: "No person recorded on lines …" for lines the reading covered with no Person_Record, "These lines weren't read: lines …" for lines it did not cover. Choose the statement from the coverage data, not a fixed rule; check the fixture and report which applies. Add no "No one at home" text (Req 1.5)
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5_
  - [x] 1.2 Write property test for Line_Accounting
    - **Property 1: Line_Accounting partitions every shown line exactly once** (required)
    - `app/tests/ui/lineAccounting.property.test.ts`: generated line ranges, Person_Records on some lines, suppressed lines, Line_Status and Geometry_Source values; every line in exactly one category, no crop without a Person_Row or statement
    - **Validates: Requirements 1.1, 1.2, 1.6**
  - [x] 1.3 Write the Line_Accounting fixture example test
    - `app/tests/ui/lineAccounting.fixture.test.tsx`: render the `found` Fixture_Data record and assert lines 1–10 are Person_Rows, line 12 is "1 line withheld on request", lines 11, 13 and 14 each sit with their crops under the statement the fixture's coverage data supports (assert the statement derived from the fixture, not a hard-coded category), no "No one at home" text appears, and none of 11–14 is dropped
    - _Requirements: 1.4, 1.6_
  - [x] 1.4 Count only written house numbers in `also_on`
    - `app/src/lib/reader/nearby.ts`: thread `EffectiveLine.written` onto `AddressLine`/`Run`; `selectNearby` pushes an `also_on` entry only when the run's first line has its number written on that line (no Carry_Forward from an earlier line or page)
    - `lib/ui/answer.ts` `ANSWER_TEXT.alsoOn`: one line per entry, "Also written in district {ED}, image {n}, line {line}", at most 5, then "and {k} more"; remove every "also appears on N other lines" text; update the existing `also_on` expectations only
    - _Requirements: 2.1, 2.2, 2.3, 2.5_
  - [x] 1.5 Write property and example tests for the `also_on` rule
    - **Property 2: `also_on` entries start at a written house number** (required), in `app/tests/reader/alsoOn.property.test.ts`
    - Example in the same file: a run carried over a page break adds no `also_on` entry; a grep test that no "also appears on" text remains in `app/src`
    - **Validates: Requirements 2.1, 2.3, 2.4**
  - [x] 1.6 Say each number once in the Partial_Answer
    - `components/answer/AnswerFrame.tsx`: for `partial`, the lead is `report.message` verbatim; drop the `ANSWER_TEXT.pagesRead(...)` line and any per-cause count that the message already states; keep the Pages_Read_List per ED, the budget statement and the Partial_Retry button
    - _Requirements: 3.1, 3.2_
  - [x] 1.7 Write the partial-figures example test
    - In `app/tests/ui/answer.test.tsx`: for the `partial` Fixture_Scenario, the answer text outside the Pages_Read_List contains `pages_read` and `total_pages` exactly once each
    - _Requirements: 3.3_
  - [x] 1.8 Split the ledger into a primary and a detail line
    - `app/src/lib/ui/ledger.ts`: replace `ledgerText` with `ledgerLines(l): { primary, detail }` — primary "District {ED} · sheet {k} of {n}" or "District {ED} · {i} of {m} districts"; detail the Lookup_Page_Count with the total when several EDs, the Duration_Estimate when it exists, and "· {k} couldn't be read"; no Boundary_Text Sides while scanning; keep the experience Req 40.2–40.9 counter, estimate and cap rules
    - `components/LedgerLine` and `ProgressLine` render two lines (detail in the Data_Font, label size, `--smoke`); text changes only on an API response, with only the 300 ms opacity fade of a changed line, none under reduced motion
    - _Requirements: 4.1, 4.2, 4.3, 4.5_
  - [x] 1.9 Write the ledger length example test
    - In `app/tests/ui/ledger.test.ts`: for every Fixture_Scenario, primary ≤ 40 characters and detail ≤ 48 characters
    - _Requirements: 4.4_
  - [x]* 1.10 Write property test for the ledger caps
    - **Property 3: The calm ledger fits its length caps**
    - **Validates: Requirements 4.1, 4.2, 4.4**
  - [x] 1.11 Load the answer and state screens only when reached
    - In `SearchApp`/`PlacementScreen`, import the Not_Found_Answer, Partial_Answer, Not_Placed_Screen, not covered screen, Service_State screens, Reading_Screen and Page_Viewer with `next/dynamic`, each with a fixed-size placeholder so CLS stays unchanged; the Server_Rendered_Record keeps its markup and hydration rules (experience Req 33.2, 33.5)
    - _Requirements: 5.1, 5.4_
  - [x] 1.12 Make the Budget_Check list the Record_Page first-load chunks
    - `app/scripts/budget-check.mjs`: print the first-load chunks of `/record/[city]/[slug]` and fail when any contains the code of a component of task 1.11 (match by a stable marker string per component)
    - _Requirements: 5.2_
  - [x] 1.13 Seed Fixture_Mode geometry from a committed snapshot
    - Extend `app/scripts/geometry-snapshot.ts` (offline) to write `app/tests/fixtures/ui/geometry_31-533_7.json`; commit it
    - `app/src/lib/fixtures/bind.ts` (and `app/mcp/fixtureSeed.ts` if it decodes the same image): world `main` reads the snapshot instead of `computeGeometry(decodeGray(...))`; `calibrated` and `withheld` keep `calibratedGeometry()`
    - _Requirements: 6.1_
  - [x] 1.14 Write the snapshot equality test
    - `app/tests/ui/geometrySnapshot.test.ts`: compute the Page_Geometry from the Fixture_Page_Image and fail when it differs from the snapshot
    - _Requirements: 6.2_
  - [x] 1.15 Checkpoint: carry-over (coordinator, 25 Nov: tests, e2e 92/92 and regression 42 s pass; the Record Lighthouse ≥ 96 gate is waived because the Record_Page becomes the Map_Record in group 7 and is measured in group 13; measured 94)
    - Run `.venv/bin/pytest -q`, `npm --prefix app run eval:reader` (Reader_Harness baseline, offline), `bash scripts/regression-check.sh` (at most 42 s from now on) and `bash scripts/e2e.sh`; confirm the cached `found` Record_Page Lighthouse performance is at least 96 before any map code. Review `scenario-not-found-nearby`, `scenario-partial`, `reading-scanning` and `record-found` at 390 and 1440 px once. Ensure all tests pass, ask the user if questions arise.
    - _Requirements: 2.5, 5.3, 6.3, 36.1, 36.2, 36.3, 36.4_

- [ ] 2. Data foundations: PLUTO, Lot_Index and Manhattan bounds
  - [ ] 2.1 Add the PLUTO_Extract download to `data/fetch_data.sh`
    - Download `https://data.cityofnewyork.us/resource/64uk-42ks.json` with the exact Socrata query of Req 19.1 to `data/pluto/pluto_manhattan.json`, skipped when the file exists (it already does locally); `data/pluto/` stays gitignored. No test runs the script
    - _Requirements: 19.1_
  - [ ] 2.2 Implement the Lot_Index lookup
    - `app/src/lib/lot/lotIndex.ts`: `lotKey(house, street)` (house trimmed and upper-cased, Street_Key from the existing Street_Normalizer; null when unusable), `lotMatch(index, house, street, aliases)` (direct key, then the Alias_Table), `loadLotIndex()` server-only (reads the copy in `app/data/lot_index.json` that `copy-data.mjs` makes from the source of truth `data/ref/lot_index.json`, where the other loaders read their data; imported with `server-only` so it never reaches a client bundle)
    - _Requirements: 19.2, 19.8, 19.11_
  - [ ] 2.3 Implement the Lot_Index_Builder
    - `app/scripts/build-lot-index.ts` (tsx, offline, no `fetch(`): reads only the PLUTO_Extract and committed files; pure core `buildLotIndex(records)` returns `{ index, report }`; range expansion per Req 19.4; duplicates keep the lowest BBL with a non-zero year and set `conflict` when years differ; `approximate` only when the year is at or before 1950 and divisible by 5 (years after 1950 are exact); writes only `bbl, year, approximate, conflict, lat, lon`
    - Writes `data/ref/lot_index.json` with sorted keys and no timestamp, the report to `tests/results/tmp/lot-index-report.json` (input count, per-reason counts, Post_1950_Buildings, Approximate_Years); exits 1 and writes nothing above 4 MB. Add npm script `lot:build`, add the file to `app/scripts/copy-data.mjs`, commit the generated index
    - _Requirements: 19.2, 19.3, 19.4, 19.5, 19.6, 19.7, 19.9, 19.11_
  - [ ] 2.4 Write property test for Lot_Index totality
    - **Property 11: The Lot_Index build is total over its input** (required), `app/tests/lot/totality.property.test.ts`
    - **Validates: Requirements 19.4, 19.6**
  - [ ] 2.5 Write property test for Lot_Index determinism
    - **Property 12: The Lot_Index build is deterministic** (required), `app/tests/lot/determinism.property.test.ts`: shuffled record orders give byte-identical output
    - **Validates: Requirements 19.7**
  - [ ] 2.6 Write property test for the Lot_Index round trip
    - **Property 13: Lot_Index round trip** (required), `app/tests/lot/roundTrip.property.test.ts`
    - **Validates: Requirements 19.8**
  - [ ] 2.7 Write the committed Lot_Index example test
    - `app/tests/lot/committed.test.ts`: `74 EAST 7 STREET` → 1897, `92 EAST 7 STREET` → 2009, `331 EAST 6 STREET` → 2012; every entry has exactly the six fields; no entry with `approximate` true has a year after 1950; file ≤ 4 MB; no file under `app/src` imports `lot_index.json` outside `lib/lot`
    - _Requirements: 19.3, 19.9, 19.10, 19.11, 30.6_
  - [ ] 2.8 Implement the Manhattan_Tile_Bounds
    - `app/src/lib/tiles/bounds.ts`: `MANHATTAN_TILE_BOUNDS = [-74.028207, 40.693425, -73.895365, 40.886811]`, `PROXIED_ZOOM`, `tileExtent(z, x, y)`, `intersectsBounds(extent)`, and a pure `computeTileBounds(geojson)` (outline bbox grown 1,000 m per side)
    - _Requirements: 7.6, 8.3_
  - [ ] 2.9 Write the bounds recompute test
    - `app/tests/tiles/bounds.test.ts`: `computeTileBounds(manhattan.geojson)` equals the committed constants to 6 decimals; `tileExtent` round-trips known tiles
    - _Requirements: 7.6, 8.3_
  - [ ] 2.10 Checkpoint: data foundations
    - Run `npm --prefix app run lot:build` (offline) and check the report, then `bash scripts/regression-check.sh` (at most 42 s) and `bash scripts/e2e.sh`. No screen changes in this group; confirm the existing screenshots at 390 and 1440 px are unchanged. Ensure all tests pass, ask the user if questions arise.
    - _Requirements: 36.1, 36.2, 36.4_

- [ ] 3. Tile proxy
  - [ ] 3.1 Add the NYC network guard to the test setup
    - `app/tests/setup/noNycApi.ts` registered in `vitest.config.ts`: any `fetch` whose URL host is `api.nyc.gov` fails the test
    - _Requirements: 11.8, 34.4_
  - [ ] 3.2 Implement tile validation and the TMS URL
    - `app/src/lib/tiles/validate.ts` `validateTileRequest({ layer, z, x, y, searchKeys })` (Aerial_Layer allowlist, Canonical_Integer regex, z 11–18, x/y range, only `v`, bounds via `bounds.ts`)
    - `app/src/lib/tiles/tms.ts`: `UPSTREAM_ROOT`, `UPSTREAM_LAYER`, `tmsY`, `upstreamUrl(addr)` built only from the root, the layer string and the validated integers
    - _Requirements: 8.1, 8.2, 8.3, 8.4_
  - [ ] 3.3 Write property test for tile validation
    - **Property 4: The tile proxy accepts exactly the valid, in-bounds addresses and otherwise makes no upstream request** (required), `app/tests/tiles/validate.property.test.ts`; includes a fetch spy around the route handler recording zero upstream calls for every rejected tuple (completed once task 3.11 exists; the pure half first)
    - **Validates: Requirements 8.1, 8.2, 8.3**
  - [ ] 3.4 Write property test for the TMS conversion
    - **Property 5: TMS conversion is an involution and the upstream URL carries only validated integers** (required), `app/tests/tiles/tms.property.test.ts`
    - **Validates: Requirements 8.4**
  - [ ] 3.5 Implement the Tone_Map
    - `app/src/lib/tiles/tone.ts`: `TONE` constants (shadow `#2E241B` = `--sepia`, highlight `#F3EDE1` = `--paper`, per-layer levels, softness), a 256-entry Duotone LUT applied to the gray channel, the Muted_Tone per-pixel function, `toneVersion()` (8 hex), `toneTile(bytes, layer)` (256×256 JPEG, quality stepped down from 72 until ≤ 45 KB, `failOn: "none"`, no metadata kept); expose the pure per-pixel functions for tests. No grain, vignette or glow in tiles
    - _Requirements: 9.1, 9.2, 9.3, 9.4, 9.5, 9.9, 9.10, 12.8_
  - [ ] 3.6 Write property test for per-pixel toning
    - **Property 6: The tone map is a pure per-pixel function with no seam** (required), `app/tests/tiles/tonePure.property.test.ts`, including two generated tiles sharing pixel values
    - **Validates: Requirements 9.3**
  - [ ]* 3.7 Write property test for the Duotone line
    - **Property 7: Duotone output lies on the shadow→highlight line**, `app/tests/tiles/duotone.property.test.ts`
    - **Validates: Requirements 9.4**
  - [ ]* 3.8 Write property test for the Muted_Tone
    - **Property 8: The muted tone at most halves saturation**, `app/tests/tiles/muted.property.test.ts`
    - **Validates: Requirements 9.5**
  - [ ]* 3.9 Write property test for the toned tile size
    - **Property 9: A toned tile is a 256×256 JPEG within the size cap**, `app/tests/tiles/toneSize.property.test.ts` (≤ 20 runs)
    - **Validates: Requirements 9.1, 9.2**
  - [ ] 3.10 Implement the fallback tile, the tile log and the fixture tile reader
    - `app/src/lib/tiles/fallback.ts` (frozen transparent 256×256 PNG bytes, header builder per failure kind), `log.ts` (`logTile(code, { layer, z, status?, ms })` only), `fixtureTiles.ts` (reads `app/tests/fixtures/map-tiles/<layer>/<z>/<x>/<y>.jpg` and `manifest.json`, no network)
    - _Requirements: 10.1, 10.2, 10.3, 10.4, 10.5, 10.7, 11.1, 11.2_
  - [ ] 3.11 Implement the Tile_Proxy route
    - `app/src/app/api/tiles/[layer]/[z]/[x]/[y]/route.ts`, `runtime = "nodejs"`: GET and HEAD, 405 otherwise; validate before any fetch or sharp; 404 `{"error":"not_found"}` on rejects; `fixtureMode(env)`: `refused` → 503 + `fixture_refused`, `on` → Fixture_Tile_Set only (missing → Fallback_Tile + `tile_fixture_missing`); key unset → Fallback_Tile `no-store` + `tiles_unconfigured`; otherwise fetch `upstreamUrl` with `Ocp-Apim-Subscription-Key` only, 8 s `AbortController`, 1 MB streamed cap, the Fallback_Tile table of the design; cache headers by `v` against `toneVersion()`, each lifetime sent in `Cache-Control` `max-age` and `s-maxage` and in `CDN-Cache-Control` (Vercel caches at the CDN only with those); copy no upstream header; never an HTML page, stack trace or upstream body
    - _Requirements: 8.1, 8.2, 8.3, 8.5, 8.6, 9.6, 9.7, 9.9, 10.1, 10.2, 10.3, 10.4, 10.5, 10.6, 10.7, 11.1, 11.2, 11.3_
  - [ ] 3.12 Write property test for key secrecy
    - **Property 10: The key never leaves the server** (required), `app/tests/tiles/keySecrecy.property.test.ts`: mocked upstream (fail, 429, slow, oversize, throw, 200) that puts a generated key in its body, headers and error messages; no response header, body byte or captured log line contains the key
    - **Validates: Requirements 10.8**
  - [ ] 3.13 Write Tile_Proxy example tests
    - `app/tests/tiles/route.test.ts` with a mocked upstream: each failure of Req 10.1–10.5 (status, `Cache-Control` with `s-maxage`, `CDN-Cache-Control`, `X-Tile-Fallback`, log code), no retry on 429, 405, extra query key, fresh vs stale `v` headers (including `s-maxage` and `CDN-Cache-Control`), Fixture_Mode hit, miss and production refusal, no upstream header copied
    - _Requirements: 8.5, 9.6, 9.7, 9.9, 10.1, 10.2, 10.3, 10.4, 10.5, 10.6, 11.1, 11.2, 11.3, 34.3_
  - [ ] 3.14 Add `NYC_API_KEY` to `.env.example` and the build-output secret scan
    - `.env.example` and `app/.env.example` (if present): `NYC_API_KEY=` with a comment; never read `.env` (the guard hook blocks it)
    - `app/scripts/secret-scan.mjs`: grep `.next/static` (HTML, chunks, CSS, source maps) for the key value and `api.nyc.gov`; `scripts/e2e.sh` builds with `NYC_API_KEY=fake-nyc-key-DO-NOT-USE` and runs the scan; a Component_Test checks no committed file holds a `NYC_API_KEY=` value
    - _Requirements: 10.9, 10.10_
  - [ ] 3.15 Checkpoint: tile proxy
    - Run `bash scripts/regression-check.sh` (at most 42 s) and `bash scripts/e2e.sh` (with the secret scan). No visible screen yet; screenshots at 390 and 1440 px unchanged. Ensure all tests pass, ask the user if questions arise.
    - _Requirements: 36.1, 36.2, 36.4_

- [ ] 4. Fixture_Tile_Set recording and Hero_Image
  - [ ] 4.1 Implement the camera math
    - `app/src/lib/map/camera.ts` (pure): `HOME_CAMERA` per Viewport class (Manhattan south of 110th St, both Demo_Areas in view), `landingCamera(bbox, pin, viewport, padding)` clamped to 16–18, north-up, and `tilesForCamera(camera, viewport, zooms)` returning the XYZ set in view
    - _Requirements: 17.6, 11.4_
  - [ ]* 4.2 Write unit tests for the camera math
    - Pin inside the visible area right of the 424 px Panel and above the `half` sheet; zoom clamp; Home_Camera frames both Demo_Areas at both Viewports
    - _Requirements: 17.6_
  - [ ] 4.3 Implement the Tile_Recorder with a dry mode
    - `app/scripts/record-tiles.ts`: computes the set of Req 11.4 from `camera.ts` (Home_Camera; East Village around 74 E 7th St and 331 E 6th St; San Juan Hill Frame_Box; 200 W 63rd St) for `1951`/`today`, plus `1924` landing tiles; `--dry` writes the plan to `tests/results/tmp/tile-plan.json` with no network; real mode reads `NYC_API_KEY` from the environment only and writes raw JPEGs, `manifest.json` (addresses, sizes, SHA-256, sorted, no timestamp) and the CC BY 4.0 `README.md`; exits 1 and writes nothing above 900 tiles or 12 MB; never writes the key
    - _Requirements: 11.4, 11.5, 11.6_
  - [ ] 4.4 COORDINATOR STEP (approved): record the Fixture_Tile_Set
    - Approved, and run by the coordinator, not by the executing session, so that `NYC_API_KEY` never enters an agent session: a free download from the NYC GeoServer (`npx tsx app/scripts/record-tiles.ts`). The executing session stops here, after task 4.3's `--dry` plan, and reports the plan (tile count, estimated size). Once the coordinator has run it and committed the tiles, the next session checks the dry plan matches `app/tests/fixtures/map-tiles/manifest.json`. No test runs this script
    - _Requirements: 11.4, 11.5, 11.6, 36.4_
  - [ ] 4.5 Write the Fixture_Tile_Set hygiene test
    - `app/tests/tiles/fixtureSet.test.ts`: every file is in `manifest.json` with a matching SHA-256; ≤ 900 tiles and ≤ 12 MB; no file under `app/tests/fixtures/` contains `Ocp-Apim` or the value of `NYC_API_KEY` when set; the set covers every address of the dry plan
    - _Requirements: 11.4, 11.5, 11.7_
  - [ ] 4.6 Implement the Hero_Builder
    - `app/scripts/build-hero.ts` (offline): stitch the Home_Camera `1951` tiles, tone with `toneTile`'s per-pixel function, crop to desktop 1600×1000 and mobile 780×1688, write AVIF (≤ 70/45 KB) and WebP (≤ 110/70 KB) to `app/public/map-hero/`, byte-identical across runs; fail with a clear message if a cap cannot be met at minimum quality. npm script `hero:build`; commit the images
    - _Requirements: 29.1, 29.2_
  - [ ]* 4.7 Write the Hero_Builder determinism test
    - Run the builder core twice in memory and compare bytes; check sizes and dimensions of the committed files
    - _Requirements: 29.1, 29.2_
  - [ ] 4.8 Checkpoint: tiles and hero
    - Run `npm --prefix app run hero:build`, `bash scripts/regression-check.sh` (at most 42 s) and `bash scripts/e2e.sh`. Open the four Hero_Image files and one toned fixture tile per layer at both sizes once. Ensure all tests pass, ask the user if questions arise.
    - _Requirements: 36.1, 36.2, 36.4_

- [ ] 5. Map island, style and overlays
  - [ ] 5.1 Add MapLibre and the style builder
    - Add `maplibre-gl` `6.18.0` (exact, no range) to `app/package.json` dependencies and write the code against the 6.18.0 typings in `node_modules`, not against memory of 5.x; confirm its gzip size fits the 300 KB Map_Chunk_Budget before accepting it. If 6.18.0 exceeds the budget or blocks a required feature, fall back to `5.24.1` (exact) and report why
    - `app/src/lib/map/style.ts` `buildStyle({ then, toneVersion })`: version 8, no `glyphs`, no `sprite`; raster sources `/api/tiles/<layer>/{z}/{x}/{y}?v=<Tone_Version>` with `minzoom 11`, `maxzoom 18`, `bounds` = Manhattan_Tile_Bounds; GeoJSON sources and line/fill/circle layers for outlines, pin halo and Vanished_Segment; no symbol layers
    - _Requirements: 7.1, 7.2, 7.3, 7.6, 7.7, 9.8_
  - [ ] 5.2 Implement the MapController and Map_Intent detection
    - `app/src/lib/map/controller.ts` (observable per the design's `MapController` interface) and `intent.ts` (`onFirstMapIntent(el, cb)`: pointer down/move, wheel, touch start over the map, focus/input in the search field, any key, submit)
    - _Requirements: 17.12, 29.5_
  - [ ] 5.3 Build the MapShell and MapBackdrop
    - `components/map/MapShell.tsx` (server: brand line, Panel slot, backdrop, island mount), `MapBackdrop.tsx` (Hero_Image `<picture>` with a 900 px media condition, explicit `width`/`height`, `fetchpriority="high"`, `object-fit: cover` on the Home_Camera centre; `--ink` ground with `Grain` for record and exhibition), film grain at 3–5% and vignette with no pointer events; tokens only
    - _Requirements: 12.1, 12.3, 12.8, 14.1, 29.3_
  - [ ] 5.4 Build the MapIsland
    - `components/map/MapIsland.tsx` (`"use client"`), loaded through `next/dynamic(..., { ssr: false })` as the `map-island` chunk: one MapLibre `Map` (`dragRotate: false`, touch rotation disabled, `pitchWithRotate: false`, `maxPitch: 0`, `renderWorldCopies: false`, `maxBounds`, zoom 11–19.5); cross-fade over 300 ms on the first frame with Then_Layer tiles; tile develop 300–600 ms; Lamp_Glow on the Pin via CSS variables; `ZoomButtons` ("Zoom in"/"Zoom out", ≥ 44×44 px); `MapNotice` for ≥ half Fallback_Tiles (pure `fallbackShare(tiles)` reading `X-Tile-Fallback`) and for chunk or WebGL failure ("…is below" / "…is in the panel"); a map failure never touches the Panel
    - _Requirements: 7.4, 7.5, 7.6, 12.4, 12.6, 14.2, 14.3, 14.4, 14.5, 14.6_
  - [ ] 5.5 Draw the overlays and DOM labels
    - `components/map/overlays/*` and `app/src/lib/map/labels.ts`: District_Overlay by zoom (< 14, 14–16, ≥ 16), District_Label at the interior point or along the longest in-view edge rotated −90…90°, Pin and Estimated_Pin, Pin_Tag text per the Glossary, up to 6 Map_Street_Labels from the Sides along today's lines in `public/map` tiles with "today: …" for Alias_Table pairs, Vanished_Segment with its Vanished_Label; DOM text in the Data_Font projected with `map.project()`, collision rules reused from `lib/ui/mapLabels.ts`; null geometry draws nothing; several districts draw every outline with no selectable control; no person value or race
    - _Requirements: 13.1, 13.2, 13.3, 13.4, 13.5, 13.6, 13.7, 13.8, 13.9, 13.10, 13.11, 13.12, 13.13_
  - [ ]* 5.6 Write unit tests for label placement
    - Rotation stays in −90…90°, at most 6 street labels, no overlap with Pin, Pin_Tag or District_Labels, Pin_Tag text for found, other and estimated cases
    - _Requirements: 13.3, 13.6, 13.7, 13.8_
  - [ ]* 5.7 Write unit tests for the style and the map notices
    - `buildStyle` has no `glyphs`, `sprite` or symbol layer and only own-origin URLs with `v`; `fallbackShare` threshold at exactly half; notice texts
    - _Requirements: 7.2, 7.3, 9.8, 14.4, 14.5_
  - [ ] 5.8 Add the map rules to the Budget_Check
    - `app/scripts/budget-check.mjs`: fail when a first-load chunk of `/`, `/record/[city]/[slug]` or `/erased/[hood]` contains MapLibre code or exceeds 170 KB gzip; measure the `map-island` chunk separately (≤ 300 KB JS, ≤ 12 KB CSS gzip)
    - _Requirements: 7.4, 29.6, 29.7_
  - [ ] 5.9 Mount the MapShell on `/`
    - `app/src/app/page.tsx` renders `<MapShell screen="home">` with the existing Home content in the Panel slot for now; the island loads on the first Map_Intent; add `map-home-hero` and `map-home-live` (world `main`, actions: press a key, wait for the first live frame) to `app/e2e/screens.json`
    - _Requirements: 12.1, 14.1, 29.5_
  - [ ] 5.10 Checkpoint: map island
    - Run `bash scripts/regression-check.sh` (at most 42 s) and `bash scripts/e2e.sh`; review `map-home-hero` and `map-home-live` at 390 and 1440 px once (toned 1951 aerial, grain, vignette, no request off the local server). Ensure all tests pass, ask the user if questions arise.
    - _Requirements: 36.1, 36.2, 36.4_

- [ ] 6. Map_Home, search on the map and the record panel
  - [ ] 6.1 Build the Panel, Home_Card and Map_Search_Field
    - `components/map/Panel.tsx` (424 px opaque `--ink` column ≥ 900 px, no backdrop blur, internal scroll, search pinned; below 900 px a plain stacked panel until group 10), `HomeCard.tsx` (h1, lede, Try_Chip `74 E 7th St, Manhattan`, San Juan Hill door with one sourced Exhibition_Text sentence, How_It_Works link; no Boston chip, door or Suggestion), `MapSearchField.tsx` wrapping `Combobox` with Manhattan-only Suggestions, `<house> <street>, Manhattan` with the city in a lighter weight, split on the last comma (default `Manhattan`), Boston Coverage_Alias/ZIP navigates to the Boston Record_URL, inline empty error with `aria-describedby`, button "Search 1950", no keystroke sent to a server
    - _Requirements: 12.7, 15.1, 15.2, 15.3, 15.4, 16.1, 16.2, 16.3, 16.4, 16.5, 16.6, 16.7, 18.9_
  - [ ]* 6.2 Write component tests for the Map_Search_Field and Home_Card
    - Manhattan-only list, comma split, Boston navigation, empty error, Try_Chip focus move, fetch called only with the static suggest paths
    - _Requirements: 15.3, 15.4, 16.1, 16.3, 16.4, 16.5, 16.7_
  - [ ] 6.3 Run the Search on the map
    - Host the reused `SearchApp` in the Panel: Reading_Screen in place of the Home_Card; on a Resolve_Response with a position, `controller.flyTo(landingCamera(...))` 1.6 s with the `--ease` bezier and `essential: true` (instant `jumpTo` under reduced motion); overlays fade in 500 ms, then Pin and Pin_Tag 0.6→1 over 300 ms; no position → fit candidate outlines; outcome routing per Req 17.7–17.9 (Searched_Districts_Map replaced by on-map overlays); cancel keeps the camera and field text and clears overlays; a Search from a record flies from the current camera; polite live region "Map moved to {address}, district {ED}" once; back navigation to `/` shows the Home_Card and clears Pin and overlays
    - _Requirements: 15.7, 17.1, 17.2, 17.3, 17.4, 17.5, 17.6, 17.7, 17.8, 17.9, 17.10, 17.11, 17.13_
  - [ ] 6.4 Write property test that no search-flow state renders a choice control
    - **Property 18: No search-flow state renders a choice control other than the Map_Controls** (required); update the experience Property 16 test in `app/tests/ui/answer.test.tsx` to exclude Map_Controls by role and accessible name and still fail on any other radio group, select, button list or selectable outline
    - **Validates: Requirements 17.12, 33.4**
  - [ ] 6.5 Build the Record_Panel
    - `components/map/RecordPanel.tsx`: Panel_Eyebrow (`SHEET`/`SHEETS`/`IMAGE`), Summary_Heading and `addressPhrase()` in `lib/ui/summary.ts`, the fixed sub line, a slot for the Post_1950_Notice, Household_Groups reusing `HouseholdGroup`/`PersonRow`/`EvidenceFigure` (`L{n}`, `Surname, Given`, meta line), Line_Accounting statements, Callback_Note, facts list (ED, Sides, sheet and line ranges, `date_started`, year-built slot), Enumerator_Foot with Header_Crop, Report_Link; `PersonDisclosure.tsx` after four rows, all rows in server markup, focus to the first revealed row; `--paper`/`--smoke` text; no Then_And_Now_Map; every experience Req 8, 10, 11 content rule kept
    - _Requirements: 18.1, 18.2, 18.3, 18.4, 18.5, 18.6, 18.7, 18.8, 18.10, 18.11, 30.1, 30.4, 30.7_
  - [ ]* 6.6 Write property test for the Summary_Heading and Address_Phrase
    - **Property 15: The Summary_Heading and Address_Phrase follow their rules**
    - **Validates: Requirements 18.2**
  - [ ] 6.7 Write Record_Panel example tests
    - Summary_Heading ("Ten people lived at 74 East 7th Street.", "One person…", 21 as digits, `found_unconfirmed` text), Address_Phrase leaves unlisted tokens unchanged, Person_Disclosure (`aria-expanded`, focus move, all rows in SSR markup), eyebrow plural and `IMAGE` forms
    - _Requirements: 18.2, 18.3, 18.5, 18.6, 34.3_
  - [ ] 6.8 Retire the reading-room Home
    - `page.tsx` renders only `<MapShell screen="home">` with `HomeCard`, statically prerendered with the Fixture_Mode badge decided at build time; after a grep confirms no other screen uses them, delete `components/HomePrint`, `components/Door` (Door_Card pair), `components/HeroIntro`, `components/HomeSearch`, the Lamp_Vignette Home styles in `page.module.css`, `app/scripts/build-home-print.ts`, its public files and their tests; the not covered screen shows only the Manhattan Try_Chip; set the Home floors of `app/scripts/lighthouse-check.mjs` to Req 29.8 (performance ≥ 98, others 100, LCP < 1.8 s, CLS 0)
    - _Requirements: 15.5, 15.6, 25.4, 29.8, 33.3_
  - [ ] 6.9 Add the search flow to the E2E_Suite and screenshots
    - `app/e2e/flows.spec.ts`: search 74 E 7th St → Flight → Landing_Camera with the 31-533 overlay and Pin → "Ten people lived at 74 East 7th Street." at both Viewports; `screens.json`: `map-home-suggestions`, `map-reading-scanning`, `map-reading-flight` (animations paused), `map-record-found`, `map-record-disclosed`; remove the old Home entries
    - _Requirements: 35.1, 35.7_
  - [ ] 6.10 Checkpoint: Map_Home and the record panel
    - Run `bash scripts/regression-check.sh` (at most 42 s) and `bash scripts/e2e.sh`; review the group's screenshots at 390 and 1440 px once. Ensure all tests pass, ask the user if questions arise.
    - _Requirements: 36.1, 36.2, 36.4_

- [ ] 7. Record_URL direct load and share card
  - [ ] 7.1 Serve Manhattan Record_URLs as Map_Records
    - `app/src/app/record/[city]/[slug]/page.tsx`: Manhattan → `<MapShell screen="record">` with the server-rendered Record_Panel from `cachedRecord`, the initial Landing_Camera and overlay passed to the island (no Flight; overlay and Pin after the first frame); the Map_Chunk loads after the Panel's LCP (`requestIdleCallback`, fallback `load`+rAF); a record that cannot be server-rendered shows the heading on the server, runs the experience Req 5.10 Search in the Panel and flies on the Resolve_Response; Boston keeps `<SearchApp mode="record">` on the Record_Surface with the Then_And_Now_Map
    - _Requirements: 23.1, 23.2, 23.3, 23.5, 23.6, 25.2, 29.5_
  - [ ] 7.2 Write the metadata and share card test
    - In `app/tests/ui/cachedRecord.test.ts` (or a new file): Record_URL format, Open Graph/Twitter metadata and Share_Card URL unchanged for the Manhattan Map_Record
    - _Requirements: 23.4_
  - [ ]* 7.3 Write the hydration request test
    - A component test of the Map_Record client with a fetch spy: no resolve, lookup, scan or read request on hydrate of a Server_Rendered_Record
    - _Requirements: 23.1_
  - [ ] 7.4 Add the direct-load flow and screenshot
    - `flows.spec.ts`: Direct_Load of `/record/manhattan/74-E-7th-St` with no resolve/lookup/scan/read request and no Flight at both Viewports; `screens.json`: `map-record-found-direct`
    - _Requirements: 35.1, 35.7_
  - [ ] 7.5 Checkpoint: Record_URLs on the map
    - Run `bash scripts/regression-check.sh` (at most 42 s) and `bash scripts/e2e.sh`; review `map-record-found-direct` and a Boston `record-found` at 390 and 1440 px once. Ensure all tests pass, ask the user if questions arise.
    - _Requirements: 36.1, 36.2, 36.4_

- [ ] 8. Year built in the panel
  - [ ] 8.1 Implement the post-1950 decision and texts
    - `app/src/lib/lot/postNotice.ts`: `isPost1950(m)` (year > 1950 and not conflict), `postNotice(m, kind, n, count)` (always the exact year, record vs not-found follow-on), `factsYearLine(m)` ("built"/"about", only for 1–1950 without conflict)
    - _Requirements: 20.3, 20.4, 20.5, 20.6_
  - [ ] 8.2 Write property test for the after-1950 rule
    - **Property 14: The Post_1950_Notice shows if and only if the building is after 1950** (required), `app/tests/lot/post1950.property.test.ts`, years including 1950, 1951, Approximate_Years and conflicts
    - **Validates: Requirements 20.3, 20.4**
  - [ ] 8.3 Write Post_1950_Notice example tests
    - Record and not-found texts with the exact year (including a post-1950 year divisible by 5, e.g. 1965, which never reads "about" or "around"); conflict and no match give no text; facts line for 1897 and an approximate 1910
    - _Requirements: 20.3, 20.5, 20.6, 34.3_
  - [ ] 8.4 Implement the Lot_Route
    - `app/src/app/api/lot/route.ts` (Node): `GET ?house=&street=` → `{ year, approximate, conflict }` or `{ "lot": null }`, 400 for missing or overlong params (house > 12, street > 80), `Cache-Control: public, max-age=86400`, no network, no model, no person value; tests in `app/tests/lot/route.test.ts`
    - _Requirements: 20.1, 30.6, 34.3_
  - [ ] 8.5 Show the year built on the map surfaces
    - The Post_1950_Notice is the first sentence of the Record_Panel, Not_Found_Answer and Partial_Answer; the server-rendered record reads `lotMatch` directly (no client request); the client asks `/api/lot` after a Search; the facts line under Req 20.6; Then_Layer stays `1951`; Pin at the lot centroid when within 150 m of `map_position` for a 1–1950 match; text link "See this lot in 1940 at the Municipal Archives" from the BBL, nothing embedded or proxied
    - _Requirements: 18.7, 20.2, 20.7, 20.8, 20.9, 27.1, 31.5_
  - [ ] 8.6 Add the `post_1950` Fixture_Scenario
    - `app/tests/fixtures/ui/scenarios.json`: `post_1950` for 331 E 6th St, Manhattan, resolving to ED 31-533 from committed resolver data and the recording, no invented Person_Record
    - If `tests/fixtures/geocode_cache.json` has no entry for 331 E 6th St (it had none when this plan was written), adding it needs one free Census geocoder lookup through `app/scripts/refresh-geocode-cache.ts`. That lookup is approved and the coordinator runs the refresh; the executing session does not run it, and stops and reports if the entry is still missing
    - Confirm the Fixture_Tile_Set covers its Landing_Camera (task 4.5's dry-plan check)
    - _Requirements: 35.8_
  - [ ] 8.7 Add the post-1950 flow and screenshot
    - `flows.spec.ts`: the `post_1950` scenario shows "This building went up in 2012, after the census." first at both Viewports; `screens.json`: `map-record-post1950`
    - _Requirements: 35.1, 35.7_
  - [ ] 8.8 Checkpoint: year built
    - Run `bash scripts/regression-check.sh` (at most 42 s) and `bash scripts/e2e.sh`; review `map-record-post1950` and `map-record-found` (facts line "built 1897") at 390 and 1440 px once. Ensure all tests pass, ask the user if questions arise.
    - _Requirements: 36.1, 36.2, 36.4_

- [ ] 9. Then and now, and the year switch
  - [ ] 9.1 Implement the Divider arithmetic
    - `app/src/lib/map/divider.ts` (pure): `thenWidth(p, width)`, `clipInset(p)`, `stepDivider(p, key)` (±2, ±10, Home 0, End 100, clamped)
    - _Requirements: 21.4, 21.8_
  - [ ] 9.2 Write property test for the Divider width
    - **Property 16: The Divider width is proportional and monotonic** (required), `app/tests/map/divider.property.test.ts`
    - **Validates: Requirements 21.8**
  - [ ] 9.3 Add the second map and the Compare_Slider
    - `MapIsland`: two synced instances (bottom `today`, top Then_Layer clipped by `clip-path` from `clipInset`), camera sync with a `syncing` guard, overlays drawn once from the bottom map's projection; `components/map/CompareSlider.tsx` (role `slider`, name, values, `aria-valuetext`, keys via `stepDivider`, pointer and touch drag, 44×44 handle, Layer_Tags to 100 and 0), start 78 (50 on the exhibition), appears only after the engine loads, no layout space, no transition
    - _Requirements: 12.2, 13.10, 21.1, 21.2, 21.3, 21.4, 21.5, 21.6, 21.7, 21.9, 21.10_
  - [ ]* 9.4 Write the camera-sync unit test
    - With a stub engine: a move on one map copies centre and zoom to the other once, with no feedback loop
    - _Requirements: 21.2_
  - [ ] 9.5 Build the Year_Switch
    - `components/map/YearSwitch.tsx`: fieldset "Aerial year", three native radios `1924`/`1951`/`TODAY`, `--lamp` underline, default `1951` each load, kept in the MapController across Searches in a tab, no storage, cookie or URL; `TODAY` hides the slider and removes it from the focus order; no Search or Panel change
    - _Requirements: 22.1, 22.2, 22.3, 22.4, 22.5, 22.7, 30.5_
  - [ ] 9.6 Write Compare_Slider and Year_Switch example tests
    - Slider keys and clamps, ARIA values, Layer_Tags; Year_Switch arrow keys, default, `TODAY` removes the slider, no `Storage.prototype.setItem` or `document.cookie` write
    - _Requirements: 21.3, 21.4, 21.6, 22.1, 22.3, 22.5, 34.3_
  - [ ] 9.7 Add the slider and year flows and screenshots
    - `flows.spec.ts`: slider by keyboard, pointer drag and Layer_Tags; Year_Switch to `1924` and `TODAY`; a camera-sync check of a point on the Divider within 1 px; `screens.json`: `map-slider-30`, `map-year-1924`, `map-year-today`
    - _Requirements: 21.2, 35.1, 35.7_
  - [ ] 9.8 Checkpoint: then and now
    - Run `bash scripts/regression-check.sh` (at most 42 s) and `bash scripts/e2e.sh` (Map_Chunk still within budget with two instances); review the group's screenshots at 390 and 1440 px once. Ensure all tests pass, ask the user if questions arise.
    - _Requirements: 36.1, 36.2, 36.4_

- [ ] 10. Mobile bottom sheet
  - [ ] 10.1 Implement the sheet logic
    - `app/src/lib/map/sheet.ts` (pure): heights per Sheet_State (132 px, 50svh, 100svh − 72 px), `settle(offset, velocity)` (nearest, or next on a flick > 0.5 px/ms), `stepSheet(state, key)`, start state per screen
    - _Requirements: 26.3, 26.4, 26.5_
  - [ ] 10.2 Build the Bottom_Sheet
    - `components/map/BottomSheet.tsx` used by `Panel` below 900 px: handle "Show more"/"Show less", `aria-expanded` only in `full`, pointer/touch drag, transform-only 300 ms `--ease` (instant under reduced motion), `half` on Search start; Map_Search_Field floating at the top, Year_Switch below right; map padding updated so the Pin stays above the sheet; slider spans the area above the sheet; Attribution_Line at the sheet foot in `full`, above the sheet edge otherwise
    - _Requirements: 26.1, 26.2, 26.3, 26.4, 26.5, 26.6, 26.7, 26.8, 26.9, 17.6_
  - [ ] 10.3 Write Bottom_Sheet example tests
    - Keys, Enter/Space cycle, settle and flick, handle name and `aria-expanded`, start states
    - _Requirements: 26.2, 26.3, 26.4, 26.5, 34.3_
  - [ ] 10.4 Add the sheet flows and screenshots
    - `flows.spec.ts` at 390 px: touch drag and keyboard; `screens.json` (390 only): `map-sheet-peek`, `map-sheet-half`, `map-sheet-full`
    - _Requirements: 35.1, 35.7_
  - [ ] 10.5 Checkpoint: bottom sheet
    - Run `bash scripts/regression-check.sh` (at most 42 s) and `bash scripts/e2e.sh`; review the sheet screenshots at 390 px and the desktop Panel at 1440 px once. Ensure all tests pass, ask the user if questions arise.
    - _Requirements: 36.1, 36.2, 36.4_

- [ ] 11. San Juan Hill on the map
  - [ ] 11.1 Serve San Juan Hill as the Map_Exhibition
    - `app/src/app/erased/[hood]/page.tsx`: `san-juan-hill` → `<MapShell screen="exhibition">` framed on the Frame_Box of the 20 Showcase_EDs (31-323 to 31-345) with their overlays, static camera, slider at 50; the Panel reuses `ExhibitionView`/`loadStreetIndex` (text, footnotes, "Further reading", Street_Index with Record_URL links to Map_Records); no Lamp_Glow, vignette, tile fade or Flight; no person on map or Panel; no model call or network
    - _Requirements: 24.1, 24.2, 24.3, 24.4, 24.7, 24.8_
  - [ ] 11.2 Draw Exhibition_Markers only from cached data
    - Markers for Street_Index entries with a Record_URL and a position from the Geocode_Cache or the offline Position_Estimate: house number only, links named "{house number} {street}, record", keyboard order = Street_Index order; while no cached Page_Scan exists for the Showcase_EDs, show the experience Req 18.6 statement and no marker
    - PAID STEP, NOT APPROVED (the owner decides later): markers appear only after the San Juan Hill pre-read (`app/scripts/preread-showcase.ts`, Anthropic API). The executing agent must not run it; build without markers on the current cache, and test the markers with a stubbed scan set
    - _Requirements: 24.4, 24.5, 24.6, 27.8_
  - [ ] 11.3 Write Map_Exhibition component tests
    - No markers and the Req 18.6 statement with no cached scans; markers in Street_Index order with a stubbed cache; no person value rendered
    - _Requirements: 24.5, 24.6, 24.7_
  - [ ] 11.4 Keep Boston unfeatured
    - `/erased/west-end` keeps its layout and is linked from no Map_App screen; How_It_Works states the map covers Manhattan and Boston records remain at their own pages; a test greps the Map_App components for `/erased/west-end` links
    - _Requirements: 25.1, 25.2, 25.3_
  - [ ] 11.5 Add the exhibition flow and screenshot
    - `flows.spec.ts`: the Map_Exhibition with its Street_Index at both Viewports; `screens.json`: `map-exhibition-san-juan-hill`
    - _Requirements: 35.1, 35.7_
  - [ ] 11.6 Checkpoint: San Juan Hill
    - Run `bash scripts/regression-check.sh` (at most 42 s) and `bash scripts/e2e.sh`; review `map-exhibition-san-juan-hill` and the unchanged West End page at 390 and 1440 px once, checking the plain historical framing. Ensure all tests pass, ask the user if questions arise.
    - _Requirements: 36.1, 36.2, 36.4_

- [ ] 12. Accessibility, reduced motion and attribution
  - [ ] 12.1 Make the Panel the accessible truth
    - Map_View region named "Aerial map of {district or Manhattan}, {years in view}" with a visually hidden description; Panel text for address, EDs with Sides, estimated position sentence, Vanished_Label, aerial years; "Skip to the record"/"Skip to the panel" to the Panel `h1`; focus order of Req 27.3 (canvas arrows pan, `+`/`-` zoom); `--lamp` focus ring ≥ 3:1 on every map control and marker; chip and halo contrast checks
    - _Requirements: 13.11, 27.1, 27.2, 27.3, 27.4, 27.5, 27.6_
  - [ ] 12.2 Apply reduced motion across the map
    - Under `prefers-reduced-motion: reduce`: `jumpTo`, no inertia, tiles/overlays/Pin/live map shown at once, sheet settles at once; `--ease` drives the Flight, cross-fade, develop, entrances and sheet; no flicker; nothing conveyed only by motion
    - _Requirements: 28.1, 28.2, 28.3, 28.4_
  - [ ] 12.3 Add the Attribution_Line and credits
    - `components/map/AttributionLine.tsx`: bottom right (above the sheet on mobile), Data_Font label size, ≥ 4.5:1, years in view from the MapController, "CC BY 4.0" and "NYC PLUTO" links with descriptive names; hero attribution before the engine loads; How_It_Works credits the 1924/1951/2024 aerials, NYC PLUTO 26v3, MapLibre GL JS (licence) and the experience Req 19.3 sources, with the plain year-built explanation; footer credits, Report_Link and How_It_Works link at the Panel/sheet foot
    - _Requirements: 12.5, 22.6, 31.1, 31.2, 31.3, 31.4, 31.6_
  - [ ]* 12.4 Write attribution and accessibility component tests
    - Attribution text per year view, link names, region name per screen, skip link target, focus order of the Map_App controls
    - _Requirements: 22.6, 27.2, 27.3, 27.4, 31.2_
  - [ ] 12.5 Add axe and reduced-motion checks to the E2E_Suite
    - axe on every Map_App screen and state of the Screenshot_Set at both Viewports with zero violations; under reduced motion the camera reaches the Landing_Camera within one frame of the Resolve_Response and no tile fade runs
    - _Requirements: 27.7, 35.4_
  - [ ] 12.6 Checkpoint: accessibility and attribution
    - Run `bash scripts/regression-check.sh` (at most 42 s) and `bash scripts/e2e.sh`; review the attribution and focus rings on `map-record-found` and `map-year-1924` at 390 and 1440 px once. Ensure all tests pass, ask the user if questions arise.
    - _Requirements: 36.1, 36.2, 36.4_

- [ ] 13. Performance budgets and Lighthouse
  - [ ] 13.1 Implement the hero alignment arithmetic
    - `app/src/lib/map/heroAlign.ts` (pure): screen position of a ground point in the `object-fit: cover` Hero_Image and at the Home_Camera in the live map; two committed reference points in `camera.ts`
    - _Requirements: 29.4_
  - [ ] 13.2 Write property test for hero alignment
    - **Property 17: The Hero_Image and the live map align** (required), `app/tests/map/heroAlign.property.test.ts`, generated viewport sizes at both breakpoints, within 2 px
    - **Validates: Requirements 29.4**
  - [ ] 13.3 Add the performance checks to the E2E_Suite
    - `app/e2e/measurements.spec.ts`: the two reference points align within 2 px in the browser; Map_Home requests no `map-island` file before the first Map_Intent and the Map_Record only after LCP; no Tile_Proxy response is 404; CLS exactly 0 on Map_Home, the Map_Record and the Map_Exhibition, measured as the sum of `layout-shift` entries from a `PerformanceObserver`, reporting the shifting element when above 0 (never loosen the floor); first-Map_Intent-to-first-live-frame ≤ 1.5 s at 1440×900
    - _Requirements: 29.4, 29.5, 29.12, 29.13, 35.5_
  - [ ] 13.4 Add the Map_Lighthouse_Pages to the Lighthouse_Check
    - `app/scripts/lighthouse-check.mjs`: Map_Home (Req 29.8), cached `found` Map_Record (≥ 94 performance, ≥ 95 others, LCP < 3.2 s, CLS 0), Map_Exhibition (≥ 90, ≥ 95, CLS 0); print Total Blocking Time and Map_Chunk main-thread time per page; save the reports
    - _Requirements: 29.8, 29.9, 29.10, 29.11_
  - [ ] 13.5 Checkpoint: performance
    - Run `bash scripts/regression-check.sh` (at most 42 s) and `bash scripts/e2e.sh`; read the printed scores, TBT and Map_Chunk times; review `map-home-hero` against `map-home-live` at 390 and 1440 px once for alignment. Ensure all tests pass, ask the user if questions arise.
    - _Requirements: 36.1, 36.2, 36.4_

- [ ] 14. census-mcp `get_year_built` and cross-spec notes
  - [ ] 14.1 Add the `get_year_built` Read_Only_Tool
    - `app/mcp/tools.ts` and `server.ts`: inputs `house_number`, `street`; returns `{ bbl, year, approximate, conflict }` from the committed Lot_Index via `lotMatch`, or a text result that no lot matches; Tool_Error naming the field for missing or overlong input; no network, file write or model call
    - _Requirements: 32.1, 32.2_
  - [ ] 14.2 Write the `get_year_built` tests
    - `app/tests/mcp/getYearBuilt.test.ts`: 74 E 7th St → 1897, 92 E 7th St → 2009, 331 E 6th St → 2012, a no-lot address, field errors; `protocol.test.ts` and `registration.test.ts` list five Tools
    - _Requirements: 32.4_
  - [ ] 14.3 Add `get_year_built` to the MCP auto-approve lists (coordinator)
    - `.kiro/settings/mcp.json`: add `get_year_built` to each registration's `autoApprove`; leave the Evidence_Auditor agent's four tools unchanged. The coordinator makes this edit; the executing session does not touch `.kiro/settings`
    - _Requirements: 32.3_
  - [ ] 14.4 Write the amendment notes in the other specs
    - `.kiro/specs/experience/requirements.md`: "Amended by nyc-map" notes at every point of Req 33.1, including the Choice_Control definition and Property 16 in `experience/design.md`; `.kiro/specs/census-mcp/requirements.md` Req 1.3 and 9.2 (fifth tool); `.kiro/specs/page-reader/requirements.md` Req 25 (`also_on`); run `validate_spec_format` on each edited file
    - _Requirements: 33.1, 33.2, 33.4_
  - [ ] 14.5 Checkpoint: MCP and specs
    - Run `bash scripts/regression-check.sh` (at most 42 s) and `bash scripts/e2e.sh`; no screen changes, so confirm the screenshots at 390 and 1440 px are unchanged. Ensure all tests pass, ask the user if questions arise.
    - _Requirements: 36.1, 36.2, 36.4_

- [ ] 15. Final E2E and screenshot pass
  - [ ] 15.1 Complete the state and outage flows
    - `app/e2e/scenarios.spec.ts` on Map_Home at both Viewports: `not_found_nearby`, `partial`, `erased_w63`, `not_placed`, `not_covered`, each Service_State and the Offline demo, each with `assertNoChoiceControl`; one flow replaces Tile_Proxy responses with Fallback_Tiles by `page.route` and asserts the Map_Notice and an unchanged Record_Panel; every flow fails on a request off the local server
    - _Requirements: 14.4, 35.2, 35.3, 35.6_
  - [ ] 15.2 Complete the Screenshot_Set
    - `screens.json` holds every name of Req 35.7 (`map-not-found-nearby`, `map-partial`, `map-erased-w63`, `map-tiles-down` added here) at 390 and 1440 px, sheet states at 390 only
    - _Requirements: 35.7_
  - [ ] 15.3 Write the privacy sweep tests
    - Component tests over the Map_App: no race text in any label, `alt`, `aria-label`, description, Map_Notice or log field; no storage or cookie write of address, result, camera or Divider; suppressed lines withheld in the Record_Panel; Report_Link on every Record_Panel, Not_Found_Answer and Partial_Answer; no new page-derived image route under `app/src/app/api`
    - _Requirements: 30.1, 30.2, 30.3, 30.4, 30.5, 30.7_
  - [ ] 15.4 Final checkpoint: full E2E and screenshot review
    - Run `.venv/bin/pytest -q`, `bash scripts/regression-check.sh` (at most 42 s; this feature's tests add at most 5 s after group 1) and `bash scripts/e2e.sh`; review the whole Screenshot_Set once at 390 and 1440 px. No Anthropic or NYC API call. Ensure all tests pass, ask the user if questions arise.
    - _Requirements: 6.4, 36.1, 36.2, 36.3, 36.4_

## Notes

- Tasks marked with `*` are optional and can be skipped for a faster MVP. Required property tests: Properties 1, 2, 4, 5, 6, 10, 11, 12, 13, 14, 16, 17 and 18 (tasks 1.2, 1.5, 3.3, 3.4, 3.6, 3.12, 2.4, 2.5, 2.6, 8.2, 9.2, 13.2, 6.4). Required example tests: 1.3, 1.7, 1.9, 1.14, 2.7, 2.9, 3.13, 4.5, 6.7, 7.2, 8.3, 9.6, 10.3, 14.2, 15.3, and every E2E task.
- Gated steps: task 4.4 (Tile_Recorder, free keyed NYC download) and task 8.6 (one free Census geocoder lookup, only if the cache lacks 331 E 6th St) are approved and run by the coordinator, never by the executing session, which stops at 4.4 after the 4.3 `--dry` plan and reports. Task 11.2's showcase pre-read (paid Anthropic run) is not approved; the owner decides later, and the Map_Exhibition is built without markers. Everything else is offline.
- The Lot_Index source of truth is `data/ref/lot_index.json`; `copy-data.mjs` copies it to `app/data/lot_index.json`, where the server loader reads it, as it does for the other reader data.
- Coordinator decisions: the steering (`design-system.md`, `tech.md`, commit 1b12431) describes the map pages and the mock wins there (A1); `Surname, Given` order (A2); 331 E 6th St as the post-1950 fixture (A8/Q14); `maplibre-gl` `6.18.0` (fallback `5.24.1`). The Washington St multi-place Boston fixture stays deferred (A9).
- Task 14.3 edits `.kiro/settings/mcp.json`; the coordinator makes that edit. The planning run did not touch `.kiro/settings`, `.kiro/steering`, `.kiro/hooks` or `.kiro/agents`.
- Checkpoints before group 13 use the existing Lighthouse floors, with the Home floor of Req 29.8 set in task 6.8 and the map rules of the Budget_Check added in task 5.8.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1", "1.8", "1.13"] },
    { "id": 1, "tasks": ["1.2", "1.3", "1.4", "1.9", "1.10", "1.14"] },
    { "id": 2, "tasks": ["1.5", "1.6"] },
    { "id": 3, "tasks": ["1.7", "1.11"] },
    { "id": 4, "tasks": ["1.12"] },
    { "id": 5, "tasks": ["1.15"] },
    { "id": 6, "tasks": ["2.1", "2.2", "2.8"] },
    { "id": 7, "tasks": ["2.3", "2.9"] },
    { "id": 8, "tasks": ["2.4", "2.5", "2.6", "2.7"] },
    { "id": 9, "tasks": ["2.10"] },
    { "id": 10, "tasks": ["3.1", "3.2", "3.5", "3.10"] },
    { "id": 11, "tasks": ["3.4", "3.6", "3.7", "3.8", "3.9", "3.11", "3.14"] },
    { "id": 12, "tasks": ["3.3", "3.12", "3.13"] },
    { "id": 13, "tasks": ["3.15"] },
    { "id": 14, "tasks": ["4.1"] },
    { "id": 15, "tasks": ["4.2", "4.3"] },
    { "id": 16, "tasks": ["4.4"] },
    { "id": 17, "tasks": ["4.5", "4.6"] },
    { "id": 18, "tasks": ["4.7"] },
    { "id": 19, "tasks": ["4.8"] },
    { "id": 20, "tasks": ["5.1", "5.2", "5.3"] },
    { "id": 21, "tasks": ["5.4", "5.8"] },
    { "id": 22, "tasks": ["5.5", "5.7"] },
    { "id": 23, "tasks": ["5.6", "5.9"] },
    { "id": 24, "tasks": ["5.10"] },
    { "id": 25, "tasks": ["6.1", "6.5"] },
    { "id": 26, "tasks": ["6.2", "6.3", "6.6", "6.7"] },
    { "id": 27, "tasks": ["6.4", "6.8"] },
    { "id": 28, "tasks": ["6.9"] },
    { "id": 29, "tasks": ["6.10"] },
    { "id": 30, "tasks": ["7.1"] },
    { "id": 31, "tasks": ["7.2", "7.3"] },
    { "id": 32, "tasks": ["7.4"] },
    { "id": 33, "tasks": ["7.5"] },
    { "id": 34, "tasks": ["8.1", "8.4", "8.6"] },
    { "id": 35, "tasks": ["8.2", "8.3", "8.5"] },
    { "id": 36, "tasks": ["8.7"] },
    { "id": 37, "tasks": ["8.8"] },
    { "id": 38, "tasks": ["9.1", "9.5"] },
    { "id": 39, "tasks": ["9.2", "9.3"] },
    { "id": 40, "tasks": ["9.4", "9.6"] },
    { "id": 41, "tasks": ["9.7"] },
    { "id": 42, "tasks": ["9.8"] },
    { "id": 43, "tasks": ["10.1"] },
    { "id": 44, "tasks": ["10.2"] },
    { "id": 45, "tasks": ["10.3", "10.4"] },
    { "id": 46, "tasks": ["10.5"] },
    { "id": 47, "tasks": ["11.1", "11.4"] },
    { "id": 48, "tasks": ["11.2"] },
    { "id": 49, "tasks": ["11.3", "11.5"] },
    { "id": 50, "tasks": ["11.6"] },
    { "id": 51, "tasks": ["12.1", "12.3"] },
    { "id": 52, "tasks": ["12.2"] },
    { "id": 53, "tasks": ["12.4", "12.5"] },
    { "id": 54, "tasks": ["12.6"] },
    { "id": 55, "tasks": ["13.1", "13.4"] },
    { "id": 56, "tasks": ["13.2", "13.3"] },
    { "id": 57, "tasks": ["13.5"] },
    { "id": 58, "tasks": ["14.1", "14.3", "14.4"] },
    { "id": 59, "tasks": ["14.2"] },
    { "id": 60, "tasks": ["14.5"] },
    { "id": 61, "tasks": ["15.1", "15.2", "15.3"] },
    { "id": 62, "tasks": ["15.4"] }
  ]
}
```
