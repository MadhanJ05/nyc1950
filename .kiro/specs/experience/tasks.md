# Implementation Plan: experience

## Overview

The plan builds the Web_App in ten groups, in the order the coordinator set, so that a visible screen arrives after group 1 and every group can be reviewed on its own. All code is TypeScript (Next.js 16, React 19, CSS Modules) except the Map_Builder, which is Python and reuses `pipeline/tiger2.py`. Existing modules are reused wherever the design names them (`streetKey.ts`, `streets.ts`, `match.ts`, `lookup.ts`, `bind.ts`, `cache.ts`, `images.ts`, `lineGeometry.ts`, `resolver/geometry.ts`).

Rules for every task:

- No task calls the Anthropic API. The vitest `noAnthropic` guard stays on, and Fixture_Mode drops `ANTHROPIC_API_KEY`.
- Network use is limited to free, one-off downloads named in the task (NARA S3 page images for the fixtures, the Playwright Chromium binary, TIGER files through `data/fetch_data.sh`).
- Scratch output goes to `tests/results/tmp/`, never `/tmp`.
- Each group ends with a checkpoint that writes screenshots at 390×844 and 1440×900 to `tests/results/tmp/ui/` and runs `bash scripts/regression-check.sh`. The regression check must stay at or under 50 s, and the tests this feature adds must add no more than about 10 s with `PROPERTY_QUICK=1`.

Property tests are optional (`*`) except the four privacy properties (Properties 1–4), which are required. Example tests that a requirement explicitly demands (Req 1.1, 24.11, 28.1–28.3, 29.7) are also required.

## Tasks

- [ ] 1. Shell, tokens and fonts
  - [x] 1.1 Build the app shell, Design_Tokens and fonts
    - `app/src/app/styles/tokens.css`: the nine colours and `--ease`. `base.css`: focus ring (lamp ring, plus a sepia outer ring on paper), type scale, surfaces (`data-surface="room|paper"`), lamp vignette with the 4-step flicker (≤ 2.5% opacity change, at most 1 change per second), and `prefers-reduced-motion` overrides
    - `layout.tsx`: Instrument Serif, Inter Tight and IBM Plex Mono through `next/font/google` with CSS variables; `<html lang="en">`
    - Components `Shell` (skip link, header nav, `<main id="main">`), `Footer` (data credits, "Built with Kiro", `/report` link), `Grain` (inline SVG `feTurbulence`, opacity .04, `aria-hidden`), `Surface`
    - `page.tsx`: a Home skeleton on the Reading_Room surface with the `h1` "Who lived here before you?"; `how-it-works/page.tsx`: a stub on the Record_Surface, so both surfaces can be checked
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.7, 1.8, 25.1, 25.2, 25.3, 25.6, 26.1, 26.2, 26.3_
  - [x] 1.2 Write the colour-literal and imagery guard test
    - `app/tests/ui/tokens.test.ts`: grep every `*.css`, `*.module.css` and `*.tsx` under `app/src` for `#hex`, `rgb(` and `hsl(` outside `tokens.css`, and fail on any hit; assert that `tokens.css` holds exactly the values in `.kiro/steering/design-system.md`
    - _Requirements: 1.1, 1.5, 1.6_
  - [x] 1.3 Add the light screenshot script
    - Add `@playwright/test` as a dev dependency and install Chromium once (`npx playwright install chromium`, a free download)
    - `app/e2e/screens.json` lists `{ screen, state, path, world?, actions? }`. `app/scripts/screens.ts` opens each entry at 390×844 and 1440×900 and writes `tests/results/tmp/ui/<screen>-<state>-<width>.png`. It aborts every request whose host is not `127.0.0.1` or `localhost`
    - `scripts/screens.sh`: run `npm --prefix app run build` once, start `next start` on `127.0.0.1`, run the script, stop the server with a `trap`. It is not called by the regression check
    - Initial entries: `home-default`, `howitworks-stub`
    - _Requirements: 28.4, 28.6, 28.7_
  - [x] 1.4 Checkpoint: shell screenshots and regression check
    - Run `bash scripts/screens.sh` and `bash scripts/regression-check.sh` (at most 50 s). Ensure all tests pass, ask the user if questions arise.

- [ ] 2. Home page and suggestions
  - [x] 2.1 Implement the Suggestion_Builder
    - `app/scripts/suggest-build.ts` (tsx, offline, no `fetch(`). It reads `data/ref/street_names.json`, `data/ref/aliases.json`, `app/data/{manhattan,boston}.geojson` and, when present, `app/public/map/manifest.json` and its tiles
    - Classify each Street_1950_Name with the existing `normalize()`, `streetMatch`, `similarityRatio`, the Street_Snap threshold constant and `segmentToRingDistance`. With no tiles, every non-current, non-typo name is an Undecided_Street. The `in_1950_only` list is ignored
    - Write `app/public/suggest/index.<sha8>.json` and `current.json` with sorted keys and no timestamp, and delete old index files. Exit 1 and write nothing above 250 KB gzip. Write the report to `tests/results/tmp/suggest-report.json`, including the West End list
    - Add the `/suggest/*` cache headers to `next.config.ts`; add an npm script `suggest:build`; commit the generated index
    - _Requirements: 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 3.7, 3.8, 3.9, 3.10, 3.11, 3.12_
  - [ ]* 2.2 Write property test for the Suggestion_Builder
    - **Property 8: Suggestion_Builder is deterministic and classifies consistently**
    - **Validates: Requirements 3.5, 3.6, 3.7, 3.8, 3.9, 3.12**
  - [x] 2.3 Write the committed-input builder test
    - `app/tests/ui/suggest-build.test.ts`: run the builder logic on the committed inputs (in memory, no file written) and assert that `Amsterdan Ave` is not a Suggestion street and that the report lists every West End `street` name with an outcome
    - _Requirements: 3.13, 28.2_
  - [x] 2.4 Implement the suggestion query
    - `app/src/lib/ui/suggest.ts` `query(index, text, cityHint?)`: leading house number kept verbatim, `normalize()` with ordinals stripped, scores 0/1/2, ties by city hint then alphabet, at most 8 results. It is browser-safe (no Node imports)
    - _Requirements: 4.2, 4.3, 4.4, 4.5, 4.13_
  - [x] 2.5 Write example tests for the query rules
    - `7th` = `7`, `St` = `Street`, `Mt` = `Mount`, `7th St` returns `E 7th St` and `W 7th St`, exact key ranks before prefix, house number shown as typed (including `1/2` and a letter)
    - _Requirements: 4.3, 4.4, 4.5, 28.1_
  - [ ]* 2.6 Write property test for the suggestion query
    - **Property 7: Suggestions honour the matching rules**
    - **Validates: Requirements 4.2, 4.3, 4.4, 4.5**
  - [x] 2.7 Build the Combobox, Address_Form, Try_Chips and Home
    - Add `@testing-library/react`, `@testing-library/dom`, `@testing-library/user-event` and `jsdom`; add `tests/**/*.test.tsx` to `vitest.config.ts`
    - `Combobox` (APG list autocomplete: roles, `aria-expanded`, `aria-controls`, `aria-activedescendant`, polite count, arrows wrap, Enter fills both fields and keeps focus, Escape closes). It loads `/suggest/current.json` and then the hashed file on first focus, falls back to a plain input on failure, and shows the Vanished_Label in `--oxblood` on a `--paper` popup
    - `AddressForm` (inline errors with `aria-describedby`, `cityParam()` ZIP/city mapping in `lib/ui/messages.ts`, city taken from the selected Suggestion), `TryChips` (fill both fields, focus submit), placeholder cycling every 4 s except under reduced motion
    - Home shows the form, chips and plain links to both Exhibition_Pages and How it works. Submit calls an `onSubmit` prop for now; doors arrive in 7.6
    - _Requirements: 2.1, 2.2, 2.3, 2.4, 2.5, 2.6, 2.7, 4.1, 4.6, 4.7, 4.8, 4.9, 4.10, 4.11_
  - [ ]* 2.8 Write component tests for the combobox and form
    - Keyboard (wrap, Enter, Escape), ARIA attributes, fetch called only with the two static paths, index-load failure, empty-street error, fixed placeholder under reduced motion
    - _Requirements: 2.4, 2.7, 4.1, 4.7, 4.8, 4.9, 4.10, 4.11_
  - [x] 2.9 Checkpoint: Home screenshots and regression check
    - Add `home-default` and `home-suggestions` (actions: focus, type "74 e 7") to `screens.json`. Run `bash scripts/screens.sh` and `bash scripts/regression-check.sh`. Ensure all tests pass, ask the user if questions arise.

