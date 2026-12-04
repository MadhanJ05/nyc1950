# Implementation Plan: nyc-map

## Overview

The plan builds "1950 New York" in nineteen groups. Group 1, the experience group-12 carry-over (Requirements 1–6), is built and committed (`9e4af3f`). Groups 2–4 lay the offline foundations: the Lot_Index with its Lot_Points, Reverse_Grid, `/api/lot` and `/api/here`; the Manhattan_Tile_Bounds; the Tile_Proxy; the recorded Fixture_Tile_Set and the Hero_Image.

Groups 5–9 build the map app in the order a visitor meets it, with the explore features beside the map island and Map_Home they extend (Req 36.6). Group 5 adds the map island and the search overlays. Group 6 adds the Map_Data and glyphs for the 1950 street names, vanished streets and district layer. Groups 6A and 6B (added 26 Nov 2026) add the colour photo with Show original, then the drawn 1950 map, the 1950 shoreline and the Base_Switch. Group 7 adds neighbourhoods, landmarks and the Layers_Control. Group 8 adds Map_Home with search on the map and the re-hosted answer screens. Group 9 adds the Place_Card, What's here and the Camera_URL. Group 10 builds the Record_Panel the Place_Action leads to. Groups 11–15 bring the Map_Record, year built, then-and-now, the mobile sheet and San Juan Hill. Groups 16–19 cover accessibility, performance (which now measures the Map_Record's Lighthouse floor, Req 29.9; the Record ≥ 96 gate of Req 5.3 is waived), the MCP tool and cross-spec notes, and the final pass.

All app code is TypeScript (Next.js 16, React 19, CSS Modules, `sharp`, MapLibre GL JS). The Map_Data builders and the Landmark_Validator are Python in `pipeline/`, next to `build_map_tiles.py` and `build_outlines.py`, because they share its TIGER reader, the outline builder's Side matcher, `street_key.py`, `block_rule.py` and `corners.py` (design N4). The Glyph_Builder is TypeScript. Existing modules are reused wherever the design names them (`SearchApp`, `Lookup_Orchestrator` in `lib/ui/orchestrator.ts`, `RecordView`, `MatchSection`, `PersonRow`, `EvidenceFigure`, `components/answer/*`, `Combobox`, `ExhibitionView`, `cachedRecord`, `lib/fixtures/*`, `lib/reader/streets.ts` Street_Normalizer, the reader's `keyOf()` in `lib/reader/match.ts`, `lib/resolver/dataset.ts` with its Flatbush outline index).

Rules for every task:

- No task calls the Anthropic API. The vitest `noAnthropic` guard stays on, and Fixture_Mode drops `ANTHROPIC_API_KEY`. The one paid step this feature touches (the San Juan Hill showcase pre-read, task 15.2) is not approved: the owner decides later, and the Map_Exhibition is built without markers.
- No test, hook or checkpoint touches the network. The only networked steps are approved and run by the coordinator, never by the executing session: the Tile_Recorder (task 4.4, and task 7.7 for the few Landmark_Fixture camera tiles), a free download keyed with `NYC_API_KEY` from the NYC GeoServer, and the one free Census geocoder lookup for the post-1950 fixture address (task 12.3). The executing session stops at those tasks and reports.
- `NYC_API_KEY` is read only from the environment. It goes into no file, fixture, log, response or client bundle.
- The executing sessions write no Landmark, Neighbourhood, Street_Name_Table entry, date, fate or note (Req 47.7, A16). Those files are compiled by the coordinator.
- Scratch output goes to `tests/results/tmp/`, never `/tmp`.
- Each group ends with a checkpoint: `bash scripts/regression-check.sh` (target at most 45 s; a session may go up to the 50 s hard cap without asking and never beyond it; every checkpoint reports the measured time, Req 6.5, 36.1), `bash scripts/e2e.sh` (Budget_Check, Lighthouse_Check, E2E_Suite, screenshots), and a one-time review of that group's screenshots at 390×844 and 1440×900 in `tests/results/tmp/ui/`. Groups that add offline builders also re-run them and check the committed outputs are byte-identical to a fresh run (Req 36.5).

Coordinator deliverables and what proceeds meanwhile:

- **Label fonts (N2, decided):** no coordinator deliverable and no committed TTF. Task 6.3 adds the OFL-licensed `@fontsource/ibm-plex-mono` and `@fontsource/inter-tight` packages as exact-pinned devDependencies, and the Glyph_Builder reads their latin-subset WOFF files at weights 500 and 600 (opentype.js reads WOFF). Labels are drawn from group 6 on.
- **Street_Name_Table:** `data/ref/street_names_1950.json`, compiled by the coordinator from cited sources, with the `today_label` field of Req 38.1 (TIGER 2024 names the Harlem avenue "Lenox Ave", so its entry is `{ today: "Lenox Ave", name_1950: "Lenox Ave", today_label: "Malcolm X Blvd", … }`). Not committed yet (`data/ref/street_names.json` is the Suggestion street list, a different file). The Street_Label_Builder runs on an empty table and reports `street_name_table_missing`, so labels show Display_Names with no renames. The committed-data examples of Req 38.3 and 38.10 are skipped with that reason until the table lands.
- **Landmark_Table:** `data/ref/landmarks_1950.json` is committed (`ab6daf9`, 44 landmarks, 35 neighbourhoods). It has no `route` or `built_year` field, its `built` values are source strings (Req 47.2), and its five `el` and `highway` entries carry only `route_text`, so it fails the Landmark_Validator of Req 47.2 and 47.4. The coordinator adds `route` (legs for the five lines, `null` elsewhere), the corner `location_text` values and `built_year`. Until then, task 7.3 stops and reports, the validator and builder are tested on generated tables, and the shipped Landmark_Set stays empty (Req 48.8). This must not block groups 2–4: landmark checks run only in the group that builds them (group 7), never in the checkpoints of groups 2–4.

Property tests use `fast-check` in vitest, start with `// Feature: nyc-map, Property N: <title>`, and use `numRuns: QUICK ? 20 : 100` with the `PROPERTY_QUICK`/`PROPERTY_SEED` pattern. Python properties use Hypothesis under pytest, start with `# Feature: nyc-map, Property N: <title>`, and use `max_examples=100`, or 20 under `PROPERTY_QUICK=1`. Sharp-backed and builder properties cap at 20 runs and use small synthetic inputs (at most about 40 edges, 10 outlines, 15 table entries), never the full TIGER files (Q37). Required property tests (not optional): Properties 1, 2, 4, 5, 6, 10–14, 16–29 and 33. Properties 3, 7, 8, 9, 15, 30, 31 and 32 are optional (`*`). Example tests that a requirement names explicitly (Req 1.4, 3.3, 4.4, 6.2, 19.10, 32.4, 34.3, 34.8, 38.10, 42.4, 54.5) and the E2E flows of Requirement 35 are required.

## Tasks

- [x] 1. Carry-over from experience group 12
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

- [x] 2. Data foundations: PLUTO, Lot_Index, reverse lookup and Manhattan bounds
  - [x] 2.1 Add the PLUTO_Extract download to `data/fetch_data.sh`
    - Download `https://data.cityofnewyork.us/resource/64uk-42ks.json` with the exact Socrata query of Req 19.1 to `data/pluto/pluto_manhattan.json`, skipped when the file exists (it already does locally); `data/pluto/` stays gitignored. No test runs the script
    - _Requirements: 19.1_
  - [x] 2.2 Implement the Lot_Index lookup
    - `app/src/lib/lot/lotIndex.ts`: `lotKey(house, street)` (house trimmed and upper-cased, Street_Key through the reader's `keyOf()` in `lib/reader/match.ts`, the existing Street_Normalizer path with ordinal removal, so PLUTO's `74 EAST 7 STREET` and "74 E 7th St" give the same key (design N6); null when unusable), `lotMatch(index, house, street, aliases)` (direct key, then the Alias_Table), `loadLotIndex()` server-only (reads the copy in `app/data/lot_index.json` that `copy-data.mjs` makes from the source of truth `data/ref/lot_index.json`, where the other loaders read their data; imported with `server-only` so it never reaches a client bundle; one parse per function instance, shared by the Lot_Route and the Here_Route)
    - _Requirements: 19.2, 19.8, 19.11_
  - [x] 2.3 Implement the Lot_Index_Builder
    - `app/scripts/build-lot-index.ts` (tsx, offline, no `fetch(`): reads only the PLUTO_Extract and committed files; pure core `buildLotIndex(records)` returns `{ index, report }`; range expansion per Req 19.4; duplicates keep the lowest BBL with a non-zero year and set `conflict` when years differ; `approximate` only when the year is at or before 1950 and divisible by 5 (years after 1950 are exact); writes only `bbl, year, approximate, conflict, lat, lon` (no new field for reverse lookup, Req 19.12)
    - Writes `data/ref/lot_index.json` with sorted keys and no timestamp, the report to `tests/results/tmp/lot-index-report.json` (input count, per-reason counts, Post_1950_Buildings, Approximate_Years); exits 1 and writes nothing above 4 MB. Add npm script `lot:build`, add the file to `app/scripts/copy-data.mjs`, commit the generated index
    - _Requirements: 19.2, 19.3, 19.4, 19.5, 19.6, 19.7, 19.9, 19.11, 19.12_
  - [x] 2.4 Write property test for Lot_Index totality
    - **Property 11: The Lot_Index build is total over its input** (required), `app/tests/lot/totality.property.test.ts`
    - **Validates: Requirements 19.4, 19.6**
  - [x] 2.5 Write property test for Lot_Index determinism
    - **Property 12: The Lot_Index build is deterministic** (required), `app/tests/lot/determinism.property.test.ts`: shuffled record orders give byte-identical output
    - **Validates: Requirements 19.7**
  - [x] 2.6 Write property test for the Lot_Index round trip
    - **Property 13: Lot_Index round trip** (required), `app/tests/lot/roundTrip.property.test.ts`
    - **Validates: Requirements 19.8**
  - [x] 2.7 Write the committed Lot_Index example test
    - `app/tests/lot/committed.test.ts`: `74 EAST 7 STREET` → 1897, `92 EAST 7 STREET` → 2009, `331 EAST 6 STREET` → 2012; "74 E 7th St" finds the same entry as `74 EAST 7 STREET`; every entry has exactly the six fields; no entry with `approximate` true has a year after 1950; file ≤ 4 MB; no file under `app/src` imports `lot_index.json` outside `lib/lot`
    - _Requirements: 19.3, 19.9, 19.10, 19.11, 30.6_
  - [x] 2.8 Implement the Manhattan_Tile_Bounds
    - `app/src/lib/tiles/bounds.ts`: `MANHATTAN_TILE_BOUNDS = [-74.028207, 40.693425, -73.895365, 40.886811]`, `PROXIED_ZOOM`, `tileExtent(z, x, y)`, `intersectsBounds(extent)`, and a pure `computeTileBounds(geojson)` (outline bbox grown 1,000 m per side)
    - _Requirements: 7.6, 8.3_
  - [x] 2.9 Write the bounds recompute test
    - `app/tests/tiles/bounds.test.ts`: `computeTileBounds(manhattan.geojson)` equals the committed constants to 6 decimals; `tileExtent` round-trips known tiles
    - _Requirements: 7.6, 8.3_
  - [x] 2.10 Derive Lot_Points and the Display_Address
    - `app/src/lib/lot/lotPoints.ts` (pure): group the Lot_Index keys by `bbl` into Lot_Points (centroid = mean `lat`/`lon`; one Street_Key per BBL, the most-keyed then the lexically lowest if a BBL ever holds two); `displayAddress(keys, display)`: house number, or lowest and highest joined by an en dash for a range, then the Street_Key formatted by the Street_Normalizer with the ordinal restored on a numeric core by the rule of `lib/ui/suggest.ts` (`7` → `7th`), direction in capitals, type in title case, then the Street_Name_Table `display` replacement when that table exists ("74 E 7th St"); `searchAddress` with the lowest number and `, Manhattan`; sorted by BBL
    - _Requirements: 19.12, 19.14, 43.1_
  - [x] 2.11 Write property test for Lot_Points and the Display_Address
    - **Property 20: Lot_Points and the Display_Address round trip** (required), `app/tests/lot/lotPoints.property.test.ts`: generated Lot_Index maps with shared BBLs, ranges and ordinal and non-ordinal street names; one Lot_Point per BBL with the mean centroid; `lotKey` of a single-number Display_Address is one of its Lot_Keys; Search_Address uses the lowest number
    - **Validates: Requirements 19.12, 19.14**
  - [x] 2.12 Implement the Reverse_Grid
    - `app/src/lib/lot/reverseGrid.ts` (pure): `groundDistanceM` in local metres from the south-west corner of the Manhattan_Tile_Bounds with `cos` fixed at 40.79°; `buildGrid(points)` with 100 m cells in compressed sparse row form (`cellStart`, `pointIdx`, `x`, `y`), built by a counting sort; `nearestLot(grid, lat, lon)` reads the 3 × 3 cells around the position, keeps centroids within `REVERSE_RADIUS_M = 50`, returns the nearest, the lowest BBL on a tie, `null` when none; `nearestLotBrute` as the test reference
    - _Requirements: 43.2, 43.3, 43.7, 43.8_
  - [x] 2.13 Write property test for the Reverse_Grid
    - **Property 19: Reverse lookup finds the nearest lot within 50 m, or none, exactly as brute force does** (required), `app/tests/lot/reverseGrid.property.test.ts`: generated Lot_Points including cell borders, coincident centroids with different BBLs and empty cells; `nearestLot` equals `nearestLotBrute`, never farther than 50 m
    - **Validates: Requirements 43.2, 43.3, 43.8**
  - [x] 2.14 Implement the Lot_Route
    - `app/src/app/api/lot/route.ts` (Node): `GET ?house=&street=` → `{ year, approximate, conflict }` or `{ "lot": null }`; HTTP 400 for a missing or overlong parameter (house > 12, street > 80); `Cache-Control: public, max-age=86400, s-maxage=86400` and `CDN-Cache-Control: public, max-age=86400` (coordinator answer 6), so the Vercel CDN caches it; no network, no model, no person value; add `data/lot_index.json` to this route's `outputFileTracingIncludes` in `next.config.ts`
    - _Requirements: 20.1, 30.6_
  - [x] 2.15 Write Lot_Route example tests
    - `app/tests/lot/route.test.ts`: 74 E 7th St → 1897, an address with no lot → `{ "lot": null }`, 400 for missing and overlong parameters, both cache headers with `s-maxage` on 200, no `fetch` call
    - _Requirements: 20.1, 34.3_
  - [x] 2.16 Implement the Here_Route over lots and districts
    - `app/src/lib/here/here.ts` (pure over loaded data) and `app/src/app/api/here/route.ts` (Node): `parseHereQuery` (`lat`/`lon` matching `^-?\d{1,3}(\.\d{1,6})?$` inside the Manhattan_Tile_Bounds, or `bbl` matching `^1\d{9}$`, no other key, never `bbl` with `lat` or `lon`; else HTTP 400 `{"error":"bad_request"}` with `Cache-Control: no-store`); position rounded to 5 decimals; the Reverse_Grid built on first request in module scope; answer `{ lot, districts, neighbourhood, landmark, vanished }` with `lot` as `{ bbl, address, search_address, year, approximate, conflict, lat, lon, name_1950, range_lowest }` or null, and `districts` = every Manhattan outline containing the Lot_Point centroid (or the position when `lot` is null), sorted by ED, through the resolver dataset's Flatbush index; `neighbourhood`, `landmark`, `vanished` and `name_1950` are null in this group (task 9.3 fills them once the Map_Data server copies exist)
    - `?bbl=` returns the same object for that Lot_Point or HTTP 404 `{"error":"not_found"}`; 200 and 404 carry `Cache-Control: public, max-age=86400, s-maxage=86400` and `CDN-Cache-Control: public, max-age=86400`; a missing or unreadable data file gives HTTP 503 `{"error":"unavailable"}`, `no-store`; `lib/here/log.ts` logs only `here_ok` with `found` and elapsed ms, `here_bad_request`, `here_not_found` or `here_error`, never a position, BBL, address or client address; no network, no model call; data files added to `outputFileTracingIncludes`
    - _Requirements: 43.1, 43.3, 43.4, 43.5, 43.6, 43.7, 30.6, 30.9, 30.10_
  - [x] 2.17 Write property test for the Here_Route query
    - **Property 33: The Here_Route accepts exactly well-formed queries** (required), `app/tests/here/parseQuery.property.test.ts`: generated query strings with extra keys, mixed `bbl` and `lat`/`lon`, too many decimals, out-of-bounds values and malformed BBLs
    - **Validates: Requirements 43.5, 43.6**
  - [x] 2.18 Write Here_Route example and timing tests
    - `app/tests/here/route.test.ts`: the 74 E 7th St centroid gives its lot ("74 E 7th St", 1897) and district 31-533; a river point gives `lot: null` and no districts; Central Park gives `lot: null` with its district; `?bbl=` hit and 404; 400 cases; cache headers on 200, 404 and 400; a log spy sees no position, BBL or address; a timed test on the committed index: grid build ≤ 300 ms and one query ≤ 20 ms
    - _Requirements: 43.1, 43.3, 43.4, 43.5, 43.6, 43.7, 30.10, 34.8_
  - [x] 2.19 Checkpoint: data foundations
    - Run `npm --prefix app run lot:build` (offline) and read `tests/results/tmp/lot-index-report.json`. Record the measured counts of Approximate_Years and Post_1950_Buildings, and the measured Lot_Point count, in the design's Lot_Index size paragraph and section 16.1, replacing the estimates (coordinator answer 7); report the figures. Then run `bash scripts/regression-check.sh` (at most 45 s, 50 s hard cap) and `bash scripts/e2e.sh`. No screen changes in this group; confirm the existing screenshots at 390 and 1440 px are unchanged. Ensure all tests pass, ask the user if questions arise.
    - _Requirements: 19.13, 36.1, 36.2, 36.4_

- [x] 3. Tile proxy
  - [x] 3.1 Add the NYC network guard to the test setup
    - `app/tests/setup/noNycApi.ts` registered in `vitest.config.ts`: any `fetch` whose URL host is `api.nyc.gov` fails the test
    - _Requirements: 11.8, 34.4_
  - [x] 3.2 Implement tile validation and the TMS URL
    - `app/src/lib/tiles/validate.ts` `validateTileRequest({ layer, z, x, y, searchKeys })` (Aerial_Layer allowlist, Canonical_Integer regex, z 11–18, x/y range, only `v`, bounds via `bounds.ts`)
    - `app/src/lib/tiles/tms.ts`: `UPSTREAM_ROOT`, `UPSTREAM_LAYER`, `tmsY`, `upstreamUrl(addr)` built only from the root, the layer string and the validated integers
    - _Requirements: 8.1, 8.2, 8.3, 8.4_
  - [x] 3.3 Write property test for tile validation
    - **Property 4: The tile proxy accepts exactly the valid, in-bounds addresses and otherwise makes no upstream request** (required), `app/tests/tiles/validate.property.test.ts`; includes a fetch spy around the route handler recording zero upstream calls for every rejected tuple (completed once task 3.11 exists; the pure half first)
    - **Validates: Requirements 8.1, 8.2, 8.3**
  - [x] 3.4 Write property test for the TMS conversion
    - **Property 5: TMS conversion is an involution and the upstream URL carries only validated integers** (required), `app/tests/tiles/tms.property.test.ts`
    - **Validates: Requirements 8.4**
  - [x] 3.5 Implement the Tone_Map
    - `app/src/lib/tiles/tone.ts`: `TONE` constants (shadow `#2E241B` = `--sepia`, highlight `#F3EDE1` = `--paper`, per-layer levels, softness), a 256-entry Duotone LUT applied to the gray channel, the Muted_Tone per-pixel function, `toneVersion()` (8 hex), `toneTile(bytes, layer)` (256×256 JPEG, quality stepped down from 72 until ≤ 45 KB, `failOn: "none"`, no metadata kept); expose the pure per-pixel functions for tests. No grain, vignette or glow in tiles
    - _Requirements: 9.1, 9.2, 9.3, 9.4, 9.5, 9.9, 9.10, 12.8_
  - [x] 3.6 Write property test for per-pixel toning
    - **Property 6: The tone map is a pure per-pixel function with no seam** (required), `app/tests/tiles/tonePure.property.test.ts`, including two generated tiles sharing pixel values
    - **Validates: Requirements 9.3**
  - [x]* 3.7 Write property test for the Duotone line
    - **Property 7: Duotone output lies on the shadow→highlight line**, `app/tests/tiles/duotone.property.test.ts`
    - **Validates: Requirements 9.4**
  - [x]* 3.8 Write property test for the Muted_Tone
    - **Property 8: The muted tone at most halves saturation**, `app/tests/tiles/muted.property.test.ts`
    - **Validates: Requirements 9.5**
  - [x]* 3.9 Write property test for the toned tile size
    - **Property 9: A toned tile is a 256×256 JPEG within the size cap**, `app/tests/tiles/toneSize.property.test.ts` (≤ 20 runs)
    - **Validates: Requirements 9.1, 9.2**
  - [x] 3.10 Implement the fallback tile, the tile log and the fixture tile reader
    - `app/src/lib/tiles/fallback.ts` (frozen transparent 256×256 PNG bytes, header builder per failure kind), `log.ts` (`logTile(code, { layer, z, status?, ms })` only), `fixtureTiles.ts` (reads `app/tests/fixtures/map-tiles/<layer>/<z>/<x>/<y>.jpg` and `manifest.json`, no network)
    - _Requirements: 10.1, 10.2, 10.3, 10.4, 10.5, 10.7, 11.1, 11.2_
  - [x] 3.11 Implement the Tile_Proxy route
    - `app/src/app/api/tiles/[layer]/[z]/[x]/[y]/route.ts`, `runtime = "nodejs"`: GET and HEAD, 405 otherwise; validate before any fetch or sharp; 404 `{"error":"not_found"}` on rejects; `fixtureMode(env)`: `refused` → 503 + `fixture_refused`, `on` → Fixture_Tile_Set only (missing → Fallback_Tile + `tile_fixture_missing`); key unset → Fallback_Tile `no-store` + `tiles_unconfigured`; otherwise fetch `upstreamUrl` with `Ocp-Apim-Subscription-Key` only, 8 s `AbortController`, 1 MB streamed cap, the Fallback_Tile table of the design; cache headers by `v` against `toneVersion()`, each lifetime sent in `Cache-Control` `max-age` and `s-maxage` and in `CDN-Cache-Control` (Vercel caches at the CDN only with those); copy no upstream header; never an HTML page, stack trace or upstream body
    - _Requirements: 8.1, 8.2, 8.3, 8.5, 8.6, 9.6, 9.7, 9.9, 10.1, 10.2, 10.3, 10.4, 10.5, 10.6, 10.7, 11.1, 11.2, 11.3_
  - [x] 3.12 Write property test for key secrecy
    - **Property 10: The key never leaves the server** (required), `app/tests/tiles/keySecrecy.property.test.ts`: mocked upstream (fail, 429, slow, oversize, throw, 200) that puts a generated key in its body, headers and error messages; no response header, body byte or captured log line contains the key
    - **Validates: Requirements 10.8**
  - [x] 3.13 Write Tile_Proxy example tests
    - `app/tests/tiles/route.test.ts` with a mocked upstream: each failure of Req 10.1–10.5 (status, `Cache-Control` with `s-maxage`, `CDN-Cache-Control`, `X-Tile-Fallback`, log code), no retry on 429, 405, extra query key, fresh vs stale `v` headers (including `s-maxage` and `CDN-Cache-Control`), Fixture_Mode hit, miss and production refusal, no upstream header copied
    - _Requirements: 8.5, 9.6, 9.7, 9.9, 10.1, 10.2, 10.3, 10.4, 10.5, 10.6, 11.1, 11.2, 11.3, 34.3_
  - [x] 3.14 Add `NYC_API_KEY` to `.env.example` and the build-output secret scan
    - `.env.example` and `app/.env.example` (if present): `NYC_API_KEY=` with a comment; never read `.env` (the guard hook blocks it)
    - `app/scripts/secret-scan.mjs`: grep `.next/static` (HTML, chunks, CSS, source maps) for the key value and `api.nyc.gov`; `scripts/e2e.sh` builds with `NYC_API_KEY=fake-nyc-key-DO-NOT-USE` and runs the scan; a Component_Test checks no committed file holds a `NYC_API_KEY=` value
    - _Requirements: 10.9, 10.10_
  - [x] 3.15 Checkpoint: tile proxy
    - Run `bash scripts/regression-check.sh` (at most 45 s, 50 s hard cap) and `bash scripts/e2e.sh` (with the secret scan). No visible screen yet; screenshots at 390 and 1440 px unchanged. Ensure all tests pass, ask the user if questions arise.
    - _Requirements: 36.1, 36.2, 36.4_

- [x] 4. Fixture_Tile_Set recording and Hero_Image
  - [x] 4.1 Implement the camera math
    - `app/src/lib/map/camera.ts` (pure): `HOME_CAMERA` per Viewport class (Manhattan south of 110th St, both Demo_Areas in view), `landingCamera(bbox, pin, viewport, padding)` clamped to 16–18, north-up, and `tilesForCamera(camera, viewport, zooms)` returning the XYZ set in view
    - _Requirements: 17.6, 11.4_
  - [x]* 4.2 Write unit tests for the camera math
    - Pin inside the visible area right of the 424 px Panel and above the `half` sheet; zoom clamp; Home_Camera frames both Demo_Areas at both Viewports
    - _Requirements: 17.6_
  - [x] 4.3 Implement the Tile_Recorder with a dry mode
    - `app/scripts/record-tiles.ts`: computes the set of Req 11.4 from `camera.ts` (Home_Camera; East Village around 74 E 7th St and 331 E 6th St; San Juan Hill Frame_Box; 200 W 63rd St) for `1951`/`today`, plus `1924` landing tiles; `--dry` writes the plan to `tests/results/tmp/tile-plan.json` with no network; real mode reads `NYC_API_KEY` from the environment only and writes raw JPEGs, `manifest.json` (addresses, sizes, SHA-256, sorted, no timestamp) and the CC BY 4.0 `README.md`; exits 1 and writes nothing above 900 tiles or 12 MB; never writes the key
    - _Requirements: 11.4, 11.5, 11.6_
  - [x] 4.4 COORDINATOR STEP (approved): record the Fixture_Tile_Set
    - Approved, and run by the coordinator, not by the executing session, so that `NYC_API_KEY` never enters an agent session: a free download from the NYC GeoServer (`npx tsx app/scripts/record-tiles.ts`). The executing session stops here, after task 4.3's `--dry` plan, and reports the plan (tile count, estimated size). Once the coordinator has run it and committed the tiles, the next session checks the dry plan matches `app/tests/fixtures/map-tiles/manifest.json`. No test runs this script
    - _Requirements: 11.4, 11.5, 11.6, 36.4_
  - [x] 4.5 Write the Fixture_Tile_Set hygiene test
    - `app/tests/tiles/fixtureSet.test.ts`: every file is in `manifest.json` with a matching SHA-256; ≤ 900 tiles and ≤ 12 MB; no file under `app/tests/fixtures/` contains `Ocp-Apim` or the value of `NYC_API_KEY` when set; the set covers every address of the dry plan
    - _Requirements: 11.4, 11.5, 11.7_
  - [x] 4.6 Implement the Hero_Builder
    - `app/scripts/build-hero.ts` (offline): stitch the Home_Camera `1951` tiles, tone with `toneTile`'s per-pixel function, crop to desktop 1600×1000 and mobile 780×1688, write AVIF (≤ 70/45 KB) and WebP (≤ 110/70 KB) to `app/public/map-hero/`, byte-identical across runs, with no labels (the live map's labels arrive after the first live frame); fail with a clear message if a cap cannot be met at minimum quality. npm script `hero:build`; commit the images
    - _Requirements: 29.1, 29.2_
  - [x]* 4.7 Write the Hero_Builder determinism test
    - Run the builder core twice in memory and compare bytes; check sizes and dimensions of the committed files
    - _Requirements: 29.1, 29.2_
  - [x] 4.8 Checkpoint: tiles and hero
    - Run `npm --prefix app run hero:build`, `bash scripts/regression-check.sh` (at most 45 s, 50 s hard cap) and `bash scripts/e2e.sh`. Open the four Hero_Image files and one toned fixture tile per layer at both sizes once. Ensure all tests pass, ask the user if questions arise.
    - _Requirements: 36.1, 36.2, 36.4_

