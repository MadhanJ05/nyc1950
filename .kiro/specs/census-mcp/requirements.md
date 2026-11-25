# Requirements Document

## Introduction

Census_MCP is a local stdio MCP server that exposes four of the project's own read-only tools to an MCP client: resolving an address to enumeration districts, listing the pages of a district, cutting a region out of a page image, and returning the cached reading of a page. It has two uses. During development Kiro uses it to look at census pages and to check readings, line geometry and crops against the ink. It also ships in the repo, so anyone can point Kiro, Claude Code or another MCP client at it and explore the 1950 pages the same way.

The server reuses existing modules (`resolve()` in `app/src/lib/resolver/resolve.ts`, the Page_Index, `app/src/lib/images/pageImage.ts`, the Line_Geometry and the Suppression_List loader). It adds no new abstraction and makes no Claude call. It applies the same privacy rules as the web routes: Suppression_Masks, the Withheld_Page rule, and no race as text.

Terms follow the sibling specs `district-resolver`, `page-reader` and `experience`.

Assumptions (the coordinator may overrule them):

- A `box` region that reaches right of the Name_Side_Limit is rejected, because the web app lets only the whole-page image show that area.
- A `line` region on a suppressed line returns a text result, as the Line_Crop route returns HTTP 404 for it.
- `get_cached_reading` omits the Person_Records of suppressed lines and the Header_Reading of a page whose header is suppressed.
- The local cache is the file-backed store the offline tools already use. The Reader_Cache is read through its `get` methods only.
- The audit of Requirement 10 reads the surname in the crop with the model's own vision, and records `match`, `mismatch` or `unclear` for each line.

## Glossary

- **Census_MCP**: The local stdio MCP server in `app/mcp/` (entry `app/mcp/server.ts`), started with `npm --prefix app run mcp` through `tsx`.
- **MCP_Client**: Any program that speaks the Model Context Protocol to the Census_MCP, such as Kiro or Claude Code.
- **Tool**: One of the four MCP tools of the Census_MCP: `resolve_address`, `list_district_pages`, `read_page_region` and `get_cached_reading`.
- **Read_Only_Tool**: A Tool that changes no file, cache entry or remote state. All four Tools are Read_Only_Tools. The only write is the Local_Page_Cache fill of Requirement 5.4.
- **Tool_Error**: An MCP error result with a short message that names the invalid field or the failed condition. It contains no stack trace, file system path or secret.
- **Page_Index**: The committed data file that lists, for every Manhattan and Boston ED, the NARA S3 folder and the ordered image file names (defined in `page-reader`).
- **Page**: One census page image of an ED, identified by ED ID and image file name (defined in `page-reader`). The Tool input `ed` is the ED ID and `file` is the image file name.
- **Local_Page_Cache**: The directory `data/cache/pages`, which holds page images already downloaded.
- **NARA_Bucket**: The public S3 bucket `nara-1950-census`, read with an unsigned GET.
- **Line_Band**: The rectangle of one numbered line (1 to 30) of one Page (defined in `page-reader`).
- **Geometry_Source**: `detected` or `calibrated`, the source of the Line_Bands of a Page (defined in `page-reader`).
- **Region**: The `region` input of `read_page_region`. It is exactly one of `{ line: N }`, `{ header: true }`, `{ box: { x0, y0, x1, y1 } }` in percent of the page, or `{ page: true }`.
- **Name_Side_Limit**: The horizontal limit x ≤ 52.5% of the page width (defined in `experience`).
- **Suppression_List**: The committed data file listing removals made on request (defined in `page-reader`).
- **Suppression_Mask**: An opaque `--paper-2` rectangle painted over a suppressed line or header (defined in `experience`).
- **Withheld_Page**: A Page with at least one suppressed line whose Geometry_Source is `calibrated` or unknown (defined in `experience`).
- **Withheld_Note**: The text "This page is withheld at the request of a person on it." (defined in `experience`).
- **Household_Reading**: The parsed Read_Model output for one Page: one Person_Record per line that names a person (defined in `page-reader`).
- **Header_Reading**: The parsed Header_Model output for one Page: `date_started`, `sheet_number` and `enumerator_name` (defined in `page-reader`).
- **Reader_Cache**: The key-value interface for Page_Scans, Household_Readings, Header_Readings and Page_Geometries (defined in `page-reader`).
- **Money_Guard**: The test setup `app/tests/setup/noAnthropic.ts` and the rule that no test or tool makes a paid Claude call.
- **Resolver_Response**: The `ResolveResponse` returned by `resolve()`: status, city and candidates with ED ID, confidence and boundary description (defined in `district-resolver`).
- **Offline_Option**: The boolean input `offline` of `resolve_address`. When `true`, the Tool uses no network at all.
- **Fixture_Pages**: The page images in `app/tests/fixtures/ui/pages/`.
- **Fetch_Spy**: A test double for `fetch` that records every request URL and method and answers from fixtures.
- **Crop_Audit**: The development check of Requirement 10, recorded in `docs/reader-findings.md` under the heading "MCP crop audit".