- [x] 3. Record page in Fixture_Mode
  - [x] 3.1 Add the additive reader fields
    - `lib/reader/types.ts`: `SegmentOut.units` and `SegmentOut.geometry_source`. `lib/reader/lookup.ts`: pass the interpreted entries into `buildSegment`; emit `units` for lines in the segment range with a non-empty unit, minus suppressed lines; `geometry_source` from the plan page's geometry, else the cached geometry, else null
    - The existing reader tests and `eval:reader` must pass unchanged
    - _Requirements: 9.1, 9.2, 9.3, 9.4, 9.5_
  - [ ]* 3.2 Write property test for the additive fields
    - **Property 12: Units field is additive and excludes suppressed lines**
    - **Validates: Requirements 9.1, 9.2, 9.3, 9.5**
  - [x] 3.3 Add the fixture files, `fixtureMode` and the production refusal
    - `app/tests/fixtures/ui/household_31-533_7.json` and `header_31-533_7.json` with the exact `source` string; lines 1–10 transcribed from `docs/design-preview/index.html`
    - `app/tests/fixtures/ui/pages/`: `43290879-New_York-009353-0008.jpg` and `43290879-Massachusetts-170358-0011.jpg`, downloaded once from the public NARA S3 bucket and re-encoded to 2,400 px wide, quality about 80, at most 1.5 MB
    - `lib/fixtures/mode.ts` `fixtureMode(env)`. `lib/reader/bind.ts`: `refused` logs `fixture_refused` and returns `{ ok: false }`; `on` binds a sanitized env (no Anthropic key, no Upstash variables) with fixture overrides
    - `FixtureBadge` in `Shell`, shown when the server sees Fixture_Mode
    - _Requirements: 24.1, 24.2, 24.5, 24.7, 24.8, 24.9_
  - [x] 3.4 Implement the fixture cache, fetch and worlds
    - `lib/fixtures/bind.ts`: seed `MemoryKv` once per process from `tests/baselines/pages_haiku_nyc_boston.json` through `parseScan`, empty scans for every other page of scenario EDs, the Household and Header fixtures, geometry per `READER_FIXTURE_WORLD` (`main`: `computeGeometry` on the fixture image; `calibrated`, `withheld`: `calibratedGeometry()`), and suppressions per world
    - `lib/fixtures/fetch.ts`: map the two fixture page URLs to local bytes, answer 503 for any other URL, open no socket
    - Resolver route `buildDeps()` and `copy-data.mjs`: read-only geocode cache from `tests/fixtures/geocode_cache.json` and a rejecting `fetchGeocode` in Fixture_Mode
    - `app/tests/fixtures/ui/scenarios.json` with `found` (74 E 7th St) and `suppressed` (main world, house number chosen from the recording), plus `lib/fixtures/scenarios.ts` for canned resolve responses
    - `scripts/screens.sh` and `screens.json` gain a `world` field; the script starts `next start` once per world from the one build
    - _Requirements: 24.1, 24.3, 24.4, 24.10_
  - [x] 3.5 Write property test for the Fixture_Mode refusal
    - **Property 3: Fixture_Mode is refused in production**
    - Required privacy property. Generated env objects; check `fixtureMode`, `bindReader`, a 503 `reader_unavailable` from a reader handler, the `fixture_refused` log code, and `model === null` with a socket-free fetch when on
    - **Validates: Requirements 24.1, 24.2**
  - [x] 3.6 Write fixture tests
    - `computeGeometry` returns `detected` on each Fixture_Page_Image; `lib/fixtures` never references `*_key*.json` or `reader_baseline.json`; no `fetch(` in `lib/fixtures` apart from the fixture fetch itself
    - _Requirements: 24.8, 24.11_
  - [x] 3.7 Implement the pure record helpers
    - `lib/ui/recordUrl.ts` (`encodeSlug`, `decodeSlug`, `recordUrl`), `households.ts` (`groupHouseholds`, `noPersonLines`, `callbackSheets`), `evidence.ts` (`validPerson`, `chooseEvidence`, captions, `evidenceAlt`), `personLabel.ts`, and the record and notice texts in `messages.ts`
    - _Requirements: 8.4, 8.10, 8.14, 8.15, 8.16, 10.1, 10.2, 10.3, 10.5, 17.1, 25.5_
  - [ ]* 3.8 Write property test for the Record_URL slug
    - **Property 5: Record_URL slug round trip**
    - **Validates: Requirements 5.9, 17.1**
  - [ ]* 3.9 Write property test for household grouping
    - **Property 6: Household grouping partitions the persons in order**
    - **Validates: Requirements 8.4, 9.1**
  - [x] 3.10 Implement the Lookup_Orchestrator
    - `lib/ui/orchestrator.ts` `createSearch(input, { fetch, sleep, now }, onState)`: resolve, lookup (house and street parsed with the suggestion regex, at most 4 EDs), one scan at a time with exactly `next.pages`, reads in slices of 4 until `remaining` is empty, one retry after 2 s on network error or 500, 65 s `AbortController` timeout, no retry on 429, cancel by `searchId`, notices collected, nothing written to storage or cookies
    - _Requirements: 5.1, 5.2, 5.3, 5.4, 5.5, 5.6, 5.7, 5.8, 5.11, 16.4_
  - [x] 3.11 Write orchestrator example tests
    - Sequencing for `found`, retry then `network_error`, 429 with no retry, cancel mid-scan drops the late response, `Storage.prototype.setItem` and `document.cookie` never written
    - _Requirements: 5.3, 5.4, 5.6, 5.8, 5.11, 16.4, 28.1_
  - [ ]* 3.12 Write property test for the orchestrator
    - **Property 9: Orchestrator request discipline**
    - **Validates: Requirements 5.2, 5.3, 5.4, 5.6, 5.8, 16.4**
  - [x] 3.13 Build the Record_Page and wire the search
    - `SearchApp` (modes `home` and `record`, runs the orchestrator, a compact `ProgressLine` until the reels exist, `history.pushState` to the Record_URL on `found`/`found_unconfirmed`)
    - `RecordView`, `AddressHeading` (with the Vanished_Address_Label and resolver message), `StatusBanner` (found_unconfirmed statement, notices), `FactsList`, `HeaderBlock` (Header_Crop and enumerator caption, or ED and image index when null, suppressed or `header_failed`), `CallbackNote`, `MatchSection` (street note, Written_Streets, withheld-lines statement, No_Person_Lines), `HouseholdGroup`, `PersonRow` (gate through `validPerson`; exactly the five fields; ditto, unclear and illegible notes; develop fade with 60 ms stagger; hidden accessible text), `EvidenceFigure` (Line_Crop for `detected`, thumbnail URL for `calibrated`, Withheld_Note, HEAD on error for 502/410, low-confidence note, fixed `width`/`height`), `ReportLink`
    - `record/[city]/[slug]/page.tsx`: server-rendered `h1` and reserved household area (`min-height`); `lib/content/assetVersions.ts` passes `{ g, s }` to the client. Home's form now starts a Search
    - _Requirements: 5.9, 5.10, 8.1, 8.2, 8.3, 8.4, 8.5, 8.6, 8.7, 8.8, 8.9, 8.10, 8.11, 8.12, 8.13, 8.14, 8.15, 8.16, 8.17, 8.18, 8.19, 8.20, 10.1, 10.2, 10.3, 10.5, 10.6, 10.7, 10.8, 10.9, 16.8, 25.5_
  - [x] 3.14 Write property test for person evidence
    - **Property 4: No person is rendered without ED, page and line**
    - Required privacy property. Render `RecordView` in jsdom over generated results, including race-like words in fields outside the five shown
    - **Validates: Requirements 8.5, 8.9, 8.10, 10.5, 23.3, 25.5**
  - [x] 3.15 Write record component tests
    - Ditto, unclear and illegible notes; withheld-lines statement; No_Person_Lines with and without detected geometry; Callback_Note at sheet 71 and not at 70; Evidence choice detected/calibrated/withheld; `found_unconfirmed` banner
    - _Requirements: 8.6, 8.7, 8.8, 8.13, 8.14, 8.15, 8.16, 10.1, 10.2, 10.9, 28.1_
  - [x] 3.16 Checkpoint: record screenshots and regression check
    - Add `record-found` and `record-suppressed` (world `main`) and `record-calibrated` (world `calibrated`) to `screens.json`. Run `bash scripts/screens.sh` and `bash scripts/regression-check.sh`. Ensure all tests pass, ask the user if questions arise.

