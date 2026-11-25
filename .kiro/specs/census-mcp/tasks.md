# Implementation Plan: census-mcp

## Overview

The plan builds the Census_MCP in eight groups. All code is TypeScript in four small files, `app/mcp/server.ts`, `app/mcp/tools.ts`, `app/mcp/paths.ts` and `app/mcp/fixtureSeed.ts`, which call existing modules in `app/src/lib/**` and add no new abstraction. The order is: skeleton and validation, the four Tools, the module-graph money guard, offline tool tests, registration and README, and last the Kiro-run crop audit.

Rules for every task:

- No task calls the Anthropic API. The vitest `noAnthropic` guard stays on, and `app/mcp/**` must never import `src/lib/reader/{model,bind,handlers,header,read,scan,pageOps,cost}.ts`.
- Tests use `createFixtureFetch()` from `src/lib/fixtures/fetch.ts`, the two page JPEGs in `app/tests/fixtures/ui/pages/`, and a hand-seeded `MemoryKv`. They never edit `tests/baselines/*`, answer keys or recordings.
- Scratch output goes to `tests/results/tmp/`, never `/tmp`.
- Run `.venv/bin/pytest -q` and `npm --prefix app run test -- --run` after code changes. Both are offline and free.

Property tests are optional (`*`) except Properties 4 and 5, which guard suppression and the no-race rule and are required. Example and protocol tests that Requirement 9 demands are required.

## Tasks

- [x] 1. Dependencies, `mcp` script, server skeleton and validation
  - [x] 1.1 Add dependencies and build the skeleton
    - `app/package.json`: add `@modelcontextprotocol/sdk` `1.32.2` and `zod` `4.6.7`, both exact with no range prefix; add the script `"mcp": "tsx mcp/server.ts"` (`npm --prefix app` runs it with `app/` as the working directory); run `npm --prefix app install` to update the lockfile; add `mcp/**/*.ts` to `app/tsconfig.json` `include`
    - `app/mcp/tools.ts`: the `McpDeps` and `ToolResult` types, the Zod input shapes (`City`, `Region` and the four tool shapes), the shared validation helper (known `city` and `ed`, `file` in the Page_Index, `line` an integer 1-30, `box` within 0-100 with `x0 < x1` and `y0 < y1`, `x1 > 52.5` names "Name_Side_Limit"; a `box` with `x1` above 52.5 is rejected, only `{ page: true }` shows the full width), the Tool_Error helper (`<field>: <reason>`), and the one `try`/`catch` shell that logs to `console.error` and returns the fixed text "Internal error. See server stderr for detail."
    - `app/mcp/paths.ts`: every data path (`app/data`, `<repo>/data/cache/pages`, Fixture_Pages) derived from the file's own location, never from `process.cwd()`, so the server works from the repository root or from `app/`
    - `app/mcp/server.ts`: build `McpDeps` (page index loader, suppression loader, a `ReaderCache` built directly in `server.ts`, not through `src/lib/reader/bind.ts`: over Upstash when `UPSTASH_REDIS_REST_*` or `KV_REST_API_*` are set and otherwise one `MemoryKv`; real `fetch`), create the `McpServer`, register the four tools with descriptions and schemas (handlers may return a "not implemented" Tool_Error for now), connect `StdioServerTransport`. Write nothing to stdout except protocol messages (route `console.log`/`info`/`debug` to stderr)
    - Fixture_Mode: reuse `fixtureMode()` from `src/lib/fixtures/mode.ts`. When `READER_FIXTURES=1` (`refused` fails to start), `server.ts` uses a `MemoryKv` and a `fetch` that always rejects, and seeds the fixture Household_Reading, Header_Reading and Page_Geometry of ED 31-533 sheet 7 (page `43290879-New_York-009353-0008`) with the testable `seedFixtureMode()` in `app/mcp/fixtureSeed.ts`. It reads `HOUSEHOLD_FILE` and `HEADER_FILE` directly; the constants moved to the model-free `src/lib/fixtures/paths.ts` (re-exported by `bind.ts`). To keep the module-graph rule, the pure parsers moved to `src/lib/reader/parse.ts` and `decodeGray` to `src/lib/reader/decodeGray.ts` (re-exported by their old modules), since `cache.ts` and `evidence.ts` used to reach `model.ts`
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 2.1, 2.2, 2.3, 2.4, 2.5, 8.4_
  - [ ]* 1.2 Write property test for input validation
    - **Property 1: Malformed input is always rejected, never acted on**
    - `app/tests/mcp/tools.property.test.ts` (`fast-check`, at least 100 runs, tag comment `// Feature: census-mcp, Property 1`). Assert a Tool_Error naming a field and zero calls into `deps`
    - **Validates: Requirements 2.1, 2.2, 2.3**
  - [ ]* 1.3 Write property test for the Name_Side_Limit error
    - **Property 2: A box past the Name_Side_Limit is always named in the error**
    - **Validates: Requirements 2.4**
  - [ ]* 1.4 Write property test for unexpected exceptions
    - **Property 3: An unexpected exception never reaches the client**
    - Spy on `console.error` and `process.stdout.write`; assert the result is the fixed text and stdout stays untouched
    - **Validates: Requirements 2.5, 1.6**