## Requirements

### Requirement 1: Server, launch and layout

**User Story:** As a developer, I want a local stdio MCP server in the repo, so that Kiro and other MCP clients can use the project's page tools.

#### Acceptance Criteria

1. THE Census_MCP SHALL live under `app/mcp/` with its entry at `app/mcp/server.ts`.
2. WHEN `npm --prefix app run mcp` is run, THE Census_MCP SHALL start through `tsx` and serve MCP over stdio.
3. THE Census_MCP SHALL register exactly the four Tools `resolve_address`, `list_district_pages`, `read_page_region` and `get_cached_reading`, each with a description and an input schema.
4. THE `app/package.json` SHALL pin `@modelcontextprotocol/sdk` to an exact version with no range prefix.
5. THE Census_MCP SHALL reuse the existing resolver, Page_Index, image, Line_Geometry, Reader_Cache and Suppression_List modules, and SHALL add no new abstraction layer.
6. THE Census_MCP SHALL write nothing to standard output except MCP protocol messages.

### Requirement 2: Input validation and errors

**User Story:** As an MCP client user, I want clear errors for bad input, so that I can fix a call without reading a stack trace.

#### Acceptance Criteria

1. WHEN a Tool is called, THE Census_MCP SHALL validate every input field before any file or network access.
2. IF a Tool input is missing a required field, has a field of the wrong type, has an unknown `city` or `ed`, has a `file` that is not in the Page_Index for that ED, or has a Region that is not exactly one of the four Region forms, THEN THE Census_MCP SHALL return a Tool_Error that names the invalid field.
3. IF a `line` Region is not a whole number from 1 to 30, or a `box` Region does not satisfy 0 ≤ x0 < x1 ≤ 100 and 0 ≤ y0 < y1 ≤ 100, THEN THE Census_MCP SHALL return a Tool_Error.
4. IF a `box` Region has x1 greater than 52.5, THEN THE Census_MCP SHALL return a Tool_Error that names the Name_Side_Limit.
5. IF a Tool raises an unexpected exception, THEN THE Census_MCP SHALL return a Tool_Error with a fixed generic message and SHALL write the detail to standard error only.

### Requirement 3: resolve_address

**User Story:** As a developer, I want to resolve an address to candidate districts, so that I can check the resolver from the editor.

#### Acceptance Criteria

1. WHEN `resolve_address` is called with `address` and an optional `city`, THE Census_MCP SHALL call `resolve()` with the committed offline dataset and the geocode cache and SHALL return the Resolver_Response (status, candidates with ED ID, confidence and boundary description).
2. THE Census_MCP SHALL use the network for `resolve_address` only to reach the free Census geocoder.
3. WHILE the Offline_Option is `true`, THE Census_MCP SHALL make no network request for `resolve_address` and SHALL resolve from the geocode cache and the offline dataset only.
4. IF the Offline_Option is `true` and the geocode cache has no entry for the address, THEN THE Census_MCP SHALL return the Resolver_Response that `resolve()` gives for an unavailable geocoder.