- [x] 5. Map island and search overlays
  - [x] 5.1 Add MapLibre and the style builder
    - Add `maplibre-gl` `6.18.0` (exact, no range) to `app/package.json` dependencies and write the code against the 6.18.0 typings in `node_modules`, not against memory of 5.x; confirm its gzip size fits the 300 KB Map_Chunk_Budget before accepting it. If 6.18.0 exceeds the budget or blocks a required feature, fall back to `5.24.1` (exact) and report why
    - `app/src/lib/map/style.ts`: two `StyleSpecification`s built in code, no style URL, `then` and `today` (two map instances, not three: design section 10). Each: version 8, no `sprite`, an `--ink` background, one raster source `po-tile:///api/tiles/<layer>/{z}/{x}/{y}?v=<Tone_Version>` (`tileSize 256`, `minzoom 11`, `maxzoom 18`, `bounds` = Manhattan_Tile_Bounds), and above it the same vector and label sources and layers from one `layers.ts` function, so both styles carry identical label layers; both set `glyphs` = `<location.origin>/map-glyphs/{fontstack}/{range}.pbf` only once `lib/map/dataManifest.json` names glyph stacks (task 6.3), and neither has `glyphs` before that
    - `maplibregl.addProtocol("po-tile", …)`: fetch the same path from our own origin, read `X-Tile-Fallback`, feed a pure `fallbackShare(tiles)` counter, return the bytes
    - _Requirements: 7.1, 7.2, 7.3, 7.6, 7.7, 9.8, 14.4, 42.2_
  - [x] 5.2 Implement the MapController, Map_Intent detection and camera sync
    - `app/src/lib/map/controller.ts` (the design's `MapController` and `MapState`, including `toggles`, `health`, `card` and `firstFrame`; a search state with no subscriber on visitor camera events), `intent.ts` (`onFirstMapIntent(el, cb)`: pointer down/move, wheel, touch start over the Map_View or the Hero_Image, focus/input in the search field, any key, submit), `sync.ts` (the `then` map leads; on its `move` the `today` follower `jumpTo`s the same centre and zoom and `redraw()`s in the same handler; one `ResizeObserver` resizes both instances; a `syncing` guard)
    - _Requirements: 17.12, 17.15, 21.2, 29.5, 37.2_
  - [x] 5.3 Build the `(map)` layout, MapShell and MapBackdrop
    - Check the route-group and segment-priority rules of the installed Next.js 16.4.6 in `node_modules/next/dist/docs/` first (`app/AGENTS.md`, design N5). `app/src/app/(map)/layout.tsx` mounts `MapShell` once for the map routes, so the island, camera and loaded data survive client navigation between them; if the installed version resolves the static segments differently, keep the dynamic pages and branch on the city inside them, with the island in a shared client layout component, and report it
    - `components/map/MapShell.tsx` (server: brand line, Panel slot, backdrop, island mount), `MapBackdrop.tsx` (Hero_Image `<picture>` with a 900 px media condition, explicit `width`/`height`, `fetchpriority="high"`, `object-fit: cover` on the Home_Camera centre; `--ink` ground with `Grain` for record and exhibition; reserves the full viewport), film grain at 3–5% and vignette with no pointer events; tokens only
    - _Requirements: 12.1, 12.3, 12.8, 14.1, 29.3, 29.12_
  - [x] 5.4 Build the MapIsland with the Then_Layer map
    - `components/map/MapIsland.tsx` (`"use client"`), loaded through `next/dynamic(..., { ssr: false })` as the `map-island` chunk. This group creates the `then` map (Then_Layer raster plus every vector and label layer), which owns all input; task 13.3 adds the `today` map on top with the clip. Both maps: `dragRotate: false`, touch rotation disabled, `pitchWithRotate: false`, `maxPitch: 0`, `renderWorldCopies: false`, `maxBounds` = Manhattan_Tile_Bounds, zoom 11–19.5, `attributionControl: false`, `fadeDuration: 0`; the `then` map `clickTolerance: 6`
    - Explore_Mode from the first frame: mouse drag, wheel, pinch, double-tap, keyboard and the zoom buttons pan and zoom anywhere inside the bounds with no Search; the camera stops at the bounds edge, and the `--ink` ground with grain shows wherever no tile covers the view
    - Cross-fade over 300 ms on the first frame with Then_Layer tiles; tile develop 300–600 ms (`raster-fade-duration`); `ZoomButtons` ("Zoom in"/"Zoom out", ≥ 44×44 px, at the right edge); `MapNotice` for ≥ half Fallback_Tiles and for chunk, WebGL or `webglcontextlost` failure ("…is below" / "…is in the panel"); a map failure never touches the Panel
    - _Requirements: 7.4, 7.5, 7.6, 7.8, 12.4, 12.6, 12.9, 14.2, 14.3, 14.4, 14.5, 14.6, 37.1, 37.4, 37.6, 37.7_
  - [x] 5.5 Draw the search overlays and the Pin_Tag
    - `app/src/lib/map/layers.ts` (pure): the layer order of design section 5.1 as one exported list with ids, zoom ranges and paint; this group adds the non-symbol layers of a Search or record: `search-district-fill` (16+, `--lamp-soft`), `search-district-line` (below 14 solid 1 px at 70%; 14+ 1.5 px dashed `[6, 4]`), `search-vanished-casing`/`search-vanished-line` (dashed `--oxblood` on a 1 px `--paper` casing), `pin-halo`, `pin` (12 px `--paper`, 2 px `--lamp` ring, 28 px `--lamp-soft` halo) and the 14 px dashed hollow Estimated_Pin. Symbol layers (district labels, `pin-blocker`) come in task 6.15, once glyphs exist
    - `components/map/PinTag.tsx`: DOM Pin_Tag in the Data_Font small caps, `--sepia` on a `--paper` chip right of the Pin, text per the Glossary (`· APRIL 1950` for found, `· ABOUT HERE` for an Estimated_Pin), positioned from the `then` map's `project()` in one rAF write per `render`; Lamp_Glow follows the Pin through CSS variables
    - Null geometry draws no overlay; several districts draw every outline with nothing selectable; no layer reads a Person_Record value or race; the Vanished_Label of a record's Vanished_Segment is a DOM chip in `--oxblood` on `--paper`
    - _Requirements: 13.1, 13.4, 13.5, 13.6, 13.9, 13.10, 13.11, 13.12, 13.13_
  - [x]* 5.6 Write unit tests for the style, the layers and the map notices
    - `buildStyle` has no `sprite`, only own-origin URLs with `v`, identical vector and label layer lists in the `then` and `today` styles, and `glyphs` on both or neither; the layer list order and zoom ranges of the search layers; `fallbackShare` threshold at exactly half; notice texts; Pin_Tag text for found, other and estimated cases
    - _Requirements: 7.2, 7.3, 9.8, 13.1, 13.6, 14.4, 14.5_
  - [x] 5.7 Add the map rules to the Budget_Check
    - `app/scripts/budget-check.mjs`: read the `(map)` route keys of the build manifest; fail when a first-load chunk of `/`, `/record/manhattan/[slug]` or `/erased/san-juan-hill` contains MapLibre code or exceeds 170 KB gzip; measure the `map-island` chunk separately (≤ 300 KB JS, ≤ 12 KB CSS gzip)
    - _Requirements: 7.4, 29.6, 29.7_
  - [x] 5.8 Mount Map_Home in the `(map)` group
    - `app/src/app/(map)/page.tsx` renders the existing Home content in the Panel slot for now; the island loads on the first Map_Intent only; add `map-home-hero` and `map-home-live` (world `main`, actions: press a key, wait for the first live frame) to `app/e2e/screens.json`; an E2E assertion that no `map-island` file is requested before the first Map_Intent
    - _Requirements: 12.1, 14.1, 29.5, 35.5, 37.2_
  - [x] 5.9 Checkpoint: map island
    - Run `bash scripts/regression-check.sh` (at most 45 s, 50 s hard cap) and `bash scripts/e2e.sh`; review `map-home-hero` and `map-home-live` at 390 and 1440 px once (toned 1951 aerial, grain, vignette, pan and zoom, no request off the local server). Ensure all tests pass, ask the user if questions arise.
    - _Requirements: 36.1, 36.2, 36.4_

- [x] 6. Map data: glyphs, 1950 street names, vanished streets and the district layer
  - Depends on one coordinator deliverable, `data/ref/street_names_1950.json` (task 6.5); the label fonts come from pinned `@fontsource` devDependencies added in task 6.3. What proceeds without the table is stated in each task and in the Overview
  - [x] 6.1 Add the shared Map_Data writer
    - `pipeline/map_data.py`: compact JSON with sorted keys and no timestamp, `sha8` of the bytes, removal of the previous hashed file of the same set, Douglas-Peucker on the ground (local equirectangular metres), 5-decimal rounding, and a sorted merge into `app/src/lib/map/dataManifest.json` (`districts`, `avenues`, `streets`, `vanished`, `landmarks`, `landmarks_fixture`, `glyphs`); exit codes as `build_map_tiles.py` (0 ok, 2 missing input, 1 failed check or limit with nothing written)
    - `next.config.ts`: `Cache-Control: public, max-age=31536000, immutable` for `/map-data/:file([a-z_-]+\.[0-9a-f]{8}\.json)` and `/map-glyphs/:stack([a-z0-9-]+\.[0-9a-f]{8})/:range(0-255\.pbf)`
    - _Requirements: 39.5, 39.6, 54.4, 54.5_
  - [x] 6.2 Write the Map_Data hash test
    - `app/tests/map/dataManifest.test.ts`: every file named in `dataManifest.json` exists under `app/public/map-data/` or `app/public/map-glyphs/`, and each file name's hash matches its content; no Map_Data or glyph file is imported by any `app/src` module
    - _Requirements: 54.4, 54.5_
  - [x] 6.3 Implement the Glyph_Builder
    - Fonts (design N2, decided): add `@fontsource/ibm-plex-mono` and `@fontsource/inter-tight` (OFL-licensed) to `app/package.json` `devDependencies` pinned exact (newest release at least two weeks old); no TTF is committed. The builder reads their latin-subset WOFF files at weight 500 (`ibm-plex-mono-latin-500-normal.woff`) and 600 (`inter-tight-latin-600-normal.woff`) from `node_modules` with `opentype.js`, which reads WOFF; check the file names against the installed packages
    - `app/scripts/build-glyphs.ts` (`npm run glyphs:build`, offline, deterministic): `opentype.js` and `pbf` as `devDependencies` pinned exact (newest release at least two weeks old); for every mapped code point in U+0020–U+00FF, a 24 px em coverage raster with 4 × 4 supersampling in integer arithmetic, a signed distance field (buffer 3, radius 8, cutoff 0.25) by the Felzenszwalb transform ported from `@mapbox/tiny-sdf` (ISC, credited), encoded in MapLibre's `glyphs.proto` layout in code-point order; writes `app/public/map-glyphs/<stack>.<sha8>/0-255.pbf` for `plex-mono-500` and `inter-tight-600` and their names into `dataManifest.json`; exits non-zero and writes nothing when a file is over 120 KB or there are more than four stacks, or when a committed Map_Data label holds a character its font does not map. No test runs it; its output is committed (design N3: a maintained pinned generator may be used instead, with the reason reported)
    - How_It_Works_Page: credit IBM Plex Mono and Inter Tight by name and the SIL Open Font License under which both are used
    - _Requirements: 7.3, 31.7, 42.1, 42.2, 42.3, 42.6_
  - [x] 6.4 Write the glyph and font file tests
    - `app/tests/map/glyphs.test.ts`: both `@fontsource` packages are pinned to exact versions in `app/package.json` `devDependencies` and each package's licence file names the SIL Open Font License; the How_It_Works_Page names both fonts and the SIL Open Font License; at most four stacks; each `.pbf` ≤ 120 KB uncompressed; every label text of the committed Avenue_Label_Set, Street_Label_Set, Vanished_Street_Set and Landmark_Set uses only U+0020–U+00FF
    - _Requirements: 31.7, 42.3, 42.4_
  - [x] 6.5 Implement the Street_Name_Table loader and checks
    - `pipeline/street_name_table.py`: load `data/ref/street_names_1950.json` in the form of Req 38.1 and fail, naming each entry, when a `renames.name_1950` matches no Manhattan Side under the outline builder's Side matcher and no Alias_Table name, when a `today`, `tiger`, `from` or `to` is not a TIGER 2024 Manhattan edge name, when a `today_label` is not null or a non-empty string different from `today` or holds a character outside U+0020–U+00FF, when an entry has no `https://` source, or when two entries cover the same TIGER name and stretch. Coordinator deliverable: until the file is committed, return an empty table and report `street_name_table_missing`
    - Example tests in `tests/test_street_name_table.py` on small hand-made tables: each failure is named; a valid table passes; the missing-file case
    - _Requirements: 38.1, 38.2, 38.11, 34.8_
  - [x] 6.6 Implement the Street_Label_Builder
    - `pipeline/build_street_labels.py` (`.venv/bin/python pipeline/build_street_labels.py`, no network): TIGER 2024 edges and featnames, the committed outlines, `data/ref/aliases.json` and the Street_Name_Table; edges of MTFCC S1100, S1200, S1400 with a FULLNAME, minus `exclude` names (no ramps, service drives, walkways, paths or unnamed edges); Label_Eligible by the first reason that holds (`side_match`, `rename`, `inside_outlines` by edge midpoint); Display_Name from `display`; Name_1950 from the `renames` entry whose TIGER name and `extent` cover the edge (corners by `corners.py`), else the Display_Name, never from an Alias_Table direction; Today_Name from that entry's `today_label` when not null, else the Display_Name; class `avenue` or `street`; runs joined at shared TIGER nodes from the lowest end node id; simplified at 8 m (avenues) and 2 m (streets), 5 decimals
    - Writes `app/public/map-data/avenues.<sha8>.json` and `streets.<sha8>.json` with only `n` (Name_1950), `t` (Today_Name, only when it differs from `n`) and `c`; exits 1 and writes neither above 40 KB or 200 KB gzip or on a character outside U+0020–U+00FF; writes the server copy `data/ref/rename_extents.json` (today Street_Key, `name_1950`, stretch at 8 m) and adds it to `copy-data.mjs`; report `tests/results/tmp/street-labels-report.json` with counts per eligibility reason, the `inside_outlines`-only names for coordinator review (Q26) and every excluded name with its reason
    - _Requirements: 38.4, 38.5, 38.6, 38.9, 39.1, 39.2, 39.3, 44.1_
  - [x] 6.7 Write the committed street label example tests
    - `tests/test_street_labels.py` on the committed label sets: the Street_Name_Table holds the entries of Req 38.3; TIGER Lenox Ave labelled "Lenox Ave · today Malcolm X Blvd" (today part from its `today_label`); W End Ave labelled "West End Ave" with no today part; 6th Ave and Ave of the Americas labelled "Avenue of the Americas" with no today part (Q25); Park Ave S at E 20th St labelled "4th Ave · today Park Ave S"; no label for N End Ave or S End Ave. Skipped with the reason `street_name_table_missing` until the coordinator commits the table
    - _Requirements: 38.3, 38.10_
  - [x] 6.8 Implement the Vanished_Street_Builder
    - `pipeline/build_vanished_streets.py` (no network): for each Block_Rule numbered-street block between consecutive avenues, corners from `intersections`, else the crossing of the line through the street's two nearest corners with the avenue's TIGER line, else `corner_unresolved`; a block is vanished when no TIGER 2024 edge of its Street_Key lies within 20 m of its midpoint and the boundary of an outline whose Sides name the street lies within 30 m; consecutive blocks merged; non-numbered streets reported `no_geometry_source` (Q31)
    - Writes `app/public/map-data/vanished.<sha8>.json` (`n`, `e`) and the server copy `data/ref/vanished_streets.json` (adds `from`, `to`), copied by `copy-data.mjs`; 20 KB gzip limit; the report lists every line touching the San Juan Hill Showcase_EDs 31-323 to 31-345 for the checkpoint (Q32); an example test asserts no line lies inside ED 31-949
    - _Requirements: 41.1, 41.2, 41.3, 41.4, 41.7, 41.8, 54.1_
  - [x]* 6.9 Write property test for the vanished-block rule
    - **Property 30: A block is drawn as vanished exactly when the rule says so**, `tests/test_vanished_streets.py` (Hypothesis, small synthetic blocks, edges and outlines)
    - **Validates: Requirements 41.1**
  - [x] 6.10 Write property test for label provenance
    - **Property 25: A label never shows a name the data does not hold** (required), `tests/test_label_provenance.py` (Hypothesis): this task covers the Street_Label_Builder (every `n` is the Name_1950 of an eligible S1100/S1200/S1400 input edge, never an Alias_Table name; `t` is its Today_Name, the covering entry's `today_label` when not null, else its Display_Name, and present only when it differs) and the Vanished_Street_Builder (every name is a Side name of a listed ED), and the non-zero exit on a character outside U+0020–U+00FF; task 7.4 adds the Neighbourhood_Label half to the same file
    - **Validates: Requirements 38.4, 38.5, 38.7, 38.9, 41.6, 42.4**
  - [x] 6.11 Write property test for builder determinism
    - **Property 26: The map data builders are deterministic** (required), `tests/test_builder_determinism.py` (Hypothesis): any permutation of edges, Sides and table entries gives byte-identical Street_Label and Vanished_Street files and reports; task 7.5 adds the Landmark_Builder half
    - **Validates: Requirements 38.8, 41.7**
  - [x] 6.12 Implement the District_Set builder
    - `pipeline/build_district_set.py`: every Manhattan outline with a geometry, property `ed` only, simplified at 2 m, 5 decimals, `app/public/map-data/districts.<sha8>.json`, 60 KB gzip limit; an example test checks the count matches the outlines with geometry
    - _Requirements: 13.14, 54.1_
  - [x] 6.13 Implement the map data gate
    - `app/src/lib/map/dataGate.ts` (pure): `filesToRequest({ firstFrame, zoom, toggles, requested })` returns nothing before the first live frame or for a layer that is off, and each file once its first zoom is reached (Landmark_Set 11 with "Landmarks" or "Neighbourhoods" on, Avenue_Label_Set 13, District_Set 13.5, Vanished_Street_Set 14, Street_Label_Set 14.5); the island calls it on `moveend` and on a toggle change and adds each returned GeoJSON source once by URL (`maxzoom 16`, `buffer 64`, `tolerance 0.375`), so parsing runs in the worker
    - _Requirements: 39.4, 54.2, 37.7_
  - [x]* 6.14 Write property test for the data gate
    - **Property 32: Map_Data is requested only when its layer is on and its zoom is reached**, `app/tests/map/dataGate.property.test.ts`
    - **Validates: Requirements 39.4, 54.2, 37.7**
  - [x] 6.15 Draw the street, vanished and district label layers
    - Add to `layers.ts` at their design-table positions: `districts-explore` (14+, 1 px `--lamp` at 35%, no fill) and `districts-explore-label` (16+); `streets` (15+), `avenues` (13 to below 15) and `streets-sides` (15+, filtered to the Sides of the shown districts, which `streets` filters out) with the shared layout of design 5.2 (`text-transform: uppercase`, `text-letter-spacing 0.12`, `symbol-spacing 300`, `text-keep-upright`, the "· today" part at 0.8 scale on the same line, `--paper` on an `--ink` halo, no line layer under them); `vanished-casing`, `vanished-line` and `vanished-label` (14+, `--oxblood` on a `--paper` halo); `search-district-label` (14–16 at the interior `labelPoint()`, 16+ along `longestEdgeInView()` with `line-center` placement); `pin-blocker` (an invisible image the size of the Pin and the measured Pin_Tag, registered with `updateImage`)
    - The Search District_Labels win every collision and nothing is drawn over the Pin, Pin_Tag or Place_Pin; the label layers go into both the `then` and `today` styles (identical lists), so with one camera the labels sit at the same positions on both sides of the Divider and on `TODAY`; a Map_Data or glyph `error` marks the layers that need it `unavailable` in `MapState.health` with no retry this page load; a newly loaded label set appears with a 300 ms `text-opacity` transition (none under reduced motion) and no placeholder
    - _Requirements: 12.10, 13.2, 13.3, 13.10, 13.14, 13.15, 14.7, 14.8, 40.1, 40.2, 40.3, 40.4, 40.5, 40.6, 40.7, 41.5_
  - [x]* 6.16 Write unit tests for the label layers
    - Layer order and zoom ranges against the design table; the street label layout keys; no line layer under a Street_Label; `streets` excludes the `streets-sides` lines; a token contrast test (`--paper` on `--ink` ≥ 4.5:1, `--lamp` against `--sepia` ≥ 3:1, `--oxblood` on `--paper` ≥ 4.5:1) over `app/src/app/styles/tokens.css`; the `health` change on a source error
    - _Requirements: 13.11, 13.15, 14.7, 40.3, 40.5, 40.7_
  - [x] 6.17 Add the Map_Data and glyph budgets to the Budget_Check
    - `app/scripts/budget-check.mjs`: District_Set ≤ 60 KB, Avenue_Label_Set ≤ 40 KB, Street_Label_Set ≤ 200 KB, Vanished_Street_Set ≤ 20 KB, Landmark_Set ≤ 40 KB gzip; each glyph file ≤ 120 KB uncompressed and at most four; print each size with its limit; fail when a first-load chunk or a `map-island` file holds Map_Data or glyph content
    - _Requirements: 54.1, 54.4_
  - [x] 6.18 Add the explore-by-labels flow and screenshots
    - As built: `app/e2e/explore.spec.ts` (flows.spec.ts is keyboard-only), with a `camera` action in `scripts/screens.ts` that jumps the Fixture_Mode `window.__poMaps.then` map. At both Viewports: Map_Home panned and zoomed by pointer and keyboard; Avenue_Labels at zoom 13 and Street_Labels at zoom 16 in the East Village (checked with `queryRenderedFeatures` on the `then` map, exposed only in Fixture_Mode builds); every `/map-data/` and `/map-glyphs/` request is HTTP 200 from our origin; no request leaves the local server. `screens.json`: `map-explore-z13` (Home_Camera) and `map-explore-z16` (East Village Landing_Camera).
    - _Requirements: 35.9, 35.11, 35.12_
  - [x] 6.19 Checkpoint: map data and street labels
    - Re-run `.venv/bin/python pipeline/build_street_labels.py`, `build_vanished_streets.py`, `build_district_set.py` and `npm --prefix app run glyphs:build` and check the committed outputs are byte-identical; read the street-label report's `inside_outlines`-only list and the vanished report's San Juan Hill list and send both to the coordinator. Run `bash scripts/regression-check.sh` (at most 45 s, 50 s hard cap) and `bash scripts/e2e.sh`; review `map-explore-z13` and `map-explore-z16` at 390 and 1440 px once. Ensure all tests pass, ask the user if questions arise.
    - _Requirements: 36.1, 36.2, 36.4, 36.5_

- [x] 6A. The colour photo: Colour_Tone, Light_Grade and Show original
  - Added 26 Nov 2026 by the coordinator (owner direction "colorise it ... in a modern premium way", choice "Colour photo + map view"). Inserted after group 6 so that later numbers stay stable. Design section 23
  - [x] 6A.1 Fetch the extra TIGER files
    - `data/fetch_data.sh`: TIGER 2024 AREAWATER for 36061, 36047, 36081, 36005, 34017 and 34003, the NJ AREALM (`tl_2024_34_arealm`), and the edges of 36047, 36081 and 36005, listed like the others (the script keeps no checksums); `tests/test_fetch_data.py` covers the new entries offline. As built: the AREAWATER files; the other boroughs' edges and the NJ AREALM wait until needed (Q42)
    - _Requirements: 56.3_
  - [x] 6A.2 Implement the Colour_Mask builder
    - `pipeline/build_colour_masks.py` (offline): water from `data/ref/shoreline_1950.json` when present, else TIGER AREAWATER with `data/ref/shoreline_corrections.json`; parks K2180 to K2189; streets S1100 to S1400 with `w` 28 or 16 m by the `is_avenue` rule; clip to the Manhattan_Tile_Bounds grown by 500 m; 1 m simplification, 6 decimals, sorted keys, `sha8`; exit 1 and write nothing above 3 MB; `copy-data.mjs` copies it and `next.config.ts` traces it for `/api/tiles` only; `tests/test_colour_masks.py`: determinism under input permutation, the size limit, Welfare Island and Governors Island are holes in the water
    - _Requirements: 56.3, 56.9, 59.6_
  - [x] 6A.3 Implement the Class_Mask rasteriser
    - `app/src/lib/tiles/masks.ts` (pure): world-unit conversion and a zoom-12 bbox grid index built once per instance; `classMasks(z, x, y, margin)` returns water, park and street coverage by 4 × 4 sub-samples at absolute world-pixel positions, the street mask from zoom 15; unit tests on a square, a polygon with a hole and a line of known width
    - _Requirements: 56.3, 56.4, 56.8_
  - [x] 6A.4 Write property test for mask agreement across a tile edge
    - **Property 34: The Class_Masks agree across a tile edge** (required), `app/tests/tiles/masks.property.test.ts` (fast-check, synthetic polygons and lines, random zoom 11 to 19 and tile)
    - **Validates: Requirements 56.3, 56.4**
  - [x] 6A.5 Implement the Colour_Tone and the Light_Grade
    - `app/src/lib/tiles/tone.ts`: `TONE.ramps` from the steering table, the colouring of design 23.4 over the masks, No_Data last; `today` through the Light_Grade (design 23.5); `TONE_ALGORITHM_VERSION = 3`; the Tone_Version adds the Colour_Mask_Data `sha8`; the Duotone and Muted_Tone code and their constants are removed; a test compares `TONE.ramps` and the map palette with `.kiro/steering/design-system.md`
    - _Requirements: 56.1, 56.2, 56.5, 56.7, 56.10, 56.13_
  - [x] 6A.6 Rewrite the tone property tests for colour
    - **Property 35: The Colour_Tone stays in the palette** and **Property 36: The Colour_Tone is deterministic** (required) in `app/tests/tiles/tonePure.property.test.ts`; Property 6 keeps its per-pixel lightness half; Property 7 (the Duotone line) is retired in favour of 35; Property 8 is restated for the Light_Grade (saturation never rises, hue within 2° for source saturation ≥ 0.1)
    - **Validates: Requirements 56.2, 56.5, 56.6, 56.7, 56.10**
  - [x] 6A.7 Serve the Original_View
    - `tone=original` in `lib/tiles/validate.ts` (any other value, a repeated `tone` or `tone` on `today` is a 404 like any unknown query, as built) and the Tile_Proxy (gray through `TONE.levels`, single-channel JPEG within 45 KB, the same cache rules); `tileTemplate` gains the optional tone; route tests
    - _Requirements: 57.2_
  - [x] 6A.8 Add the CPU budget test
    - `app/tests/tiles/toneBudget.test.ts` (design 23.7): 20 evenly spread Fixture_Tile_Set tiles, best of three runs, p95 CPU ≤ 60 ms; runs with `TONE_BUDGET=1` as its own `scripts/e2e.sh` step over the whole set (`tests/results/tmp/tone-budget.json`), not in the parallel regression check
    - _Requirements: 56.8_
  - [x] 6A.9 Rebuild the Hero_Image in colour
    - `npm run hero:build` with the Colour_Tone; caps of Req 29 kept; the Hero alignment property (17) still passes
    - _Requirements: 56.11_
  - [x] 6A.10 Add the Show original toggle
    - `MapState.original` and `setOriginal`; the `aerial-original` source and layer added on first use; the toggle in the Base_Switch group (Photo only; before group 6B lands, beside the ZoomButtons), with `aria-pressed`, press and hold (250 ms) and Enter/Space; unit tests for the timer logic with fake timers and for "no Original_View tile before first use"
    - _Requirements: 57.1, 57.3, 57.4, 57.5_
  - [x] 6A.11 Say what the colour is on How it works
    - The "Colour and the drawn map" section of design 24.6 (the colour half now); a content test checks the statements of Req 57.6
    - _Requirements: 57.6_
  - [x] 6A.12 Checkpoint: the colour photo
    - Rebuild the Colour_Mask_Data and check it is byte-identical; run `bash scripts/regression-check.sh` (at most 45 s, 50 s hard cap) and `bash scripts/e2e.sh`; add and review `map-photo-z13`, `map-photo-z16` and `map-photo-original` at 390 and 1440 px; look at the recorded Hudson tiles for the two mock defects (Req 56.13). Ensure all tests pass, ask the user if questions arise.
    - _Requirements: 36.1, 36.2, 36.4, 56.13_

- [x] 6B. The drawn map, the 1950 shoreline and the Base_Switch
  - Added 26 Nov 2026 by the coordinator. Design section 24. The Base_Switch is here rather than with the Layers_Control (group 7) because it needs both bases and is separate from the overlays (Req 60.7)
  - [x] 6B.1 Record the Shoreline_Tile_Set (coordinator)
    - Tile_Recorder plan `shoreline` (design 24.1), run by the coordinator with the key; raw tiles in `data/shoreline-tiles/` (gitignored), committed `manifest.json` with SHA-256 per tile. Kiro never runs it
    - _Requirements: 59.1_
  - [x] 6B.2 Implement the Shoreline_Builder
    - `pipeline/build_shoreline_1950.py` (design 24.2) with `data/ref/shoreline_corrections.json` (sourced: Battery Park City at least); `shoreline_tiles_missing` fallback; report and review image; tests: Battery Park City point is water, determinism (Property 39), the fallback. As built 26 Nov 2026: the owner approved the recording ("yes record the piers"); 175 tiles recorded; 255 pier rings traced (design 24.2, as built)
    - _Requirements: 59.1, 59.2, 59.3, 59.4, 59.5_
  - [x]* 6B.3 Write property test for Shoreline_Builder determinism
    - **Property 39: The Shoreline_Builder is deterministic**, `tests/test_shoreline_1950.py` (Hypothesis, small synthetic rasters and polygons)
    - **Validates: Requirements 59.5**
  - [x] 6B.4 Implement the Basemap builder
    - `pipeline/build_basemap.py` (design 24.3), `basemap.<sha8>.json` via `map_data.py` with a 120 KB gzip limit (`GZIP_LIMITS`, `FILE_SETS`, the budget check of task 6.17); determinism test
    - _Requirements: 58.2, 58.5_
  - [x] 6B.5 Draw the Drawn_Map layers and the Base
    - `layers.ts`: the `map-*` layers of design 24.4 in the order table and a `basemap` Map_Data source; `MapState.base` and `setBase`; base-dependent visibility, background and label paint; the data gate's Map-base zooms (basemap at the first frame or first switch, avenues 11, streets 13); the `map-el` hook for group 7; unit tests for order, palette (only the steering's Map view colours), visibility per base
    - _Requirements: 58.1, 58.2, 58.3, 58.5, 58.6_
  - [x] 6B.6 Build the Base_Switch
    - `components/map/BaseSwitch.tsx` (design 24.5): two `aria-pressed` buttons in a labelled group, "Show original" beside them in Photo; 300 ms cross-fade (none under reduced motion); keyboard; 44 px targets; Property 18's exclusion list gains the Base_Switch and the "Show original" toggle (task 8.x test); component tests
    - _Requirements: 60.1, 60.2, 60.4, 60.5, 60.7_
  - [x] 6B.7 Carry the Base in the Camera_URL
    - Task 9.11's `cameraUrl.ts` formats and parses `base=map` (until group 9 lands, a `base` reader in `lib/map/cameraUrl.ts` with only that rule, which 9.11 extends); **Property 37: The Base round-trips in the Camera_URL** (required) in the Camera_URL property test
    - **Validates: Requirements 60.3**
  - [x] 6B.8 Write the no-tile test for the Drawn_Map
    - **Property 38: The Drawn_Map requests no tile** (required): a unit test over both styles for every Base and toggle state, and an E2E flow that switches to Map and records no `/api/tiles` request after the switch
    - **Validates: Requirements 58.1**
  - [x] 6B.9 Finish How it works and the Compare hook
    - The drawn-map half of design 24.6 (no buildings, the traced shoreline); Req 60.6 noted on task 13.x so the Compare_Action shows Map left of the Divider when the Base is Map
    - _Requirements: 58.4, 60.6_
  - [x] 6B.10 Checkpoint: the drawn map
    - Re-run the Shoreline_Builder and the Basemap builder and check byte-identical outputs; read the shoreline report and review image with the coordinator; run `bash scripts/regression-check.sh` (at most 45 s, 50 s hard cap) and `bash scripts/e2e.sh`; add and review `map-drawn-z13`, `map-drawn-z16` and `map-base-switch-mobile` at 390 and 1440 px. Ensure all tests pass, ask the user if questions arise.
    - _Requirements: 36.1, 36.2, 36.4, 59.4_

- [x] 7. Neighbourhoods, landmarks and the Layers_Control
  - Depends on the coordinator adding the `route` field to the committed `data/ref/landmarks_1950.json` (legs for its five `el` and `highway` entries, `null` elsewhere), the corner `location_text` values and `built_year`. This group is the first whose checkpoint runs landmark checks; groups 2–4 never do. Until then the validator and builder are tested on generated tables, the shipped Landmark_Set is empty, and the landmark E2E flows are skipped with that reason
  - [x] 7.1 Implement the Landmark_Validator
    - `pipeline/landmark_table.py` (plain Python, no schema library, offline): returns a sorted list of `(json_path, rule)` violations for every rule of Req 47.1–47.4 (exact top-level and entry fields with types and enums, `route` legs `{ along, from, to }`, unique ids matching `^[a-z0-9]+(-[a-z0-9]+)*$`, sources with `https://` urls and non-empty title and evidence, Points inside the bounds, length limits, `el`/`highway` route rules, `built` null or a source string of at most 80 characters, `built_year` null or the first four-digit year `built` states (null when it states none), `built_year` after 1950 only when under construction, coordinate sources, Latin-1 names, no unknown field); runs in the Landmark_Builder and, from this group on, in the Regression_Check on the committed table and the Landmark_Fixture (skipped with a reason while the fixture is absent); while the committed table fails, report its violation list to the coordinator
    - As built (26 Nov): `pipeline/landmark_table.py` (`validate`, `first_year`, `main`); a name is checked as drawn (en and em dashes set as hyphens, Req 42.4), and "1930s" states a decade, not a year. The builder runs it and writes its violations to the report and stderr, but stops only on its own compact rules, because the committed table has 8 open content violations that only the coordinator may fix (Req 47.7): the `fate` of landmarks 7, 11, 12, 15, 41, 42 and 43 is over 60 characters, and Governors Island (41) lies outside the Manhattan_Tile_Bounds. `tests/test_landmark_table.py` pins exactly that list
    - _Requirements: 47.1, 47.2, 47.3, 47.4, 47.6, 30.9_
  - [x] 7.2 Write property test for the Landmark_Validator
    - **Property 23: The Landmark_Validator accepts exactly the valid tables** (required), `tests/test_landmark_table.py` (Hypothesis): generated valid tables pass, with `built` drawn as a source-style string (a year, a range with an en dash such as "1906–1908", or a year with a clause such as "1890; rebuilt after a 1911 fire") or null and `built_year` its first four-digit year or null; each generated single violation (among them a `built` over 80 characters, a `built_year` that differs from the first year in `built`, and a `built_year` after 1950 without `under_construction`) yields a violation whose path points at the changed field. Invalid tables are generated in the test, never committed
    - **Validates: Requirements 47.1, 47.2, 47.3, 47.4, 47.5**
  - [x] 7.3 Implement the Landmark_Builder
    - `pipeline/build_landmarks.py` (no network): validate first and exit 1 with the violation list (while the committed table fails the validator, for example without `route` or `built_year`, stop and report to the coordinator); place a Landmark with null `geometry`, no `route` and a Corner_Text at that corner (Block_Rule `intersections`, else the TIGER node shared by both streets within 15 m) with `coord_source` "corner of {a} and {b}, TIGER/Line 2024", else `unplaced`; build Landmark_Lines by following each leg's `along` street between its corners (Dijkstra on edge length, ties by lower TLID), joined in order, simplified at 5 m, else `route_unresolved` with the leg; Neighbourhoods with null `point` reported `no_point`
    - As built 26 Nov 2026 (Claude Code): `pipeline/build_landmarks.py` with a compact validator (ids, https sources, Points, routes for `el`/`highway`); 43 Landmarks (7 placed at corners, Governors Island reported `outside_bounds`), the El drawn on 13 of its 14 legs and the West Side Elevated Highway on 3 of 4 (`route_partial`, Req 48.4 as amended), 29 Neighbourhood points; drawn labels set in U+0020-U+00FF (`title`, en dashes as hyphens) with the card's text beside them; 9.2 KB gzip. Still to do: the full validator and its Property 23 (7.1, 7.2), the provenance and determinism halves (7.4, 7.5), the Map_Icons (circles by fate for now, 7.8)
    - Writes `app/public/map-data/landmarks.<sha8>.json` with only the fields of Req 48.5 plus `from_route`, and Neighbourhood points with `id`, `name_1950`, `name_today`, `nb: true`; the server copy `data/ref/landmarks.json`, copied by `copy-data.mjs`; 40 KB gzip limit; report `tests/results/tmp/landmarks-report.json`; with no table, an empty set and `landmark_table_missing`
    - _Requirements: 46.5, 48.1, 48.2, 48.3, 48.4, 48.5, 48.6, 48.8, 54.1_
  - [x] 7.4 Extend the label provenance property to neighbourhoods
    - **Property 25: A label never shows a name the data does not hold** (required), Neighbourhood_Label half in `tests/test_label_provenance.py`: every neighbourhood text is the `name_1950` and `name_today` of a table Neighbourhood
    - **Validates: Requirements 46.4**
    - As built (26 Nov): `test_property_25_neighbourhood_labels_show_only_table_names` over Property 23's generated tables (every Neighbourhood_Label is its table entry's `name_1950` and `name_today` as drawn, no other field; a Neighbourhood without a point draws none and is reported `no_point`), and a dash case
  - [x] 7.5 Extend the builder determinism property to the Landmark_Builder
    - **Property 26: The map data builders are deterministic** (required), Landmark_Builder half in `tests/test_builder_determinism.py`: any entry order gives a byte-identical Landmark_Set and report
    - **Validates: Requirements 48.6**
    - As built (26 Nov): `test_property_26_landmark_builder_is_order_free`: shuffled landmark and neighbourhood lists give byte-identical Map_Data, server copy and report
  - [x] 7.6 Build the Landmark_Fixture and its tile plan
    - Table fixed (26 Nov, owner approved the text): the seven `fate` strings over 60 characters were shortened with the same facts, and Governors Island (south of the Manhattan_Tile_Bounds) keeps its card with `geometry` and `coord_source` null; the committed table now passes the validator and `tests/test_landmark_table.py` asserts no violation
    - Once the committed table passes the validator: `app/tests/fixtures/map/landmarks_fixture.json`, entries copied unchanged from it for the two Demo_Areas, including one Landmark whose Compare_Action camera the E2E_Suite uses; its built `landmarks_fixture.<sha8>.json` named in `dataManifest.json`; a Fixture_Mode build (decided at build time) reads it in the client and its server copy in the Here_Route. The executing session copies entries and writes nothing of its own into them (Req 47.7)
    - `app/scripts/record-tiles.ts --dry`: list the Compare_Action camera tiles not already in the Fixture_Tile_Set in a separate `landmark_fixture` list with count and bytes; the limits of 900 tiles and 12 MB stay
    - As built (26 Nov): `pipeline/build_landmark_fixture.py` writes `app/tests/fixtures/map/landmarks_fixture.json` from the committed table by id (Stuyvesant Town, the `COMPARE_ID`; the Hotel Brevoort; the Third Avenue El; the Hudson River liner piers; the West Side Elevated Highway; the Neighbourhoods Lower East Side (East Village point) and Hell's Kitchen), entries unchanged, and refuses an invalid table or a missing id; `tests/test_landmark_fixture.py` checks it passes the validator, equals the table's entries and is current. The Tile_Recorder plan gains the `landmarkFixture` cameras (Stuyvesant Town at zoom 16, `half` padding, `1951` and `today`, both Viewports) and `landmark_fixture`: 62 tiles no other camera needs; 616 tiles in all. Not built: a Fixture_Mode switch to a `landmarks_fixture.<sha8>.json` Landmark_Set, because Req 48.8 makes the E2E_Suite use the fixture only while no Landmark_Table is committed; one is, so the E2E_Suite draws the real Landmark_Set
    - _Requirements: 11.9, 34.8, 47.6, 47.7, 48.8_
  - [x] 7.7 COORDINATOR STEP (approved): record the Landmark_Fixture camera tiles
    - Same terms as task 4.4: the coordinator runs the Tile_Recorder for the `landmark_fixture` list only and commits the tiles and the updated `manifest.json`. The executing session stops after task 7.6's dry plan and reports the list; task 4.5's hygiene test then covers the new tiles
    - As built (26 Nov, owner approved): the Tile_Recorder ran the whole 616-tile plan into an empty scratch directory with NYC_API_KEY from the environment; the 554 committed tiles came back byte-identical and the 62 `landmark_fixture` tiles (833,980 bytes) were added, 0 missing; the set is now 616 tiles, 8,137,373 bytes, inside the 900-tile and 12 MB limits; `tests/tiles/fixtureSet.test.ts` covers them
    - _Requirements: 11.6, 11.9, 36.4_
  - [x] 7.8 Add the Map_Icons
    - `app/src/lib/map/icons/*.svg` and `icons.ts`: one 16 × 16 single-path SVG per Point kind (13 icons), each ≤ 1.5 KB; drawn on `styleimagemissing` to a canvas at pixel ratio 2 (20 px ground by fate: `--oxblood` for demolished, closed, moved; `--sepia` for standing, renamed; a dashed ring with no fill for under construction; a 1.5 px `--paper` ring) and added with `addImage("lm-<kind>-<fate>", …)`; no sprite, no request. A unit test checks at most 16 icons of at most 1.5 KB each
    - As built (26 Nov): `lib/map/icons.ts` (13 `ICON_PATHS`, `drawIcon`, `parseIconName`) with the same paths in `lib/map/icons/*.svg`; the `landmark-dots` layer is now a symbol layer whose `icon-image` is `lm-<kind>-<fate_kind>` or `lm-<kind>-uc` under construction (written inline in layers.ts so the paths stay out of the Map_Chunk); `attachExplore` draws an icon on `styleimagemissing`, on both maps. Test: `tests/map/icons.test.ts`
    - _Requirements: 42.5, 49.2_
  - [x] 7.9 Implement tap detection
    - `app/src/lib/map/tap.ts`: a pointer down and up within 6 px and 500 ms, not on a Map_Control, is a tap, acted on after 300 ms unless a double-tap or double-click arrives (design N8); drags, pinches, wheels and double-clicks open nothing; a tap tests the `landmarks` layer (44 × 44 px box on touch, 24 × 24 px with a mouse), then `landmark-line` within 12 px, and otherwise calls `openPlaceAt(lngLat)` on the controller (wired to the Place_Card in task 9.5)
    - _Requirements: 37.3, 37.4, 49.5_
  - [x]* 7.10 Write unit tests for tap detection
    - Boundaries at 5, 6 and 7 px and at 499, 500 and 501 ms; a double-click and a drag open nothing; the hit-box sizes per pointer type
    - _Requirements: 37.3, 37.4, 49.5_
    - As built (26 Nov): `app/tests/map/tap.test.ts` (5/6/7 px and 499/500/501 ms, double-click, drag, detach; the 22 px touch and 12 px mouse marker boxes and the 12 px line box of `landmarkAt`). Fix it found: `attachTap` had no 500 ms limit (Req 37.3), so a long press opened a card; it now records the `mousedown` or `touchstart` and drops a click more than 500 ms or 6 px from it (`TAP_MAX_PRESS_MS`, `TAP_MAX_MOVE_PX`)
  - [x] 7.11 Draw the neighbourhood and landmark layers
    - Add to `layers.ts`: `neighbourhoods` (11 to below 15, Inter Tight SemiBold capitals, `text-letter-spacing 0.3`, `--paper` on an `--ink` halo, "today: {name_today}" second line at 0.7 scale when it differs); `landmarks` (from each `min_zoom`, icon `lm-<kind>-<fate>` and name, `text-optional: true`, `symbol-sort-key = min_zoom * 1000 + idRank`); `landmark-line-casing` and `landmark-line` (12+, `el` 3 px `--sepia` on a 1 px `--paper` casing with a 7 px tick line `[0.15, 2]`, `highway` two offset 1.5 px lines on a `--paper` casing). They yield to the Pin, Pin_Tag, Place_Pin and Search District_Labels; no person value
    - _Requirements: 46.1, 46.2, 46.3, 49.1, 49.2, 49.3, 49.4, 49.6, 13.15_
  - [x] 7.12 Build the Landmark_Card
    - `components/map/LandmarkCard.tsx` and `PanelRouter.tsx` (chooses the Panel view from the page content and `MapController.card`): heading `name`, "Today: {name_today}", the state line from `status_1950`, "Built {built}", the `fate`, the `note`, "Some details are less certain; see the sources." for `medium`, "Route drawn along today's streets from the 1950 description; approximate." when `from_route`, the sources as links named by their titles, a close button; only Landmark_Set text plus these fixed strings. The Compare_Action is added in task 13.6
    - `camera.ts cardMove(target, visibleBounds, reducedMotion)`: jump under reduced motion, an eased move of at most 600 ms when the target is in view, the Flight rules of Req 17.2 when it is outside; a card opened for an out-of-view Landmark moves there. Focus moves to the card heading with one polite announcement; close or Escape restores the previous Panel content and returns focus to the opener, or to the map canvas after a tap
    - _Requirements: 27.10, 28.5, 31.8, 31.9, 50.1, 50.2, 50.3, 50.5, 50.6_
  - [x] 7.13 Write property test for landmark sources and fields
    - **Property 24: Every landmark shown comes from a valid, sourced entry and carries only allowed fields** (required): builder half in `tests/test_landmarks_builder.py` (Hypothesis, generated valid tables), card half in `app/tests/map/landmarkCard.property.test.tsx` (every rendered text is a feature field value or a fixed string)
    - **Validates: Requirements 48.5, 48.7, 49.6, 50.2, 30.9**
    - As built (26 Nov): `tests/test_landmarks_builder.py` (allowed fields only, values and sources equal to the entry, server copy only the card fields) and `app/tests/map/landmarkCard.property.test.tsx` (each run loads a fresh card module over a generated Landmark_Set; every leaf text is a field value, with "Today: " or "Built " where the card adds it, or a fixed string)
  - [x] 7.14 Build the Landmarks_In_View list
    - `app/src/lib/map/landmarksInView.ts` (pure) and `components/map/LandmarksInView.tsx`: heading "Landmarks in view", at most 12 links "{name}" (accessible name "{name}, 1950 landmark") nearest the visible-area centre first, each with its `fate` as text; "and {k} more; zoom in to see them"; "No 1950 landmarks in view."; "Landmarks are switched off."; updated on `moveend` at most once per 300 ms, no live region, at the foot of the Panel so nothing above it moves; a link opens the Landmark_Card
    - As built (26 Nov): `lib/map/landmarksInView.ts` (pure ranking and `nearestScreenPoint`), `attachInView` in `lib/map/live.ts` (300 ms after `moveend` and on a layer change, from `queryRenderedFeatures` on the landmark layers, nearest the `visibleCentre`, now in `lib/map/visible.ts`), sent by the `po:landmarks-in-view` event to `components/map/LandmarksInView.tsx`, which MapShell mounts after the PanelRouter so it is the Panel foot on every Map_App screen; nothing shows before the map is live; a link's href is `?landmark=<id>` and its click opens the card (`po:open-landmark`)
    - _Requirements: 27.11, 37.5, 51.1, 51.2, 51.3, 51.4, 51.5_
  - [x]* 7.15 Write property test for Landmarks_In_View
    - **Property 31: Landmarks_In_View lists at most 12, nearest first, and counts the rest**, `app/tests/map/landmarksInView.property.test.ts` (as built: in `app/tests/map/landmarksInView.test.tsx`)
    - **Validates: Requirements 51.1, 51.2, 51.3, 51.4**
  - [x] 7.16 Build the Layers_Control
    - `components/map/LayersControl.tsx`: button "Layers" (`aria-expanded`, `aria-controls`, ≥ 44 × 44 px) opening a fieldset "Map layers" of four native checkboxes ("1950 districts", "Landmarks", "Street names", "Neighbourhoods"), all on at every load, kept in the controller for the tab and stored nowhere; Escape or an outside click closes and returns focus to the button; ≤ 240 px wide over the Map_View only, top right beside the What_Is_Here_Control slot; "not loading right now" beside a layer whose `health` is `unavailable`
    - `app/src/lib/map/layerVisibility.ts` (pure): the toggle-to-layer table of design section 20; the Search layers have no toggle; a change calls `setLayoutProperty` at once and changes no Search, Lookup or Panel content other than the Landmarks_In_View statement
    - _Requirements: 12.9, 13.14, 14.7, 53.1, 53.2, 53.3, 53.4, 53.5, 53.6_
  - [x] 7.17 Write property test for the layer toggles
    - **Property 28: The layer toggles never change the searched district outlines or the answer** (required), `app/tests/map/layerVisibility.property.test.ts`
    - **Validates: Requirements 13.14, 53.3, 53.6, 22.7**
    - As built (26 Nov): `app/tests/map/layerVisibility.property.test.ts` drives generated overlays and toggle sequences through the MapController and `attachExplore` on a fake map: the overlay, card, notice and sheet keep their identity, every visibility call is a toggle layer set to its toggle, no search layer or search source is touched, and no filter changes
  - [x] 7.18 Write Layers_Control and Landmark_Card example tests
    - `app/tests/map/layersControl.test.tsx`: markup, names, Space, Tab, Escape and outside click, focus return, "not loading right now", no storage or cookie write; `app/tests/map/landmarkCard.test.tsx`: every line, the medium-confidence line, the route line, sources as links named by title, close and focus return
    - _Requirements: 34.8, 50.1, 50.3, 53.1, 53.2, 53.4, 14.7_
    - As built (26 Nov): `tests/map/layersControl.test.tsx` and `tests/map/landmarkCard.test.tsx`. Two fixes they found: the Layers_Control did not close on a press outside it (Req 53.4; now a capture `pointerdown` listener while open, focus back on the button), and the card's state lines now read as Req 50.1 says ("Standing in April 1950", "Operating in April 1950", "Under construction in April 1950"; `LANDMARK_STATUS`, exported). The close button stays at the card's top right, as on the Place_Card
  - [x] 7.19 Add the landmark and layers flows and screenshots
    - `flows.spec.ts` at both Viewports: Neighbourhood_Labels at zoom 13 added to the explore flow of task 6.18; a Landmark_Marker of the Landmark_Fixture → Landmark_Card (compare is added in task 13.8); each layer of the Layers_Control switched off and on, with the Search overlays unchanged. `screens.json`: `map-landmark-card`, `map-layers-open`, `map-layers-off`. Landmark assertions are skipped with a stated reason until the Landmark_Fixture exists
    - _Requirements: 35.9, 35.11, 35.12_
    - As built (27 Nov): `e2e/mapFlows.spec.ts` (the map flows live there; `flows.spec.ts` keeps the keyboard-only flows) at both Viewports: a Neighbourhood_Label rendered at zoom 13; a tap on the Landmark_Fixture's Stuyvesant Town opens its Landmark_Card; on the 74 E 7th St Map_Record each Layers_Control checkbox hides and shows its layer while the search overlay layers keep their visibility and the Record_Panel stays. `map-landmark-card` is now `stuyvesant-town` at the recorded Landmark_Fixture camera; `map-layers-open` and `map-layers-off` were there
  - [x] 7.20 Checkpoint: neighbourhoods, landmarks and layers
    - Re-run `.venv/bin/python pipeline/build_landmarks.py` and check the committed outputs are byte-identical; send `landmarks-report.json` (`unplaced`, `route_unresolved`, `no_point`) to the coordinator. Run `bash scripts/regression-check.sh` (at most 45 s, 50 s hard cap) and `bash scripts/e2e.sh`; review `map-landmark-card`, `map-layers-open` and `map-layers-off` at 390 and 1440 px once. Ensure all tests pass, ask the user if questions arise.
    - _Requirements: 36.1, 36.2, 36.4, 36.5_

    - Run 27 Nov (Claude Code): `bash scripts/regression-check.sh` 41 s at load 3, all steps pass; `bash scripts/e2e.sh` all steps pass (202 Playwright tests with axe on every screen, Budget_Check, Lighthouse 100/100/100/100 on Map_Home, the Map_Record and the Map_Exhibition); the Screenshot_Set reviewed once at 390 and 1440 px on contact sheets. `build_landmarks.py` re-run: committed outputs byte-identical. `landmarks-report.json` (sent to the owner in the morning status): `unplaced` governors-island (no point, off the 1951 photo, owner-approved); `route_unresolved` none; `route_partial` third-avenue-el (leg 2 of 14) and west-side-elevated-highway (leg 3 of 4); `no_point` six Neighbourhoods (bowery, flower-district, fur-district, italian-harlem, san-juan-hill, spanish-harlem). `map-landmark-card-stuyvesant-town`, `map-layers-open` and `map-layers-off` reviewed
- [x] 8. Map_Home, search on the map and the re-hosted answer screens
  - The visual fixes of the coordinator's issue list for these screens are made here, in the Panel, not on the retiring pages (Req 55)
  - [x] 8.1 Build the Panel, Home_Card and Map_Search_Field
    - `components/map/Panel.tsx` (424 px opaque `--ink` column ≥ 900 px, no backdrop blur, internal scroll, search pinned; below 900 px a plain stacked panel until group 14), `HomeCard.tsx` (h1 "Who lived here before you?", lede, Try_Chip `74 E 7th St, Manhattan`, San Juan Hill door with one sourced Exhibition_Text sentence, How_It_Works link; no Boston chip, door or Suggestion), the Landmarks_In_View under the Home_Card, `MapSearchField.tsx` wrapping `Combobox` with Manhattan-only Suggestions, `<house> <street>, Manhattan` with the city in a lighter weight, split on the last comma (default `Manhattan`), Boston Coverage_Alias/ZIP navigates to the Boston Record_URL, inline empty error with `aria-describedby`, button "Search 1950", no keystroke sent to a server
    - Closing a card on Map_Home shows the Home_Card again, keeps the camera and removes the Place_Pin
    - As built 26 Nov 2026 (Claude Code): the Panel keeps MapShell's column; the Home_Card is `(map)/page.tsx` with `MapSearch` (the Reading_Screen and status under the field) and `MapSearchField` (Combobox `onlyCity`); the city part of a chosen Suggestion is not yet set in a lighter weight; the Landmarks_In_View waits for group 7. The Boston answer scenarios of the Screenshot_Set run on their Boston Record_URL (Req 16.4)
    - _Requirements: 12.7, 15.1, 15.2, 15.3, 15.4, 15.8, 16.1, 16.2, 16.3, 16.4, 16.5, 16.6, 16.7, 18.9, 37.5_
  - [x]* 8.2 Write component tests for the Map_Search_Field and Home_Card
    - Manhattan-only list, comma split, Boston navigation, empty error, Try_Chip focus move, fetch called only with the static suggest paths
    - _Requirements: 15.3, 15.4, 16.1, 16.3, 16.4, 16.5, 16.7_
  - [x] 8.3 Run the Search on the map
    - Host the reused `SearchApp` in the Panel and expose `submitSearch({ address, city })`, the one entry point the form and the Place_Action share; Reading_Screen in place of the Home_Card; on a Resolve_Response with a position, the `then` map `flyTo(landingCamera(...))` 1.6 s with the `--ease` bezier and `essential: true` (instant `jumpTo` under reduced motion), follower synced; overlays fade in 500 ms, then Pin and Pin_Tag 0.6→1 over 300 ms; no position → fit candidate outlines; outcome routing per Req 17.7–17.9 (Searched_Districts_Map replaced by on-map overlays); cancel keeps the camera and field text and clears overlays; a Search from a record flies from the current camera; polite live region "Map moved to {address}, district {ED}" once; back navigation to `/` shows the Home_Card and clears Pin and overlays
    - The map stays explorable during and after a Search: visitor camera events reach only the explore state, which a unit test asserts
    - As built (27 Nov, audit of this task by Claude Code): the Search runs in the Panel through `useSearchOnMap` (overlay of every candidate, the Pin, one Flight per Search of 1.6 s on the `--ease` bezier with `essential: true`, a jump under reduced motion; the overlay cleared and the camera kept when the Home content returns); added now: the polite "Map moved to {address}, district {ED}" (EDs joined by "and") said once when the camera arrives (`mapMovedText`, a `data-map-moved` status region in MapShell, `FlyOptions.announce`; `tests/map/mapMoved.test.ts`). Not built at first: the 500 ms overlay fade-in and the Pin and Pin_Tag 0.6 to 1 entrance over 300 ms
    - As built (27 Nov, owner decision to build it): `fadeInOverlay` (overlay.ts, `OVERLAY_ENTRANCE`): a new Search's District_Overlays, Vanished_Segment and District_Labels fade in from 0 over 500 ms, then the Pin from 0.6 of its opacity over 300 ms, each back to its style value; the Pin_Tag does the same in CSS (`.enter`, keyed by the Pin). It runs only when a new overlay appears on a live map (MapIsland), never on a direct load or a Pin_Tag text change, and not under reduced motion. `tests/map/overlayEntrance.test.ts`
    - _Requirements: 15.7, 17.1, 17.2, 17.3, 17.4, 17.5, 17.6, 17.7, 17.8, 17.9, 17.10, 17.11, 17.13, 17.15_
  - [x] 8.4 Re-host the progress line in the Panel
    - The Reading_Screen's Ledger_Line and Reel fit the Panel (and later the `half` sheet); `ledgerLines()` in `app/src/lib/ui/ledger.ts` gives "District {ED} · {n} sheets" (for example "District 31-533 · 34 sheets") while no sheet of a one-ED Lookup has finished, and "sheet {k} of {n}" from the first finished sheet on, so it never reads "sheet 0 of {n}"; caps and the fade rule of Req 4.4 and 4.5 unchanged
    - As built (26 Nov): `PROGRESS_TEXT.scanning` (messages.ts, used by `ledgerLines`) reads "District 31-533 · 34 sheets" until the first sheet is finished, then "sheet k of n"; the Reading_Screen already sat in the Panel from group 8
    - _Requirements: 4.1, 4.4, 4.5, 4.6_
  - [x] 8.5 Write the ledger first-sheet example test
    - In `app/tests/ui/ledger.test.ts`: a one-ED Lookup with no finished sheet reads "District 31-533 · 34 sheets"; after one finished sheet it reads "District 31-533 · sheet 1 of 34"; no Fixture_Scenario produces "sheet 0"; the 40/48 caps still hold
    - As built (26 Nov): in `tests/ui/ledger.test.ts`, with Property 3 (`ledger.property.test.ts`) and `ledgerLine.test.tsx` updated to the new first form
    - _Requirements: 4.4, 4.6_
  - [x] 8.6 Re-host the answer screens in the Panel with the visual fixes
    - The Not_Found_Answer, Partial_Answer, Not_Placed_Screen, not covered screen (Manhattan Try_Chip only), Service_State screens, Offline demo screen and Fixture_Mode miss screen render in the Panel with the on-map overlays and an address-only Pin_Tag
    - Fixes: the Offline demo and Fixture_Mode miss screens (`components/FixtureMiss`) set body text in `var(--font-text)` and only the heading in `var(--font-display)`; `answer.ts partialStatements(report)` (pure) leaves out the separate budget sentence when the Search_Report `message` already says the reading limit was reached, so it is said once; "Search again" gets `margin-block-start: var(--space-block)`, `min-height` and `min-inline-size` 44 px and touches no other element
    - Several districts (`erased_w63` has four): every candidate with a geometry is drawn; `landingCamera()` picks the largest zoom from 16 down to 14 at which the District_Label boxes (from the glyph advance table) and the Pin_Tag box fit inside the visible area with no overlap and no clipping; labels at the interior points with `text-variable-anchor: ["top", "bottom", "left", "right"]` and `text-radial-offset 0.8`
    - As built (26 Nov), the fixes: `partialStatements` in `lib/ui/answer.ts` (the budget sentence only when the lead does not already say the reading limit was reached), the Offline demo body in the Text_Font (`.leadText`), and "Search again" with its own space above and 44 px minimums. Not verified here: the label-fit `landingCamera` for several districts
    - As built (26 Nov, later): `landingCamera(…, { labels })` with `labelFitZoom` (camera.ts): several districts land at 14 to 16 (`LANDING_ZOOM.severalMax`; before this the app could land at 17 on desktop, past the tile plan's 16), at the largest quarter-step zoom at which every District_Label box (its interior point, the `top` anchor 0.8 em below, `districtLabelWidth` from Plex Mono's single 600-unit advance plus the 0.12 em tracking) lies in the visible area with no two overlapping; `searchCamera` and the Tile_Recorder plan pass the same labels, and the plan is unchanged (616 tiles). At 390 px no zoom from 16 to 14 held the three erased_w63 labels ("DISTRICT 31-3xx · 1950", 174 px each) apart. Owner decision (27 Nov): below 900 px several districts are labelled by their ED alone, "31-321", the style of the explore District_Labels (`districtLabelText`); the Panel names them in full. Those fit apart at the outline fit (`labelFitZoom` now tries the fit zoom itself before its quarter steps), so the phone camera and the tile plan are unchanged. The point labels also no longer wrap (`text-max-width` 40; the default broke the ED after "31-")
    - _Requirements: 13.13, 13.16, 17.8, 17.9, 25.4, 55.1, 55.2, 55.3, 55.4_
  - [x] 8.7 Write answer-screen example tests
    - `partialStatements` for the `partial` scenario states the limit once; the FixtureMiss and Offline demo body text uses the Text_Font class and the heading the Display_Font class; `landingCamera()` for the four `erased_w63` outlines returns a camera at which no two label boxes overlap and the Pin_Tag box lies inside the visible area at both Viewports
    - As built (26 Nov), in part: `partialStatements` and the miss-screen fonts in `tests/ui/answer.test.tsx`; not yet the `landingCamera` label-overlap test for `erased_w63`
    - As built (26 Nov, later): `tests/map/labelFit.test.ts`: the label width from the monospaced advance; the three erased_w63 outlines with a geometry (of four candidates); at 1440 px the camera is at most 16 with every label inside the visible area and none overlapping; at 390 px no zoom fits, so the outline fit is kept (the limit above). No erased_w63 position exists, so there is no Pin_Tag to fit
    - _Requirements: 13.16, 55.1, 55.2_
  - [x] 8.8 Write property test that no Map_App state renders a choice control
    - **Property 18: No Map_App state renders a choice control other than the excluded controls** (required); update the experience Property 16 test in `app/tests/ui/answer.test.tsx` to exclude, by role and accessible name, the Map_Controls (Year_Switch, Compare_Slider and Layer_Tags, zoom buttons, Layers_Control, What_Is_Here_Control, sheet handle), the Card_Actions, the Layers_Control checkboxes and the Landmarks_In_View links, and still fail on any other radio group, select, button list or selectable outline that offers a district, Candidate or neighbourhood
    - **Validates: Requirements 17.12, 33.4, 33.5**
    - As built (26 Nov): `app/tests/map/choiceControls.ts` holds the exclusions by role and accessible name (the Map_Controls, the Base_Switch and Show original, the Card_Actions with Back and the nearest-landmark line, the Layers_Control checkboxes, the Landmarks_In_View links, Share and its field) and `choiceControls()`, which lists every other control; `tests/map/noChoice.property.test.tsx` renders the Map_Controls, the open Layers_Control, a generated Place_Card and Landmarks_In_View list and expects none, and checks that a planted district radio group, select, button list, focusable outline, listbox or "pick" text is caught; Property 16 in `tests/ui/answer.test.tsx` uses the same check
  - [x] 8.9 Retire the reading-room Home
    - After a grep confirms no other screen uses them, delete `components/HomePrint`, `components/Door` (Door_Card pair), `components/HeroIntro`, `components/HomeSearch`, the Lamp_Vignette Home styles in `page.module.css`, `app/scripts/build-home-print.ts`, `lib/images/homePrint.ts`, `public/home/print.*` and their tests; `(map)/page.tsx` renders only the Map_Home, statically prerendered with the Fixture_Mode badge decided at build time; set the Home floors of `app/scripts/lighthouse-check.mjs` to Req 29.8 (performance ≥ 98, others 100, LCP < 1.8 s, CLS 0)
    - As built (26 Nov, later): `components/HeroIntro` (no user left) is removed too; `components/Door` stays because Map_Home's San Juan Hill Door_Card uses it, and `components/HomeSearch` stays because MapSearch uses its stylesheet and the experience SearchApp tests drive its two-field form
    - As built (26 Nov, Req 33.3): the Home_Print had no user left on any screen, so its component, `lib/images/homePrint.ts`, `scripts/build-home-print.ts`, `public/home/print.*`, the `home-print:build` script and its two test files are removed; the E2E check that Map_Home requests no Home_Print stays
    - _Requirements: 15.5, 15.6, 29.8, 33.3_
    - Closed (27 Nov): no Lamp_Vignette style is left in `(map)/page.module.css`; the Home floors of `lighthouse-check.mjs` are stricter than Req 29.8 (all 100, LCP < 1.2 s, CLS 0) and pass (100/100/100/100, LCP 0.91 s)
  - [x] 8.10 Add the search flow, the answer layout checks and screenshots
    - `flows.spec.ts` at both Viewports: search 74 E 7th St → Flight → Landing_Camera with the 31-533 overlay and Pin (the Record_Panel heading is asserted in task 10.4); `erased_w63` shows four District_Labels (`queryRenderedFeatures`) with no two overlapping and the Pin_Tag unclipped; the "Search again" bounding box touches no other element; `screens.json`: `map-home-suggestions`, `map-reading-scanning`, `map-reading-flight` (animations paused), `map-erased-w63`, `map-partial`; remove the old Home entries
    - _Requirements: 13.16, 35.1, 35.7, 55.3, 55.4_
    - As built (27 Nov): `mapFlows.spec.ts` at both Viewports: the typed Search reaches the Landing_Camera with the 31-533 District_Overlay and the Pin drawn (`queryRenderedFeatures`) and "Map moved to 74 E 7th St, district 31-533" said; "Search again" (the Partial_Answer's, Boston, the only partial scenario) overlaps no other element and is at least 44 × 44 px; the erased_w63 label fit is the unit test of task 8.7 (three labels apart at 1440 px; the phone limit stated there). `screens.json`: the old Home entries `home-default` and `home-suggestions` removed (the `map-home-*` entries show the same states) and `home-suggestions-vanished` renamed `map-home-suggestions-vanished`. Not built: `map-reading-flight` (the harness cannot pause a MapLibre Flight midway) and `map-partial` (no Manhattan partial scenario exists; the Boston one is `scenario-partial`)
  - [x] 8.11 Checkpoint: Map_Home and search on the map
    - Run `bash scripts/regression-check.sh` (at most 45 s, 50 s hard cap) and `bash scripts/e2e.sh`; review the group's screenshots at 390 and 1440 px once, including the Offline demo, Fixture_Mode miss, `map-partial` and `map-erased-w63` screens for the issues of Req 55. Ensure all tests pass, ask the user if questions arise.
    - _Requirements: 36.1, 36.2, 36.4, 55.5_

    - Run 27 Nov (Claude Code): `bash scripts/regression-check.sh` 41 s at load 3, all steps pass; `bash scripts/e2e.sh` all steps pass (202 Playwright tests with axe on every screen, Budget_Check, Lighthouse 100/100/100/100 on Map_Home, the Map_Record and the Map_Exhibition); the Screenshot_Set reviewed once at 390 and 1440 px on contact sheets. Reviewed for Req 55: the Offline demo (`scenario-fixture-miss`), the service-state screens, `map-erased-w63` (one-line labels at 1440 px, the ED alone at 390 px, apart) and the Boston `scenario-partial` (no Manhattan partial scenario exists)
- [x] 9. Tap anything: the Place_Card, What's here and the Camera_URL
  - [x] 9.1 Implement the year-built decision and texts
    - `app/src/lib/lot/postNotice.ts` (pure): `isPost1950(m)` (year > 1950 and not conflict), `postNotice(m, kind, n, count)` (always the exact year, record vs not-found follow-on), `factsYearLine(m)` ("built"/"about", only for 1–1950 without conflict) and `placeYearText(m)` (the after-1950 sentence, "Built {year} (NYC PLUTO)", "Built about {year} (NYC PLUTO)", or nothing), all sharing one decision function; the Record_Panel uses them in group 12
    - _Requirements: 20.3, 20.4, 20.5, 20.6, 20.10_
  - [x] 9.2 Write property test for the year-built rule
    - **Property 14: Year-built text shows "after the census" if and only if the building is after 1950** (required), `app/tests/lot/post1950.property.test.ts`, years including 1950, 1951, Approximate_Years and conflicts, over both `postNotice` and `placeYearText`
    - **Validates: Requirements 20.3, 20.4, 20.5, 20.6, 20.10**
  - [x] 9.3 Complete the Here_Route
    - `app/src/lib/here/nearest.ts` (pure): nearest entry by ground distance within a radius, lowest id on a tie; the Here_Route now fills `neighbourhood` (nearest Neighbourhood point within 1,500 m, with `name_today`), `landmark` (nearest Landmark Point within 300 m, distance rounded to 10 m), `vanished` (the Vanished_Street of `data/vanished_streets.json` within 20 m by point-to-segment distance, as `{ name, from, to }`) and `lot.name_1950` (the lot's Street_Key is the `today` key of a `data/rename_extents.json` entry and the centroid lies within 40 m of its stretch); the Display_Address uses the Street_Name_Table `display` names; the new data files are added to `outputFileTracingIncludes`; an empty Landmark_Set gives null neighbourhood and landmark
    - As built 26 Nov 2026: `vanished` (within 20 m of the tapped spot) and `lot.name_1950` (a rename stretch of the lot's Street_Key within 40 m) are filled from the server copies; `neighbourhood` and `landmark` wait for the Landmark_Set (group 7). Later on 26 Nov: `neighbourhoodAt` and `landmarkNear` in `lib/here/here.ts` (not a separate nearest.ts) fill them from `data/landmarks.json`, copied by `copy-data.mjs` and traced for `/api/here`; the Place_Card shows "Neighbourhood in 1950: … (nearest named area), today: …" and "Nearest 1950 landmark: {name}, {distance} m" as a button that opens the Landmark_Card
    - _Requirements: 43.1, 44.1, 44.6, 46.6_
  - [x] 9.4 Write property test for nearest neighbourhood and landmark
    - **Property 27: Nearest neighbourhood and nearest landmark are the nearest within their radius, or none** (required), `app/tests/here/nearest.property.test.ts`, equal to a linear scan, distance rounded to 10 m
    - **Validates: Requirements 46.6, 43.1, 44.1**
  - [x] 9.5 Build the Place_Card
    - `components/map/PlaceCard.tsx` in `PanelRouter`, with the states of design 17.1: `pending` (heading area at its final height with "Looking up this spot"); `lot` (heading with the Address_Phrase of the Display_Address, a range shown "242–248 West 64th Street"; `placeYearText()`; "In 1950 this street was {Name_1950}." when set; "In 1950: district 31-533" or "In 1950: districts 31-549 and 31-551" with each district's Sides as text and no control per district; "Neighbourhood in 1950: {name} (nearest named area)" with "today: {name_today}" when it differs; "Nearest 1950 landmark: {name}, {distance} m" as a button that opens its Landmark_Card; the Vanished_Street sentence in `--paper` with a short dashed `--oxblood` rule; "The search reads number {lowest}." for a range; the Place_Action; the link "See this lot in 1940 at the Municipal Archives" from the BBL, nothing embedded or proxied; close); `no_lot` ("No building lot here", "No lot centre lies within 50 m of this spot.", districts, neighbourhood, landmark, no action, no archives link); `outside` ("Outside the 1950 districts", neighbourhood and landmark when present, no action); `error` after a failure or 8 s ("This spot couldn't be looked up right now.")
    - `openPlaceAt(lngLat)` rounds to 5 decimals and asks `/api/here`; the Place_Pin sits at the Lot_Point centroid, or a hollow dashed ring at the tap position when no lot is found (`place-pin` layer); close or Escape restores the previous Panel content and removes the Place_Pin; focus to the heading with one polite announcement, back to the opener or the canvas on close; `cardMove()` brings an out-of-view target into view
    - As built 26 Nov 2026 (Claude Code): `PanelRouter` (first-load, no map code: it hears the card from the live map's `po:card` event) shows the lazily loaded `PlaceCard` in place of the Panel content; the Place_Pin is the `place-pin` circle layer; the Place_Action sends `po:search` to `MapSearch`, which runs the field's own split and Search; tap detection is MapLibre's `click` (6 px tolerance) delayed 300 ms and cancelled by a double-click or a move (`lib/map/tap.ts`, in the live chunk). Still to do: the Municipal Archives link and `cardMove()`
    - _Requirements: 20.10, 27.10, 27.12, 28.5, 31.5, 43.9, 44.1, 44.2, 44.4, 44.5, 44.6, 44.7, 44.8, 44.10, 44.11, 30.9_
  - [x] 9.6 Hand the Place_Action to the existing Search
    - The Place_Action "See who lived here in April 1950" sets the Map_Search_Field text to the Search_Address and calls `submitSearch(splitSearchField(text))`, the same functions the field's submit uses, so the Lookup_Orchestrator's limits, caching and cost are unchanged; the Place_Card makes one request (`/api/here`) and no resolve, lookup, scan or read before the action; the Panel then shows the Reading_Screen
    - _Requirements: 17.14, 44.2, 44.3, 30.11_
  - [x] 9.7 Write property test for the one Place_Action
    - **Property 29: A Place_Card offers exactly one action, and that action is the typed Search** (required), `app/tests/map/placeCard.property.test.tsx`: generated Here_Route answers (any number of districts, lot or none); exactly one Place_Action with a lot and none without, no control per district, no archives link without a lot; an orchestrator spy sees the same Search request as a typed Search_Address and no lookup, scan or read before the action
    - **Validates: Requirements 17.14, 44.2, 44.3, 44.5, 44.7, 30.11**
    - As built (26 Nov): `app/tests/map/placeCard.property.test.tsx`: generated answers give one Place_Action with a lot and none without, no control naming a district, only the Here_Route request before the action, and an action whose `po:search` request is what the Map_Search_Field submits for the same typed text
  - [x] 9.8 Write Place_Card example tests
    - `app/tests/map/placeCard.test.tsx`: each year case (1897, about 1910, 2012, conflict, none), no lot, outside the districts, several districts, a range lot with "The search reads number 242.", the Name_1950 sentence, the Vanished_Street sentence, the error after 8 s, close and focus return, the pending heading at its final height
    - _Requirements: 34.8, 44.1, 44.4, 44.5, 44.6, 44.7, 44.8, 44.11_
  - [x] 9.9 Build the What_Is_Here_Control and canvas Enter
    - `components/map/WhatsHere.tsx`: visible button "What's here?" (≥ 44 × 44 px, top right with the Layers_Control) running `openPlaceAt(visibleCentre(viewport, padding))`, the centre of the map area outside the Panel or above the sheet; a DOM crosshair (`aria-hidden="true"`) at that centre while the button or the map canvas has focus; on the focused canvas arrows pan 100 px, `+` and `-` zoom one level, and Enter opens the same Place_Card
    - As built (26 Nov): `WhatsHere` and `visibleCentre` live in `components/map/BaseSwitch.tsx` (the lazy controls chunk, so the Map_Chunk stays in budget), rendered by LayersControl after its panel; the arrows and `+`/`-` are MapLibre's own keyboard handler
    - _Requirements: 12.9, 27.9, 45.1, 45.2, 45.3, 45.4_
  - [x] 9.10 Write What_Is_Here_Control example tests
    - `app/tests/map/whatsHere.test.tsx`: the button and Enter on the canvas call `openPlaceAt` with the visible-area centre at 1440 × 900 (right of the Panel) and 390 × 844 (above the sheet); the crosshair shows only while the canvas or button has focus and is hidden from assistive technology
    - _Requirements: 34.8, 45.1, 45.2, 45.3, 27.9_
  - [x] 9.11 Implement the Camera_URL grammar
    - `app/src/lib/map/cameraUrl.ts` (pure): `formatCameraUrl` writes `at=<lat>,<lon>,<zoom>z` with exactly 5 decimals and up to 2 zoom decimals with no trailing zero, then `place=<BBL>` or `landmark=<id>`, built by hand so commas stay unescaped; `parseCameraUrl` reads any order and `%2C`, never throws, and returns null for a malformed, out-of-bounds or out-of-range part and no card when both `place` and `landmark` appear; `mapAppUrl(path, state, keep)` keeps only the experience `RECORD_URL_PARAMS`
    - As built (26 Nov): named `formatCameraQuery` and `parseCameraQuery` (the imagery scan of the token test reads any `Url(` call as a CSS url), with `parseAt`, `formatZoom`, `mapAppUrl` plus the 6B.7 `parseBase`/`withBase`; `base=map` sits between `at` and the card; the Record_URL format has no query parameters, so `mapAppUrl` keeps none. `parseAt` accepts up to 8 coordinate and 4 zoom decimals and rounds them; a camera that rounds outside the bounds is ignored
    - _Requirements: 52.1, 52.3, 52.4, 52.8_
  - [x] 9.12 Write property test for the Camera_URL round trip
    - **Property 21: The Camera_URL round-trips, and malformed values are ignored** (required), `app/tests/map/cameraUrl.property.test.ts`
    - As built (26 Nov): `tests/map/cameraUrl.property.test.ts` also holds Property 37 (the Base)
    - **Validates: Requirements 52.1, 52.3, 52.4**
  - [x] 9.13 Write and read the Camera_URL on Map_Home
    - On `moveend` and on a card opening or closing, a trailing 500 ms debounce writes `history.replaceState` with the path and the Camera_URL (no history entry; confirm in the installed Next.js docs that native `replaceState` syncs with `useSearchParams`); on load, `place=` asks `/api/here?bbl=` and opens that Place_Card with its Place_Pin at the `at` camera or centred on the Lot_Point at zoom 17, `landmark=` opens that Landmark_Card at the `at` camera or at its `min_zoom` plus 1; a bad or unknown value is ignored with no error and the canonical form is written at the next update; Map_Home with a Camera_URL loads the Map_Chunk after its LCP, the Hero_Image still paints first; the page never reads `searchParams` on the server, so the HTML is the same for every Camera_URL; the URL holds no person value, typed text, Divider, Year_Switch or layer state, and nothing is written to storage or cookies
    - As built (26 Nov): `lib/map/urlSync.ts` in the live chunk (`attachUrlSync`): the 500 ms trailing write on `moveend` and card changes, the Base at once, `history.replaceState(history.state, …)`; `place=` opens by `/api/here?bbl=`, `landmark=` from the landmarks Map_Data file; MapIsland starts Map_Home at the `at` camera, MapIslandLoader loads the map after LCP when the URL has `at`, `place` or `landmark`, and MapRecord and MapExhibition start at the `at` camera (Req 23.7). Tests: `tests/map/urlSync.test.ts`, the E2E flow in `explore.spec.ts`. Not yet: the uncached Map_Record's Search still flies to its Landing_Camera over an `at` camera
    - _Requirements: 15.1, 29.5, 30.5, 30.8, 52.2, 52.4, 52.5, 52.6, 52.7, 52.8_
  - [x] 9.14 Write property test for what the URL may hold
    - **Property 22: The URL holds only the path, the camera and one card** (required), `app/tests/map/mapAppUrl.property.test.ts`: generated Map_App states and incoming queries; the written URL is the path plus at most `at` and one card (plus the Record_URL parameters), with no person value, typed text, Divider, year or toggle value; a `Storage.prototype.setItem` and `document.cookie` spy sees no write
    - **Validates: Requirements 30.5, 30.8, 52.8, 22.5, 53.2**
  - [x] 9.15 Build the Share button
    - `components/map/ShareButton.tsx` (design section 19, second coordinator round answer 14): a native `<button>` "Share" in the Card_Actions of the Place_Card and the Landmark_Card (task 10.1 mounts it in the Record_Panel); on activation it flushes the pending Camera_URL write and copies `location.origin` + path + the canonical Camera_URL with `navigator.clipboard.writeText`, then a polite `role="status"` region says "Link copied"; without the clipboard API, or when the write is rejected, a read-only text field "Link to this view" beside the button shows the same URL, focused with its whole text selected. No storage write and no request
    - Add the Share button and its read-only field to the Property 18 exclusions by role and accessible name, next to the Card_Actions; it is not a choice control
    - As built (26 Nov): `components/map/ShareButton.tsx` at the foot of the Place_Card (once it is not pending), the Landmark_Card and the Record_Panel footer; it sends `po:url-flush`, which `attachUrlSync` answers with an immediate write. The E2E choice check matches no plain button, so it needs no exclusion
    - _Requirements: 52.9, 52.10, 33.7_
  - [x] 9.16 Write Share button example tests
    - `app/tests/map/shareButton.test.tsx`: with a stubbed `navigator.clipboard.writeText`, activation on a Place_Card and a Landmark_Card copies the absolute URL with the canonical Camera_URL of the current camera and card and the status says "Link copied"; with no `navigator.clipboard` and with a rejected write, the read-only field holds the same URL, has focus and is fully selected; the Property 18 check still passes with the button rendered
    - _Requirements: 34.8, 52.9, 52.10, 33.7_
  - [x] 9.17 Add the tap, What's here and shared-link flows and screenshots
    - `flows.spec.ts` at both Viewports: a tap on the lot of 74 E 7th St → Place_Card with "Built 1897 (NYC PLUTO)" and district 31-533 → Place_Action → the Search starts with the same resolve request as typing the address (the household is asserted in task 10.4); no lookup, scan or read request before the Place_Action; What's here and Enter on the focused canvas reach the same card; a tap with no lot within 50 m shows the no-lot card with no Place_Action; a tap on 331 E 6th St shows "This building went up in 2012, after the census."; `/?at=…&place=1004340012` and `/?at=…&landmark=<fixture id>` restore the camera and the card on a fresh load (the landmark case skipped until the Landmark_Fixture exists); no request leaves the local server. `screens.json`: `map-place-card`, `map-place-card-post1950`, `map-place-no-lot`, `map-shared-link-restored`, every camera inside the Fixture_Tile_Set coverage
    - _Requirements: 35.9, 35.11, 35.12_
    - As built (27 Nov): `mapFlows.spec.ts` at both Viewports: What's here? and Enter on the focused canvas open the 74 E 7th St Place_Card; a tap on 331 E 6th St says "This building went up in 2012, after the census."; a tap on the Lincoln Center superblock opens the no-lot card with no Place_Action; no resolve, lookup, scan or read request before a Place_Action; `/?at=…&landmark=stuyvesant-town` restores the camera and the card. The tap → card → typed Search and `place=` flows were in `explore.spec.ts`; the route guard of `e2e/fixtures.ts` fails any request off the local server
  - [x] 9.18 Checkpoint: tap anything
    - Run `bash scripts/regression-check.sh` (at most 45 s, 50 s hard cap) and `bash scripts/e2e.sh`; review the group's screenshots at 390 and 1440 px once. Ensure all tests pass, ask the user if questions arise.
    - _Requirements: 36.1, 36.2, 36.4_

    - Run 27 Nov (Claude Code): `bash scripts/regression-check.sh` 41 s at load 3, all steps pass; `bash scripts/e2e.sh` all steps pass (202 Playwright tests with axe on every screen, Budget_Check, Lighthouse 100/100/100/100 on Map_Home, the Map_Record and the Map_Exhibition); the Screenshot_Set reviewed once at 390 and 1440 px on contact sheets. The tap, What's here, no-lot, post-1950 and shared-link screens reviewed; the phone Place_Card is in the half sheet with its pin above the sheet
- [x] 10. The Record_Panel
  - [x] 10.1 Build the Record_Panel
    - `components/map/RecordPanel.tsx`: Panel_Eyebrow (`SHEET`/`SHEETS`/`IMAGE`), Summary_Heading and `addressPhrase()` in `lib/ui/summary.ts`, the fixed sub line, a slot for the Post_1950_Notice, Household_Groups reusing `HouseholdGroup`/`PersonRow`/`EvidenceFigure` (`L{n}`, `Surname, Given`, meta line), Line_Accounting statements, Callback_Note, facts list (ED, Sides, sheet and line ranges, `date_started`, year-built slot), Enumerator_Foot with Header_Crop, Report_Link, then the Landmarks_In_View at the foot (Q40); `PersonDisclosure.tsx` after four rows, all rows in server markup, focus to the first revealed row; `--paper`/`--smoke` text; no Then_And_Now_Map; every experience Req 8, 10, 11 content rule kept
    - Captions (coordinator answer 5): under each Line_Crop of an Unread_Line or a No_Person_Line, "Line {n} · not read" or "Line {n} · no person recorded" in the Data_Font at label size, from the `lineAccounting()` category, in the Record_Panel and the Not_Found_Answer
    - `found_unconfirmed`: the experience Req 8.13 statement directly under the Summary_Heading and the Household_Groups directly under it, with no reserved slot; name the cause of the empty block the old Record_Page showed
    - The map stays explorable beside the record: a tap opens a Place_Card without changing the record (the record-to-card history entry is task 11.2)
    - Mount the Share button of task 9.15 in the Record_Panel's action row (Req 52.9, 52.10)
    - As built 26 Nov 2026 (Claude Code): `RecordPanel.tsx` with `lib/ui/summary.ts`; the record's wide grids are folded into the Panel's one column; then the Person_Disclosure (`DISCLOSURE_AFTER` 4: later rows and wholly hidden Household_Groups carry `hidden` in the server markup; the button "Show the other N on this sheet"/"these sheets" sets `aria-expanded` and focuses the fifth row), the crop captions "Line {n} · not read" / "Line {n} · no person recorded" in MatchSection and NearbyHouseholds (18.12) and the Share button in the footer; still to do: the Landmarks_In_View foot (group 7)
    - _Requirements: 18.1, 18.2, 18.3, 18.4, 18.5, 18.6, 18.7, 18.8, 18.10, 18.11, 18.12, 18.13, 18.14, 30.1, 30.4, 30.7, 52.9, 55.4_
  - [x]* 10.2 Write property test for the Summary_Heading and Address_Phrase
    - **Property 15: The Summary_Heading and Address_Phrase follow their rules**
    - **Validates: Requirements 18.2**
  - [x] 10.3 Write Record_Panel example tests
    - Summary_Heading ("Ten people lived at 74 East 7th Street.", "One person…", 21 as digits, `found_unconfirmed` text), Address_Phrase leaves unlisted tokens unchanged, Person_Disclosure (`aria-expanded`, focus move, all rows in SSR markup), eyebrow plural and `IMAGE` forms, the captions for lines 11, 13 and 14 of the `found` fixture with the category its coverage supports
    - As built (26 Nov): `tests/ui/summary.test.ts` (headings, Address_Phrase) and `tests/map/recordPanel.test.tsx` (the disclosure in SSR markup and on activation, the caption text); and the Panel_Eyebrow forms (sheet or sheets, district or districts, IMAGE)
    - _Requirements: 18.2, 18.3, 18.5, 18.6, 18.12, 34.3_
  - [x] 10.4 Add the record and tap-to-household flows and screenshots
    - `flows.spec.ts` at both Viewports: the search of task 8.10 ends on the Record_Panel "Ten people lived at 74 East 7th Street."; the tap of task 9.17 → Place_Card → "See who lived here in April 1950" → the same Record_Panel; the `found_unconfirmed` gap between the statement and the first Household_Group is at most the Panel paragraph spacing. `screens.json`: `map-record-found`, `map-record-disclosed`, `map-place-to-record`
    - _Requirements: 18.13, 35.1, 35.7, 35.9, 35.12_
    - As built (27 Nov): the typed Search ends on "Ten people lived at 74 East 7th Street." (`mapFlows.spec.ts`), and the tap → Place_Action → the same Record_Panel (`explore.spec.ts`), at both Viewports; the screens were there. Not checked by a flow: the `found_unconfirmed` gap (its screen `scenario-found-unconfirmed` is reviewed by eye)
  - [x] 10.5 Checkpoint: the Record_Panel
    - Run `bash scripts/regression-check.sh` (at most 45 s, 50 s hard cap) and `bash scripts/e2e.sh`; review `map-record-found`, `map-record-disclosed`, `map-place-to-record` and the `found_unconfirmed` record at 390 and 1440 px once, checking the captions and the gap. Ensure all tests pass, ask the user if questions arise.
    - _Requirements: 36.1, 36.2, 36.4, 55.5_

    - Run 27 Nov (Claude Code): `bash scripts/regression-check.sh` 41 s at load 3, all steps pass; `bash scripts/e2e.sh` all steps pass (202 Playwright tests with axe on every screen, Budget_Check, Lighthouse 100/100/100/100 on Map_Home, the Map_Record and the Map_Exhibition); the Screenshot_Set reviewed once at 390 and 1440 px on contact sheets. `map-record-found-panel`, `map-record-disclosed` (now a viewport shot: an element shot of the Panel was blank above its scroll position at 1440 px), `map-place-to-record` and `scenario-found-unconfirmed` reviewed: captions under the crops, the banner gap normal
- [x] 11. Record_URL direct load and share card
  - [x] 11.1 Serve Manhattan Record_URLs as Map_Records
    - `app/src/app/(map)/record/manhattan/[slug]/page.tsx`: the server-rendered Record_Panel from `cachedRecord`, the initial Landing_Camera and overlay passed to the island (no Flight; overlay and Pin after the first frame), or the Camera_URL camera when the URL carries one, with the Record_Panel unchanged; the Map_Chunk loads after the Panel's LCP (`largest-contentful-paint` observer plus `requestIdleCallback`, fallback `load`+rAF); a record that cannot be server-rendered shows the heading on the server, runs the experience Req 5.10 Search in the Panel and flies on the Resolve_Response; `record/[city]/[slug]/page.tsx` keeps Boston on the Record_Surface with the Then_And_Now_Map
    - As built 26 Nov 2026 (Claude Code): `(map)/record/manhattan/[slug]` with its Share_Card; a cached record is the server-rendered Record_Panel and `MapRecord` hands its overlay and Landing_Camera to the map (a jump before the first frame, a Flight when the map is already live); an uncached one runs the Search on mount (`SearchApp autoStart`); the MapIslandLoader starts the map by itself after `load` and an idle period on a Map_Record or the Map_Exhibition. Boston keeps the Record_Page
    - As built (26 Nov, budget fix): a Map_Record the caches cannot answer imports SearchApp after hydration (`components/map/MapRecordSearch.tsx`), and the Record_Page's record mode passes RecordView in through `components/SearchApp/RecordSearchApp.tsx`, so neither Map_Home nor the Map_Record carries the other's view in its first-load JS (Map_Home 163.8 KB, Map_Record 163.4 KB); SearchApp renders the lazy Record_Panel only once its chunk is in, so the arrival never suspends (the layout-shift check)
    - _Requirements: 23.1, 23.2, 23.3, 23.5, 23.6, 23.7, 25.2, 29.5_
  - [x] 11.2 Open a card from a record
    - On a Map_Record, opening a Place_Card or Landmark_Card calls `router.push("/?at=…&place=…")` (or `landmark=`), the one history entry (A15); the `(map)` layout keeps the map and camera; the card shows "Back to {address}", which calls `router.back()`, as the browser's Back does, and the record returns from the App Router cache with its Record_Panel unchanged
    - As built (26 Nov), in part: on a Map_Record the card opens in place of the Record_Panel (the PanelRouter keeps the record mounted, hidden), its Camera_URL is written onto the Record_URL path (`?at=…&place=…`), and the card shows "Back to {Address_Phrase}" (`lib/map/backLabel.ts`, called in the lazy card chunks), which closes it and shows the record unchanged. Not built: the `router.push("/?…")` history entry and `router.back()` of the plan; the in-place card needs neither
    - As built (27 Nov, owner decision: Back should close the card, as on a map app): `lib/map/recordHistory.ts`, attached in the live chunk: on a Map_Record, opening a card by tap, What's here, Enter or a link pushes one history entry (the router's state kept, the same URL; the Camera_URL write then replaces it); the browser's Back closes the card and leaves the record as it was; the card's Back link, close button and Escape go back through the entry; a shared-link card and a card replacing a card push nothing; Map_Home and the Map_Exhibition keep the in-place card. `tests/map/recordHistory.test.ts`, and the browser Back in `mapFlows.spec.ts`
    - _Requirements: 18.14, 44.9, 52.2_
  - [x] 11.3 Write the metadata and share card test
    - In `app/tests/ui/cachedRecord.test.ts` (or a new file): Record_URL format, Open Graph/Twitter metadata and Share_Card URL unchanged for the Manhattan Map_Record
    - _Requirements: 23.4_
    - As built (26 Nov): `app/tests/map/mapRecordMetadata.test.ts`: the Map_Record's `generateMetadata` equals the Record_Page's for Manhattan slugs, its Share_Card exports and renderer call are the same, and the Record_URL is `/record/manhattan/<slug>`
  - [x]* 11.4 Write the hydration request test
    - A component test of the Map_Record client with a fetch spy: no resolve, lookup, scan or read request on hydrate of a Server_Rendered_Record
    - _Requirements: 23.1_
    - As built (26 Nov): `app/tests/map/mapRecordHydrate.test.tsx` builds the fixture world's cached record, renders it on the server, hydrates RecordPanel and MapRecord under a fetch spy, and sees no resolve, lookup, scan or read request, and the record's overlay on the MapController
  - [x] 11.5 Add the direct-load flows and screenshot
    - `flows.spec.ts` at both Viewports: Direct_Load of `/record/manhattan/74-E-7th-St` with no resolve/lookup/scan/read request and no Flight; the same with a Camera_URL starting at that camera; a tap on the record → Place_Card → Back returns to the unchanged record; `screens.json`: `map-record-found-direct`
    - _Requirements: 23.7, 35.1, 35.7, 44.9_
    - As built (27 Nov): `mapFlows.spec.ts` at both Viewports: a direct load of `/record/manhattan/74-E-7th-St` sends no resolve, lookup, scan or read request and its zoom does not move (no Flight); a tap on the record opens the Place_Card and "Back to 74 East 7th Street" returns to the record with the same person rows; with `?at=…,15z` the map starts at zoom 15
  - [x] 11.6 Checkpoint: Record_URLs on the map
    - Run `bash scripts/regression-check.sh` (at most 45 s, 50 s hard cap) and `bash scripts/e2e.sh`; review `map-record-found-direct` and a Boston `record-found` at 390 and 1440 px once. Ensure all tests pass, ask the user if questions arise.
    - _Requirements: 36.1, 36.2, 36.4_

    - Run 27 Nov (Claude Code): `bash scripts/regression-check.sh` 41 s at load 3, all steps pass; `bash scripts/e2e.sh` all steps pass (202 Playwright tests with axe on every screen, Budget_Check, Lighthouse 100/100/100/100 on Map_Home, the Map_Record and the Map_Exhibition); the Screenshot_Set reviewed once at 390 and 1440 px on contact sheets. `map-record-found-direct` reviewed at both widths, and the Boston record pages (`scenario-not-found-kenwood`, `scenario-partial`) on their own layout
- [ ] 12. Year built in the panel
  - [x] 12.1 Write Post_1950_Notice example tests
    - Record and not-found texts with the exact year (including a post-1950 year divisible by 5, e.g. 1965, which never reads "about" or "around"); conflict and no match give no text; facts line for 1897 and an approximate 1910
    - As built (26 Nov): `tests/lot/postNotice.test.tsx`
    - _Requirements: 20.3, 20.5, 20.6, 34.3_
  - [ ] 12.2 Show the year built on the record and answer screens
    - The Post_1950_Notice from `postNotice()` is the first sentence of the Record_Panel, Not_Found_Answer and Partial_Answer; the server-rendered record reads `lotMatch` directly (no client request); the client asks `/api/lot` after a Search; the facts line under Req 20.6; Then_Layer stays `1951`; Pin at the lot centroid when within 150 m of `map_position` for a 1–1950 match; the Municipal Archives text link from the BBL, nothing embedded or proxied
    - As built (26 Nov), done: `postNotice(lot, screen)` in `lib/lot/postNotice.ts`; on a Record_Panel the notice is the h1 and "In April 1950 the census found ten people at number 331:" follows the sub line; on the Not_Found_Answer and Partial_Answer it is the first sentence of the header; `lib/lot/lotClient.ts` and `components/map/useLotYear.ts` ask `/api/lot` after a Search; the Map_Record page reads `lotMatch` on the server and passes `lot`; `factRows(city, matches, lot)` adds "Building there today: built 1897 (NYC PLUTO)"; `/record/*/*` traces `lot_index.json` and `aliases.json`. Not yet: the Pin at the lot centroid (Req 20.8; the Lot_Route sends no centroid, Req 30.6, so only the server path could do it) and the Municipal Archives link (Req 31.5; its URL scheme from a BBL is not yet verified)
    - As built (27 Nov): the Pin at the Lot_Match centroid on the server-rendered Map_Record (`pinAtLotCentroid` in searchOnMap.ts: a building of 1 to 1950 whose centroid is within 150 m of the resolver's point; an estimated Pin is not moved; `tests/map/pinAtLot.test.ts`); the page passes the lot to MapRecord. After a client Search the Pin stays at the resolver's point, because the Lot_Route answers the year only (its shape, not a privacy rule: Req 30.6 is about person values). Still open: the Municipal Archives link (Req 31.5), whose URL from a BBL is not verified
    - Research 27 Nov (web search, not yet verified against the site): the 1940s Tax Department photographs (REC 0040) are on the Municipal Archives' Luna portal, nycma.lunaimaging.com, in one collection per borough ("DOF: Manhattan 1940s tax photos"), searched with `block=<block> AND lot=<lot>` (block and lot from the BBL, no leading zeros); the photos are named by borough, block and lot. A stable deep link per BBL was not confirmed, so no link is built: a guessed URL could break. Next step: open one Manhattan record on the portal and copy its search URL pattern
    - Checked again 29 Nov: from this machine `nycma.lunaimaging.com` refuses the connection and the collection guide (`a860-collectionguides.nyc.gov`) answers 403 to an automated request, so no URL could be confirmed. The link stays unbuilt; the owner can paste one Luna search URL from a browser and it becomes a template
    - _Requirements: 18.7, 20.2, 20.7, 20.8, 20.9, 27.1, 31.5_
  - [x] 12.3 Add the `post_1950` Fixture_Scenario
    - `app/tests/fixtures/ui/scenarios.json`: `post_1950` for 331 E 6th St, Manhattan, resolving to ED 31-533 from committed resolver data and the recording, no invented Person_Record
    - If `tests/fixtures/geocode_cache.json` has no entry for 331 E 6th St (it had none when this plan was written), adding it needs one free Census geocoder lookup through `app/scripts/refresh-geocode-cache.ts`. That lookup is approved and the coordinator runs the refresh; the executing session does not run it, and stops and reports if the entry is still missing
    - Confirm the Fixture_Tile_Set covers its Landing_Camera (task 4.5's dry-plan check)
    - As built (26 Nov, owner approved the one lookup): `refresh-geocode-cache.ts --address "<street>, <City>, <ST>"` sends one request for that address only (`addressArg`, tested in `tests/resolver/refresh.test.ts`); run once for 331 E 6th St, which added its entry to `tests/fixtures/geocode_cache.json` and changed no other entry. `post_1950` in `scenarios.json` has no canned response: the real resolver places it in 31-533, the seeded pages hold no house 331, and the Lookup ends not found. Its Landing_Camera draws from the Fixture_Tile_Set (the screenshot below shows the 1951 and 2024 tiles)
    - _Requirements: 35.8_
  - [x] 12.4 Add the post-1950 flow and screenshot
    - `flows.spec.ts`: the `post_1950` scenario shows "This building went up in 2012, after the census." first at both Viewports; `screens.json`: `map-record-post1950`
    - As built (26 Nov): two tests in `flows.spec.ts` (1440 and 390 px) load `/record/manhattan/331-E-6th-St` and assert the notice text, that it comes before the heading, and that no person is shown; `screens.json` has `map-record` / `post1950`
    - _Requirements: 35.1, 35.7_
  - [x] 12.5 Checkpoint: year built
    - Run `bash scripts/regression-check.sh` (at most 45 s, 50 s hard cap) and `bash scripts/e2e.sh`; review `map-record-post1950` and `map-record-found` (facts line "built 1897") at 390 and 1440 px once. Ensure all tests pass, ask the user if questions arise.
    - _Requirements: 36.1, 36.2, 36.4_

    - Run 27 Nov (Claude Code): `bash scripts/regression-check.sh` 41 s at load 3, all steps pass; `bash scripts/e2e.sh` all steps pass (202 Playwright tests with axe on every screen, Budget_Check, Lighthouse 100/100/100/100 on Map_Home, the Map_Record and the Map_Exhibition); the Screenshot_Set reviewed once at 390 and 1440 px on contact sheets. `map-record-post1950`, `scenario-post-1950` and `map-place-card-post1950` reviewed: the 2012 sentence first
- [x] 13. Then and now, the year switch and the Compare_Action
  - [x] 13.1 Implement the Divider arithmetic
    - `app/src/lib/map/divider.ts` (pure): `thenWidth(p, width)`, `clipInset(p)` (the `today` map's `inset(0 0 0 <p>%)`), `stepDivider(p, key)` (±2, ±10, Home 0, End 100, clamped)
    - _Requirements: 21.4, 21.8_
  - [x] 13.2 Write property test for the Divider width
    - **Property 16: The Divider width is proportional and monotonic** (required), `app/tests/map/divider.property.test.ts`
    - **Validates: Requirements 21.8**
  - [x] 13.3 Add the `today` map and the Compare_Slider
    - `MapIsland`: the second and last instance (two maps, not three: design section 10), `today` on top of the `then` map with `interactive: false` and `pointer-events: none`, clipped by `clip-path` from `clipInset` so it shows right of the Divider; its style carries the same vector and label layers as the `then` style, so with one camera, viewport size and style the labels coincide and the Divider shows no seam; `sync.ts` drives the follower in the leader's `move` handler; with the Year_Switch on `TODAY` the clip is removed and the `then` raster layer set to `visibility: none`; `webglcontextlost` takes the failure path of Req 14.5 (design N1). Two instances take about 47 MB of drawing buffers at 390 × 844, DPR 3, against about 71 MB for three
    - As built 26 Nov 2026: `lib/map/today.ts` (in the live chunk) makes the `today` map with the island's constructor; the Compare_Slider and Year_Switch live in the Base_Switch chunk; the attribution names the surveys in view; in Map the Drawn_Map shows alone (Req 60.6 as amended)
    - `components/map/CompareSlider.tsx` (role `slider`, name, values, `aria-valuetext`, keys via `stepDivider`, pointer and touch drag, 44×44 handle, Layer_Tags to 100 and 0), start 78 (50 on the exhibition), appears only after the engine loads, no layout space, no transition
    - _Requirements: 12.2, 13.10, 21.1, 21.2, 21.3, 21.4, 21.5, 21.6, 21.7, 21.9, 21.10, 40.5_
  - [x]* 13.4 Write the camera-sync unit test
    - With a stub engine: a move on the `then` map copies centre and zoom to the `today` follower once, in the same handler, with no feedback loop; `TODAY` removes the clip and hides the `then` raster layer
    - _Requirements: 21.2_
    - As built (26 Nov): `app/tests/map/today.test.ts` drives `attachToday` with stub engines: one follower jump per leader move inside the handler (a re-entering move is ignored), `TODAY` sets `clip-path: none` and hides the `then` raster, a year brings both back; `tests/map/sync.test.ts` keeps the `syncMaps` cases
  - [x] 13.5 Build the Year_Switch
    - `components/map/YearSwitch.tsx`: fieldset "Aerial year", three native radios `1924`/`1951`/`TODAY`, `--lamp` underline, default `1951` each load, kept in the MapController across Searches in a tab, no storage, cookie or URL; `TODAY` hides the slider and removes it from the focus order; no Search or Panel change
    - _Requirements: 22.1, 22.2, 22.3, 22.4, 22.5, 22.7, 30.5_
  - [x] 13.6 Add the Compare_Action to the Landmark_Card
    - `camera.ts compareView(landmark, viewport, yearView)` (pure): `TODAY` becomes `1951`, `1924` and `1951` are kept; the camera centres the Landmark Point, or the midpoint of the in-view part of its Landmark_Line, in the visible map area at `max(current zoom, min_zoom + 1)`; the Divider is the target's screen x as a percentage of the visible width, clamped to 10 to 90; the "Compare with today" button in `LandmarkCard` applies it with `cardMove()`
    - As built (26 Nov): `compareView` in camera.ts; `landmarkTarget` (the Point, or the middle vertex of the longest line, not the in-view part) in LandmarkCard, whose cache now keeps each feature's geometry; the card move is the controller's Flight, a jump under reduced motion and on the Map_Exhibition. Test: `tests/map/compareAction.test.tsx`
    - _Requirements: 21.11, 50.1, 50.4_
  - [x] 13.7 Write Compare_Slider, Year_Switch and Compare_Action example tests
    - Slider keys and clamps, ARIA values, Layer_Tags; Year_Switch arrow keys, default, `TODAY` removes the slider, no `Storage.prototype.setItem` or `document.cookie` write; `compareView` from `TODAY`, the clamp at 10 and at 90, the line-midpoint case
    - _Requirements: 21.3, 21.4, 21.6, 21.11, 22.1, 22.3, 22.5, 34.3, 34.8_
  - [x] 13.8 Add the slider, year and compare flows and screenshots
    - `flows.spec.ts`: slider by keyboard, pointer drag and Layer_Tags; Year_Switch to `1924` and `TODAY`; a camera-sync check of a point on the Divider within 1 px; Street_Labels at the same positions on both sides; the seam check: a screenshot at both Viewports with the Divider through a Street_Label (`map-label-straddle`), compared left and right of the Divider; only if a seam is visible, add a third, raster-free `overlay` map that alone draws the vector and label layers and owns input (design section 10), and report it; the Landmark_Fixture's Landmark_Card → Compare_Action moving the Divider through it (skipped until the fixture exists); `screens.json`: `map-slider-30`, `map-year-1924`, `map-year-today`, `map-landmark-compare`, `map-label-straddle`
    - _Requirements: 21.2, 35.1, 35.7, 35.9, 35.12_
    - As built (27 Nov): `mapFlows.spec.ts` at both Viewports: the slider by arrow keys, by a pointer drag and by its Layer_Tags (100 and 0); the camera sync (the visible centre projects within 1 px on both maps; `window.__poMaps.today` now exists in Fixture_Mode builds); the Year_Switch to 1924 and Today (the slider leaves the page) and back; Compare with today on Stuyvesant Town puts the Divider through it within 2 px. `screens.json` gains `map-label-straddle` (the Divider at 50 across the East 6th and 7th Street labels at zoom 17) for the seam check by eye; Street_Label positions are not compared in code. Fix the flow found: below 900 px the Layer_Tags were under the Attribution_Line and the Bottom_Sheet, so a phone could not reach them; they now sit just above the handle
  - [x] 13.9 Checkpoint: then and now
    - Run `bash scripts/regression-check.sh` (at most 45 s, 50 s hard cap) and `bash scripts/e2e.sh` (Map_Chunk still within budget with two instances); report the seam check result; review the group's screenshots at 390 and 1440 px once. Ensure all tests pass, ask the user if questions arise.
    - _Requirements: 36.1, 36.2, 36.4_

    - Run 27 Nov (Claude Code): `bash scripts/regression-check.sh` 41 s at load 3, all steps pass; `bash scripts/e2e.sh` all steps pass (202 Playwright tests with axe on every screen, Budget_Check, Lighthouse 100/100/100/100 on Map_Home, the Map_Record and the Map_Exhibition); the Screenshot_Set reviewed once at 390 and 1440 px on contact sheets. Map_Chunk 296.6 KB with the two instances (limit 300). Seam check: `map-label-straddle` puts the Divider through the St Marks Pl and E 7th St labels at zoom 17; their halves meet with no visible seam, so no third overlay map. `map-slider-30` moved to zoom 17 (its zoom 16 view lay partly outside the Fixture_Tile_Set)
- [x] 14. Mobile bottom sheet
  - [x] 14.1 Implement the sheet logic
    - `app/src/lib/map/sheet.ts` (pure): heights per Sheet_State (132 px, 50svh, 100svh − 72 px), `settle(offset, velocity)` (nearest, or next on a flick > 0.5 px/ms), `stepSheet(state, key)`, start state per screen
    - _Requirements: 26.3, 26.4, 26.5_
  - [x] 14.2 Build the Bottom_Sheet
    - `components/map/BottomSheet.tsx` used by `Panel` below 900 px: handle "Show more"/"Show less", `aria-expanded` only in `full`, pointer/touch drag, transform-only 300 ms `--ease` (instant under reduced motion), `half` on Search start and when a Place_Card or Landmark_Card opens; Map_Search_Field floating at the top, the Year_Switch, Layers_Control and What_Is_Here_Control below it on the right, each touchable at ≥ 44 × 44 px, the open Layers_Control inside the visible area above the sheet; both maps' padding updated so the Pin, Place_Pin or Landmark stays above the sheet; slider spans the area above the sheet; Attribution_Line at the sheet foot in `full`, above the sheet edge otherwise
    - As built 26 Nov 2026: the Panel stays in the page's flow over the fixed map, so a Sheet_State is a page scroll (`lib/map/sheet.ts`); `SheetHandle` ("Show more"/"Show less", `aria-expanded` in `full`) steps the states and a Search start or a card brings it to `half`; drag is the page's own scroll. Still to do: keeping the Pin and Place_Pin above the sheet (map padding per state)
    - As built (26 Nov, Req 26.10): a tap below 900 px that would end under the `half` sheet pans the map (`aboveSheetPanPx` in `lib/map/live.ts`) so the Place_Pin or Landmark sits in the middle of the map above it; instant under reduced motion and on the Map_Exhibition
    - _Requirements: 12.9, 17.6, 26.1, 26.2, 26.3, 26.4, 26.5, 26.6, 26.7, 26.8, 26.9, 26.10, 26.11_
  - [x] 14.3 Write Bottom_Sheet example tests
    - Keys, Enter/Space cycle, settle and flick, handle name and `aria-expanded`, start states, `half` on a card opening
    - As built (26 Nov): `tests/map/sheet.test.ts` (states as page scrolls) and `tests/map/sheetHandle.test.tsx` (name, `aria-expanded`, the cycle, reduced motion, `half` on a Search start or a card, nothing on close or at 900 px and wider); settle and flick are the browser's own page scroll in the as-built sheet, so they have no test of ours
    - _Requirements: 26.2, 26.3, 26.4, 26.5, 26.10, 34.3_
  - [x] 14.4 Add the sheet flows and screenshots
    - `flows.spec.ts` at 390 px: touch drag and keyboard; a tap → Place_Card in the Bottom_Sheet at `half` with the Place_Pin above the sheet → Place_Action → the Record_Panel in the sheet; `screens.json` (390 only): `map-sheet-peek`, `map-sheet-half`, `map-sheet-full`, `map-sheet-place-card`
    - _Requirements: 35.1, 35.7, 35.10, 35.12_
    - As built (27 Nov): `mapFlows.spec.ts` at 390 px: the handle moves the sheet by keyboard; a tap opens the Place_Card in the sheet with the lot above the sheet's top edge; the Place_Action ends on the Record_Panel. The four sheet screens were there. Not automated: a touch drag; the Bottom_Sheet is a scroll position of the page (`lib/map/sheet.ts`), so a drag is the browser's own scroll, and `sheet.test.ts` covers reading the nearest state from it
    - Found in the screenshot review (27 Nov) and fixed: a card opening on a phone left the sheet near peek, because the Panel's content was briefly short ("Looking up…") and the page had 34 px to scroll, so the move to half was clamped; the Panel is now at least the small viewport under the search band (`calc(100svh - 72px)`), so half and full are always reachable. And the Place_Pin, drawn at the lot's centroid up to 50 m from the tap, could sit on the half sheet's edge; once a tapped lot's answer arrives its centroid is kept above the sheet too (`keepAboveSheet` in `live.ts`). The flow now checks the sheet at half and the Place_Pin rendered above it
  - [x] 14.5 Checkpoint: bottom sheet
    - Run `bash scripts/regression-check.sh` (at most 45 s, 50 s hard cap) and `bash scripts/e2e.sh`; review the sheet screenshots at 390 px and the desktop Panel at 1440 px once. Ensure all tests pass, ask the user if questions arise.
    - _Requirements: 36.1, 36.2, 36.4_

    - Run 27 Nov (Claude Code): `bash scripts/regression-check.sh` 41 s at load 3, all steps pass; `bash scripts/e2e.sh` all steps pass (202 Playwright tests with axe on every screen, Budget_Check, Lighthouse 100/100/100/100 on Map_Home, the Map_Record and the Map_Exhibition); the Screenshot_Set reviewed once at 390 and 1440 px on contact sheets. `map-sheet-peek`, `-half`, `-full` and `-place-card` reviewed at 390 px, the desktop Panel at 1440 px
- [x] 15. San Juan Hill on the map
  - [x] 15.1 Serve San Juan Hill as the Map_Exhibition
    - `app/src/app/(map)/erased/san-juan-hill/page.tsx` (revalidated hourly, as now): framed on the Frame_Box of the 20 Showcase_EDs (31-323 to 31-345) with their overlays, static camera, slider at 50; the Panel reuses `ExhibitionView`/`loadStreetIndex` (text, footnotes, "Further reading", Street_Index with Record_URL links to Map_Records); no Lamp_Glow, vignette, tile fade or Flight; no person on map or Panel; no model call or network; `erased/[hood]/page.tsx` keeps only `west-end`
    - As built (26 Nov): the page passes the Showcase_ED outlines (`showcases.json` filtered by `HOOD_INFO.showcase`, geometry from `getDataset().cities.manhattan.byEd`) to the client `components/map/MapExhibition.tsx`, which sets the overlay, the Divider (50) and a jump (`reducedMotion: true`) to `fitCamera(frameBox(DEMO_AREAS.sanJuanHill))`, also when the map is already live; the Panel restyles the ExhibitionView for the dark column in `page.module.css` (--paper headings, one Street_Index column)
    - _Requirements: 24.1, 24.2, 24.3, 24.4, 24.7, 24.8_
  - [x] 15.2 Draw Exhibition_Markers only from cached data
    - Markers for Street_Index entries with a Record_URL and a position from the Geocode_Cache or the offline Position_Estimate: house number only, links named "{house number} {street}, record", keyboard order = Street_Index order; while no cached Page_Scan exists for the Showcase_EDs, show the experience Req 18.6 statement and no marker
    - PAID STEP, NOT APPROVED (the owner decides later): markers appear only after the San Juan Hill pre-read (`app/scripts/preread-showcase.ts`, Anthropic API). The executing agent must not run it; build without markers on the current cache, and test the markers with a stubbed scan set
    - As built (26 Nov): no cached Page_Scan exists for the Showcase_EDs, so the Panel shows the Req 18.6 statement and district rows (ExhibitionView) and the map draws no marker; the marker layer itself is left for when the pre-read is approved
    - As built (26 Nov, later; owner decided to build with stubs and defer the paid pre-read): `lib/map/exhibitionMarkers.ts` (pure, Street_Index order, `markerName` "{house} {street}, record"); `lib/content/exhibitionPositions.ts` (server) reads each house's position through the committed Geocode_Cache with a miss read as a no-match answer, so the resolver gives its offline Position_Estimate or none and the geocoder is never called; the page passes the markers to `MapExhibition`, which puts them on the SearchOverlay (`markers`); `ExhibitionMarkers` in the controls chunk draws one link per marker (house number only, `--lamp` focus ring, placed by `map.project` on render), only on the Map_Exhibition. With no cached scan the Street_Index has no house: no resolver call, no marker, no chunk change (Map_Exhibition 148.1 KB). Tested on a stubbed scan set in `tests/map/exhibitionMarkers.test.tsx`. Markers appear on their own once the owner runs the pre-read, which also needs a KV store
    - _Requirements: 24.4, 24.5, 24.6, 27.8_
  - [x] 15.3 Make the Map_Exhibition explorable
    - Pan, zoom and tap as on Map_Home, with the Street_Labels, the Vanished_Streets of the San Juan Hill blocks, the Neighbourhood_Label "San Juan Hill" (when the Landmark_Table holds it) and the Landmark_Layer; a tap opens a Place_Card or Landmark_Card in the Panel with a "Back to San Juan Hill" link that restores the Exhibition_Text and its scroll position; every card camera move on this page is instant, and nothing animates except the visitor's own actions; the cards show only Landmark_Set text and fixed strings
    - As built (26 Nov): the shared MapIsland already pans, zooms and taps on every Map_App page; PanelRouter passes the `world` to the cards, which show "Back to San Juan Hill" on the Map_Exhibition; PanelRouter saves the Panel's scroll position as a card opens (before the content is hidden) and restores it on close. No card moves the camera. The Place_Action off Map_Home (no search field listens there) is a client link to the Map_Record of the Search_Address (`placeActionTarget`), whose page starts the same Search
    - _Requirements: 24.9, 24.10_
  - [x] 15.4 Write Map_Exhibition component tests
    - No markers and the Req 18.6 statement with no cached scans; markers in Street_Index order with a stubbed cache; no person value rendered; "Back to San Juan Hill" restores the Exhibition_Text; card camera moves are instant on this page
    - As built (26 Nov): `tests/map/mapExhibition.test.tsx` (overlay, Divider 50 and jump; back link only on the exhibition; the off-home Place_Action; the route files; no `erased/west-end` link in the Map_App); the stubbed-marker test waits with 15.2
    - _Requirements: 24.5, 24.6, 24.7, 24.9, 24.10_
  - [x] 15.5 Keep Boston unfeatured
    - `/erased/west-end` keeps its layout and is linked from no Map_App screen; How_It_Works states the map covers Manhattan and Boston records remain at their own pages; a test greps the Map_App components for `/erased/west-end` links
    - As built (26 Nov): the How_It_Works sentence is in "Colour and the drawn map"; the grep test is in `mapExhibition.test.tsx`
    - _Requirements: 25.1, 25.2, 25.3_
  - [x] 15.6 Add the exhibition flow and screenshot
    - `flows.spec.ts`: the Map_Exhibition with its Street_Index at both Viewports; a tap → card → "Back to San Juan Hill"; `screens.json`: `map-exhibition-san-juan-hill`
    - As built (26 Nov): the flow is in `explore.spec.ts` (it taps the map, which flows.spec.ts, keyboard-only, does not); the old `exhibition-san-juan-hill` screen became `map-exhibition-san-juan-hill`
    - _Requirements: 24.9, 35.1, 35.7_
  - [x] 15.7 Checkpoint: San Juan Hill
    - Run `bash scripts/regression-check.sh` (at most 45 s, 50 s hard cap) and `bash scripts/e2e.sh`; review `map-exhibition-san-juan-hill` and the unchanged West End page at 390 and 1440 px once, checking the plain historical framing of the text, labels and cards. Ensure all tests pass, ask the user if questions arise.
    - _Requirements: 36.1, 36.2, 36.4_

    - Run 27 Nov (Claude Code): `bash scripts/regression-check.sh` 41 s at load 3, all steps pass; `bash scripts/e2e.sh` all steps pass (202 Playwright tests with axe on every screen, Budget_Check, Lighthouse 100/100/100/100 on Map_Home, the Map_Record and the Map_Exhibition); the Screenshot_Set reviewed once at 390 and 1440 px on contact sheets. `map-exhibition-san-juan-hill` and `map-compare-san-juan-hill` reviewed; the Exhibition_Markers stay empty until the owner runs the paid pre-read
- [x] 16. Accessibility, reduced motion and attribution
  - [x] 16.1 Make the Panel the accessible truth
    - Map_View region named "Aerial map of {district or Manhattan}, {years in view}" with a visually hidden description naming the layers that are on and the number of Landmarks in view, never the only place a 1950 street name is given; Panel text for address, EDs with Sides, estimated position sentence, Vanished_Label, aerial years, the open card and the Landmarks_In_View; "Skip to the record"/"Skip to the panel" to the Panel `h1`; the focus order of Req 27.3 (with the Layers_Control and What_Is_Here_Control after the Year_Switch); `--lamp` focus ring ≥ 3:1 on every map control, marker, the Layers_Control checkboxes, the Card_Actions and the Landmarks_In_View links; chip and halo contrast checks
    - As built (26 Nov), done: `lib/map/region.ts` (`regionName`, `regionDescription`) and `attachRegion` in `lib/map/live.ts` keep the MapBackdrop region's `aria-label` ("Aerial map of district 31-533, 1951 and 2024", "Drawn map of San Juan Hill, 1950") and its `aria-describedby` hidden description (layers on, Landmarks rendered in view, counted at each camera stop; no street names) current. Later on 26 Nov: `components/map/SkipLink.tsx` ("Skip to the record" on a Map_Record, else "Skip to the panel") moves focus to the Panel's first `h1`, a plain `#main` link without JavaScript. Not yet: the focus order and focus-ring contrast are covered only by the axe runs of task 16.5
    - As built (26 Nov, later): the focus order of Req 27.3 is now kept and checked (task 16.4); `tests/map/focusRing.test.ts` checks that base.css gives every `:focus-visible` the 2 px `--lamp` ring (`--sepia` on paper), that no Map_App stylesheet removes it from a control (only the skip link's non-interactive `<main>` target), and that `--lamp` on `--ink` and `--sepia`, and `--sepia` on `--paper`, are at least 3:1
    - _Requirements: 13.11, 27.1, 27.2, 27.3, 27.4, 27.5, 27.6, 27.12_
  - [x] 16.2 Apply reduced motion across the map
    - Under `prefers-reduced-motion: reduce`: `jumpTo`, no inertia, tiles/overlays/Pin/live map and label sets shown at once, card camera moves instant, sheet settles at once; `--ease` drives the Flight, cross-fade, develop, entrances, card moves and sheet; no flicker; nothing conveyed only by motion
    - As built (26 Nov): already in place from groups 5 to 14: the island jumps (`jumpTo`) for every Flight request under reduced motion, the Tile_Develop is 0 (`developMs`), label sets show at once (`text-opacity-transition` 0), MapLibre's own inertia follows the device setting (`reduceMotion` left unset), the Base switch settles at once, the sheet scrolls with `behavior: "auto"`, and no card moves the camera; checked by the reduced-motion flow of task 16.5
    - _Requirements: 14.8, 28.1, 28.2, 28.3, 28.4, 28.5_
  - [x] 16.3 Add the Attribution_Line and credits
    - `components/map/AttributionLine.tsx`: bottom right (above the sheet on mobile), Data_Font label size, ≥ 4.5:1, "Aerial survey <years> · © City of New York, CC BY 4.0 · Streets: U.S. Census Bureau TIGER/Line · Building years: NYC PLUTO, NYC Open Data · Census: National Archives", plus "· Landmarks: sources on each card" while the Landmark_Layer is on; "CC BY 4.0" and "NYC PLUTO" links with descriptive names; hero attribution before the engine loads
    - How_It_Works credits the 1924/1951/2024 aerials, NYC PLUTO 26v3, MapLibre GL JS (licence), TIGER/Line 2024, the Landmark_Table sources, IBM Plex Mono and Inter Tight under the SIL Open Font License (already added in task 6.3), and the experience Req 19.3 sources; explains in plain words the year built, how the 1950 street names were chosen, that streets whose 1950 existence the data cannot show are unlabelled, and that a tap finds the nearest lot centre and can miss on large buildings; footer credits, Report_Link and How_It_Works link at the Panel/sheet foot
    - As built (26 Nov): the full line with "NYC PLUTO" linked to NYC Open Data dataset 64uk-42ks (the one `data/fetch_data.sh` reads); "· Landmarks: sources on each card" hidden by CSS while the island sets `data-landmarks="off"`; How_It_Works credits the City of New York surveys (CC BY 4.0), NYC PLUTO 26v3, MapLibre GL JS (BSD-3-Clause) and the per-card landmark sources, and a new section explains the 1950 street names, unlabelled streets, the year built and the nearest-lot tap. The How_It_Works number rule now allows the names CC BY 4.0, PLUTO 26v3, BSD-3-Clause and the years 1924 and 1951
    - _Requirements: 12.5, 22.6, 31.1, 31.2, 31.3, 31.4, 31.6, 31.7_
  - [x]* 16.4 Write attribution and accessibility component tests
    - Attribution text per year view and with the Landmark_Layer on and off, link names, region name per screen, hidden description, skip link target, focus order of the Map_App controls
    - As built (26 Nov), part: `tests/map/region.test.ts`, the attribution checks in `mapShell.test.tsx`, the credits checks in `howItWorks.test.tsx`; not yet the focus-order test
    - As built (26 Nov, later): the focus order is an E2E check (`mapHome.spec.ts`, both Viewports), because it needs the live map. It found the order wrong: the whole map (canvas, zoom buttons, Base_Switch, Layer_Tags before the slider, What's here before Layers) came before the Panel. Fixed in the DOM only: MapShell puts the Panel before the map; MapIsland puts the Base_Switch and Year_Switch, the Layers_Control, What's here? and the Compare_Slider (handle, then its Layer_Tags) before the canvas and the zoom buttons after it; the Layers_Control places What's here beside its button by grid areas and sits at z-index 3 so its open panel still covers the zoom buttons. Screenshots before and after differ by no pixel over 24 levels
    - _Requirements: 22.6, 27.2, 27.3, 27.4, 27.12, 31.2_
  - [x] 16.5 Add axe and reduced-motion checks to the E2E_Suite
    - axe on every Map_App screen and state of the Screenshot_Set, including the open Place_Card, Landmark_Card and Layers_Control, at both Viewports with zero violations; under reduced motion the camera reaches the Landing_Camera within one frame of the Resolve_Response and no tile fade runs
    - As built (26 Nov): axe already runs on every Screenshot_Set entry at both Viewports (`scenarios.spec.ts`), which covers the open Place_Card, Landmark_Card, Layers_Control and the Map_Exhibition; `explore.spec.ts` adds the reduced-motion flow (one camera move for a Search, `raster-fade-duration` 0)
    - _Requirements: 27.7, 35.4_
  - [x] 16.6 Checkpoint: accessibility and attribution
    - Run `bash scripts/regression-check.sh` (at most 45 s, 50 s hard cap) and `bash scripts/e2e.sh`; review the attribution and focus rings on `map-record-found`, `map-place-card`, `map-layers-open` and `map-year-1924` at 390 and 1440 px once. Ensure all tests pass, ask the user if questions arise.
    - _Requirements: 36.1, 36.2, 36.4_

    - Run 27 Nov (Claude Code): `bash scripts/regression-check.sh` 41 s at load 3, all steps pass; `bash scripts/e2e.sh` all steps pass (202 Playwright tests with axe on every screen, Budget_Check, Lighthouse 100/100/100/100 on Map_Home, the Map_Record and the Map_Exhibition); the Screenshot_Set reviewed once at 390 and 1440 px on contact sheets. axe passes on every screen; the Req 27.3 focus order is checked in the browser at both widths; the focus-ring rules and contrast in `focusRing.test.ts`; the Attribution_Line reviewed per year view
- [x] 17. Performance budgets and Lighthouse
  - [x] 17.1 Implement the hero alignment arithmetic
    - `app/src/lib/map/heroAlign.ts` (pure): screen position of a ground point in the `object-fit: cover` Hero_Image and at the Home_Camera in the live map; two committed reference points in `camera.ts`
    - As built (26 Nov): `heroScreenPx`, `liveScreenPx`, `heroOffsetPx` over the existing `heroAlignedCamera` (hero.ts, task 5.x); `HERO_REFERENCE_POINTS` in camera.ts are the Empire State and Chrysler Buildings
    - _Requirements: 29.4_
  - [x] 17.2 Write property test for hero alignment
    - **Property 17: The Hero_Image and the live map align** (required), `app/tests/map/heroAlign.property.test.ts`, generated viewport sizes at both breakpoints, within 2 px
    - **Validates: Requirements 29.4**
  - [x] 17.3 Add the performance checks to the E2E_Suite
    - `app/e2e/measurements.spec.ts`: the two reference points align within 2 px in the browser at the Home_Camera; Map_Home requests no `map-island` file before the first Map_Intent (or before LCP with a Camera_URL) and the Map_Record only after LCP; no Tile_Proxy response is 404; CLS exactly 0 on Map_Home, the Map_Record and the Map_Exhibition, including a card opening and the Layers_Control, measured as the sum of `layout-shift` entries from a `PerformanceObserver`, reporting the shifting element when above 0 (never loosen the floor); first Map_Intent to first live frame ≤ 1.5 s at 1440×900; first live frame to Avenue_Labels and Neighbourhood_Labels drawn ≤ 1.0 s (a `sourcedata` plus `idle` probe exposed only in Fixture_Mode builds); no long task over 100 ms during a scripted two-second pan at zoom 15 or more; Map_Data and glyph `transferSize` at the Home_Camera before any move ≤ 250 KB
    - As built (26 Nov), in part: `mapHome.spec.ts` asserts no Map_Chunk file before the first Map_Intent, every Tile_Proxy response 200, CLS exactly 0 across the intent and the first live frame, and now the 1.5 s intent-to-first-frame floor at 1440 x 900 (measured 0.9 s) and the Home_Camera Map_Data and Map_Glyphs transfer of at most 250 KB (measured 196.7 KB, four files); and the two HERO_REFERENCE_POINTS drawn by the live map within 2 px of `heroScreenPx` at both Viewports (Property 17 in the browser); `measurements.spec.ts` holds the record CLS checks. and no long task over 100 ms during a two-second pan at zoom 15 (measured 62 to 80 ms, headless SwiftShader), and the Avenue_Labels and Neighbourhood_Labels drawn within 1 s of the first live frame at a zoom 13.5 Camera_URL (measured 0.6 s). Not yet: CLS exactly 0 across a card opening and the Layers_Control (the direct Map_Record load at 1440 px measures 0.0023, under the experience 0.01 floor)
    - _Requirements: 29.4, 29.5, 29.12, 29.13, 29.14, 29.15, 35.5, 54.3_
    - As built (27 Nov): the last part, CLS exactly 0 while the Layers_Control opens and closes and a Place_Card opens, on Map_Home, the Map_Record and the Map_Exhibition at both Viewports (`mapFlows.spec.ts`; `layout-shift` entries without recent input summed, the shifting nodes named). It found two shifts, both fixed: the Landmarks_In_View list slid up from under a long page as a card opened, then down as the card's text arrived (it now shows under the page content only, remounted on close with the last list, `PanelRouter`'s `foot`); and on a phone the card heading's focus scrolled the page to its end and cancelled the sheet's move to half (the cards focus their heading with `preventScroll`)
  - [x] 17.4 Add the Map_Lighthouse_Pages to the Lighthouse_Check
    - `app/scripts/lighthouse-check.mjs`: Map_Home (Req 29.8), the cached `found` Map_Record (≥ 94 performance, ≥ 95 others, LCP < 3.2 s, CLS 0; this replaces the waived Record_Page ≥ 96 gate of Req 5.3, target 96), Map_Exhibition (≥ 90, ≥ 95, CLS 0); print Total Blocking Time and Map_Chunk main-thread time per page; save the reports
    - As built (26 Nov): the Map_Record CLS floor is now exactly 0, the Map_Exhibition page is added (no LCP floor), and each page prints TBT and the Map_Chunk main-thread time (`mapChunkMs`, the bootup-time audit by the Budget_Check's Map_Chunk file names). Map_Home keeps the stricter experience floors (all 100, LCP < 1.2 s), which pass; Req 29.8's 98 and 1.8 s are the most it may fall to
    - _Requirements: 5.3, 29.8, 29.9, 29.10, 29.11_
  - [x] 17.5 Checkpoint: performance
    - Run `bash scripts/regression-check.sh` (at most 45 s, 50 s hard cap) and `bash scripts/e2e.sh`; read the printed scores, TBT, Map_Chunk times, label timing, long tasks and the Home_Camera transfer; review `map-home-hero` against `map-home-live` at 390 and 1440 px once for alignment. Ensure all tests pass, ask the user if questions arise.
    - _Requirements: 36.1, 36.2, 36.4_

    - Run 27 Nov (Claude Code): `bash scripts/regression-check.sh` 41 s at load 3, all steps pass; `bash scripts/e2e.sh` all steps pass (202 Playwright tests with axe on every screen, Budget_Check, Lighthouse 100/100/100/100 on Map_Home, the Map_Record and the Map_Exhibition); the Screenshot_Set reviewed once at 390 and 1440 px on contact sheets. Budgets: Map_Home 165.2 KB, Map_Record 165.7 KB, Map_Exhibition 148.5 KB (limit 170), Map_Chunk 296.6 KB (limit 300), worker 147.1 KB; CLS exactly 0 including card and Layers_Control openings; the pan long-task check passed at 76 to 83 ms (one 125 ms run under machine load)
- [x] 18. census-mcp `get_year_built` and cross-spec notes
  - [x] 18.1 Add the `get_year_built` Read_Only_Tool
    - `app/mcp/tools.ts` and `server.ts`: inputs `house_number`, `street`; returns `{ bbl, year, approximate, conflict }` from the committed Lot_Index via `lotMatch`, or a text result that no lot matches; Tool_Error naming the field for missing or overlong input; no network, file write or model call
    - As built (26 Nov): the tool reads `app/data/lot_index.json` (tuple form, through `lotEntryFromTuple`) and `aliases.json` directly, because `loadLotIndex` imports `server-only`, which only Next.js resolves; the no-match answer is the text "No Manhattan lot in NYC PLUTO matches this house number and street."
    - _Requirements: 32.1, 32.2_
  - [x] 18.2 Write the `get_year_built` tests
    - `app/tests/mcp/getYearBuilt.test.ts`: 74 E 7th St → 1897, 92 E 7th St → 2009, 331 E 6th St → 2012, a no-lot address, field errors; `protocol.test.ts` and `registration.test.ts` list five Tools
    - As built (26 Nov): `registration.test.ts` keeps the four auto-approved tools until the coordinator's edit of task 18.3
    - _Requirements: 32.4_
  - [x] 18.3 Add `get_year_built` to the MCP auto-approve lists (coordinator)
    - `.kiro/settings/mcp.json`: add `get_year_built` to each registration's `autoApprove`; leave the Evidence_Auditor agent's four tools unchanged. The coordinator makes this edit; the executing session does not touch `.kiro/settings`
    - As built (26 Nov, owner approved): both registrations auto-approve `get_year_built`; `tests/mcp/registration.test.ts` lists it with the four read-only tools
    - _Requirements: 32.3_
  - [x] 18.4 Write the amendment notes in the other specs
    - `.kiro/specs/experience/requirements.md`: "Amended by nyc-map" notes at every point of Req 33.1, including the Choice_Control definition and Property 16 in `experience/design.md`, and at the Street_Label and Vanished_Street glossary entries naming the Map_App meanings; `.kiro/specs/census-mcp/requirements.md` Req 1.3 and 9.2 (fifth tool); `.kiro/specs/page-reader/requirements.md` Req 25 (`also_on`); run `validate_spec_format` on each edited file. The `design-system.md` Maps bullet of Req 33.6 is the coordinator's edit; the executing session does not touch `.kiro/steering`
    - As built (26 Nov): blockquote notes under each named experience requirement (1, 2, 4, 6, 8, 13, 18, 25 to 28, 30 to 32, 37, 38), inline notes on the Choice_Control, Street_Label and Vanished_Street glossary entries and under experience design Property 16; census-mcp Requirements 1 and 9; page-reader Requirement 25. `validate_spec_format` is a Kiro tool and was not run (Kiro is out of requests); the `design-system.md` bullet stays the coordinator's
    - _Requirements: 33.1, 33.2, 33.4, 33.6_
  - [x] 18.5 Checkpoint: MCP and specs
    - Run `bash scripts/regression-check.sh` (at most 45 s, 50 s hard cap) and `bash scripts/e2e.sh`; no screen changes, so confirm the screenshots at 390 and 1440 px are unchanged. Ensure all tests pass, ask the user if questions arise.
    - _Requirements: 36.1, 36.2, 36.4_

    - Run 27 Nov (Claude Code): `bash scripts/regression-check.sh` 41 s at load 3, all steps pass; `bash scripts/e2e.sh` all steps pass (202 Playwright tests with axe on every screen, Budget_Check, Lighthouse 100/100/100/100 on Map_Home, the Map_Record and the Map_Exhibition); the Screenshot_Set reviewed once at 390 and 1440 px on contact sheets. `get_year_built` is in both census-mcp registrations' autoApprove (owner-approved) and `tests/mcp` passes; the amendment notes of task 18.4 are in place
- [ ] 19. Final E2E and screenshot pass
  - [x] 19.1 Complete the state and outage flows
    - `app/e2e/scenarios.spec.ts` on Map_Home at both Viewports: `not_found_nearby`, `partial`, `erased_w63`, `not_placed`, `not_covered`, each Service_State and the Offline demo, each with `assertNoChoiceControl`; one flow replaces Tile_Proxy responses with Fallback_Tiles by `page.route` and asserts the Map_Notice and an unchanged Record_Panel; one flow fails a Map_Data file by `page.route` and asserts "not loading right now" with the rest of the map working; every flow fails on a request off the local server
    - As built (26 Nov), in part: the outage flows are in `explore.spec.ts` (every tile failing on a Map_Record: the Map_Notice shows and the Record_Panel is unchanged; the landmarks Map_Data file failing: "not loading right now" beside Landmarks while the street labels draw), and `map-tiles-down` is a screen; the scenario screens on Map_Home already run `absent` choice checks. Not yet: the Fallback_Tile variant of the tile flow
    - _Requirements: 14.4, 14.7, 35.2, 35.3, 35.6_
    - As built (27 Nov): the Fallback_Tile variant (`mapFlows.spec.ts`: every Tile_Proxy response a 200 Fallback_Tile with `X-Tile-Fallback: 1`; the Map_Notice shows and the Record_Panel keeps its ten persons). The scenario states run as `scenarios.spec.ts` screens at both Viewports with `assertNoChoiceControl`, `scenario-post-1950` added
  - [ ] 19.2 Complete the Screenshot_Set
    - `screens.json` holds every name of Req 35.7 and 35.12 at 390 and 1440 px (`map-not-found-nearby` and `map-tiles-down` added here), the sheet states and `map-sheet-place-card` at 390 only; every camera inside the Fixture_Tile_Set coverage or the Landmark_Fixture camera
    - As built (26 Nov), in part: 18 entries added (`map-home-suggestions`, `map-reading-scanning`, `map-record-found-direct`, `map-record-disclosed`, `map-year-1924`, `map-not-found-nearby`, `map-erased-w63`, `map-tiles-down`, `map-sheet-peek`/`-half`/`-full` and `map-sheet-place-card` at 390 only, `map-place-card-post1950` (331 E 6th St), `map-place-no-lot` (the Lincoln Center superblock in 31-337, at zoom 15 inside the San Juan Hill coverage), `map-place-to-record`, `map-landmark-compare`, `map-shared-link-restored`, `map-layers-off`), each with axe at both Viewports. Later: `map-slider-30` (Home, then PageUp three times on the Compare_Slider). Not yet: `map-reading-flight` (the harness cannot freeze a Flight mid-way), `map-record-post1950` (task 12.3) and `map-partial` (no Manhattan partial Fixture_Scenario); the Midtown landmark cameras show the Map_Notice until the Landmark_Fixture tiles of task 7.7 exist
    - _Requirements: 35.7, 35.12, 11.9_
    - Review 27 Nov: `map-slider-30` (to zoom 17), `map-landmarks-midtown` (to zoom 13) and the landmark card and compare screens (to the recorded Stuyvesant Town camera) now lie inside the Fixture_Tile_Set; `map-record-disclosed` is a viewport shot. Still outside it, so they show the "1951 aerial isn't loading" notice: `map-explore-z16-east-village` at 1440 px (zoom 16 over the East Village needs level-17 tiles the plan does not hold) and the scenario screens at 233 E 100th St (`scenario-address-not-on-map`) and 105 E 24th St (`scenario-rate-limited`). Fix: add those cameras to the tile plan and record the few tiles (free; needs the owner's go-ahead, as for task 7.7). Not built: `map-reading-flight`, `map-partial` (see task 8.10)
    - As built (29 Nov, plan only): `record-tiles.ts` plans the `screens` area (Req 11.4 amended): the `map-explore-z16` `east-village` camera read from `screens.json`, and the Search landings of `rate_limited` (resolves to ED 31-52) and `address_not_on_map` (233 E 100th St, `address_exists_today` false), resolved by `resolveScreenScenarios` with the real resolver over `data/` and the committed geocode cache and a geocoder that is never called; `loadPlanInputs` is now async. Dry plan: 880 tiles (limit 900), 264 not yet recorded; `tests/scripts/recordTiles.test.ts` checks the cameras. Recorded 29 Nov with the owner's go-ahead (one coordinator run of the Tile_Recorder into an empty directory): 880 tiles, 11,812,087 bytes (limits 900 and 12 MB), 0 missing; the 616 earlier tiles came back byte-identical and the 264 new ones were added with the new `manifest.json`. The three screens now draw the 1951 and today aerials at 1440 px. Still not built: `map-reading-flight` and `map-partial`
  - [x] 19.3 Run the explore flows together
    - `flows.spec.ts`: one pass over every explore flow of Req 35.9 and 35.10 at both Viewports (labels at z13 and z16, tap → Place_Card → household, What's here and Enter, no-lot tap, Landmark_Card and compare, shared links with `place=` and `landmark=`, layers off and on, the mobile sheet card), with the request assertions of Req 35.11 on each; the landmark flows run once the Landmark_Fixture exists and are otherwise skipped with that reason
    - _Requirements: 35.9, 35.10, 35.11_
    - As built (27 Nov): `e2e/mapFlows.spec.ts` with `explore.spec.ts` is the one pass over the explore flows of Req 35.9 and 35.10 at both Viewports (labels at zoom 13 and 16, tap → Place_Card → household, What's here and Enter, the no-lot tap, the Landmark_Card and Compare, `place=` and `landmark=` links, layers off and on, the phone sheet card), each with the request checks of Req 35.11 where they apply, and the route guard of `e2e/fixtures.ts` on every test; the landmark flows use the Landmark_Fixture's Stuyvesant Town
  - [x] 19.4 Write the privacy sweep tests
    - Component tests over the Map_App: no race text in any label, `alt`, `aria-label`, description, Map_Notice or log field; no storage or cookie write of address, result, camera, Divider, year or layer state; suppressed lines withheld in the Record_Panel; Report_Link on every Record_Panel, Not_Found_Answer and Partial_Answer; no new page-derived image route under `app/src/app/api`; the Here_Route, the Landmark_Set and the Place_Card hold no Person_Record value
    - As built (26 Nov): `tests/map/privacy.test.tsx` (race sentinels in every reader field never reach the Record_Panel's text or attributes; the Map_View name and description; the Report_Link on the Record_Panel and both answers; the API route list; the Landmark_Set and Here_Route fields); storage and cookie writes are covered by Property 22 (`mapAppUrl.property.test.ts`). It found that the Record_Panel trusted the reader to drop persons on suppressed lines: `shownMatches` now drops them too (defence in depth; the line is still counted as withheld)
    - _Requirements: 30.1, 30.2, 30.3, 30.4, 30.5, 30.7, 30.8, 30.9, 30.10_
  - [ ] 19.5 Final checkpoint: full E2E and screenshot review
    - Run `.venv/bin/pytest -q`, every offline builder with the byte-identical check, `bash scripts/regression-check.sh` (at most 45 s, 50 s hard cap; this feature's tests after group 1 add at most 5 s with `PROPERTY_QUICK=1`) and `bash scripts/e2e.sh`; review the whole Screenshot_Set once at 390 and 1440 px. No Anthropic or NYC API call. Ensure all tests pass, ask the user if questions arise.
    - _Requirements: 6.4, 6.5, 36.1, 36.2, 36.3, 36.4, 36.5_
    - Run 27 Nov (Claude Code): `bash scripts/regression-check.sh` 41 s at load 3, all steps pass; `bash scripts/e2e.sh` all steps pass (202 Playwright tests with axe on every screen, Budget_Check, Lighthouse 100/100/100/100 on Map_Home, the Map_Record and the Map_Exhibition); the Screenshot_Set reviewed once at 390 and 1440 px on contact sheets. Left open because task 19.2 still has the three screens outside the Fixture_Tile_Set and two screens the harness cannot make, and task 12.2 has the Pin at the lot centroid for a Search and the Municipal Archives link
    - Run 29 Nov (Claude Code), after district-resolver task 17, the three screens' tiles and task 20: `bash scripts/regression-check.sh` 46 s, all steps pass; `bash scripts/e2e.sh` all steps pass (202 Playwright tests, Budget_Check, Tone CPU budget, Lighthouse 100/99/100 on Map_Home, the Map_Record and the Map_Exhibition). An earlier run the same afternoon failed only the zoom-15 pan long-task test and Lighthouse performance while the machine was at load 8 to 28 (a video call, a Time Machine backup and the tile recording); both passed on the re-run at load 3.5. Still open: `map-reading-flight`, `map-partial` (task 19.2) and the Municipal Archives link (task 12.2)

- [x] 20. Bright roofs drawn as No_Data (screenshot review finding, 29 Nov 2026)
  - The `scenario-address-not-on-map` screen (East Harlem, zoom 16) showed two sharp black shapes in the 1951 photo. The raw tiles are white there: flat bright roofs that a tile edge cuts pass the No_Data pixel test (near-white local mean, low chroma, flat, touching the edge, 3 px thick) and were drawn as `--ink`. The survey photographed all of Manhattan, so No_Data belongs only off the island (New Jersey, open water)
  - [x] 20.1 Add the Land_Mask to the Colour_Mask_Data
    - `pipeline/build_colour_masks.py`: `land` from the 1950 Manhattan district outlines (`read_land`, `--outlines`), 2,067 polygons; `data/ref/colour_masks.json` rebuilt (1,374,254 B, sha8 `c1cfe849`, within 3 MB); `tests/test_colour_masks.py` checks East Harlem, the East Village and Midtown inside, Hoboken and the East River outside
    - _Requirements: 9.10, 56.3_
  - [x] 20.2 Clear No_Data on the Land_Mask in the Tone_Map
    - `lib/tiles/masks.ts` indexes `land` and exports `landCoverage`; `lib/tiles/tone.ts` `keepLandPhotographed` (reach 2 px) runs after `noDataMask` only when the mask has a pixel; `TONE_ALGORITHM_VERSION` 4, so the Tone_Version changes and every toned tile URL with it
    - Tests: `tests/tiles/tone.test.ts` (an all-No_Data mask on the East Harlem tile 17/38612/49244 is cleared; on the New Jersey tile 14/4822/6155 it is kept; with no address it is kept). Measured on the 880 recorded `1951` tiles: the two East Harlem tiles go from 794 and 509 No_Data pixels to 0, every other tile is unchanged, the slowest land check takes 34 ms; the Hero_Builder output is byte-identical
    - _Requirements: 9.10, 56.3, 56.8_

- [ ] 21. Map-first shell (owner feedback on the live site, 29 Nov 2026; Requirement 61)
  - [x] 21.1 Neighbourhood_Labels show the 1950 name only (Req 61.7)
    - As built: `layers.ts` neighbourhoods `text-field` is `name_1950` (the empty "TODAY:" lines and the long "today:" names are gone); `tests/map/overlay.test.ts` no longer expects `name_today` among the properties read
  - [x] 21.2 The Map_Chunk loads after paint on every screen, Map_Home included (Req 61.1)
    - As built: `MapIslandLoader` starts the island after the load event in an idle period on every screen and marks `po-map-intent` for the first-frame measure; a Map_Intent still starts it at once. A WebGL probe (`canStartMap`) runs first: without WebGL the chunk is not requested and the Map_Notice shows at once. The Map_Notice is shorter ("The map can't start in this browser.", Req 14.5 amended). `e2e/mapHome.spec.ts` now checks that the map starts with no intent; the `map-home-hero` screen (the state before the chunk) is removed from `screens.json`
  - [x] 21.3 From 900 px, the Panel is a floating card over a full-viewport map (Req 61.2)
    - As built: `MapShell.module.css` `.panel` is fixed 12 px from the top and left, 400 px wide, `max-height: calc(100dvh - 24px)`, rounded 14 px, shadow; PANEL_WIDTH stays 424 (12 + 400 + 12), so every camera framing is unchanged
  - [x] 21.4 The compact Home_Card (Req 61.3)
    - As built: `(map)/page.tsx`: the question on one line, one sentence, the San Juan Hill door as an `--oxblood` chip ("erased for Lincoln Center"), How it works; `Footer layout="compact"` (the two links on one row); the Landmarks_In_View foot is not drawn on Map_Home (`PanelRouter`); the intro folds away while a Search shows something (`:has([data-search-progress="active"])`)
  - [x] 21.5 Below 900 px, the Map_Search_Field floats at the top and a Search leaves the sheet at half (Req 61.4)
    - As built: `MapSearchField.module.css`: below 900 px the field row is fixed at the top (10 px in, `--ink` pill, shadow) inside the 72 px Search band; the label is visually hidden at every width (the placeholder carries it); the submit is a 48 to 52 px arrow button named "Search 1950"
  - [x] 21.6 The one-line Attribution_Line below 900 px (Req 61.5)
    - As built: the photo line scrolls sideways in one line below 900 px (it holds the links, so axe's scrollable-region rule holds); the short Drawn_Map line wraps
  - [x] 21.7 Place_Facts first on a Search, with the census part under them (Req 61.6) and the persistent search bar (Req 61.8)
    - As built: `PlaceFacts.tsx` (lazy, `LazyPlaceFacts`) asks `/api/here` at the resolved position and shows the address, year built, 1950 street name (naming a corner lot's own street: "In 1950 Park Avenue South was 4th Ave."), district, neighbourhood and nearest landmark, then "Who lived here in April 1950"; Map_Home passes `MapPlaceFacts` to SearchApp's `facts` slot (above an answer) and MapSearch shows it above the Reading_Screen or a Service_State; SearchApp's `bar` slot keeps `MapSearchBar` above every Panel state. `PlaceCard` exports `PlaceBody`. Tests: `tests/map/placeFacts.test.tsx`
    - Found on the way: the record route's lazy manifest named a chunk the build never wrote when SearchApp imported Place_Facts itself (Turbopack, a lazy import inside the lazily imported SearchApp); the slot keeps them out of the Map_Record route. And the CallbackNote was light text on a `--paper-2` box on the dark Panel (unreadable on the live 74 E 7th St record): it now takes the surface roles
  - [x] 21.9 The search bar on a Map_Record and the Map_Exhibition (Req 61.9)
    - As built: `ShellSearch` (MapShell, after the brand; nothing on Map_Home) is a plain field and the arrow button with the Map_Search_Field's styles (floating at the top below 900 px); a submit pushes `/?q=<text>` by client navigation, so the map stays mounted; `MapSearchBar` reads `q`, puts it in the field (`seed`), starts the Search and removes `q` from the URL. No Combobox code on those routes. Test: `tests/map/shellSearch.test.ts`; checked in a browser: from the 74 E 7th St record, "105 E 24th St" + Enter flies there and fills the field
  - [x] 21.10 One row of map controls below 900 px (Req 61.10)
    - As built: `BaseSwitch.module.css`: below 900 px the Base_Switch group is hidden until the Layers menu is open (`[data-map-island-loader]:has([data-map-control="layers"] fieldset)`), then shows as the top of one 264 px card above the layer list (legend visually hidden there); What's here? and Layers form the one row under the search band. `LayersControl` treats a tap on the Base_Switch as inside the menu. `scripts/screens.ts` `openMapMenuFor` opens the menu before a click on a hidden Base or Year control (used by the screens runner, `explore.spec.ts` and `mapFlows.spec.ts`); the focus-order test leaves the Base and Year controls out of the closed order at 390 px
  - [x] 21.11 Neighbourhood_Label tracking 0.18 em (was 0.3), so long 1950 names wrap less across the blocks
  - [ ] 21.8 E2E, screenshots, deploy and a live check at 390 and 1440 px
    - Lighthouse (local, mobile, no WebGL in its browser): 100/100/100/100 on Map_Home, the Map_Record and the Map_Exhibition after the WebGL probe and the shorter notice (before them the late "map couldn't start" text became the Largest Contentful Paint at about 5 s, because Chrome does not count the full-viewport Hero_Image and the one-line Attribution_Line no longer outsized the notice)

- [x] 22. Remove the Today view and the Compare_Slider (owner, 30 Nov 2026: "remove today. if they want today ppl can go to google maps."; Requirements 21, 22 amended)
  - [x] 22.1 One map: delete the `today` map, the camera sync and the Divider (Req 12.2, 21 withdrawn)
    - As built: `lib/map/today.ts`, `lib/map/sync.ts`, `lib/map/divider.ts` deleted; the MapIsland has no `today` container, no `CompareSlider` and no `__poMaps.today`; `style.ts` builds one style (`instance` and `buildStyles` gone); `MapState.yearView`, `divider`, `setYearView`, `setDivider`, `DIVIDER_START` removed; the Map_Exhibition sets no Divider
  - [x] 22.2 The Year_Switch is 1924 and 1951 (Req 22 as amended)
    - As built: `BaseSwitch` renders two radios writing `setThen`; `lib/map/year.ts` (`attachYear`) swaps the `aerial` tiles and sets `data-year`; `setThen` and `createMapController` map anything but `1924` to `1951`; `tileTemplate` and the `po-tile` regex accept `1951` and `1924` only; the region name and the Attribution_Line name one survey; the slider and Layer_Tag CSS is gone
  - [x] 22.3 No Compare_Action on the Landmark_Card (Req 50.1, 50.4 withdrawn)
    - As built: the button, `LANDMARK_TEXT.compare`, `landmarkTarget`, `compareView` and the `.secondaryAction` style are removed; `tests/map/choiceControls.ts` no longer excludes a Compare_Slider, Layer_Tag, Today radio or Compare_Action, so one coming back fails Property 18
  - [x] 22.4 Credits, fixtures, screens and tests
    - As built: How it works credits the 1924 and 1951 surveys only (Req 31.4); the Tile_Recorder plan drops `today` (home, explore and screen cameras `1951`, landings `1924` and `1951`; the Landmark_Fixture camera kept for `1951`); the 371 `today` tiles leave the Fixture_Tile_Set and its manifest (509 tiles now); `screens.json` drops `map-compare`, `map-year/today`, `map-landmark/compare`, `map-slider/30`, `map-label/straddle`; `tests/map/year.test.tsx` replaces the slider, today, sync, divider and Compare_Action tests; the e2e focus order (Req 27.3) has no slider or Layer_Tag, the exhibition test expects no slider, and the 13.8 flow is now the two-year switch with one map handle and no Compare
    - The Tile_Proxy keeps its `today` layer and the Light_Grade (server side, no screen requests it)
    - Found on the way: `scripts/screens.ts` `clickMapAt` waited for the live chunk to rename the Map_View region away from the server's "Aerial map of Manhattan, 1951"; with one year the live name is that same text, so every map tap timed out (20 E2E failures). `attachRegion` now marks the region `data-region-live`, and the helper waits for the mark. And the phone Layers card had a 3 px seam above the layer list (its 104 px offset assumed a 44 px Year_Switch row; the row is 40 px): now 101 px
  - [x] 22.5 Verify: regression check, build, full E2E_Suite, Lighthouse and budgets, phone and desktop screenshots of the Layers menu
    - As run: regression check PASS (64 s); full E2E_Suite 189 of 190, the one failure the pan long-task timing check (109 ms against 100 under load; passed alone at 55 ms); after the seam fix the map specs again 38 of 38; Lighthouse 100/100/100/100 on Map_Home, the Map_Record and the Map_Exhibition; Budget_Check all ok (Map_Chunk 296.3 KB, was 296.6; all client JS 658.0 KB gzip, was 660.9)

- [x] 23. The Lot_Photo: tap a building, see it in 1939–41 (owner, 30 Nov 2026: "I want it to be like google maps, where we tap a building, it shows the pics"; Requirement 62, Requirement 31.5 amended)
  - [x] 23.1 The Photo_Route: archive names, search page, trim and resize, Photo_Store, cap, Gate, one job per lot (Req 62.1, 62.2, 62.7, 62.8, 62.10)
    - As built: `lib/photos/archive.ts` (file name, portal search and download URLs, `photoPath`, `photoCredit`, `photoAlt`, PHOTO_TEXT; client-safe), `lib/photos/search.ts` (`parseSearchPage`, `findRecord`: the exact identifier or a lettered suffix, never a near name), `lib/photos/resize.ts` (`filmEdges` on a 400 px sample, at most 6 % a side; 900 px mozjpeg q70 `b-w` JPEG), `lib/photos/store.ts` (Memory and Upstash REST, `ph:v1:io:` and `ph:v1:day:`), `lib/photos/photoRoute.ts` (`handlePhotoRequest`, `Gate`, one pending job per lot registered before any await), `app/api/photo/route.ts` (the Lot_Index BBL set, `maxDuration` 30); `next.config.ts` traces `lot_index.json` for `/api/photo`
    - Tests: `tests/photos/archive.test.ts` (with a trimmed copy of the real search page), `resize.test.ts`, `store.test.ts`, `photoRoute.test.ts` (found, none, bad query, not a lot, Lot_Index down, 502 cases incl. timeout and non-JPEG, cap, busy, shared job, Fixture_Mode, refused, manifest mismatch, log lines with no URL or BBL); the env-reader and API-route allowlists name the new route
    - The Lot_Route's 200 body gains `bbl` (Req 20.1 amended), so the Record_Panel of a client Search can show the photo; `fetchLotYear` passes a 10-digit `bbl` on
  - [x] 23.2 The Lot_Photo on the Place_Card, the Place_Facts and the server-rendered Map_Record; the dialog (Req 62.3 to 62.6)
    - As built: `components/map/LotPhoto.tsx` and `.module.css` (4:3 button frame, `object-position: 50% 18%`, a breathing skeleton, a two-line caption kept, `LotPhotoSkeleton`; on an `<img>` error one `force-cache` fetch tells 404 from a failure; the native `<dialog>` with the full credit, the portal link and Close, Escape taken so the card stays, focus back on the photo). PlaceCard and PlaceFacts put the photo slot after the heading (the Bottom_Sheet shows the name first) and `PlaceCard.module.css` moves it above from 900 px with `order`; the PlaceCard's Escape listener skips an open photo dialog. The Record_Panel shows it under the sub line whenever its LotYear has a `bbl`, imported statically (1.4 KB gzip; a `next/dynamic` import inside the lazily loaded SearchApp left a loadable-manifest chunk unwritten, the ENOENT of nyc-map task 21), and holds the frame while its Lot_Route request is out (`useLotYearState`), so the record does not move when the photo comes
    - Found on the way (full E2E_Suite, the Map_Home layout-shift check): a Place_Card with its photo is taller than the floating Panel, and the Panel, a flex column, shrank its rows to fit instead of scrolling; the Fixture badge (overflow hidden) shrank to nothing and the brand line jumped up (0.0011). From 900 px `.panel > *` no longer shrinks (`MapShell.module.css`). The dialog now leaves the top layer (`dialog.close()`) before focus goes back to the photo, which the modal had made inert
    - Property 18's excluded controls name the photo button and the archive link; `tests/photos/lotPhoto.test.tsx` (frame, credit, dialog, focus, none and error lines, the card's order and Escape, the Record_Panel's server markup, `fetchLotYear`)
  - [x] 23.3 The Fixture_Photo_Set and the Photo_Recorder; the network guard blocks the Archives' host (Req 62.9)
    - As built: `scripts/record-photos.ts --from http://127.0.0.1:<port>` against a local server outside Fixture_Mode; `app/tests/fixtures/photos/` holds 1004480021 (74 E 7th St, 99,967 B) and 1004480040 (331 E 6th St, 100,362 B) and records 1004127501 (180 Orchard St, a condominium lot) as none, with the credit README; `lib/photos/fixturePhotos.ts` checks size and SHA-256. `tests/setup/noNycApi.ts` also blocks `nycrecords.access.preservica.com`
  - [x] 23.4 Credits and words: How it works, steering `tech.md`, Requirement 31.5 amended (Req 62.6)
    - As built: the credits list "1940s Tax Department photographs" (linked to the portal's collection page), and "Street names, building years and taps" says the city took them 1939 to 1941, ten years before the census, found by today's block and lot, so a merged or renumbered lot has none; the steering row now describes the Photo_Route; the How it works number check allows 1939 and 1941 and the collection name
  - [x] 23.5 Verify: unit tests, regression check, build, full E2E_Suite (tap → photo, a lot with no photo, the dialog), Lighthouse and budgets, phone and desktop screenshots; the real-path check (Req 62)
    - As run (30 Nov to 1 Dec 2026): regression check PASS; full E2E_Suite all steps PASS, 195 of 195 (new: the tap → photo → dialog → Escape → none test at both Viewports, the server-rendered Map_Record photo, and the `map-lot-photo` screen; `map-place-card` now waits for the photo); Lighthouse 100/100/100/100 on Map_Home (LCP 0.91 s), the Map_Record (0.62 s) and the Map_Exhibition (0.90 s); budgets Map_Home 165.3, Map_Record 167.8, Map_Exhibition 149.0 KB, Map_Chunk 296.3 KB
    - The first two full runs failed on what this group had caused, each fixed: a `next/dynamic` LotPhoto in the Record_Panel (an unwritten chunk, ENOENT in the budget check and the Map_Home spec), the dialog's focus return, the record moving when a client Search's photo came (now the frame is held), and the Panel squeezing its rows (above)
    - Real-path check (local server outside Fixture_Mode, the real portal, one lot a second): 74 E 7th St and 20 random Lot_Index lots, 17 of the 20 found; the 3 misses were condominium lots (7501 and up); search 0.6 to 0.86 s, download 0.78 to 1.13 s, resize 0.22 to 0.29 s, 1.7 to 2.1 s in all; 36 to 112 KB; 26 archive lookups in all, recording included

  - [x] 23.6 Lots photographed more than once (owner, 1 Dec 2026: "the photos are not displaying for many places, it only displays to some")
    - Found on the live site: 15 of 19 tapped Manhattan buildings showed a photo. Two of the four misses were condo billing lots (75xx, no 1940 number). The other two, 338 Fifth Avenue (the Empire State Building) and 618 Academy Street, have only lettered files ("…_0041a", "…_0041b"), and the portal's search finds none of them for the bare file name.
    - Fix: `archiveSearchUrl` ends in a wildcard (`…_0041%2A`; the lot field is four digits, so only a suffix can follow); `findRecord` already took the exact name first, then the first lettered file. The Photo_Store prefix is `ph:v2:` (the wrong "none" answers under `ph:v1:` were kept 30 days) and the photo URL carries `&v=2` (`PHOTO_URL_VERSION`; a 404 is cached a day by browsers and the CDN). `parsePhotoQuery` takes `bbl` alone or `bbl` then the current `v`.
    - Tests: `tests/photos/archive.test.ts` (wildcard URL, a lettered-only page), `photoRoute.test.ts` (the versioned URL; `v=1`, `v` first and a repeated `v` are 404), `store.test.ts` (`ph:v2:`), `lotPhoto.test.tsx`, `e2e/mapFlows.spec.ts` (the archive link)
- [x] 24. Words of 1950 on the cards (owner, 1 Dec 2026: "it should not show like THIS LOT TODAY when I tap the building, its not today ryt, its 1950"; Requirement 44.1 and 20.6 amended)
  - [x] 24.1 Place_Card and Place_Facts eyebrow "In 1950"; the Neighbourhood line without ", today: {name}"; the Record_Panel facts row "Built: 1897 (NYC PLUTO)" (was "Building there today: built 1897 (NYC PLUTO)")
    - Kept on purpose: the Post_1950_Notice (a building put up after the census must say so, or the card would pass it off as the 1950 one), the Landmark_Card's "Today: {name}" for a vanished landmark (what replaced it), the street labels' small "· today {name}" for a renamed street, and "not on today's map" for a Vanished_Street
    - Tests: `tests/map/placeCard.test.tsx`, `tests/lot/postNotice.test.tsx`

- [x] 25. The whole city (owner, 1 Dec 2026: "When I open the live site, it doesn't load the full map. even if I zoom out", then "do it only for 1951 for now"; Requirement 63, Requirements 7.6, 7.8, 8.3, 37.6, 43.1, 43.5, 52.3, 52.4 amended)
  - [x] 25.1 Feasibility: the 1951 survey through the NYC tile service in Brooklyn, Queens, the Bronx and Staten Island at zoom 11, 13 and 16 (all photographed; New Jersey answers a blank tile, the layer's own coverage is the city's bbox); a zoom-11 mosaic of the whole city showed the flight lines' straight edges in the open sea and a few gaps on Staten Island. 1924 also answers in Brooklyn, but stays Manhattan-only by the owner's choice
  - [x] 25.2 The City_Coverage and the five boroughs: `pipeline/build_city_coverage.py` (dissolve by shared-edge cancellation, open-sea polygons with their islands as holes), `data/ref/nyc_boroughs.json`, the `coverage` Map_Data set (8.4 KB gzip), Staten Island's AREAWATER in `data/fetch_data.sh`; `tests/test_city_coverage.py`
  - [x] 25.3 Tiles: `CITY_TILE_BOUNDS`, Proxied_Zoom_Range 10 to 18, `outsideSurvey` and `inkTile()` for 1924 off Manhattan; the citywide Colour_Mask_Data (water and parks; no Land_Mask outside Manhattan); tests in `tests/tiles/`
  - [x] 25.4 The map: the `coverage-outside` and `coverage-edge` layers with the year's filter (`attachYear`), the zoom-out limit and centre clamp per survey (`surveyBounds`, `surveyMinZoom`, the island's `limits`), the Camera_URL over the city, the Basemap_Set's outer-borough water and parks (8 m, 113 KB gzip), the Basemap_Set at any zoom on the Map Base, "Aerial survey 1924 (Manhattan only)"
  - [x] 25.5 Taps outside Manhattan: the Here_Route's `borough` and nothing of Manhattan's; the Place_Card names the borough or "Outside New York City"; `tests/here/borough.test.ts`, `tests/map/placeCard.test.tsx`
  - [x] 25.6 The tile warm-up `scripts/warm-tiles.mjs <origin>` (240 tiles: both Home_Cameras, one zoom out, the whole city at the limit), the Hero_Image built from the City_Tile_Bounds with the City_Coverage drawn over it (qualities 38, 34, 36, 29), the Fixture_Tile_Set re-recorded for the city plan (577 tiles, the 509 already there byte-identical, 68 new), How it works
  - [x] 25.7 The Map_Icons' missing-image warnings: `lib/map/imageResolver.ts` (one MissingStyleImageResolver for the island and the explore chunk); the `map-city` Screenshot_Set entry; the E2E test "zooms out to the whole city, 1924 stays Manhattan's, a Brooklyn tap names Brooklyn"

- [x] 26. The Label_Hierarchy (owner, 1 Dec 2026: "only some place has names printed on the map . do u know in google maps, the main names of places is displayed and as we zoom in every place gets seen", then "Go ahead"; Requirement 64, the Neighbourhood_Label glossary entry amended)
  - [x] 26.1 The Place_Name_Table: `pipeline/fetch_place_names.py` (boroughs, water, big places by hand; 217 neighbourhoods checked against the 1939 WPA Guide or kept with a dated basis; 613 places of 1950 from Wikidata) into `data/ref/place_names_1950.json`, with the rejected later names (Req 64.1, 64.2, 64.3, 64.5)
  - [x] 26.2 The Map_Data sets `names`, `places`, `numbers`: `pipeline/build_place_names.py`, gzip limits in map_data.py and budget-check.mjs, glyph fields in build-glyphs.ts (Req 64.4, 64.8)
  - [x] 26.3 The layers, gate, toggles, fade and Base paint: layers.ts, dataGate.ts, explore.ts, base.ts (Req 64.6, 64.7)
  - [x] 26.4 Tests: `tests/test_place_names.py` (sources, boroughs, census-day dates, no later name drawn, house numbers only for buildings of 1950, the committed sets are the builder's bytes); overlay, dataGate and dataManifest tests; explore.spec.ts checks places at 16, house numbers at 18, Brooklyn neighbourhoods at 12 and the boroughs at the zoom-out limit; screens `map-labels/brooklyn-z12` and `map-labels/house-numbers-z18`
  - [x] 26.5 How it works credits the 1939 Guide, Wikidata and Wikipedia and says street names are Manhattan-only (Req 64.9)


- [x] 27. Photos in all five boroughs (owner, 1 Dec 2026: "add photos for all boroughs"; Requirement 62.1 amended, 62.11 and 62.12 added)
  - [x] 27.1 The Borough_Lot: `lib/here/geosearch.ts` (GeoSearch reverse, 50 m, the tapped borough's digit, 3.5 s, "failed" vs none; the recorded points in Fixture_Mode); the Here_Route adds `photo_lot: { bbl, t }` for a tap in another borough and caches a failed lookup 5 minutes (`HERE_SHORT_CACHE_HEADERS`); `app/api/here/route.ts` passes the environment and the fetch
  - [x] 27.2 The Photo_Token (`lib/photos/token.ts`) and the Photo_Route: `CITY_PHOTO_BBL_RE`; `parsePhotoQuery` reads `bbl`, `v`, `t`, `meta` in order; Manhattan keeps the Lot_Index check, other boroughs need the token (also in Fixture_Mode); `meta=1` searches only and answers the 1940 title (`PHOTO_META_HEADERS`, 30 days); records are kept as `IO_…<tab>title` (`parseRecord`); the credit names the borough outside Manhattan (`lotName`)
  - [x] 27.3 The card: `useArchiveTitle` and `LotPhotoNote` in `LotPhoto.tsx`; the Place_Card shows the borough as eyebrow, the title through `archiveTitlePhrase` (else "Block …, Lot …", `boroughLotTitle`), the skeleton while the meta answer is out, then the photo with its token or the no-photo line; no Place_Action
  - [x] 27.4 Fixtures and guard: `scripts/record-photos.ts` records FIXTURE_BOROUGH_TAPS through the Here_Route (343 Tompkins Avenue, Brooklyn, with photo and title; a Ridgewood, Queens lot with none) and writes `app/tests/fixtures/geosearch/points.json`; the three Manhattan photos re-recorded byte-identical; the noNycApi guard also blocks `geosearch.planninglabs.nyc`
  - [x] 27.5 How it works: the GeoSearch credit; the photos cover all five boroughs, the census stays Manhattan's
  - [x] 27.6 Tests: `tests/photos/token.test.ts`, `tests/here/geosearch.test.ts`, `tests/here/borough.test.ts` (the Borough_Lot of the Here_Route), `tests/photos/photoRoute.test.ts` (token, meta, order, Fixture_Mode), `tests/photos/archive.test.ts` (names, paths, titles), `tests/map/placeCard.test.tsx`, `e2e/mapFlows.spec.ts` (a Brooklyn tap at 390 and 1440 px: title, photo, dialog credit; a Queens lot with none)
- [x] 28. Landmark photos (owner, 1 Dec 2026: "why there's no photos for the hotels, theatre and others?"; Requirement 65)
  - [x] 28.1 The Landmark_Photo_Table `data/ref/landmark_photos.json`: each Landmark's block searched at the Archives (`?s=nynyma_rec0040_1_<block>_%2A`, every page), the 1940 lot matched by address and the photo checked by eye: 23 of 43 (Capitol, Chrysler, Empire State, Grand Central Palace, Grand Central, Astor, Brevoort, Commodore, Statler, Theresa, Madison Square Garden, Metropolitan Opera House, Penn Station, Polo Grounds, Ritz-Carlton, Rockefeller Center, Roxy, Ruppert, Savoy Ballroom, Savoy-Plaza, Stork Club, Tribune, Ziegfeld); the rest left out with the reason
  - [x] 28.2 `pipeline/build_landmarks.py` `photo_bbls` (the checks of 65.2) and `photo` on both copies; the Landmark_Set rebuilt (only `photo` added)
  - [x] 28.3 `lib/photos/landmarkPhotos.ts` and the Photo_Route binding: the Landmark_Photo lots join the Lot_Index's BBLs (`data/landmarks.json` traced into `/api/photo`)
  - [x] 28.4 The Landmark_Card shows the Lot_Photo of `photo` under its heading (above it from 900 px)
  - [x] 28.5 The Hotel Astor fixture photo (1010160036) and its credit; FIXTURE_PHOTO_LOTS lists it
  - [x] 28.6 Tests: `tests/test_landmarks_builder.py` (photo_bbls, build, the committed table), `tests/photos/landmarkPhotos.test.ts`, `tests/map/landmarkCard.test.tsx`, `e2e/mapFlows.spec.ts` (the Hotel Astor's card at 390 and 1440 px)
  - [x] 28.7 One link per source article on the Landmark_Card (owner, 2 Dec 2026: "fix the duplicate wikipedia link on hotel astor"): the table cites an article once per claim, so all 44 Landmarks repeated a link; `card_sources` keeps each URL once, in table order, under its shortest title (dropping research notes such as "(station table)"); the server copy keeps every claim's evidence. Tests: `card_sources`, the committed Landmark_Set, the Hotel Astor's card in `e2e/mapFlows.spec.ts`

- [x] 29. 1950 New York (the name and the first screen) -> Requirement 66
  - [x] 29.1 Rename every user-visible "The Previous Occupants" to "1950 New York" (Req 66.1)
    - Change `app/src/app/layout.tsx` metadata.title default and template; `components/map/MapShell.tsx` brand link; `lib/images/shareCardView.tsx` PRODUCT_NAME; both opengraph-image routes in `app/src/app/record/[city]/[slug]/` and `app/src/app/(map)/record/manhattan/[slug]/`; record page titles; `components/Footer/Footer.tsx`; How it works page. Leave unchanged: `Symbol.for("previous-occupants.…")` keys, package names, file names, data attributes, test ids, log prefixes, `docs/` files, earlier spec text
  - [x] 29.2 Update the site description metadata (Req 66.2)
    - Change `app/src/app/layout.tsx` metadata.description to exactly: "New York City in 1950: every street under its 1950 name, the 1951 aerial survey, 1939–41 photographs of its buildings, its lost landmarks and, in Manhattan, the 1950 census."
  - [x] 29.3 Update the Panel brand line (Req 66.3)
    - `components/map/MapShell.tsx`: the brand link text is "1950 New York"; remove the second line ("New York · 1950")
  - [x] 29.4 Update the Home_Card h1 and lede (Req 66.4)
    - `app/src/app/(map)/page.tsx`: h1 becomes "Walk New York <em>in 1950.</em>" (same classes; em is the italic display face); lede becomes exactly: "Every street under its 1950 name, the 1951 aerial survey and a photograph of its buildings from 1939–41. Tap any building, or type a Manhattan address to meet the people who lived there in April 1950." Keep search field, Try_Chip, San Juan Hill door and How it works link unchanged
  - [x] 29.5 Update the README (Req 66.5)
    - Change README.md first heading and one-line intro to say "1950 New York" and describe the map in two sentences at most; leave the rest for the coordinator
  - [x] 29.6 Update all tests that assert the old name, h1, lede or brand (Req 66.6)
    - Search for "Previous Occupants" and "Who lived here before you" under `app/src` and `app/e2e/`; update every component test, unit test and e2e spec that asserts the old words; add one test checking metadata.title and metadata.description exactly match Req 66.1 and 66.2
  - [x] 29.7 Checkpoint: verify the rename (coordinator, 2 Dec 2026: regression check passed in 42 s; e2e.sh all steps passed, 205 Playwright tests; Map_Home reviewed at 390 and 1440 px: title "1950 New York", h1 "Walk New York in 1950.", new lede and brand)
    - Run `bash scripts/regression-check.sh` (at most 45 s, 50 s hard cap) and `bash scripts/e2e.sh`; review Map_Home screenshots at 390 and 1440 px; ensure the new h1, lede and brand appear; ensure all tests pass

- [x] 30. Walk the block -> Requirement 67
  - [x] 30.1 Implement the Thumb_Route (Req 67.3)
    - `app/src/app/api/photo/thumb/route.ts` (Node runtime): `GET ?io=<IO_uuid>&t=<Thumb_Token>`. Token validation: `lib/photos/token.ts` `verifyThumbToken(io, t)`, first 16 hex of HMAC-SHA256(secret, "lot-thumb:v1:" + io) with the Photo_Token secret. Fixture_Mode serves recorded thumbnails from `app/tests/fixtures/thumbs/<io>.png`. Otherwise fetch `https://nycrecords.access.preservica.com/download/thumbnail/IO_<uuid>?fallback-thumbnail=1`, 8 s timeout, 256 KB cap, image/png or image/jpeg only, answer unchanged, CDN cache 1 year (`Cache-Control: public, max-age=31536000, s-maxage=31536000` and `CDN-Cache-Control`). Daily cap DAILY_THUMB_CAP = 6,000, the Gate. Errors: 404 (bad token or io, cached a day), 503 (capped or busy, Retry-After), 502 (upstream). Logs: `thumb_ok` with ms, `thumb_bad_request`, `thumb_capped`, `thumb_upstream_error` (never an io, UUID or client address)
  - [x] 30.2 Extend the Photo_Route to admit token-bearing BBLs (Req 67.2)
    - `lib/photos/photoRoute.ts`: a Manhattan BBL that is not in `lotBbls` (Lot_Index or Landmark_Photo) is admitted when it carries a valid Photo_Token, so the lots a Block_Route lists (including lots that no longer exist) show their photo. Nothing else about the Photo_Route changes. `parsePhotoQuery` already reads `t`; admission: `(isManhattanLot(bbl) || verifyPhotoToken(bbl, t))`. Component_Tests check a token-bearing BBL 1011349999 (not in any index) is admitted, one with no token or a bad token is 404
  - [x] 30.3 Implement the Block_Route (Req 67.1)
    - `lib/photos/blockRoute.ts` and `app/src/app/api/block/route.ts` (Node runtime): `GET ?bbl=<BBL>[&t=<Photo_Token>]`. Validation: Manhattan BBL in `lotBbls` (Lot_Index or Landmark_Photo) or any borough with a valid Photo_Token; else 404 cached a day, as the Photo_Route; no Photo_Token secret -> 404. Add `"/api/block": ["./data/lot_index.json", "./data/landmarks.json"]` to `next.config.ts` `outputFileTracingIncludes` (without it production answers 404). Fixture_Mode serves a recorded listing from `app/tests/fixtures/blocks/<boro>-<block5>.json` or 503 `fixture_refused`. Photo_Store key `blk:v1:<boro><block5>` (one per block, never per lot) caches the listing for 30 days; on a cache hit answer it with CDN cache 30 days. Otherwise fetch search pages at `https://nycrecords.access.preservica.com/?s=nynyma_rec0040_<boro>_<block5>_%2A` and `?pg=<N>&s=…`, parse with `lib/photos/search.ts` `parseSearchPage`, until a page has fewer than 24 results (at most 12 pages). Each fetch: 8 s timeout, 512 KB cap, user agent `ARCHIVE_USER_AGENT`, concurrency through the Gate, counts as one lookup against DAILY_FETCH_CAP. Keep only identifiers matching `^nynyma_rec0040_<boro>_<block5>_\d{4}[a-z]?$`; take one entry per lot (plain file over lettered, then first letter: same rule as `findRecord`), sorted by lot number. For each lot: `{ bbl, lot, title: string | null, t: signPhotoToken(bbl), thumb: "/api/photo/thumb?io=<uuid>&t=<Thumb_Token>" }`. Seed each lot's record with `store.putRecord(bbl, recordValue(io, title))` (the existing call, no new key). Answer 200 JSON `{ boro, block, lots: [...] }`, CDN cache 30 days (`Cache-Control` and `CDN-Cache-Control`). Errors: 404 not admitted, 503 capped or busy (Retry-After), 502 upstream (1 h cache). Logs: `block_ok` with count and timings, `block_bad_request`, `block_not_admitted`, `block_capped`, `block_upstream_error` (never a BBL, position or client address)
  - [x] 30.4 Implement the Block_Walk viewer component (Req 67.4) (coordinator, 2 Dec 2026: `components/map/BlockWalk.tsx` and `.module.css`, the button in `LotPhoto.tsx`, also under the no-photo line)
    - `components/map/BlockWalk.tsx` (lazy-loaded with `next/dynamic`): "Walk the block" text button under a Lot_Photo caption (Place_Card and Landmark_Card), `data-walk-open`. Opens a `<dialog>` with `showModal()`, full screen on mobile. Content: current lot's photo (Photo_Route URL with its `t`), 1940 heading (`archiveTitlePhrase(title)` else `lotName(bbl)`), position line ("Lot 15 · 12 of 47 on block 1134"), caption and credit (PHOTO_TEXT), Previous building / Next building buttons (also ← and → keys, horizontal touch swipe on `<img>`), thumbnail filmstrip (horizontal row of `<button>`, current outlined and `scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' })`, tap jumps). Wraps from last lot to first. Prefetches next and previous photos. A step is never blank: the lot's thumbnail shows at once, scaled up and softened, and the full photo replaces it on load; on a 404 or failure the thumbnail stays with `WALK_TEXT.thumbOnly` ("Only a small copy of this photo could be shown"). Polite announcement per step. Focus returns to button on close. WALK_TEXT for loading, "no other photos on this block", error states. No slide animation under `prefers-reduced-motion`. Lazy import keeps Map_Home first-load JS under budget (Req 29)
  - [x] 30.5 Extend the Photo_Recorder for blocks and thumbnails (Req 67.5) (as built: reads the portal directly, writes the listing unsigned; recorded block 1016: 11 lots, 11 thumbnails)
    - `app/scripts/record-photos.ts`: add `--block <bbl>` mode that records a block listing to `app/tests/fixtures/blocks/<boro>-<block5>.json` and its thumbnails to `app/tests/fixtures/thumbs/<io>.png`. The coordinator runs it for block 1016 (the Hotel Astor's block; its photo 1010160036 is already a fixture); the executing session writes the extension and stops
  - [x] 30.6 Write Component_Tests for the Block_Route, Thumb_Route and viewer (Req 67.6) (routes: Kiro, rewritten for the Block_Route by the coordinator; `tests/map/blockWalk.test.tsx`: coordinator)
    - `app/tests/photos/blockRoute.test.ts`: paging stop rule (stops when a page has < 24 results), identifier filter (only `^nynyma_rec0040_<boro>_<block5>_\d{4}[a-z]?$`), one entry per lot (plain over lettered), lot order (sorted by lot number), admission (Lot_Index BBL, Landmark_Photo BBL, token-bearing BBL, 404 for none), caps (503 at DAILY_FETCH_CAP), cache headers (CDN 30 days), Photo_Store seeding (each lot's io and title)
    - `app/tests/photos/thumbRoute.test.ts`: token validation (good token, bad token, missing token), size cap (256 KB), content type (image/png or image/jpeg only, 400 for others), CDN cache (1 year), cap (503 at DAILY_THUMB_CAP)
    - `app/tests/photos/photoRoute.test.ts`: add test for token-bearing BBL admission (a BBL not in `lotBbls` with valid token is admitted, without token or bad token is 404)
    - `app/tests/map/blockWalk.test.tsx`: step (Previous/Next change the photo), wrap (last → first, first → last), keys (← and → work), filmstrip jump (tap a thumbnail jumps there), focus return (close returns focus to the button), announcements (polite, one per step)
  - [x] 30.7 Write E2E test for Block_Walk (Req 67.6) (coordinator)
    - `app/e2e/mapFlows.spec.ts`: at 390 and 1440 px, the Hotel Astor's card (landmark 1010160036), "Walk the block" button, Next building, the heading changes to the next lot's 1940 address
  - [x] 30.8 Checkpoint: Block_Walk (the coordinator runs this after reviewing the spec) (2 Dec 2026: same runs; the walk reviewed at 390 and 1440 px on the Hotel Astor's block. Found by eye: the thumbnail-only state kept the thumbnail blurred, so it is now shown plain and given the photo's alt text)
    - Run `bash scripts/regression-check.sh` (at most 45 s, 50 s hard cap) and `bash scripts/e2e.sh`; review Block_Walk screenshots at 390 and 1440 px; ensure all tests pass

- [x] 31. Search finds places -> Requirement 68 (coordinator, 3 Dec 2026, built directly on deadline night)
  - [x] 31.1 Place_Index and query (`lib/ui/placeSuggest.ts`, `lib/ui/placeLoad.ts`) (Req 68.1, 68.2)
  - [x] 31.2 Place rows in the Combobox, the list order, the misread-name filter (Req 68.3)
  - [x] 31.3 Enter and choosing go to the place: `MapSearchField` `onPlace`, `goToPlace`, `?q=` (Req 68.4 to 68.6)
  - [x] 31.4 Filmstrip thumbnail retry (Req 68.7)
  - [x] 31.5 Component_Tests (`tests/map/placeSearch.test.tsx`) and E2E (`e2e/placeSearch.spec.ts`) (Req 68.8)
  - [x] 31.6 Checkpoint: regression check, `bash scripts/e2e.sh`, the Suggestion list reviewed at 390 and 1440 px (3 Dec 2026: regression check passed; e2e.sh all steps passed, 207 Playwright tests including the new place search at both widths; Budget_Check passed. Found by eye: "1950 landmark · Hotel" beside the name broke names inside their words in the 290 px list, so a place's kind now goes under its name; LaGuardia Field was about to be called a ballpark, so named areas are labelled by their words)

## Notes

- Tasks marked with `*` are optional and can be skipped for a faster MVP. Required property tests: Properties 1, 2, 4, 5, 6, 10–14, 16–29 and 33 (tasks 1.2, 1.5, 3.3, 3.4, 3.6, 3.12, 2.4, 2.5, 2.6, 9.2, 13.2, 17.2, 8.8, 2.13, 2.11, 9.12, 9.14, 7.2, 7.13, 6.10 with 7.4, 6.11 with 7.5, 9.4, 7.17, 9.7, 2.17). Optional: Properties 3, 7, 8, 9, 15, 30, 31 and 32. Required example tests: 1.3, 1.7, 1.9, 1.14, 2.7, 2.9, 2.15, 2.18, 3.13, 4.5, 6.2, 6.4, 6.5, 6.7, 7.18, 8.5, 8.7, 9.8, 9.10, 10.3, 11.3, 12.1, 13.7, 14.3, 15.4, 18.2, 19.4, and every E2E task.
- Property 25 and Property 26 each have one test file, filled in two steps: the street and vanished halves in group 6 (tasks 6.10, 6.11), the neighbourhood and landmark halves in group 7 (tasks 7.4, 7.5), because the Landmark_Builder only exists then.
- Group 1 is kept word for word as built (`9e4af3f`). Its checkpoint note names groups of the earlier plan: its "group 7" (Map_Record) is now group 11 and its "group 13" (performance) is now group 17.
- Moves from the earlier plan: the Lot_Route (formerly 8.4) is now task 2.14 with the `s-maxage` and `CDN-Cache-Control` pair; the pure year-built rules and Property 14 (formerly 8.1, 8.2) are now tasks 9.1 and 9.2, because the Place_Card needs `placeYearText()` before the Record_Panel does; the `today` map moves to group 13 with the slider; the Map_Street_Labels of Req 13.7 and 13.8 are gone, replaced by the Street_Labels of task 6.15.
- The Here_Route is built in group 2 with `lot` and `districts` only; task 9.3 fills `neighbourhood`, `landmark`, `vanished` and `name_1950` once the Map_Data server copies exist (groups 6 and 7).
- The Landmark_Card ships in group 7 without the Compare_Action; task 13.6 adds it once the Compare_Slider exists.
- Gated steps: tasks 4.4 and 7.7 (Tile_Recorder, free keyed NYC download) and task 12.3 (one free Census geocoder lookup, only if the cache lacks 331 E 6th St) are approved and run by the coordinator, never by the executing session, which stops and reports. Task 15.2's showcase pre-read (paid Anthropic run) is not approved; the Map_Exhibition is built without markers.
- Coordinator deliverables: `data/ref/street_names_1950.json` with `today_label` (task 6.5), the `route` legs, corner `location_text` values and `built_year` in `data/ref/landmarks_1950.json` (task 7.3; landmark checks run only from group 7, never in the checkpoints of groups 2–4), the `.kiro/settings/mcp.json` edit (task 18.3) and the `design-system.md` Maps bullet (Req 33.6). The planning run did not touch `.kiro/settings`, `.kiro/steering`, `.kiro/hooks` or `.kiro/agents`.
- The Lot_Index source of truth is `data/ref/lot_index.json`; `copy-data.mjs` copies it and the builders' server copies (`landmarks.json`, `vanished_streets.json`, `rename_extents.json`) to `app/data/`, where the server loaders read them.
- Coordinator decisions: the steering (`design-system.md`, `tech.md`, commit 1b12431) describes the map pages and the mock wins there (A1); `Surname, Given` order (A2); 331 E 6th St as the post-1950 fixture (A8/Q14); `maplibre-gl` `6.18.0` (fallback `5.24.1`); answers 1–7 of 25 Nov 2026 (Req 5.3 waived as a gate and measured on the Map_Record in task 17.4; 45 s regression limit with a 50 s hard cap; fixture coverage from `transcribed_lines`, done in group 1; captions in task 10.1; CDN-cached Lot_Route in task 2.14; measured PLUTO counts recorded in task 2.19). The Washington St multi-place Boston fixture stays deferred (A9).
- Checkpoints before group 17 use the existing Lighthouse floors, with the Home floor of Req 29.8 set in task 8.9 and the map rules of the Budget_Check added in tasks 5.7 and 6.17.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["2.1", "2.2", "2.8"] },
    { "id": 1, "tasks": ["2.3", "2.9"] },
    { "id": 2, "tasks": ["2.4", "2.5", "2.6", "2.7", "2.10", "2.14"] },
    { "id": 3, "tasks": ["2.11", "2.12", "2.15"] },
    { "id": 4, "tasks": ["2.13", "2.16"] },
    { "id": 5, "tasks": ["2.17", "2.18"] },
    { "id": 6, "tasks": ["2.19"] },
    { "id": 7, "tasks": ["3.1", "3.2", "3.5", "3.10"] },
    { "id": 8, "tasks": ["3.4", "3.6", "3.7", "3.8", "3.9", "3.11", "3.14"] },
    { "id": 9, "tasks": ["3.3", "3.12", "3.13"] },
    { "id": 10, "tasks": ["3.15"] },
    { "id": 11, "tasks": ["4.1"] },
    { "id": 12, "tasks": ["4.2", "4.3"] },
    { "id": 13, "tasks": ["4.4"] },
    { "id": 14, "tasks": ["4.5", "4.6"] },
    { "id": 15, "tasks": ["4.7"] },
    { "id": 16, "tasks": ["4.8"] },
    { "id": 17, "tasks": ["5.1", "5.2", "5.3"] },
    { "id": 18, "tasks": ["5.4", "5.7"] },
    { "id": 19, "tasks": ["5.5"] },
    { "id": 20, "tasks": ["5.6", "5.8"] },
    { "id": 21, "tasks": ["5.9"] },
    { "id": 22, "tasks": ["6.1", "6.13"] },
    { "id": 23, "tasks": ["6.2", "6.3", "6.5", "6.14"] },
    { "id": 24, "tasks": ["6.4", "6.6"] },
    { "id": 25, "tasks": ["6.7", "6.8"] },
    { "id": 26, "tasks": ["6.9", "6.10", "6.11", "6.12"] },
    { "id": 27, "tasks": ["6.15", "6.17"] },
    { "id": 28, "tasks": ["6.16", "6.18"] },
    { "id": 29, "tasks": ["6.19"] },
    { "id": 30, "tasks": ["7.1", "7.8", "7.9"] },
    { "id": 31, "tasks": ["7.2", "7.3", "7.10"] },
    { "id": 32, "tasks": ["7.4", "7.5", "7.6", "7.11"] },
    { "id": 33, "tasks": ["7.7", "7.12"] },
    { "id": 34, "tasks": ["7.13", "7.14", "7.16"] },
    { "id": 35, "tasks": ["7.15", "7.17", "7.18"] },
    { "id": 36, "tasks": ["7.19"] },
    { "id": 37, "tasks": ["7.20"] },
    { "id": 38, "tasks": ["8.1"] },
    { "id": 39, "tasks": ["8.2", "8.3"] },
    { "id": 40, "tasks": ["8.4", "8.6"] },
    { "id": 41, "tasks": ["8.5", "8.7", "8.9"] },
    { "id": 42, "tasks": ["8.8", "8.10"] },
    { "id": 43, "tasks": ["8.11"] },
    { "id": 44, "tasks": ["9.1", "9.3", "9.11"] },
    { "id": 45, "tasks": ["9.2", "9.4", "9.5", "9.12"] },
    { "id": 46, "tasks": ["9.6", "9.9"] },
    { "id": 47, "tasks": ["9.7", "9.8", "9.10", "9.13"] },
    { "id": 48, "tasks": ["9.14", "9.15"] },
    { "id": 49, "tasks": ["9.16", "9.17"] },
    { "id": 50, "tasks": ["9.18"] },
    { "id": 51, "tasks": ["10.1"] },
    { "id": 52, "tasks": ["10.2", "10.3"] },
    { "id": 53, "tasks": ["10.4"] },
    { "id": 54, "tasks": ["10.5"] },
    { "id": 55, "tasks": ["11.1"] },
    { "id": 56, "tasks": ["11.2", "11.3", "11.4"] },
    { "id": 57, "tasks": ["11.5"] },
    { "id": 58, "tasks": ["11.6"] },
    { "id": 59, "tasks": ["12.1", "12.2", "12.3"] },
    { "id": 60, "tasks": ["12.4"] },
    { "id": 61, "tasks": ["12.5"] },
    { "id": 62, "tasks": ["13.1", "13.5"] },
    { "id": 63, "tasks": ["13.2", "13.3"] },
    { "id": 64, "tasks": ["13.4", "13.6"] },
    { "id": 65, "tasks": ["13.7"] },
    { "id": 66, "tasks": ["13.8"] },
    { "id": 67, "tasks": ["13.9"] },
    { "id": 68, "tasks": ["14.1"] },
    { "id": 69, "tasks": ["14.2"] },
    { "id": 70, "tasks": ["14.3", "14.4"] },
    { "id": 71, "tasks": ["14.5"] },
    { "id": 72, "tasks": ["15.1", "15.5"] },
    { "id": 73, "tasks": ["15.2"] },
    { "id": 74, "tasks": ["15.3"] },
    { "id": 75, "tasks": ["15.4", "15.6"] },
    { "id": 76, "tasks": ["15.7"] },
    { "id": 77, "tasks": ["16.1", "16.3"] },
    { "id": 78, "tasks": ["16.2"] },
    { "id": 79, "tasks": ["16.4", "16.5"] },
    { "id": 80, "tasks": ["16.6"] },
    { "id": 81, "tasks": ["17.1", "17.4"] },
    { "id": 82, "tasks": ["17.2", "17.3"] },
    { "id": 83, "tasks": ["17.5"] },
    { "id": 84, "tasks": ["18.1", "18.3", "18.4"] },
    { "id": 85, "tasks": ["18.2"] },
    { "id": 86, "tasks": ["18.5"] },
    { "id": 87, "tasks": ["19.1", "19.2", "19.3", "19.4"] },
    { "id": 88, "tasks": ["19.5"] }
  ]
}
```