- [ ] 4. Reels
  - [x] 4.1 Implement the strip render and Strip route
    - `lib/images/pageImage.ts`: `NAME_SIDE_LIMIT`, `withheld()`, `maskRects()`, `renderStrip()` (`BOX_STRIP` extract, masks composited at full resolution, grayscale, height 600 at quality 55 with the quality 40 / height 480 fallback above 20 KB). Reuse `fetchPage`, `pageIndex`, `cache.getGeometry` and the suppression loader
    - `api/reader/strip/[ed]/[file]/route.ts`: 404 with no S3 request, 503 when suppressions fail, 410 `withheld` with `no-store` and no S3 request, 502 `source_unavailable` with `no-store`, immutable caching only when `g` and `s` are current, `nosniff`
    - _Requirements: 7.1, 7.2, 7.3, 7.4, 7.5, 7.6, 7.7, 22.5_
  - [x] 4.2 Write property test for the Name_Side_Limit (strip and line crop)
    - **Property 1: No page-derived image outside the viewer crosses the Name_Side_Limit**
    - Required privacy property. `app/tests/images/nameSide.property.test.ts`: box checks for `BOX_STRIP` and `bandPixelBox` on generated sizes and geometries; synthetic white-right/black-left renders through `renderStrip` (sharp part capped at 20 runs)
    - **Validates: Requirements 7.6, 23.1, 23.2**
  - [x] 4.3 Write property test for suppression masking (strip)
    - **Property 2: Suppressed lines are masked or the page is withheld**
    - Required privacy property. `app/tests/images/suppression.property.test.ts`: the strip handler with `MemoryKv` and a fetch spy returns 410 with no fetch for withheld pages, and otherwise the mask colour fills every mask rectangle that intersects the strip box
    - **Validates: Requirements 7.5, 7.7, 22.5**
  - [x] 4.4 Build the Reading_Screen
    - `ReadingScreen` (dynamic import, preloaded on input focus), `LedgerLine` (API facts only, "Found · N" at scan end), `Reel` (lazy strips with fixed size, `data-lit` for in-flight pages, CSS `reel` animation paused on match, static stack under reduced motion, blank span on error), the found-moment Line_Crop in a `--lamp` frame for 900 ms, "Cancel the search" button, 5 s-throttled polite live region. Strip URLs carry `g` and `s`. Replace the `ProgressLine` on Home searches
    - _Requirements: 6.1, 6.2, 6.3, 6.4, 6.5, 6.6, 6.7, 6.8, 6.9, 6.10, 26.3, 26.4, 27.6_
  - [ ]* 4.5 Write component tests for the Reading_Screen
    - Ledger_Line figures, ED change, highlight of in-flight strips only, static stack under reduced motion, blank strip on error, cancel button name
    - _Requirements: 6.2, 6.3, 6.4, 6.7, 6.9, 6.10_
  - [x] 4.6 Checkpoint: reel screenshots and regression check
    - Add `reading-scanning` (scan responses held with a local `page.route` delay) and `reading-found` to `screens.json`. Run `bash scripts/screens.sh` and `bash scripts/regression-check.sh`. Ensure all tests pass, ask the user if questions arise.

- [ ] 5. Page viewer
  - [x] 5.1 Implement the Page_Image route
    - `renderPage(bytes, size, rects)` in `pageImage.ts` (`preview` ≤ 1600 px at quality 70, `full` ≤ 4000 px at 80, `thumb` x 0 to `floor(W × 0.525)` at 360 px high at 60; masks before resizing; header mask on `BOX_HEADER`)
    - `api/reader/page/[ed]/[file]/route.ts`: 404 for unknown page or size with no S3 request, 503 when suppressions fail, 410 for every size with no S3 request, 502 with `no-store`, versioned immutable caching
    - _Requirements: 12.1, 12.2, 12.3, 12.4, 12.5, 12.6, 12.7, 12.8, 12.9, 12.10, 12.11_
  - [x] 5.2 Extend Property 1 to the thumbnail
    - **Property 1: No page-derived image outside the viewer crosses the Name_Side_Limit**
    - Required. Add the `thumb` box and synthetic render to `nameSide.property.test.ts`
    - **Validates: Requirements 12.3, 23.1, 23.2**
  - [x] 5.3 Extend Property 2 to the Page_Image route
    - **Property 2: Suppressed lines are masked or the page is withheld**
    - Required. Add the page handler, all three sizes, line and header masks to `suppression.property.test.ts`
    - **Validates: Requirements 12.4, 12.5, 12.11, 22.5**
  - [x] 5.4 Build the Page_Viewer
    - `PageViewer` (dynamic import, native `<dialog>` with `showModal()`, `aria-labelledby` naming ED, sheet and line, focus returned to the opener, pointer/touch/wheel/pinch/keys pan and zoom clamped 1–6×, `0` resets, `full` swapped in above preview resolution, Line_Outline at `line_box_pct` and centred for `detected`, Calibrated_Caption for `calibrated`, FLIP zoom from the line into the page over 450 ms with no View Transitions API, instant under reduced motion, 502 retry, 410 Withheld_Note with no retry, credit and `image_url` link). `EvidenceFigure` opens it
    - _Requirements: 10.4, 11.1, 11.2, 11.3, 11.4, 11.5, 11.6, 11.7, 11.8, 11.9, 11.10, 26.3, 27.6_
  - [ ]* 5.5 Write component tests for the Page_Viewer
    - Keys `+ - 0`, zoom clamp, Escape closes and focus returns, outline only for `detected`, 410 shows no retry
    - _Requirements: 11.2, 11.3, 11.4, 11.5, 11.6, 11.10_
  - [x] 5.6 Checkpoint: viewer screenshots and regression check
    - Add `viewer-detected` (world `main`, mask visible), `viewer-calibrated` (world `calibrated`) and `record-withheld` (world `withheld`) to `screens.json`. Run `bash scripts/screens.sh` and `bash scripts/regression-check.sh`. Ensure all tests pass, ask the user if questions arise.