- [x] 2. `resolve_address` and `list_district_pages`
  - [x] 2.1 Implement `resolve_address`
    - Call `resolve()` from `src/lib/resolver/resolve.ts` with the committed offline dataset and the geocode cache; return the Resolver_Response as JSON text. With `offline: true` pass a `fetch` that throws if called, so the cache miss yields the response `resolve()` gives for an unavailable geocoder. Online, the only network call is the Census geocoder
    - _Requirements: 3.1, 3.2, 3.3, 3.4, 8.3_
  - [x] 2.2 Implement `list_district_pages`
    - Return the ED's pages in index order from the Page_Index: `file`, `image_index`, `sheet_number` from `cache.getHeader`, `cached` from `existsSync(data/cache/pages/<file>)`, and `geometry_source` from `cache.getGeometry`. Unknown ED for the city is a Tool_Error. No network
    - _Requirements: 4.1, 4.2, 4.3, 4.4_

- [x] 3. `read_page_region` with suppression and withheld gating
  - [x] 3.1 Implement `read_page_region`
    - Read the image from `data/cache/pages` first; when absent and outside Fixture_Mode, do an unsigned GET to the NARA_Bucket and write it to that directory. In Fixture_Mode, read images only from `app/tests/fixtures/ui/pages/` and `data/cache/pages`: no network and no write. Use the cached `PageGeometry` when present, otherwise `computeGeometry` on the image
    - Dispatch the four Region forms through `pageImage.ts` and `lineGeometry.ts` (`bandPixelBox`/`lineCropPixelBox`, `renderPage`/`renderStrip`-style mask painting with `maskRects`). Whole page scales to at most 1,600 px on the long edge. Return one JPEG image block plus a text block with ED, file, Region, pixel size and, for `line`, the line number, band and Geometry_Source. Fetch or decode failure is a Tool_Error
    - Load the Suppression_List with `loadSuppressions` before rendering; a load failure is a Tool_Error with no image. Use `withheld()` and `suppressedLinesOf`/`headerSuppressed`: a Withheld_Page (any Region), a suppressed `line`, or a suppressed `header` returns only the Withheld_Note text. Paint masks over suppressed lines on `detected` pages. No pixel right of the Name_Side_Limit unless the Region is `{ page: true }`
    - _Requirements: 5.1, 5.2, 5.3, 5.4, 5.5, 5.6, 6.1, 6.2, 6.3, 6.4, 6.5, 6.6, 8.3_
  - [x]* 3.2 Write property test for withheld and suppressed targets
    - **Property 4: Withheld or suppressed targets never produce image bytes**
    - Generate suppression sets, geometry sources and Regions by hand; use a stub image and geometry so no image decode runs
    - **Validates: Requirements 6.1, 6.2, 6.3, 6.4**