### Requirement 4: list_district_pages

**User Story:** As a developer, I want to list the pages of a district, so that I can pick the page that holds an address.

#### Acceptance Criteria

1. WHEN `list_district_pages` is called with a valid `city` and `ed`, THE Census_MCP SHALL return the Pages of that ED from the Page_Index in index order.
2. THE Census_MCP SHALL return for each Page: the image file name, the image index, the sheet number when a cached Header_Reading gives one, whether the image is in the Local_Page_Cache, and the Geometry_Source when a Page_Geometry is cached.
3. IF an ED is not in the Page_Index for the given `city`, THEN THE Census_MCP SHALL return a Tool_Error.
4. THE Census_MCP SHALL make no network request for `list_district_pages`.

### Requirement 5: read_page_region

**User Story:** As a developer, I want to cut a region out of a page, so that I can check a reading against the ink.

#### Acceptance Criteria

1. WHEN `read_page_region` is called with a valid `city`, `ed`, `file` and Region, THE Census_MCP SHALL return one JPEG image content and one text block that gives the ED ID, file name, Region, pixel size and, for a `line` Region, the line number, the Line_Band and the Geometry_Source (`detected` or `calibrated`).
2. WHEN the Region is `{ line: N }`, THE Census_MCP SHALL cut the Line_Band of line N from the Page's Line_Geometry, using the cached Page_Geometry when present and otherwise the Line_Geometry computed from the image.
3. WHEN the Region is `{ page: true }`, THE Census_MCP SHALL return the whole Page scaled to at most 1,600 px on the long edge.
4. THE Census_MCP SHALL read the image from the Local_Page_Cache first and, WHEN the file is absent there, SHALL fetch it from the NARA_Bucket with an unsigned GET and write it to the Local_Page_Cache.
5. IF the image cannot be fetched or decoded, THEN THE Census_MCP SHALL return a Tool_Error.
6. THE Census_MCP SHALL produce every image through `app/src/lib/images/pageImage.ts` and the Line_Geometry module, so that crop boxes and JPEG settings equal those of the web routes.

### Requirement 6: Suppression and withheld pages

**User Story:** As a person who asked for removal, I want the MCP server to honour my removal, so that tools outside the web app do not expose my line.

#### Acceptance Criteria

1. WHEN `read_page_region` renders a Page that has suppressed lines and a `detected` Geometry_Source, THE Census_MCP SHALL paint the Suppression_Masks from the Suppression_List loader over every returned region that intersects them.
2. IF the Page is a Withheld_Page, THEN THE Census_MCP SHALL return a text result that contains the Withheld_Note and SHALL return no image, for every Region form including `header`.
3. IF the Region is a `line` Region for a suppressed line, THEN THE Census_MCP SHALL return a text result that contains the Withheld_Note and SHALL return no image.
4. IF the Region is `{ header: true }` and the header of the Page is on the Suppression_List, THEN THE Census_MCP SHALL return a text result that contains the Withheld_Note and SHALL return no image.
5. IF the Suppression_List cannot be loaded, THEN THE Census_MCP SHALL return a Tool_Error and SHALL return no image.
6. THE Census_MCP SHALL return no pixel right of the Name_Side_Limit for any Region other than `{ page: true }`.

### Requirement 7: get_cached_reading

**User Story:** As a developer, I want the cached reading of a page, so that I can compare it to a crop without paying for a new reading.

#### Acceptance Criteria