- [x] 6. Map
  - [x] 6.1 Implement the Map_Builder and commit the tiles
    - `pipeline/build_map_tiles.py`: reuse `tiger2.load(county)`; for each ED with a non-null outline, clip road, rail and water edges to the Frame_Box (the outline's bbox grown to at least 500 m across or 1.6 times its size, never less than 150 m beyond the outline, aspect 0.6 to 1.2), Douglas–Peucker at 2 m, quantize to 4096 with delta encoding, write `app/public/map/<ed>.<sha8>.json` and `manifest.json` deterministically; exit 1 with the 10 largest files above 30 KB gzip per tile or 20 MB total
    - Add the `/map/*` cache headers to `next.config.ts`. TIGER inputs come from `data/fetch_data.sh` (free)
    - _Requirements: 13.1, 13.2, 13.3_
  - [ ]* 6.2 Write pytest tests for the Map_Builder
    - `tests/test_map_tiles.py` on a synthetic network: two runs are byte-identical; the size limit exits non-zero
    - _Requirements: 13.2, 13.3_
  - [x] 6.3 Re-run the Suggestion_Builder with the tiles
    - Regenerate and commit the Suggestion_Index; extend `suggest-build.test.ts` so that every West End `street` name meeting the Vanished_Street definition is flagged
    - _Requirements: 3.5, 3.6, 3.13, 28.2_
  - [x] 6.4 Build the Then_And_Now_Map
    - `ThenAndNowMap` (dynamic, fetches the manifest and only the shown EDs' tiles, SVG with cos(lat) scaling and fixed size, sepia hairlines by class, outline with `--lamp-soft` fill, sepia 1.5 px edge and lamp under-stroke, address dot and label, dashed oxblood Vanished_Segment, Vanished_Address_Label without a segment, Sides text and the fixed sentence for null geometry, `role="img"` with ED and Sides in the name, legend, fetch-failure text). `SidesText` next to it in `RecordView`
    - _Requirements: 1.6, 8.19, 13.4, 13.5, 13.6, 13.7, 13.8, 13.9, 13.10, 13.11, 13.12, 27.6_
  - [ ]* 6.5 Write component tests for the map
    - Null geometry text, vanished address with and without a segment, legend items, accessible name
    - _Requirements: 13.8, 13.9, 13.10, 13.11, 13.12_
  - [x] 6.6 Checkpoint: map screenshots and regression check
    - Add `home-suggestions-vanished` and `record-found` (now with the map) to `screens.json`. Run `bash scripts/screens.sh` and `bash scripts/regression-check.sh`. Ensure all tests pass, ask the user if questions arise.

- [x] 7. Remaining screens and states
  - [x] 7.1 Complete the Fixture_Scenarios
    - Add every scenario of Req 24.6 to `scenarios.json`; `lib/fixtures/script.ts` answers the reader routes from `script` for `found_unconfirmed`, `incomplete`, `budget_exhausted`, `reader_unavailable` and `source_unavailable`; canned resolve responses for `not_covered`, `not_placed`, `needs_disambiguation`, `geocoder_unavailable`. A test checks that the list covers Req 24.6
    - Amended 25 Nov 2026 (zero-choice lookup): `incomplete`, `needs_disambiguation`, `not_found_candidates` and `not_found_one_candidate` are replaced by the scenarios of task 12.18
    - _Requirements: 24.6_
  - [x] 7.2 Build the District_Picker
    - One map with all outlines labelled by ED, a list of buttons with Sides and "Try reading again" for EDs with unchecked pages, `aria-pressed` and highlighted outline, the why-sentence for `not_found` and `incomplete`, no persons. Wire into `SearchApp`
    - Amended 25 Nov 2026 (zero-choice lookup): retired from the search flow by task 12.16; the outline drawing survives as `SearchedDistrictsMap`
    - _Requirements: 14.1, 14.2, 14.3, 14.4, 14.5, 14.6_
  - [x] 7.3 Build Not_Placed, Not_Covered and Disambiguate
    - Texts from `messages.ts`; `not_covered` starts no reader request; disambiguation buttons start a new Search with the ZIP; `invalid_request` maps to the form's inline errors and keeps input; no persons. Wire into `SearchApp`
    - Amended 25 Nov 2026 (zero-choice lookup): `Disambiguate` is removed and the `not_placed` texts change in task 12.16
    - _Requirements: 15.1, 15.2, 15.3, 15.4, 15.5, 15.6_
  - [x] 7.4 Build the Service_State component
    - One component and message table for the six states, next UTC midnight in local time, cap notices with unchecked pages, `incomplete` "Try again" (Amended 25 Nov 2026 (zero-choice lookup): replaced by the Partial_Answer, task 12.7), `fetch_failed` statement, partial results kept below, API messages only as fallback. Wire into `SearchApp` and `StatusBanner`
    - _Requirements: 16.1, 16.2, 16.3, 16.4, 16.5, 16.6, 16.7, 16.9_
  - [x] 7.5 Write Service_State message tests
    - One test per Service_State text and per notice
    - _Requirements: 16.1, 16.2, 16.4, 16.5, 16.6, 16.7, 28.1_
  - [x] 7.6 Build the Exhibition_Pages and Home doors
    - `data/ref/content_flags.json` (`slum_label_verified: true`, verified by the coordinator); `copy-data.mjs` copies it and `erased-neighborhoods.md`; `lib/content/exhibition.ts` parses intro, footnotes, further reading and door sentence, and drops the Slum_Label_Sentence and its sole footnotes while the flag is not `true`
    - `erased/[hood]/page.tsx` (`generateStaticParams`, `revalidate = 3600`, no motion CSS, Street_Index from cached scans through `interpretPages` and `streetMatch`, the fixed sentence and ED list when nothing is cached, no persons). `Door` components on Home with oxblood headings on paper cards
    - _Requirements: 2.1, 18.1, 18.2, 18.3, 18.4, 18.5, 18.6, 18.7, 18.8, 18.9, 18.10, 18.11_
  - [ ]* 7.7 Write exhibition tests
    - Slum flag false and true, no `animation`/`transition` in the module CSS, empty-cache statement
    - _Requirements: 18.3, 18.6, 18.10, 18.11_
  - [x] 7.8 Build the How_It_Works_Page
    - `lib/content/baselines.ts` reads the two baseline files (copied by `copy-data.mjs`) and fails the build on a missing figure; static prose for the five steps, credits, Kiro usage, privacy and the removal scope. Replaces the group 1 stub
    - _Requirements: 19.1, 19.2, 19.3, 19.4, 19.5_
  - [x] 7.9 Checkpoint: all-state screenshots and regression check
    - Amended 25 Nov 2026 (zero-choice lookup): the `scenario-incomplete`, `scenario-not-found-candidates`, `scenario-not-found-one-candidate` and `scenario-needs-disambiguation` entries are replaced in task 12.19
    - Add one `screens.json` entry per Fixture_Scenario plus `exhibition-west-end`, `exhibition-san-juan-hill` and `howitworks`. Run `bash scripts/screens.sh` and `bash scripts/regression-check.sh`. Ensure all tests pass, ask the user if questions arise.

- [x] 8. Share card
  - [x] 8.1 Implement the Share_Card
    - `assets/fonts/InstrumentSerif-Regular.ttf` (OFL). `lib/images/shareCard.ts` `shareCrop()`: cache-only `handleResolve`, cached scans, `interpretPages` and `findLineMatches`, first exact segment on a `detected` page, band crop x 6%–36% (the Share_Crop_Limit) of at most 6 lines, `null` when any line in range or an overlapping header is suppressed, one `fetchPage` (8 s, one attempt)
    - `record/[city]/[slug]/opengraph-image.tsx` (1200 × 630, title, product name, crop or the text-only `--ink` card, `max-age=86400`); `generateMetadata` sets the title and `summary_large_image`
    - _Requirements: 17.2, 17.3, 17.4, 17.5, 17.6, 17.7_
  - [x] 8.2 Extend Properties 1 and 2 to the share crop
    - **Property 1: No page-derived image outside the viewer crosses the Name_Side_Limit** (share crop box and synthetic render) and **Property 2: Suppressed lines are masked or the page is withheld** (any suppressed line in range gives `null`)
    - Required privacy properties. Assert with a model spy that no model call is made
    - **Validates: Requirements 17.4, 17.5, 17.6, 23.1**
  - [x] 8.3 Checkpoint: share card screenshots and regression check
    - Add `sharecard-found` and `sharecard-textonly` (the `opengraph-image` URLs) to `screens.json`. Run `bash scripts/screens.sh` and `bash scripts/regression-check.sh`. Ensure all tests pass, ask the user if questions arise.

- [x] 9. Removal flow and lookup rate limit
  - [x] 9.1 Implement the Removal_Route
    - `lib/removal/clientKey.ts` (`clientIp`, HMAC `clientKey`), `validate.ts` (field rules, Page_Index check, honeypot), `store.ts` (10-minute and daily limits, `rm:v1:*` keys with 90-day TTL, counter TTL 600 s); `api/removal/route.ts` (POST, JSON, 8,192-byte limit, 202/400/429/503, logs `{ code, ms }` only, memory store in Fixture_Mode)
    - _Requirements: 21.1, 21.2, 21.3, 21.4, 21.5, 21.6, 21.7, 21.8_
  - [x] 9.2 Write Removal_Route tests
    - Validation errors, honeypot 202 with nothing stored, 6th request in 10 minutes and the 101st of the day give 429, 503 without secret, TTL of 90 days on stored requests
    - _Requirements: 21.2, 21.3, 21.4, 21.5, 21.7, 28.3_
  - [ ]* 9.3 Write property test for removal validation
    - **Property 11: Removal route validation stores nothing on rejection**
    - **Validates: Requirements 21.2, 21.3, 21.4, 21.5, 21.8**
  - [x] 9.4 Build the Removal_Form page
    - `report/page.tsx` with `searchParams` prefill and `RemovalForm` (native radios, inputs and textarea with `maxLength`, visible labels, hidden honeypot, 90-day statement above the button, thank-you text with no identifier, inline errors keeping input, no owner email). Person_Row gains its report action linking to `/report?url=&ed=&file=&line=`
    - _Requirements: 8.18, 20.1, 20.2, 20.3, 20.4, 20.5, 20.6, 20.7_
  - [x] 9.5 Write the Removal_List_Script
    - `app/scripts/removals.ts`: list the last 91 days oldest first, `--approve <id>` prints the Suppression_List entry only, `--delete <id>` expires the key at once; credentials from the environment only; no model import
    - _Requirements: 22.1, 22.2, 22.3, 22.4_
  - [x] 9.6 Implement the New_Lookup limit
    - Split the pure `buildLookupRecord` out of `startLookup` with no behaviour change; `lib/reader/lookupLimit.ts` `admitLookup()` (cache-served test with `progress()` and `readPlan()`, 503 without secret, six 10-minute buckets, limit 10, TTL 3900 s); call it from `handleLookup` before `startLookup`; `bindReader` passes `REMOVAL_HASH_SECRET` as the optional `secret`; fixture boot pre-seeds the counter for the `rate_limited` scenario
    - _Requirements: 16.4, 29.1, 29.2, 29.3, 29.4, 29.5, 29.6_
  - [x] 9.7 Write lookup limit tests
    - 10th admitted and 11th limited New_Lookup for one Client_Key, a Cache_Served_Lookup after the limit, a second Client_Key not limited, no fetch and no stored Lookup on 429, existing handler tests unchanged
    - _Requirements: 29.1, 29.3, 29.7_
  - [ ]* 9.8 Write property test for the lookup limit
    - **Property 10: Lookup limit counts only new lookups**
    - **Validates: Requirements 29.1, 29.2, 29.3**
  - [x] 9.9 Checkpoint: removal screenshots and regression check
    - Add `report-empty`, `report-prefilled`, `report-thanks` and `service-rate-limited` to `screens.json`. Run `bash scripts/screens.sh` and `bash scripts/regression-check.sh`. Ensure all tests pass, ask the user if questions arise.

- [x] 10. Performance, accessibility and E2E
  - [x] 10.1 Set up the E2E_Suite with scenarios and axe
    - Add `@axe-core/playwright`; `app/playwright.config.ts` (Chromium only, one project per world on ports 3101–3103); `app/e2e/scenarios.spec.ts` runs every Fixture_Scenario at both Viewports, writes the Screenshot_Set and requires zero axe violations; a global `page.route("**/*")` fails the run on any non-local request. `scripts/screens.sh` stays as the light per-group tool
    - _Requirements: 25.4, 25.7, 28.4, 28.6_
  - [x] 10.2 Write the flow and measurement specs
    - Keyboard-only Search for 74 E 7th St, viewer open and close with focus return, Removal_Form submit; suggestion latency p95 under 50 ms with 4× CPU throttling over `e2e/data/suggest-queries.json` (≥ 50 queries); layout shift < 0.01 from result arrival to the last develop animation; strip, thumbnail and share crop widths within the Name_Side_Limit in `found`
    - _Requirements: 4.12, 23.4, 27.5, 28.5_
  - [x] 10.3 Write the Budget_Check
    - `app/scripts/budget-check.mjs`: sum the gzip first-load JS of `/` and `/record/[city]/[slug]` from the build output, excluding `/suggest/*.json`; fail above 170 KB and 170 KB (amended from 120 and 150: framework floor)
    - _Requirements: 27.1, 27.2, 27.6_
  - [x] 10.4 Write the Lighthouse_Check
    - Add `lighthouse` and `chrome-launcher`; `app/scripts/lighthouse-check.mjs` runs the mobile preset on `/` and `/record/manhattan/74-E-7th-St` with Playwright's Chromium, saves reports to `tests/results/tmp/lighthouse/`, applies per-page thresholds: Home fails below 95 in any category or at LCP ≥ 2.0 s; the Record page fails below 95 in accessibility, best-practices or SEO, below 90 in performance, or at LCP ≥ 4.0 s (amended: its LCP element is the evidence image); both fail at CLS ≥ 0.05; offline vitest for `verdict`
    - _Requirements: 27.3, 27.4_
  - [x] 10.5 Write `scripts/e2e.sh`
    - Build once with `READER_FIXTURES=1`, start `next start` per world, run Playwright, the Budget_Check and the Lighthouse_Check against `main`, stop servers with a `trap`; needs no API key. The regression check is left unchanged
    - Amended 25 Nov 2026 (zero-choice lookup): the scenario list it runs gains the zero-choice scenarios and `assertNoChoiceControl` (task 12.19)
    - _Requirements: 28.6, 28.7, 28.10_
  - [x] 10.6 Final checkpoint: E2E run and regression check
    - Run `bash scripts/e2e.sh` (full Screenshot_Set in `tests/results/tmp/ui/`) and `bash scripts/regression-check.sh` (at most 50 s). Fix any axe violation, budget overrun or Lighthouse failure found. Ensure all tests pass, ask the user if questions arise.

- [x] 11. Polish
  - [x] 11.1 Fix the Lamp_Vignette seam
    - Bug: the vignette box ends in a visible edge in some Home states. In `base.css` set the last gradient stop to `transparent 55%` and size the box `min(100svh, 1000px)` pinned to the top (`inset: 0 0 auto 0`), so the fade reaches `--ink` before the box edge at 1440×900, at 390×844 and with suggestions open at 390 px (design section 1)
    - Add `app/src/lib/ui/vignetteLuma.ts`, the pure model of the same gradient as a function of `(y, boxHeight)` and `(x, boxWidth)`; the CSS stays the literal source and the module mirrors it
    - Keep the flicker within Requirement 26.2 and keep the fade-out edge out of the visible area
    - _Requirements: 30.1, 30.2, 30.4, 26.2_
  - [ ]* 11.2 Write property test for the vignette fade
    - **Property 13: The Lamp_Vignette fades to ink before its box edge**
    - **Validates: Requirements 30.1, 30.2, 30.4**
  - [x] 11.3 Add the pixel-column luminance assertion to the E2E_Suite
    - In `app/e2e/scenarios.spec.ts`, for `home-default`, `home-suggestions` and `reading-scanning` at both Viewports: read the `getBoundingClientRect()` of the heading, form, doors, Home_Print, Reel and footer text boxes, pick one pixel column that crosses none of them, sample it over the full page height from the screenshot, convert to luma (Rec. 709) and fail on any step greater than 3 between neighbouring rows
    - Add the `home-suggestions` and `reading-scanning` entries to `screens.json` if a viewport is missing
    - _Requirements: 30.3, 28.4_
  - [x] 11.4 Make the Door_Cards equal in height on desktop and stacked on mobile
    - In `app/page.module.css` replace the `auto-fit` track of `.doors` with `grid-template-columns: 1fr` and `@media (min-width: 600px) { grid-template-columns: 1fr 1fr; }`; leave `<Door>` with no fixed height and no `align-self`
    - Add the check to the `home-default` scenario at 1440 px: the two card boxes' `getBoundingClientRect().height` differ by less than 1 px
    - _Requirements: 31.1, 31.2, 31.3_
  - [x] 11.5 Build the Home_Print with a deterministic Print_Builder
    - `app/src/lib/images/homePrint.ts`: `PRINT_CROP_BOX = { left: 86, top: 91, width: 2232, height: 679 }` (amended: starts inside the paper, no black film border; duotone `#2E241B` to `#F3EDE1`) (measured: the column-index numerals end at y = 766, the first printed rule starts at 773 and line 1 of `computeGeometry` at 792.6) and `PRINT_ASPECT`. `app/scripts/build-home-print.ts` (tsx, `sharp`, no network): crop from `tests/fixtures/ui/pages/43290879-New_York-009353-0008.jpg`, grayscale, write `app/public/home/print.avif` and `print.webp`, each at most 40 KB (quality search from 55 down in steps of 5; exit 1 with nothing written when 40 KB is not reached at quality 20)
    - Add an npm script `home-print:build` and commit the generated files
    - _Requirements: 32.1, 32.2_
  - [x] 11.6 Write the Print_Builder tests
    - `app/tests/images/homePrint.test.ts`: the bottom edge of `PRINT_CROP_BOX` lies above the top of the "FOR HEAD OF HOUSEHOLD" row of the fixture image, found the way `computeGeometry` finds bands on this one image, and no pixel of a population line falls inside the box; two builder runs give byte-identical files; each file is at most 40 KB
    - _Requirements: 32.2, 32.3_
  - [x] 11.7 Compose the Home_Print on Home
    - `HomePrint` component: a `<picture>` with AVIF and WebP `<source media="(min-width: 1100px)">` and a fallback `<img>` with no `src` and no `srcSet`, `width`/`height` from `PRINT_ASPECT`, a real `alt` for the printed header of district 31-533, sheet 7, dated April 27 (no person name, no race), the fixed Print_Caption in the Data_Font small caps in `--smoke` (`--sepia` on `--ink` is 1.3 : 1 and fails WCAG AA)
    - CSS: `.printWrap` absolutely placed inside `.hero`, rotated -2.5deg, soft low drop shadow with no border, bleeding past the right viewport edge under `overflow-x: clip` at 1100 px and up, clear of the heading, form and Door_Cards. Move the Lamp_Vignette centre to `--lamp-x: 38%` at 1100 px and up so the print sits in the same light
    - Add `home-default` at 1440 px to the checks: `scrollWidth <= innerWidth`; add a check that a 390 px load requests no `/home/print.*`
    - _Requirements: 32.4, 32.5, 32.6, 32.7, 32.8, 32.9, 32.12, 32.15_
  - [x] 11.8 Add the Home_Print motion and the hero collapse tie-in
    - `@keyframes printDevelop` (opacity 0 and blur 6px to opacity 1 and no blur, 600 ms with `--ease`, once on mount); `animation: none` under `prefers-reduced-motion: reduce`
    - `.hero:has([data-collapsed]) .printWrap` fades out over 400 ms with `--ease` together with the hero collapse of Requirement 2.8, and returns when the Search is cancelled or ends in an error or a screen other than the Record_Page
    - _Requirements: 32.10, 32.11, 2.8, 26.3_
  - [x] 11.9 Verify the Home budgets with the Home_Print in place
    - In `app/scripts/lighthouse-check.mjs` set the Home thresholds to 100 in performance, accessibility, best-practices and SEO, LCP below 1.2 s and CLS exactly 0 (exported `THRESHOLDS`, applied by `verdict`); update the offline vitest for `verdict`
    - Keep the heading as the LCP element (no `fetchPriority` override on the print) and confirm with `budget-check.mjs` that Home first-load JS stays at or under 170 KB gzip with no JavaScript added for the print beyond the hero-collapse hook
    - _Requirements: 32.12, 32.13, 32.14, 27.1, 27.3, 27.4_
  - [x] 11.10 Implement server-rendered cached records
    - `app/src/lib/record/cachedRecord.ts` `cachedRecord(city, address, deps)`: `handleResolve` with the geocode cache and a rejecting `fetchGeocode`, accept only `confident` with one Candidate; `buildLookupRecord`, then the exported `cacheServed` test of `lookupLimit.ts`; `assembleResult` over the cached inputs; keep only `found` or `found_unconfirmed`. Construct no model client
    - `RecordView` takes `rendering: "client" | "server"` and sets `data-rendering`; `record/[city]/[slug]/page.tsx` renders `<RecordView rendering="server">` when `cachedRecord` returns a record, with no `SearchApp`, no Reel and no client request, and with deterministic markup so that hydration matches. A Search started from Home keeps the full Reading_Room sequence
    - Fixture_Mode data counts as the Cached_Record_Source, so the `found` scenario is a Server_Rendered_Record. Suppressions go through `assembleResult` as in the client flow
    - _Requirements: 33.1, 33.2, 33.3, 33.4, 33.5, 33.7, 33.8, 33.12, 5.10_
  - [x] 11.11 Add the fallback to the client flow
    - When `cachedRecord` returns `null` (several Candidates, missing scan, missing reading, missing header with no suppression, store read error), `page.tsx` renders the unchanged `<SearchApp mode="record">` of Requirement 5.10 with no error shown
    - Add example tests: one per fallback cause returns `null`; the `.meta` and `.body` reservations are kept for `rendering="client"`
    - _Requirements: 33.6, 5.10, 8.20_
  - [ ]* 11.12 Write property test for server and client record agreement
    - **Property 14: Server-rendered and client-rendered records agree, and touch nothing beyond the cache**
    - **Validates: Requirements 33.1, 33.2, 33.4, 33.5, 33.9**
  - [ ]* 11.13 Write property test for the cached-record fallback
    - **Property 15: The cached-record fallback changes nothing it doesn't own**
    - **Validates: Requirements 33.6**
  - [x] 11.14 Test that the server path stays inside the cache
    - `app/tests/ui/cachedRecord.test.ts`: replace the global `fetch`, the KV client and the reader's model client constructor with recorders; for a cache-complete scenario assert that no model client is constructed and that no `fetch` happens except the always-rejecting geocode stub, and that the only store keys read are the documented cache keys
    - _Requirements: 33.4, 33.9_
  - [x] 11.15 Scope the `.meta` and `.body` reservations to the client flow
    - In `RecordView.module.css` apply `min-height` to `.meta` and `.body` only under `.record:not([data-rendering="server"])`, so a Server_Rendered_Record sizes both to their content and the client flow keeps its reservation
    - _Requirements: 8.20, 27.5, 33.2_
  - [x] 11.16 Restore the Record_Page Lighthouse bar and verify it
    - In `lighthouse-check.mjs` set the Record thresholds for the cached `found` Record_URL to 94 in performance, 95 in accessibility, best-practices and SEO, simulated LCP below 3.2 s and CLS below 0.05 (amended on the measured figures: the LCP element is the header crop, the same JPEG the reader read, kept as evidence), and run it against the `main` world as a Server_Rendered_Record, direct load; update the `verdict` test and the Record bar noted in `budget-check.mjs` comments
    - Run `bash scripts/e2e.sh` and confirm the Record report passes; if it does not, fix the cause in the page rather than the threshold
    - _Requirements: 27.3, 27.4, 33.1_
  - [x] 11.17 Add the Direct_Load E2E checks
    - In `app/e2e/measurements.spec.ts` and `screens.json`: `page.goto` the `found` Record_URL with no prior navigation, assert the household and Line_Crops are visible, no `[data-reel]` exists and no request goes to `/api/resolve`, `/api/reader/lookup`, `/api/reader/scan` or `/api/reader/read` (the Line_Crops and the header are `GET /api/reader/line` and `/header` images); save `record-found-direct` at both Viewports
    - Measure the layout shift from navigation start to the last develop animation end and fail at 0.01 or more
    - _Requirements: 33.10, 33.11, 28.4_
  - [x] 11.18 Clean up temporary directories in the tests
    - `app/tests/ui/tmpDir.ts` `makeTmpDir(prefix)` creates under `tests/results/tmp/` and removes the directory in `afterEach`, also after a failing `expect`. Switch every test that creates `ds-bad-`, `refresh-`, `ds-index-`, `route-no_coverage-`, `copy-data-` or `ds-` directories to it
    - _Requirements: 34.1, 34.2_
  - [x] 11.19 Write the leftover-directory check
    - A Component_Test that runs last (`app/tests/zz-tmp-leftovers.test.ts`) fails when any directory created during the run remains in `tests/results/tmp/`, whatever its prefix (amended: it was six prefixes); `scripts/e2e.sh` repeats the check after its run
    - _Requirements: 34.2, 34.3_
  - [x] 11.20 Checkpoint: E2E run, regression check and screenshot review
    - Run `bash scripts/e2e.sh` and `bash scripts/regression-check.sh` (at most 50 s). Confirm the Screenshot_Set holds `home-default`, `home-suggestions`, `reading-scanning` and `record-found` at both Viewports and `record-found-direct` at both Viewports, and review each once. Ensure all tests pass, ask the user if questions arise.
    - _Requirements: 35.1, 35.2, 35.3_
  - [x] 11.21 Show an Offline demo screen for an unrecorded address in Fixture_Mode
    - In Fixture_Mode the resolve route marks a `geocoder_unavailable` body with `fixture_miss: true` (`markFixtureMiss`, HTTP 503 unchanged); the orchestrator and `placementFor` route it to the `FixtureMiss` screen (`FIXTURE_MISS_TEXT`) instead of the Service_State. Tests: route tests (miss gets the flag with no request, 74 E 7th St, Manhattan still gives 31-533, live path has no flag), a component test, a flows e2e case and the `scenario-fixture-miss` screens entry for axe. The e2e run is left to the checkpoint of 11.20.
    - _Requirements: 24.12_

- [ ] 12. Zero-choice lookup
  - Amended 25 Nov 2026 (zero-choice lookup). Owner's rule: one address, one answer, no choice. Depends on the district-resolver group that adds Requirements 22 to 27 and the page-reader group that adds Requirements 23 to 28; tasks 12.1 to 12.3 need the resolver's `street_places.json` and `multi_place` shape, tasks 12.4 to 12.7 need the page-reader Search_Report. No task calls the Anthropic API
  - [x] 12.1 Add Place Suggestions and the Non_Street_Rules additions
    - Done 25 Nov 2026: Non_Street_Rules additions and the rebuilt committed index (`index.8cc1cf27.json`, 6,105 names) with the committed-index test. DEFERRED (owner, 25 Nov 2026, NYC focus): the Place_Label part (`street_places.json`, `placeId`/`placeLabel` entries, `Street · Place_Label` in the Combobox).
    - `suggest-build.ts` reads `data/ref/street_places.json`, writes one entry per Place for multi-Place streets (`placeId`, `placeLabel`), runs `nonStreetReason` on every source name and lists `excluded` in the report; `nonStreet.ts` gains `feature_code`, `route_number`, `code_pair`, `unnamed`, `hov_lane` and the widened `numbered_road` (design section 2); `suggest.ts` and `Combobox` show `Street · Place_Label`, keep the Place_ID and drop it on edit; rebuild the committed index
    - Component_Test on the committed index: no `N071`…`N447`, `23Ne 2`, `Rd O`, `Rd 7 N`, `State Rte 1a`, `Unnamed Rd- South Pt`; still `A St`, `K St`, `N St`, `F D R Dr`, `W 59 St`
    - _Requirements: 3.14, 3.15, 3.16, 3.17, 4.9, 4.14, 4.15, 4.16; DR 22.5_
  - [ ]* 12.2 Write property test for the Non_Street_Rules
    - **Property 21: Non_Street_Rules reject codes and keep real streets**
    - **Validates: Requirements 3.15, 3.16, 3.17**
  - [ ]* 12.3 Write property test for Place Suggestions and the Record_URL `place` round trip
    - **Property 22: Place Suggestions round-trip to the resolve request and the Record_URL**
    - **Validates: Requirements 3.14, 4.9, 4.14, 4.15, 5.12, 39.6, 39.7**
  - [x] 12.4 Orchestrate `multi_place` and `street_position` lookups automatically
    - Done 25 Nov 2026: every Candidate is sent in order with a `places` tag, `multi_place` and `street_position` start the Lookup with no visitor action, the nearby read goes through the read loop, an unknown status is `NotPlaced` + `unexpected_status`. Place tag wire format settled in page-reader design 24.9. NOT DONE: the resolve `place` field and `?place=` in the Record_URL (they belong to the deferred Place Suggestions).
    - `orchestrator.ts`: resolve sends `place`; lookup sends every top-level Candidate in order (1 to 6) with its Place_ID tag, no `.slice(0, 4)`; `multi_place` and `street_position` start with no visitor action and show the resolver message on the Reading_Screen; nearby `read_plan` goes through the read loop; unknown status → `NotPlaced` + `unexpected_status`; `recordUrl`/`parseRecordUrl` carry `?place=`. Confirm the page-reader Place tag wire format first (design open point 6)
    - _Requirements: 5.2, 5.12, 5.13, 5.14, 36.3, 36.4, 36.5, 39.6; DR 23.4, 23.5, 25.5, 27.2; PR 1.2, 23.1, 25.6_
  - [ ]* 12.5 Write property test for orchestrator scan order
    - **Property 25: The orchestrator scans every Candidate in Scan_Order with no visitor action**
    - **Validates: Requirements 5.2, 5.13, 5.14, 36.3, 36.4**
  - [x] 12.6 Check the raised caps and the cost bounds offline
    - Done 25 Nov 2026: `page_cap`/`total_pages` come from `LookupStarted`; `tests/reader/zeroChoice.test.ts` holds the adjacent-ED page-sum test and the 71-page and 200-page cost bounds (arithmetic with `costMicro`, no handler run).
    - Confirm the UI reads `page_cap` from `LookupStarted` (no 40/100/120 literal left in `app/src`) and that the page-reader's offline cap and cost tests (adjacent-ED page sums ≤ 200, 71-page miss ≤ $0.20, 200-page worst ≤ $0.42 on mocked responses) run in the Regression_Check; add them to the run if missing, with no paid call
    - _Requirements: 16.2, 41.5; PR 23.3, 23.4, 23.10, 23.11_
  - [x] 12.7 Build the Not_Found_Answer and Partial_Answer
    - Done 25 Nov 2026: `components/answer/*`, `lib/ui/answer.ts`, `placementFor` routes `not_found` and `partial` there. Deferred with 12.11: grouping `PagesReadList` by Place.
    - `components/answer/`: `AnswerFrame`, `PagesReadList`, `NearbyHouseholds` (reusing `PersonRow` and `EvidenceFigure`), `AbsenceReasons` (`reasonText` with the five page-reader fragments only), `SearchedDistrictsMap` (no focusable element), Partial counts with `CAUSE_TEXT`, budget statement, Partial_Retry, Report_Link; `placementFor` routes every `not_found` and `partial` here (design 21.1, 21.2)
    - _Requirements: 16.3, 36.1, 36.6, 37.1, 37.2, 37.3, 37.4, 37.5, 37.6, 37.7, 37.8, 37.9, 37.10, 37.11, 38.1, 38.2, 38.3, 38.4, 38.5, 38.6, 38.7, 38.8, 38.9; PR 24.2, 24.3, 24.5, 25.7, 25.8, 26.2, 26.3, 26.4, 26.5, 26.6, 27.1_
  - [x] 12.8 Write property test that every not-found outcome lists the pages read
    - Done 25 Nov 2026 (`tests/ui/answer.test.tsx`).
    - **Property 17: Every not-found outcome lists the pages read**
    - **Validates: Requirements 37.2, 38.3, 39.5**
  - [x] 12.9 Write property test that every displayed person carries ED, page and line
    - Done 25 Nov 2026 (`tests/ui/answer.test.tsx`).
    - **Property 18: Every displayed person carries ED, page and line** (required, extends Property 4)
    - **Validates: Requirements 37.3, 37.4, 37.5, 37.6, 37.7, 37.10, 38.4**
  - [ ]* 12.10 Write property test for reason lines
    - **Property 23: Reason lines come only from reason codes**
    - **Validates: Requirements 37.8, 37.11, 38.5**
  - [ ] 12.11 Add the Place label and Also_Checked_Line to the Record and the answers
    - deferred: NYC focus (owner, 25 Nov 2026)
    - `lib/ui/alsoChecked.ts` (design 21.3); facts list shows `Street · Place_Label`; `AlsoChecked` on the Record_Page, Not_Found_Answer and Partial_Answer; `PagesReadList` grouped by Place
    - _Requirements: 39.1, 39.2, 39.3, 39.4, 39.5, 39.8; DR 22.10, 23.5_
  - [ ]* 12.12 Write property test for the Also_Checked_Line
    - deferred: NYC focus (owner, 25 Nov 2026)
    - **Property 24: The Also_Checked_Line names exactly the other Places and what was read**
    - **Validates: Requirements 39.2, 39.3, 39.4, 39.5, 39.8**
  - [x] 12.13 Build the progress ledger across districts
    - Done 25 Nov 2026: `lib/ui/ledger.ts`, `LedgerLine`/`ProgressLine` text; the Place_Label is null until Places have labels.
    - `lib/ui/ledger.ts` `ledgerOf` (design 21.4): district k of n, Place_Label, per-ED and Lookup totals, failed count, Duration_Estimate from measured send/response instants only, pre-response and cap sentences, reading-phase texts; `LedgerLine` renders it; no timer drives a figure
    - _Requirements: 6.3, 6.4, 40.1, 40.2, 40.3, 40.4, 40.5, 40.6, 40.7, 40.8, 40.9; PR 23.6_
  - [x] 12.14 Write property test for the progress counter
    - Done 25 Nov 2026 (`tests/ui/answer.test.tsx`, Property 19).
    - **Property 19: The progress counter is monotonic and equals the pages actually read**
    - **Validates: Requirements 6.3, 6.4, 40.1, 40.2, 40.3, 40.4, 40.8**
  - [ ]* 12.15 Write property test for the Duration_Estimate
    - **Property 20: The Duration_Estimate comes only from counts and measured time**
    - **Validates: Requirements 40.5, 40.6, 40.7**
  - [x] 12.16 Retire the picker, `needs_disambiguation`, `not_found_candidates` and `incomplete` from the search flow
    - Done 25 Nov 2026: picker, Disambiguate and `incomplete` removed; `retired.test.ts` added.
    - Remove `DistrictPicker` and `Disambiguate` from `SearchApp` and `placementFor`, delete `picker.ts`, `Disambiguate.tsx` and their tests; drop `incomplete` handling and Lookup_Caps literals; cut the "not found on the pages read" clause from `NOT_PLACED_TEXT.defaultReason`; keep the Record map, the Exhibition Street_Index and the Try_Chips unchanged; add `retired.test.ts` (design 21.5)
    - _Requirements: 14.1, 14.2, 14.3, 14.4, 14.5, 14.6, 15.1, 15.2, 15.5, 16.3, 41.1, 41.2, 41.3, 41.4, 41.5, 41.6, 41.7, 41.8, 41.9; DR 23.6, 26.5; PR 28_
  - [x] 12.17 Write property test that no search-flow state renders a choice control
    - Done 25 Nov 2026 (`tests/ui/answer.test.tsx` Property 16, and `assertNoChoiceControl` in the E2E suite).
    - **Property 16: No search-flow state renders a district picker or any choice control** (required)
    - **Validates: Requirements 36.1, 36.2, 36.5, 36.6, 39.8, 41.1, 41.2, 41.3, 41.4**
  - [x] 12.18 Add the zero-choice Fixture_Scenarios
    - Done 25 Nov 2026. The Washington fixture picks two far-apart real districts, so its Searched_Districts_Map is zoomed out; choose two nearby districts when the Place data exists.
    - `scenarios.json`: `not_found_kenwood` (15 Kenwood St, Boston), `not_found_nearby` (E 7th St number chosen from the recording), `partial` (scripted, `fetch_failed` + `daily_budget`), `multi_place_washington` (real Places from `street_places.json`), `erased_w63` (200 W 63rd St); remove `incomplete`, `needs_disambiguation`, `not_found_candidates`, `not_found_one_candidate`; update the Req 24.6 coverage test; no invented Person_Record (design 21.6)
    - _Requirements: 24.6, 42.1, 42.2; DR 25.8, 27.6; PR 24.2, 27.9_
  - [x] 12.19 Update the E2E scenario list and the screenshot list
    - Done 25 Nov 2026.
    - `scenarios.spec.ts` runs the new scenarios at both Viewports with `assertNoChoiceControl` and a typed-without-pick Washington St search; `screens.json` adds `scenario-not-found-kenwood`, `scenario-not-found-nearby`, `scenario-partial`, `scenario-multi-place-washington`, `scenario-erased-w63`, `reading-multi-district` and removes `scenario-incomplete`, `scenario-not-found-candidates`, `scenario-not-found-one-candidate`, `scenario-needs-disambiguation`; `scripts/e2e.sh` needs no other change
    - _Requirements: 28.4, 28.13, 42.3_
  - [x] 12.20 Checkpoint: zero-choice lookup
    - Done 25 Nov 2026 except the open items listed in the run report.
    - Run `.venv/bin/pytest -q`, `RUN_SLOW=1 .venv/bin/pytest -q tests/test_resolver_regression.py` (Manhattan ≥ 15/17, Boston ≥ 7/18), `bash scripts/regression-check.sh` (at most 50 s), `bash scripts/e2e.sh`, and review the screenshots of task 12.19 at both Viewports. No paid call without the owner's approval. Ensure all tests pass, ask the user if questions arise.
    - _Requirements: 42.4, 42.5; DR 27.5_

- [x] 13. Enter closes the suggestion list (live-site finding, 29 Nov 2026)
  - On https://previous-occupants.vercel.app, typing `74 E 7th St` and pressing Enter ran the Search but left the seven Suggestions open over the panel (on a phone, over everything): with no active option, Enter submitted the form without closing the list, and the list closed only when focus left the field, which a Service_State answer never does
  - `components/Combobox/Combobox.tsx`: Enter with no active option sets the list dismissed and clears the active option, then lets the form submit as before (Home, the Map_Search_Field and the AddressForm share it)
  - Test: `tests/ui/addressForm.test.tsx` (the list is open, Enter submits once and closes it, typing reopens it). Checked in a browser on a Fixture_Mode build: the list is closed 200 ms after Enter
  - _Requirements: 4.9, 4.10, 4.17_

## Notes

- Tasks marked with `*` are optional and can be skipped for a faster MVP. The privacy property tests (Properties 1–4 in tasks 3.5, 3.14, 4.2, 4.3, 5.2, 5.3, 8.2) are required. So are the example tests that a requirement names explicitly (1.2, 2.3, 2.5, 3.6, 3.11, 3.15, 6.3, 7.5, 9.2, 9.7).
- Properties 1 and 2 grow across groups 4, 5 and 8 in the same two test files, so each image route is covered as soon as it exists.
- Property tests use `numRuns: QUICK ? 20 : 100` with the repository's `PROPERTY_QUICK` / `PROPERTY_SEED` pattern, start with `// Feature: experience, Property N: <title>`, and cap sharp renders at 20 runs.
- Coordinator decisions applied: the Share_Card reads the Geocode_Cache and one S3 page (Req 17.6); the Boston fixture file is `43290879-Massachusetts-170358-0011.jpg`; Fixture_Mode has worlds `main`, `calibrated` and `withheld`, each started from one build; the lookup window is six 10-minute buckets (50–60 min).
- No task calls the Anthropic API. `eval:reader` and the existing reader tests must pass unchanged after tasks 3.1 and 9.6.
- Amended 25 Nov 2026 (zero-choice lookup): in group 12, the property tests for Properties 16, 17, 18 and 19 (tasks 12.17, 12.8, 12.9, 12.14) are required, because they guard the owner's no-choice rule and the evidence rules; the others are optional (`*`). The Non_Street_Rules committed-input test in task 12.1 is required (Req 3.17).

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1"] },
    { "id": 1, "tasks": ["1.2", "1.3"] },
    { "id": 2, "tasks": ["1.4"] },
    { "id": 3, "tasks": ["2.1", "2.4"] },
    { "id": 4, "tasks": ["2.2", "2.3", "2.5", "2.6", "2.7"] },
    { "id": 5, "tasks": ["2.8"] },
    { "id": 6, "tasks": ["2.9"] },
    { "id": 7, "tasks": ["3.1", "3.3", "3.7"] },
    { "id": 8, "tasks": ["3.2", "3.4", "3.8", "3.9", "3.10"] },
    { "id": 9, "tasks": ["3.5", "3.6", "3.11", "3.12", "3.13"] },
    { "id": 10, "tasks": ["3.14", "3.15"] },
    { "id": 11, "tasks": ["3.16"] },
    { "id": 12, "tasks": ["4.1", "4.4"] },
    { "id": 13, "tasks": ["4.2", "4.3", "4.5"] },
    { "id": 14, "tasks": ["4.6"] },
    { "id": 15, "tasks": ["5.1", "5.4"] },
    { "id": 16, "tasks": ["5.2", "5.3", "5.5"] },
    { "id": 17, "tasks": ["5.6"] },
    { "id": 18, "tasks": ["6.1"] },
    { "id": 19, "tasks": ["6.2", "6.3", "6.4"] },
    { "id": 20, "tasks": ["6.5"] },
    { "id": 21, "tasks": ["6.6"] },
    { "id": 22, "tasks": ["7.1", "7.2", "7.6"] },
    { "id": 23, "tasks": ["7.3", "7.8"] },
    { "id": 24, "tasks": ["7.4", "7.7"] },
    { "id": 25, "tasks": ["7.5"] },
    { "id": 26, "tasks": ["7.9"] },
    { "id": 27, "tasks": ["8.1"] },
    { "id": 28, "tasks": ["8.2"] },
    { "id": 29, "tasks": ["8.3"] },
    { "id": 30, "tasks": ["9.1"] },
    { "id": 31, "tasks": ["9.2", "9.3", "9.4", "9.5", "9.6"] },
    { "id": 32, "tasks": ["9.7", "9.8"] },
    { "id": 33, "tasks": ["9.9"] },
    { "id": 34, "tasks": ["10.1", "10.3"] },
    { "id": 35, "tasks": ["10.2", "10.4", "10.5"] },
    { "id": 36, "tasks": ["10.6"] },
    { "id": 37, "tasks": ["11.1", "11.5", "11.10", "11.18"] },
    { "id": 38, "tasks": ["11.2", "11.3", "11.4", "11.6", "11.11", "11.19"] },
    { "id": 39, "tasks": ["11.7", "11.12", "11.13", "11.14", "11.15"] },
    { "id": 40, "tasks": ["11.8", "11.17"] },
    { "id": 41, "tasks": ["11.9"] },
    { "id": 42, "tasks": ["11.16"] },
    { "id": 43, "tasks": ["11.20"] },
    { "id": 44, "tasks": ["11.21"] },
    { "id": 45, "tasks": ["12.1", "12.4", "12.6", "12.13", "12.16"] },
    { "id": 46, "tasks": ["12.2", "12.3", "12.5", "12.7", "12.14", "12.15", "12.17"] },
    { "id": 47, "tasks": ["12.8", "12.9", "12.10", "12.11"] },
    { "id": 48, "tasks": ["12.12", "12.18"] },
    { "id": 49, "tasks": ["12.19"] },
    { "id": 50, "tasks": ["12.20"] }
  ]
}
```