- [x] 4. `get_cached_reading` with an allowlisted output
  - [x] 4.1 Implement `get_cached_reading`
    - Read the Household_Reading and Header_Reading through the Reader_Cache `get` methods only. Output only the `PersonRecord` fields from `src/lib/reader/types.ts` and the header fields `date_started`, `sheet_number`, `enumerator_name`, built by copying the allowed keys so no `race` or other stored key can pass. Drop persons on suppressed lines and the header when suppressed. Copy values verbatim. No cached reading returns the text `no reading is cached for this page`. No network
    - _Requirements: 7.1, 7.2, 7.3, 7.4, 7.5, 7.6, 8.1_
  - [x]* 4.2 Write property test for the cached-reading allowlist
    - **Property 5: Cached readings are allowlisted, suppression-filtered and unmodified**
    - Include stored values with extra keys such as `race`; assert the output has no such key and every surviving value is equal to the stored one
    - **Validates: Requirements 7.3, 7.4, 7.5**

- [x] 5. Module-graph money guard
  - `app/tests/mcp/moduleGraph.test.ts`, copying the regex-based import walk of `tests/resolver/static.test.ts` (no bundler): start at `app/mcp/server.ts`, follow relative and `@/` imports, and fail if `@anthropic-ai/sdk` or `src/lib/reader/model.ts` is in the set. Also assert the `@modelcontextprotocol/sdk` version in `app/package.json` has no `^`, `~` or other range character
  - _Requirements: 1.4, 8.1, 8.2_

- [x] 6. Offline tool tests, protocol smoke test and regression time
  - [x] 6.1 Write the tool tests with a Fetch_Spy
    - `app/tests/mcp/tools.test.ts`: wrap `createFixtureFetch()` in a spy that records URL and method. One example per branch: `resolve_address` online (only the Census geocoder URL is requested) and `offline: true` (no request; with no cached geocode it returns what `resolve()` gives, no new status); Fixture_Mode (`buildDeps({ READER_FIXTURES: "1" })`: seeded reading, header and geometry, no request at all, nothing written); `list_district_pages` known and unknown ED (no request); `read_page_region` for each Region form on a fixture page (fetch only on a cold local cache, and only the NARA_Bucket host); `get_cached_reading` hit and miss (no request)
    - Cover the Withheld_Page text, a Suppression_Mask on a `detected` page, a header-suppressed page, a Suppression_List load failure, the absence of a `race` key in `get_cached_reading`, and the validation errors of Requirement 2
    - _Requirements: 2.1, 2.2, 2.3, 2.4, 3.2, 3.3, 3.4, 4.3, 4.4, 5.4, 6.1, 6.2, 6.4, 6.5, 7.2, 7.3, 7.6, 9.4, 9.6_
  - [x] 6.2 Write the protocol smoke test
    - `app/tests/mcp/protocol.test.ts`: connect a `Client` to the real `McpServer` through `InMemoryTransport.createLinkedPair()` with fixture `McpDeps`; assert `listTools()` returns exactly the four names, and call each tool once with a minimal valid input and assert a non-error result. The test must also spawn the real entry once over stdio (`npm --prefix app run mcp` from the repository root), list the tools and close it, in under 5 s, or only under `PROPERTY_QUICK=1` if it is slow
    - _Requirements: 1.3, 9.5_
  - [x] 6.3 Check the regression script time
    - Run `bash scripts/regression-check.sh` and confirm it passes in at most 50 s (it measured 34 s before this feature). If it is over, trim the slowest MCP test (for example reduce property runs under `PROPERTY_QUICK=1`) and run it again
    - _Requirements: 9.6, 9.7_