1. WHEN `get_cached_reading` is called with a valid `city`, `ed` and `file`, THE Census_MCP SHALL return the cached Household_Reading and the cached Header_Reading of that Page when they exist.
2. IF no reading is cached for the Page, THEN THE Census_MCP SHALL return a text result that states that no reading is cached and SHALL make no new reading.
3. THE Census_MCP SHALL return only the Person_Record fields defined in `page-reader` and the Header_Reading fields `date_started`, `sheet_number` and `enumerator_name`, and SHALL return no race field and no other field present in a stored value.
4. THE Census_MCP SHALL omit the Person_Records of suppressed lines, and SHALL omit the Header_Reading of a Page whose header is on the Suppression_List.
5. THE Census_MCP SHALL return each surname and given name exactly as stored, with no correction.
6. THE Census_MCP SHALL make no network request for `get_cached_reading`.

### Requirement 8: No paid calls

**User Story:** As the project owner, I want the MCP server to be unable to spend money, so that exploring pages costs nothing.

#### Acceptance Criteria

1. THE Census_MCP SHALL make no Anthropic API call.
2. THE module graph that starts at `app/mcp/server.ts` SHALL contain neither `@anthropic-ai/sdk` nor the reader's model client module, and a test SHALL fail WHEN either appears in it.
3. THE Census_MCP SHALL make network requests only to the Census geocoder (Requirement 3) and to the NARA_Bucket (Requirement 5).
4. THE Census_MCP SHALL return no Anthropic key and no other secret in any Tool result, Tool_Error or log line.

### Requirement 9: Registration, docs and offline tests

**User Story:** As a developer, I want the server registered and documented, and tested offline, so that I can use it at once and trust it.

#### Acceptance Criteria

1. THE file `.kiro/settings/mcp.json` SHALL register the Census_MCP for this workspace with the command that runs `npm --prefix app run mcp`.
2. THE `autoApprove` list of that registration SHALL contain only the four Read_Only_Tools.
3. THE `README.md` SHALL have a section that shows how to add the Census_MCP to Kiro and to Claude Code, and states that it makes no paid call.
4. THE Census_MCP tests SHALL run offline, using a Fetch_Spy and the Fixture_Pages, and SHALL assert the requests recorded by the Fetch_Spy for each Tool.
5. THE Census_MCP tests SHALL include one protocol smoke test, through the SDK's in-memory or stdio transport, that lists the four Tools and calls each of them once.
6. THE Census_MCP tests SHALL cover the Withheld_Page text result, a Suppression_Mask on a `detected` Page, the absence of a race field in `get_cached_reading`, and the validation errors of Requirement 2.
7. WHEN `bash scripts/regression-check.sh` runs with the Census_MCP tests included, THE script SHALL finish in at most 50 s.

### Requirement 10: MCP crop audit

**User Story:** As the project owner, I want a real audit done through the MCP server, so that the tools are proven useful and the reader's surnames are checked against the ink.

#### Acceptance Criteria

1. WHEN the Census_MCP is implemented, Kiro SHALL select 10 people on Pages that have a cached Household_Reading, a cached `detected` Page_Geometry and no suppressed line, using `list_district_pages` and `get_cached_reading`.
2. FOR EACH of the 10 people, Kiro SHALL call `read_page_region` with the person's `line` Region and `get_cached_reading` for the Page, and SHALL compare the surname in the crop with the cached surname as written.
3. THE Crop_Audit SHALL be done through the Census_MCP Tools only, and Kiro SHALL run no script and no Claude call for it.
4. THE Crop_Audit SHALL write a table to `docs/reader-findings.md` under the heading "MCP crop audit", with one row per person: ED ID, file name, line number, Geometry_Source, cached surname, and the result `match`, `mismatch` or `unclear`, and with exactly 10 rows.
5. THE Crop_Audit table SHALL contain no race value and SHALL name no person from a suppressed line.
6. IF fewer than 10 people qualify under criterion 1, THEN THE Crop_Audit SHALL record the people that qualify and SHALL state the count and the reason.