- [x] 7. Registration and README
  - [x] 7.1 Create `.kiro/settings/mcp.json` and check it
    - New file with two servers, both command `npm`, args `["--prefix", "app", "run", "mcp"]`, `disabled: false`, `autoApprove` exactly the four read-only tool names: `census-mcp` (live) and `census-mcp-fixtures` (adds `"env": { "READER_FIXTURES": "1" }`, offline). Do not touch `cli.json` or any other file in `.kiro/settings/`
    - `app/tests/mcp/registration.test.ts`: read the file and assert both registrations run `npm --prefix app run mcp`, only `census-mcp-fixtures` sets `READER_FIXTURES` to `"1"`, and `autoApprove` equals the four read-only tools in each
    - _Requirements: 9.1, 9.2_
  - [x] 7.2 Add the README "MCP server" section
    - After "## Setup": one line on what it is and that it makes no paid call; Kiro (already registered by `.kiro/settings/mcp.json`); both registrations (`census-mcp` live, `census-mcp-fixtures` offline with recorded data for ED 31-533 sheet 7); Claude Code (`claude mcp add census-mcp -- npm --prefix app run mcp`, and the same with `-e READER_FIXTURES=1` for the fixtures); the four tools in one line each; a note that only `read_page_region` fetches page images (from the NARA bucket) and only `resolve_address` calls the Census geocoder
    - _Requirements: 9.3, 8.3_

- [x] 8. LAST: MCP crop audit, run by Kiro through the MCP server
  - **Needs the servers registered and a restart or reconnect of the `census-mcp-fixtures` MCP server in Kiro** (tasks 1 to 7 must be finished first, and `.kiro/settings/mcp.json` only takes effect after reconnecting). Run the audit on `census-mcp-fixtures` (ED 31-533 sheet 7, 14 lines; fewer than 10 people is expected, so state the count); re-run it on live `census-mcp` once showcase pages are cached. If the four tools are not visible in Kiro, stop and report; do not work around it with a script
  - Use only the MCP tools: no script, no Claude call, no direct reading of cache files
  - Choose 10 people on pages that have a cached Household_Reading, a cached `detected` Page_Geometry and no suppressed line, using `list_district_pages` and `get_cached_reading`. For each person, call `read_page_region` with `{ line: N }` and `get_cached_reading` for the page, view the crop, and compare the surname in the crop with the cached surname as written
  - Write a table under the heading "MCP crop audit" in `docs/reader-findings.md` with exactly 10 rows (fewer only with the count and the reason stated): ED ID, file name, line number, Geometry_Source, cached surname, and `match`, `mismatch` or `unclear`. No race value, no person from a suppressed line, and no surname corrections. Limit the work to those 10 lines
  - _Requirements: 10.1, 10.2, 10.3, 10.4, 10.5, 10.6_

- [x] 9. Evidence_Auditor agent
  - Add `.kiro/agents/evidence-auditor.json` (format taken from `kiro-cli agent create`): read, glob and grep limited to the repo, the four `census-mcp-fixtures` tools only, `includeMcpJson` false, and a prompt with the audit rules. No shell, web or write tool
  - Check with `kiro-cli agent validate --path .kiro/agents/evidence-auditor.json` and `kiro-cli agent list`; document `kiro-cli chat --agent evidence-auditor` in the README
  - _Requirements: 12.1, 12.2, 12.3, 12.4_

## Notes

- Tasks marked with `*` are optional and can be skipped for a faster MVP. Properties 4 and 5 are not optional.
- Property tests share `app/tests/mcp/tools.property.test.ts`, so they sit in different waves.
- Task 8 is a manual, Kiro-run procedure, not code. It costs no Claude API calls.
- Each task cites the requirement clauses it covers; Requirement 9.7 is checked in task 6.3.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1"] },
    { "id": 1, "tasks": ["1.2", "2.1"] },
    { "id": 2, "tasks": ["1.3", "2.2"] },
    { "id": 3, "tasks": ["1.4", "3.1"] },
    { "id": 4, "tasks": ["3.2", "4.1"] },
    { "id": 5, "tasks": ["4.2", "5"] },
    { "id": 6, "tasks": ["6.1", "6.2", "7.1", "7.2"] },
    { "id": 7, "tasks": ["6.3"] },
    { "id": 8, "tasks": ["8"] }
  ]
}
```
