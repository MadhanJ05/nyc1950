# Requirements Document

## Introduction

The page reader takes the candidate 1950 enumeration districts (EDs) that the district resolver returns (spec `district-resolver`, `POST /api/resolve`) and the requested house number and street. It finds every handwritten census page and line where that address appears, including callback sheets. It then reads the household(s) on those lines and returns each person with evidence: the ED, the page image, the line number and a crop of the handwritten line. The result page is built on this output.

The feature has six parts:

1. **Page_Scanner** (runtime). It fetches page images from the public NARA S3 bucket, crops the address column, transcribes the crop with `claude-haiku-5-5`, applies the apartment rule and carry-forward, and finds the matching lines.
2. **Household_Reader** (runtime). It reads the lines 1–30 crop of each matched page with `claude-sonnet-5-5` and returns the people on the matched lines, with line crops as evidence. For each matched page it also reads the printed page header (date, sheet number, enumerator's name) with `claude-haiku-5-5` and returns a header crop as evidence (Requirement 18).
3. **Reader_Cache**. It caches every page scan and household reading in the free-tier store, through the same interface-and-bindings pattern as the resolver's `GeocodeCache`. Repeat lookups cost $0.
4. **Showcase_Preread** (offline, paid, owner-approved per run). It warms the same cache for the Boston West End and Manhattan San Juan Hill districts using the Message Batches API, in two stages:
   - Stage 1 pre-scans the address column of every Page of every Showcase_ED (about $0.55), so every 1950 address on those streets is searchable.
   - Stage 2 pre-reads households only for a curated list of at most 60 Showcase_Pages for the demo (about $1).
   - Every other showcase Page is read on demand through the normal Lookup path and cached. Pre-reading every showcase household (about $18) is outside the budget.
5. **Showcase_Selector** (offline, free). A small committed script with documented, reviewable criteria that writes the Showcase_EDs file. The coordinator reviews the list before any paid run.
6. **Reader_Harness**. It scores the reader offline and free against the answer keys using the existing prototype recorded model responses, through a Recording_Adapter. A separate paid mode can re-record responses with explicit owner approval, but no paid re-recording is part of this spec's plan of record.

Measured starting point (`docs/reader-findings.md`, 21 Nov 2026):

- House numbers on the address-column crop: Sonnet 367/369 (99.5%), Haiku 357/367 (97.3%). A downscaled whole page gives 81%.
- Household reading with Sonnet on the lines 1–30 crop: surnames 96% close match, given names 96%.
- One cold lookup over 2 candidate EDs (43 pages): about 47 s and about $0.10.

The prototypes `pipeline/run_pages.py`, `pipeline/run_households.py`, `pipeline/score.py` and `pipeline/lib.py` hold the measured prompts, schemas, crop boxes and scoring. This feature extends them rather than redesigning them.

Callback sheets (sheet 71 and above) are filed at the end of a district's images. They cannot be recognized from the address-column crop, because the sheet number is printed outside it. The Page_Scanner therefore scans every page of a district it starts, which always includes the callback sheets. Early stopping works between districts: once the address is found in a district, the remaining candidate districts are not scanned. A district costs about $0.02 to scan, so within-district stopping would save little.

Product rules that shape this feature (from the steering files):

- Every person shown carries their ED, page image and line number, with the handwritten line crop as proof.
- Names, ages and occupations are returned as written, never corrected. Uncertain readings are marked as uncertain.
- "We couldn't find this address on the census pages" is better than a wrong family.
- Race is never extracted, stored, displayed or filtered as text.
- Removals are honored by suppressing the person.
- Secrets live only in environment variables.
- No paid API call runs in tests, hooks or CI, and every paid run needs owner approval.

Out of scope: the result-page UI and the séance progress UI (this feature returns the data they need), the showcase browse-by-street UI, the map-picker UI, cities other than Manhattan and Boston, and model fine-tuning.

## Glossary

- **ED**: A 1950 census enumeration district, identified by an ID such as `31-1450` or `15-1029`.
- **Covered_City**: One of the two launch cities, identified as `manhattan` or `boston`.
- **Resolve_Response**: The response of `POST /api/resolve` defined in the district-resolver spec, with `status`, `city` and `candidates[]` (each with `ed`).
- **Street_Key**: The normalized form of a street name (direction, core name, street type) produced by the district-resolver Street_Normalizer.
- **Lookup**: One page-reader search for one address over 1 to 4 candidate EDs, identified by a server-issued Lookup_Id.
- **Lookup_Request**: The input that starts a Lookup: house number, street name, Covered_City (`manhattan` or `boston`) and an ordered list of 1 to 4 candidate ED IDs.
- **Page_Index**: The committed data file that lists, for every Manhattan and Boston ED, the NARA S3 folder and the ordered image file names, built offline from the NARA state metadata.
- **Page_Index builder**: The offline command that builds the Page_Index from the local NARA metadata.
- **Page**: One census page image of an ED, identified by ED ID and image file name. Image index 0 is the district cover sheet and is not a Page. Census sheets start at image index 1.
- **Callback_Sheet**: A Page with a printed sheet number of 71 or above, holding households first marked "No one home". Callback sheets are filed after the regular sheets of the same ED.
- **Address_Crop**: The address-column crop of a Page at box (x 5%, y 17%, w 13%, h 52%) of the page size (`BOX_STRIP` in `pipeline/lib.py`), converted to grayscale and downscaled to at most 2,576 px on the long edge and at most 3,750,000 pixels.
- **Household_Crop**: The lines 1–30 crop of a Page at box (x 5%, y 17%, w 88%, h 52%) (`BOX_TOP` in `pipeline/lib.py`), with the same grayscale and downscaling rules as the Address_Crop.
- **Line_Crop**: An image cut from a Page that shows one numbered line across the person columns, with enough vertical margin that the line stays visible despite scan offsets.
- **Line_Crop route**: The route handler that returns a Line_Crop for an ED, Page and line number.
- **Page_Header**: The header block at the top right of a census Page. Its labels are printed and its entries are handwritten. The entries this feature reads are "Date sheet started" (for example `April 27`), "Sheet number" and "Enumerator's signature". The "Checked by" (crew leader) entries in the same block are never read.
- **Header_Crop**: The crop of a Page at box (x 68%, y 3%, w 32%, h 11%) (`BOX_HEADER`), converted to grayscale and downscaled with the same limits as the Address_Crop. It shows the Page_Header and is both the model input of Requirement 18 and the header evidence image.
- **Header_Crop route**: The route handler that returns a Header_Crop for an ED and Page. It returns HTTP 404 for a Page whose header is on the Suppression_List (Requirement 18.19).
- **Header_Model**: `claude-haiku-5-5`, called with a structured-output JSON schema, as the Scan_Model is.
- **Header_Reading**: The parsed Header_Model output for one Page: `date_started`, `sheet_number` and `enumerator_name`, each a string exactly as written or `null`. It is the only header data type. It has no other field.
- **Matched_Page**: A Page that holds at least one Line_Match segment and is inside the Lookup's read plan of Requirement 7.12 (at most 8 Pages).
- **Page_Scanner**: The runtime component that produces and interprets Page_Scans.
- **Scan_Model**: `claude-haiku-5-5`, called with a structured-output JSON schema.
- **Read_Model**: `claude-sonnet-5-5`, called with a structured-output JSON schema.
- **Page_Scan**: The parsed Scan_Model output for one Page: one Scan_Entry per printed line (1–30) with something written in column 2.
- **Scan_Entry**: One line of a Page_Scan with `line`, `house_number`, `unit`, `street` and `confidence` (`high` or `low`), as in `pipeline/run_pages.py`.
- **Apartment_Rule**: A `house_number` of only 1 or 2 digits is an apartment, not a house number. It is moved to `unit`, and `house_number` becomes empty.
- **Carry_Forward**: The rule that a line with no house number inherits the house number of the nearest earlier line that has one, and a line with no street inherits the nearest earlier street, across lines of a Page and across consecutive Pages of the same ED in image order.
- **Effective_Address**: The (house number, street) of a line after the Apartment_Rule and Carry_Forward.
- **Dwelling_Range**: The lines that share one Effective_Address, from the line where that house number is written up to the line before the next written house number. A Dwelling_Range can continue onto the next Page of the same ED.
- **Line_Match**: A Dwelling_Range whose Effective_Address matches the requested address, with its ED, Page(s) and line numbers.
- **Match_Strength**: `exact` when the house number and the street both match. `street_unconfirmed` when the house number matches and the Effective_Address street is empty.
- **Street_Match**: Two street names match when their Street_Keys (district-resolver Street_Normalizer) have equal direction and core name, and equal street type or no type on either side, or when they are related by a Manhattan or Boston entry of the resolver's Alias_Table. Before normalizing, an ordinal suffix (`st`, `nd`, `rd` or `th`, case-insensitive) directly after a number is removed on both sides, so `W 61st St` matches `W 61 St`.
- **Page_Status**: The final state of a Page in a Lookup when it has no usable result: `fetch_failed` (the image could not be fetched or decoded), `scan_failed` (the Scan_Model call and its retry failed) or `read_failed` (the Read_Model call and its retry failed).
- **Line_Status**: The state of a Line_Match or line returned without Person_Records: `no_persons` (the matched lines hold no person), `not_read` (the Page was beyond the per-Lookup read limit), or `suppressed` (the line is on the Suppression_List).
- **Low_Confidence**: The `low_confidence` flag on a Line_Match that contains at least one Scan_Entry with `confidence` `low`.
- **Lookup_Outcome**: The single result of a finished Lookup: `found`, `found_unconfirmed`, `budget_exhausted`, `incomplete` or `not_found`.
- **Household_Reader**: The runtime component that produces Household_Readings and selects the people on matched lines.
- **Household_Reading**: The parsed Read_Model output for one Page: one Person_Record per line that names a person.
- **Person_Record**: The fields read for one person: `line`, `surname`, `given_name`, `surname_from_ditto`, `relationship`, `sex`, `age_as_written`, `birthplace`, `occupation`, `industry` and `legibility`. No other person field exists.
- **Legibility**: Per Person_Record, `clear`, `unclear` (the reading is uncertain), `illegible` (the name cannot be read) or `unknown`. The value `unknown` means the legibility was not recorded. It is produced only by the Recording_Adapter for Recorded_Responses made before the extended prompt, never by the Household_Reader at runtime.
- **Evidence**: For one person, the ED ID, the Page image file name and S3 URL, the image index, the line number and a Line_Crop reference.
- **Reader_Cache**: The key-value interface for Page_Scans, Household_Readings and Header_Readings, bound to the free-tier Upstash store in the route handlers and to file or memory stores in tests and offline tools.
- **Prompt_Version**: A string that identifies the prompt and schema of one model call type. It changes whenever the prompt or schema changes.
- **Suppression_List**: The committed data file listing removals made on request. A person entry is identified by ED ID, Page image file name and line number and hides that person. A header entry is identified by ED ID and Page image file name only (no line number) and hides that Page's header (Requirement 18.18).
- **Report_Link**: The configured URL for "report an error / request removal" returned with every result.
- **Spend_Ledger**: The per-UTC-day record in the store of the estimated Claude spend of all runtime calls.
- **Daily_Budget**: The maximum runtime Claude spend per UTC day in US dollars, read from the environment variable `READER_DAILY_BUDGET_USD`.
- **Lookup_Caps**: The per-Lookup limits: at most 100 Pages scanned (`READER_MAX_PAGES`) and at most 120 model calls including retries (`READER_MAX_CALLS`), each overridable by environment variable.
- **CallGuard**: The injected dependency through which every model call is checked against the Spend_Ledger, the Daily_Budget and the Lookup_Caps before it starts, and to which the call's usage and outcome are reported after it ends.
- **Price_Table**: The committed table of input and output dollar prices per million tokens for the Scan_Model and the Read_Model.
- **Showcase_EDs**: The EDs listed in the committed file `data/ref/showcases.json`, written by the Showcase_Selector. The expected counts are 21 Boston West End EDs and 19 Manhattan San Juan Hill EDs.
- **Showcase_Selector**: The committed offline script that selects the Showcase_EDs from the local NARA metadata by the criteria of Requirement 17 and writes `data/ref/showcases.json`.
- **West_End_Streets**: The committed, documented list of street names that the Showcase_Selector treats as Boston West End streets.
- **"Bounded by" clause**: The part of an ED's NARA description text that follows `Bounded by` (case-insensitive) and ends before `This Enumeration` or at the end of the text. The boundaries it names are the Sides that the district-resolver Boundary_Parser produces from it.
- **Ward**: The Boston city ward of an ED, a whole number determined by the Showcase_Selector as in Requirement 17.3.
- **Coordinator**: The person who reviews `data/ref/showcases.json` and `data/ref/showcase_pages.json` before any paid Showcase_Preread run.
- **Reader_Baseline**: The committed baseline file of the Reader_Harness, holding the correct and scored counts of every measure and the content hash of each Answer_Key.
- **Showcase_Pages**: The committed curated list `data/ref/showcase_pages.json` of at most 60 Pages of the Showcase_EDs, each identified by ED ID and Page image file name, whose households are pre-read for the demo.
- **Showcase_Preread**: The offline command that warms the Reader_Cache through the Message Batches API in two stages: the scan stage (Page_Scans for every Page of the Showcase_EDs) and the read stage (Household_Readings for the Showcase_Pages only).
- **Batch_Price**: The Message Batches API price, 50% of the standard Price_Table prices.
- **Answer_Keys**: `tests/fixtures/house_numbers_key.json` (29 sheets, 371 house numbers) and `tests/fixtures/households_key.json` (82 people on 3 sheets). Fields marked `"?"` are not scored. The Answer_Keys are never edited to make a test pass.
- **Recorded_Responses**: Committed raw model outputs for the Answer_Key pages: the existing prototype recordings `tests/baselines/pages_haiku_strip.json`, `pages_sonnet_strip.json`, `households_sonnet.json` and `households_haiku.json`, made with the prototype prompts.
- **Recording_Adapter**: The offline function of the Reader_Harness that converts a prototype Recorded_Response into the runtime Page_Scan or Household_Reading shape. A field that the extended prompts added and the recording lacks gets a fixed default: Legibility `unknown` and `surname_from_ditto` false.
- **Reader_Harness**: The offline evaluation command that runs the Recording_Adapter, the runtime post-processing and the scoring on Recorded_Responses.
- **Paid_Eval**: The opt-in Reader_Harness mode that calls the Claude API on the Answer_Key pages to produce new Recorded_Responses. It is available but not part of this spec's plan of record.
- **Close_Match**: Two names match closely when their letters (lowercase a–z only) are equal, or, for names longer than 3 letters, their similarity ratio is at least 0.85, as in `pipeline/run_households.py`.

## Requirements

### Requirement 1: Start a Lookup from the resolver result

**User Story:** As the result page, I want to start a page search from the resolver's candidate districts, so that the user's address leads to the census pages.

#### Acceptance Criteria

1. WHEN a Lookup_Request is received, THE Page_Scanner SHALL accept it as valid only if all of the following hold:
   - The house number, after trimming leading and trailing whitespace, is 1 to 6 digits, optionally followed by one letter or a `1/2` fraction.
   - The street name is 2 to 100 characters, contains at least one letter, and produces a Street_Key with a non-empty core name.
   - The Covered_City is `manhattan` or `boston`.
   - The ED list holds 1 to 4 ED IDs with no duplicates, and every one of them is listed in the Page_Index for that Covered_City.
2. IF a Lookup_Request fails validation, THEN THE Page_Scanner SHALL return an `invalid_request` error that names every failing field (house number, street name, Covered_City or ED list). It SHALL make no S3 request and no model call, issue no Lookup_Id, and add nothing to the Reader_Cache or the Spend_Ledger.
3. WHEN a valid Lookup_Request is received, THE Page_Scanner SHALL return within 2 s, without any S3 request or model call:
   - a Lookup_Id;
   - the candidate EDs in request order;
   - for each ED, its Page count and its ordered list of Pages (image file names from image index 1 onward, taken from the Page_Index).
4. WHEN a valid Lookup_Request is accepted, THE Page_Scanner SHALL scan its EDs in the order of the request's ED list, which is the order of the Resolve_Response `candidates` list. It SHALL finish scanning every Page of one ED, callback sheets included, before it starts the next ED.
5. WHEN a Lookup_Request has the same house number, Street_Key, Covered_City and ED list (same order) as an earlier Lookup_Request, THE Page_Scanner SHALL reuse every Page_Scan and Household_Reading that the earlier Lookup stored in the Reader_Cache. It SHALL make no model call for any Page whose result is already cached, and add $0 to the Spend_Ledger for those Pages.

### Requirement 2: Page_Index

**User Story:** As the runtime, I want a committed index of page images per district, so that a lookup knows which images to fetch without loading the large NARA metadata files.

#### Acceptance Criteria

1. WHEN the Page_Index builder runs, THE Page_Index builder SHALL produce, from the local NARA metadata (`data/nara/ny.json` and `data/nara/ma.json`), one entry for every distinct ED listed under the place "New York" in `ny.json` (Manhattan) and every distinct ED listed under the place "Boston, Suffolk" in `ma.json` (Boston). Each entry SHALL hold the S3 folder and every `schedule_image` file name in metadata order, with the cover sheet kept at image index 0, so that the image index of each Page equals its position in the NARA metadata list.
2. WHERE an ED appears in more than one NARA metadata record (Boston ED `15-346` is listed in rolls 3489 and 3490), THE Page_Index builder SHALL write one entry that holds the Pages of every record in metadata order, with each Page keeping the S3 folder of its own record.
3. WHEN the Page_Index builder writes the Page_Index, THE Page_Index builder SHALL keep the file at or below 5,000,000 bytes and SHALL write it deterministically, so that two runs on the same metadata produce byte-identical files.
4. IF the Page_Index file is missing or cannot be parsed when a Lookup_Request arrives, THEN THE Page_Scanner SHALL return a `reader_unavailable` error and SHALL make no S3 request and no model call.
5. IF a NARA metadata file is missing or cannot be parsed, or the output would exceed 5,000,000 bytes, THEN THE Page_Index builder SHALL exit with a non-zero status and an error message that names the cause, and SHALL leave any previously committed Page_Index file unchanged.
6. IF an ED in the committed Manhattan or Boston district outlines has no Page_Index entry, or has an entry with no Page after image index 0, THEN THE Page_Index builder SHALL list each such ED ID in its output and exit with a non-zero status.

### Requirement 3: Fetch page images and make crops

**User Story:** As the reader, I want the same crops the prototypes measured, so that the measured accuracy carries over to the runtime.

#### Acceptance Criteria

1. WHEN the Page_Scanner or Household_Reader needs a Page image, THE Page_Scanner SHALL fetch it from `https://nara-1950-census.s3.us-east-2.amazonaws.com/<folder>/<file>`, using the folder and image file name listed for that Page in the Page_Index, with a timeout of 20 s per attempt.
2. IF a Page image fetch attempt times out, fails to connect or receives a server-side error response, THEN THE Page_Scanner SHALL retry it once, for at most 2 attempts in total. Any other failed response SHALL count as a final failure with no retry.
3. THE Page_Scanner and the Household_Reader SHALL make no request to NARA's IIIF server.
4. THE Page_Scanner SHALL send the Scan_Model only the Address_Crop of a Page, and SHALL send no whole or downscaled whole page to any model.
5. THE Household_Reader SHALL send the Read_Model only the Household_Crop of a Page, and SHALL send no whole or downscaled whole page to any model.
6. FOR ALL page sizes from 1,000 × 1,000 to 8,000 × 8,000 px, THE crop function SHALL produce an Address_Crop and a Household_Crop that are single-channel grayscale. Each crop SHALL have the same integer pixel box (left, top, right, bottom) and the same output width and height as `pipeline/lib.py` `crop()` gives for that page size. Each output SHALL be at most 2,576 px on the long edge and at most 3,750,000 pixels (parity property).
7. IF a Page image cannot be fetched within the 2 allowed attempts or cannot be decoded as an image, THEN THE Page_Scanner SHALL mark that Page `fetch_failed`, SHALL make no model call for it, SHALL store no Page_Scan or Household_Reading for it in the Reader_Cache, and SHALL continue with the other Pages of the Lookup.
8. IF a Lookup finishes with no Line_Match and at least one Page marked `fetch_failed`, THEN THE Page_Scanner SHALL report the search as incomplete and list the ED ID and image file name of each `fetch_failed` Page. It SHALL NOT report that the address is absent from the scanned EDs.

### Requirement 4: Transcribe the address column

**User Story:** As the reader, I want each address column transcribed with the measured prompt, so that house numbers are read at the measured accuracy.

#### Acceptance Criteria

1. WHEN a Page has no Page_Scan in the Reader_Cache under the current Scan_Model Prompt_Version, THE Page_Scanner SHALL send its Address_Crop to the Scan_Model in one call. The call SHALL use the prompt of `pipeline/run_pages.py` (column 1 street rules, column 2 house-number and unit rules, crossed-out corrections, "do not infer"), the output token limit of `pipeline/run_pages.py`, and a structured-output JSON schema whose entries hold exactly `line` (integer), `house_number`, `unit`, `street` (strings, `""` when not written) and `confidence` (`high` or `low`), with no additional properties.
2. WHEN the Scan_Model returns output that parses against the schema, THE Page_Scanner SHALL keep only entries whose `line` is an integer from 1 to 30, SHALL keep the first entry for a repeated line number, and SHALL keep each kept entry's `house_number`, `unit`, `street` and `confidence` values unchanged as returned.
3. WHEN a Scan_Model call completes, whether it succeeds or fails, THE Page_Scanner SHALL record the call's input tokens, output tokens and estimated cost from the Price_Table, and SHALL count the call against the Lookup_Caps.
4. WHEN a Page_Scan has been accepted, including a Page_Scan with zero entries, THE Page_Scanner SHALL write it to the Reader_Cache under a key made of the ED ID, the Page image file name, the Scan_Model ID and the Scan_Model Prompt_Version (as in Requirement 10.1).
5. IF the Scan_Model output cannot be parsed against the schema, is cut off by the output token limit, or the call returns an error or takes longer than 30 s, THEN THE Page_Scanner SHALL retry the call once. IF the retry also fails in one of these ways, THEN THE Page_Scanner SHALL mark the Page `scan_failed`, SHALL write nothing to the Reader_Cache for that Page, and SHALL continue with the next Page of the Lookup.
6. THE Page_Scanner SHALL serialize a Page_Scan to the Reader_Cache and parse it back so that parsing the serialized form yields an equal Page_Scan (round-trip property).

### Requirement 5: Interpret the scans and find matching lines

**User Story:** As the reader, I want the apartment rule and carry-forward applied, so that every line belonging to the requested house is found, not just the line where the number is written.

#### Acceptance Criteria

1. THE Page_Scanner SHALL apply the Apartment_Rule to every Scan_Entry before Carry_Forward. The rule applies when the `house_number`, after trimming whitespace, is exactly 1 or 2 digits with no letter or fraction.
2. THE Page_Scanner SHALL apply Carry_Forward to the lines of each Page in line order. It SHALL also apply Carry_Forward across the Page_Scans of an ED in image order, carrying the house number and the street from the last line of one Page to the first lines of the next Page only when the two Pages are consecutive in image order and both have a Page_Scan.
3. IF any Page of an ED is `fetch_failed` or `scan_failed`, THEN THE Page_Scanner SHALL restart Carry_Forward with an empty house number and an empty street on the next Page that has a Page_Scan. Lines before the first written house number after that restart SHALL have an empty Effective_Address house number and SHALL NOT be part of any Line_Match.
4. WHEN a Dwelling_Range has a house number equal to the requested house number and a street that is a Street_Match for the requested street, THE Page_Scanner SHALL report a Line_Match with Match_Strength `exact`. House numbers are equal when their digits and any `1/2` fraction are equal after all other characters are removed, and their letter suffixes are equal case-insensitively. A suffix missing on both sides counts as equal; a suffix on only one side does not.
5. WHEN a Dwelling_Range has a house number equal to the requested house number (as defined in criterion 4) and an empty street after Carry_Forward, THE Page_Scanner SHALL report a Line_Match with Match_Strength `street_unconfirmed`.
6. IF a Dwelling_Range has a house number equal to the requested house number and a non-empty street that is not a Street_Match for the requested street, THEN THE Page_Scanner SHALL NOT report that Dwelling_Range as a Line_Match.
7. THE Page_Scanner SHALL report every Line_Match in a scanned ED, including several Dwelling_Ranges with the same address on different Pages, such as the original line and its Callback_Sheet line. Line_Matches SHALL be ordered by image index and then by first line number. A Line_Match that continues onto the next Page SHALL list each Page with its own line numbers.
8. IF no Dwelling_Range in a fully scanned ED meets criterion 4 or 5, THEN THE Page_Scanner SHALL report zero Line_Matches for that ED.
9. IF any Scan_Entry inside a Line_Match has `confidence` `low`, THEN THE Page_Scanner SHALL mark that Line_Match `low_confidence`.
10. THE Page_Scanner SHALL, for every sequence of Page_Scans, produce only Line_Matches whose lines all lie inside Dwelling_Ranges of the requested address. It SHALL also produce identical Line_Matches when Carry_Forward is applied again to an already carried-forward sequence (idempotence property).
11. WHEN the Page_Scanner post-processing is applied to `tests/baselines/pages_haiku_strip.json` and, separately, to `tests/baselines/pages_sonnet_strip.json`, THE Page_Scanner SHALL find, for each file, at least as many (ED, house number, Page) pairs of `house_numbers_key.json` as `pipeline/score.py` `lookups()` finds on that same file.

### Requirement 6: Orchestrate the scan in short, resumable requests

**User Story:** As the solo builder, I want a lookup split into short requests that can be retried, so that it fits the Vercel limit and an interrupted lookup does not pay twice.

#### Acceptance Criteria

1. WHEN a scan request for a Lookup is received that names 1 to 16 Pages, all of one ED that the scan has reached (Requirement 6.9), THE Page_Scanner SHALL run the model calls for those Pages in parallel and SHALL return within 50 s of receiving the request.
2. WHEN 35 s have passed since a scan request was received, THE Page_Scanner SHALL start no new model call in that request, SHALL let model calls already in flight finish within the 50 s limit of criterion 1, and SHALL return the Pages it finished together with the list of Pages still unscanned.
3. WHEN a scan request names a Page that already has a cached Page_Scan, THE Page_Scanner SHALL return the cached Page_Scan with 0 S3 requests and 0 model calls for that Page.
4. WHEN a Page is finished with a Page_Scan, THE Page_Scanner SHALL store that Page_Scan in the Reader_Cache before returning the scan response. A Page that ends `fetch_failed` or `scan_failed` SHALL NOT be stored, so a later request for that Page scans it again.
5. THE Page_Scanner SHALL report an ED complete only after every Page of that ED in the Page_Index, including its Callback_Sheets, has either a Page_Scan or a final status of `fetch_failed` or `scan_failed`.
6. WHEN an ED is complete and has at least one Line_Match, THE Page_Scanner SHALL report the Lookup's scan as finished and SHALL make no scan calls for the later candidate EDs of that Lookup.
7. WHEN an ED is complete with no Line_Match, THE Page_Scanner SHALL report the next candidate ED in the Lookup_Request order as the one to scan. If no candidate ED is left, it SHALL report the Lookup's scan as finished with no Line_Match.
8. THE Page_Scanner SHALL return the Lookup progress with every scan response so that the client can stream it. The progress SHALL list the Pages scanned and the Page total per ED, the EDs complete, the Line_Matches found so far, and the Pages that are `fetch_failed` or `scan_failed`.
9. IF a scan request names 0 Pages or more than 16 Pages, names Pages of more than one ED, names a Page of an ED that the scan has not reached yet (a candidate ED after the Lookup's current ED, or after the ED that finished the scan), or names a Lookup_Id that the server did not issue, THEN THE Page_Scanner SHALL return an `invalid_request` error, SHALL make no S3 request and no model call, and SHALL leave the Lookup's progress unchanged. A scan request whose Pages all belong to one ED that the scan has reached (the current ED, or an earlier candidate ED that is already complete) is valid. A Page of such a request that already has a cached Page_Scan, for example on a repeat Lookup over a warm cache, SHALL be accepted and answered from the Reader_Cache with 0 S3 requests and 0 model calls (Requirement 6.3).

### Requirement 7: Read the households on matched lines

**User Story:** As a user, I want the people who lived at my address read from the handwritten page, so that I can meet the previous occupants.

#### Acceptance Criteria

1. WHEN a read request names a Page with at least one Line_Match and the Reader_Cache holds no Household_Reading for that Page under the current Prompt_Version, THE Household_Reader SHALL send the Page's Household_Crop to the Read_Model with the prompt of `pipeline/run_households.py`, extended to ask for Legibility, `surname_from_ditto` and the age exactly as written.
2. THE Household_Reader SHALL use a structured-output JSON schema whose person items hold exactly the Person_Record fields, with no additional properties and with `line` an integer from 1 to 30. It SHALL make at most one successful Read_Model call per Page per Prompt_Version, so that one Household_Reading serves every Line_Match on that Page, including Line_Matches from the same Lookup.
3. THE Household_Reader SHALL ask the Read_Model for names, relationship, age, occupation and industry exactly as written, with no spelling correction. It SHALL ask for the birthplace with standard state and country abbreviations spelled out (as in the prototype, for example `Ill.` to `Illinois`).
4. WHEN a surname line holds a dash or ditto mark, THE Household_Reader SHALL return the surname of the nearest earlier line on the same Page that has a written surname, with `surname_from_ditto` set to true. IF no earlier line on the Page has a written surname, THEN THE Household_Reader SHALL return an empty surname with `surname_from_ditto` set to true and Legibility `unclear`.
5. IF the Read_Model reports a field as unreadable, THEN THE Household_Reader SHALL return an empty string for that field and set Legibility to `illegible` when the field is the surname or given name, or to `unclear` for any other field. It SHALL return no guessed value.
6. IF the Read_Model reports a name as readable but uncertain, THEN THE Household_Reader SHALL return the name exactly as read and set Legibility to `unclear`.
7. THE Household_Reader SHALL return, for each Line_Match, only the Person_Records whose line lies inside that Line_Match's lines on that Page, in ascending line order. Person_Records on other lines are not returned for that Line_Match.
8. IF no Person_Record of the Household_Reading lies inside a Line_Match's lines on a Page (for example "No one home", "vacant" or struck-through lines), THEN THE Household_Reader SHALL report that Line_Match as `no_persons`, with its Evidence and no Person_Records.
9. IF the Read_Model output is structurally invalid (it is not JSON, is not an object, has no `persons` array, holds an entry that is not an object, or holds an entry whose `line` is not an integer), holds a Person_Record with Legibility `unknown` (criterion 13), is cut off at the output token limit, or the call fails or takes longer than 45 s, THEN THE Household_Reader SHALL retry once. A single field of a single Person_Record that fails its check is not a structural failure (criterion 14). If the retry also fails, it SHALL report the Page `read_failed` with its Line_Matches and Evidence but no Person_Records, and SHALL write nothing to the Reader_Cache for that Page.
10. WHEN a Read_Model output is structurally valid (criterion 9), THE Household_Reader SHALL write the Household_Reading to the Reader_Cache under the Page and the current Prompt_Version. Parsing the serialized form back SHALL yield an equal Household_Reading (round-trip property).
11. WHEN a read request names a Page whose Household_Reading is in the Reader_Cache under the current Prompt_Version, THE Household_Reader SHALL return Person_Records from the cached Household_Reading and make no Read_Model call for that Page.
12. THE Household_Reader SHALL read at most 8 Pages per Lookup, cached Pages included, in candidate-ED order and then image order. IF a Lookup has Line_Matches on more than 8 Pages, THEN THE Household_Reader SHALL report the Line_Matches on the remaining Pages as `not_read`, with their Evidence and no Person_Records.
13. THE Household_Reader SHALL restrict the Read_Model schema's Legibility to `clear`, `unclear` or `illegible`, and SHALL return no Person_Record with Legibility `unknown` at runtime. IF a Read_Model output holds a Person_Record whose Legibility is the marker `unknown`, THEN THE Household_Reader SHALL reject the whole output as a failed attempt under criterion 9, because `unknown` is the value that the Recording_Adapter gives to old recordings, and such a reading must never reach a user. IF a Household_Reading in the Reader_Cache holds a Person_Record with Legibility `unknown`, THEN THE Reader_Cache SHALL treat that Household_Reading as invalid under Requirement 10.9.
14. IF a Read_Model output is structurally valid and one Person_Record in it has a field that fails its check (a missing field, a value of the wrong type, or a Legibility that is neither `clear`, `unclear`, `illegible` nor the marker `unknown`), THEN THE Household_Reader SHALL keep that Person_Record and every other Person_Record of the output. It SHALL replace only the failing field with its uncertain value (an empty string for a string field, `false` for `surname_from_ditto`, `unclear` for Legibility) and SHALL raise that Person_Record's Legibility to at least `unclear` without ever lowering it. It SHALL NOT convert, correct, repair or guess the failing value, SHALL add no field, and SHALL leave every other field of every Person_Record unchanged.

### Requirement 8: Evidence for every person

**User Story:** As a user, I want to see the handwritten line each name came from, so that I can check the reading myself.

#### Acceptance Criteria

1. WHEN the Household_Reader returns a Person_Record, THE Household_Reader SHALL attach Evidence holding the ED ID, the Page image file name, the S3 image URL, the image index (1 or higher), the line number (1 to 30) and a Line_Crop URL. Every one of these values SHALL refer to the same Page and line that the Person_Record was read from.
2. IF a Person_Record is missing any Evidence field, or has an Evidence field whose value is empty or outside the ranges in criterion 1, THEN THE Household_Reader SHALL drop that Person_Record from the response and SHALL still return the other Person_Records of the Lookup.
3. WHEN a Line_Crop URL for an ED, Page and line (1 to 30) listed in the Page_Index is requested, THE Line_Crop route SHALL return a JPEG Line_Crop of that line within 10 s. The response SHALL carry HTTP caching headers that let the CDN keep it for at least 30 days.
4. THE Line_Crop route SHALL compute the crop box from the line number alone. Line positions SHALL be spaced evenly between the line 1 and line 30 rows of the Household_Crop box. The horizontal extent SHALL equal that of the Household_Crop box (x 5% to 93% of the page width). The vertical margin SHALL be at least half a line above and below. Two requests for the same ED, Page and line SHALL return byte-identical images (determinism property).
5. IF the ED or Page of a Line_Crop request is not in the Page_Index, or the line is not an integer from 1 to 30, THEN THE Line_Crop route SHALL return HTTP 404 and SHALL make no S3 request.
6. IF the S3 image fetch for a valid Line_Crop request fails or takes more than 8 s, THEN THE Line_Crop route SHALL return an error response indicating that the source page is unavailable, without the 30-day caching headers, so that a later request can retry.
7. IF the ED, Page image file name and line of a Line_Crop request match an entry on the Suppression_List, THEN THE Line_Crop route SHALL return HTTP 404 and SHALL make no S3 request (the same rule as Requirement 9.7).
8. THE Line_Crop route SHALL make no model call.

### Requirement 9: Honest outcomes, uncertainty and removals

**User Story:** As a user, I want an honest answer when the address is not found or the reading is uncertain, so that I am never shown a wrong family as fact.

#### Acceptance Criteria

1. WHEN a Lookup finishes (its scan is reported finished under Requirement 6.6 or 6.7, every candidate ED is complete, or a Lookup_Cap or the Daily_Budget stops it), THE Page_Scanner SHALL report exactly one outcome, chosen by the first rule in this list that applies:
   - `found`: at least one `exact` Line_Match;
   - `found_unconfirmed`: no `exact` Line_Match and at least one `street_unconfirmed` Line_Match;
   - `budget_exhausted`: no Line_Match, and the Daily_Budget stopped the Lookup before any Page of it was scanned;
   - `incomplete`: no Line_Match, and at least one Page is `fetch_failed` or `scan_failed` or still unscanned because a Lookup_Cap or the Daily_Budget stopped the scan;
   - `not_found`: no Line_Match, and every Page of every candidate ED has a Page_Scan.
2. IF the outcome is `not_found`, THEN THE Page_Scanner SHALL return the scanned candidate EDs, a message stating that the address was not found on the census pages, and no Person_Record, so that the UI can offer the map picker.
3. IF the outcome is `incomplete` or `budget_exhausted`, THEN THE Page_Scanner SHALL return the candidate EDs, the Pages that are `fetch_failed`, `scan_failed` or unscanned, a message stating that not every page could be checked (`incomplete`) or that today's reading limit has been reached (`budget_exhausted`), and no Person_Record. The message SHALL NOT state that the address is absent from the census pages.
4. THE Household_Reader SHALL return the Match_Strength with every Line_Match in every outcome, and SHALL mark every `street_unconfirmed` Line_Match as "street not legible on the page", so that the UI can show it as a possible match rather than a confirmed one.
5. WHEN a Line_Match is marked `low_confidence`, THE Household_Reader SHALL return the `low_confidence` flag on that Line_Match. WHEN a Person_Record has Legibility `unclear` or `illegible`, THE Household_Reader SHALL return that Legibility on the same Person_Record, with the field values exactly as the Read_Model returned them and no substituted or corrected value.
6. WHEN a Person_Record matches a Suppression_List entry by ED ID, Page image file name and line number, THE Household_Reader SHALL omit that Person_Record from every response, including responses served from the Reader_Cache, and SHALL return the line only as `suppressed` with its line number, with no person field and no Line_Crop URL.
7. IF the ED, Page image file name and line of a Line_Crop request match an entry on the Suppression_List, THEN THE Line_Crop route SHALL return HTTP 404 and SHALL make no S3 request (the same rule as Requirement 8.7).
8. THE Household_Reader SHALL return the Report_Link with every response that holds a Line_Match, including responses where every line is `suppressed`, `no_persons` or `read_failed`.

### Requirement 10: Cache every scan and reading

**User Story:** As the solo builder, I want every model result cached, so that a repeat lookup costs $0.

#### Acceptance Criteria

1. THE Reader_Cache SHALL key a Page_Scan by ED ID, Page image file name, Scan_Model ID and scan Prompt_Version, and a Household_Reading by ED ID, Page image file name, Read_Model ID and read Prompt_Version, so that a change to any of these four values produces a cache miss.
2. WHEN a Page_Scan or Household_Reading has been parsed successfully from a model response, THE Reader_Cache SHALL store it with no expiry before the request that produced it returns.
3. WHEN a Lookup_Request with the same house number, street name, Covered_City and ED list is received, and every Page_Scan and Household_Reading it needs is already in the Reader_Cache, THE Page_Scanner and THE Household_Reader SHALL complete the Lookup with 0 model calls and add $0 to the Spend_Ledger.
4. THE Next.js route handlers SHALL bind the Reader_Cache to the Upstash store already used for the geocode cache, under a key prefix that no geocode cache key uses.
5. THE Reader_Cache bindings SHALL be as follows:
   - The tests SHALL bind the Reader_Cache to a memory store or a file store, and SHALL NOT bind it to the Upstash store.
   - The Showcase_Preread (owner-run and gated by `--confirm-spend`) SHALL bind the Reader_Cache to the same Upstash store and key prefix as the route handlers, so that pre-read results are stored under the runtime keys. The Upstash credentials SHALL come only from environment variables (Requirement 12.5).
   - The other offline tools (the Reader_Harness, the Page_Index builder and the Showcase_Selector) SHALL bind the Reader_Cache to a memory store or a file store.
   - No Page_Scan, Household_Reading or other person data produced by the Showcase_Preread SHALL be committed to git.
6. IF a model call fails, times out, or returns output that does not parse as a valid Page_Scan or Household_Reading, THEN THE Reader_Cache SHALL store nothing for that Page, so that the next Lookup that needs the Page makes the model call again.
7. IF the store cannot be read, THEN THE Reader_Cache SHALL treat the read as a miss and the Lookup SHALL continue.
8. IF the store cannot be written, THEN THE Reader_Cache SHALL log the failure with the cache key and without the stored value, and the Lookup SHALL continue and return the result it has just produced.
9. IF a cached value is not a valid Page_Scan or Household_Reading, THEN THE Reader_Cache SHALL treat it as a miss and SHALL replace it with the next valid result produced for that key. A cached value is valid only when parsing it changes nothing: every field has its exact type, there is no extra field, no line outside 1 to 30 and no repeated line, and for a Household_Reading no Legibility is `unknown`. The field-level repair of Requirement 7.14 applies to fresh Read_Model output only and is never applied to a cached value.

### Requirement 11: Cost controls

**User Story:** As the owner of an Anthropic key with a hard spend limit, I want per-lookup and per-day limits, so that no lookup or abuse burst can run up the bill.

#### Acceptance Criteria

1. WHEN a model call returns, THE Page_Scanner and THE Household_Reader SHALL compute its estimated cost from the reported input and output tokens and the Price_Table, and SHALL add that cost to the Spend_Ledger of the current UTC day. This applies to calls that return an error or a response that cannot be parsed.
2. IF a model call ends without reported token counts (for example a timeout or a network error), THEN THE Page_Scanner and THE Household_Reader SHALL add the worst-case cost of that call (its input estimate plus its `max_tokens` output, priced with the Price_Table) to the Spend_Ledger of the current UTC day.
3. WHEN a model call is about to be made, THE Page_Scanner and THE Household_Reader SHALL make the call only if the Spend_Ledger total for the current UTC day plus the worst-case cost of the call is less than or equal to the Daily_Budget.
4. IF the check of criterion 3 fails, THEN THE Page_Scanner or THE Household_Reader SHALL make no model call until the next UTC day begins. During that time it SHALL keep serving cached Page_Scans and Household_Readings, and for any Lookup that needs an uncached Page it SHALL return a message stating that today's reading capacity is used up, together with any results already found.
5. IF `READER_DAILY_BUDGET_USD` is unset, empty, not a number, or not greater than 0, THEN THE Page_Scanner and THE Household_Reader SHALL make no model call, SHALL serve cached results only, and SHALL return the message of criterion 4 for any Lookup that needs an uncached Page.
6. WHEN a model call is about to be made in a Lookup that has already scanned 100 Pages (`READER_MAX_PAGES`) or already made 120 model calls including retries (`READER_MAX_CALLS`; Household_Reader and header reads count as the model calls made, not as distinct Pages), THE Page_Scanner and THE Household_Reader SHALL make no further model call for that Lookup. THE Page_Scanner SHALL then report the outcome `incomplete` unless a Line_Match was already found, and SHALL return a message naming the cap that was reached.
7. IF `READER_MAX_PAGES` or `READER_MAX_CALLS` is unset, empty, or not a whole number greater than 0, THEN THE Page_Scanner and THE Household_Reader SHALL use the default value of that cap (100 Pages or 120 calls).
8. WHEN a Lookup over 2 candidate EDs with 43 uncached Pages in total runs against mocked model responses that carry the token counts measured in `docs/reader-findings.md`, THE Page_Scanner and THE Household_Reader SHALL record an estimated total cost of at most $0.15 for that Lookup in the Spend_Ledger.
9. IF the Spend_Ledger cannot be read or written, THEN THE Page_Scanner and THE Household_Reader SHALL make no model call until a later read and write succeed. During that time they SHALL serve cached results only and return the message of criterion 4 for any Lookup that needs an uncached Page.

### Requirement 12: Privacy and secrets

**User Story:** As the owner, I want race never handled and secrets never exposed, so that the project meets its evidence and privacy rules.

#### Acceptance Criteria

1. THE Page_Scanner and THE Household_Reader SHALL send no prompt text that mentions race, color or column 9, and SHALL use no request or response schema with a field for race or color. Race may reach the model only as handwriting inside the Household_Crop image.
2. WHEN a Read_Model output is parsed, THE Household_Reader SHALL discard every field that is not a Person_Record field before it returns, caches or logs the Household_Reading.
3. WHEN a Scan_Model output is parsed, THE Page_Scanner SHALL discard every field that is not a Scan_Entry field before it returns, caches or logs the Page_Scan.
4. THE Reader_Harness SHALL include an offline check, run by `.venv/bin/pytest -q` with no API call, that fails when any prompt, schema, Reader_Cache entry type or response type of this feature contains `race` or `color` as a whole word (case-insensitive) in a field name or instruction.
5. THE route handlers of this feature and THE Showcase_Preread SHALL read the Anthropic API key, the Upstash credentials and the Daily_Budget only from environment variables. They SHALL put none of the key or credentials in any response body, error message, log line or client bundle.
6. IF the Anthropic API key or the Upstash credentials are missing from the environment, THEN THE route handlers SHALL make no Claude call and SHALL return an error indicating that the reader is unavailable. That error SHALL not name or reveal the value of any secret.
7. THE route handlers SHALL log no person field value and no requested house number or street. Log lines SHALL hold only the Lookup_Id, ED IDs, Page file names, counts, timings, estimated costs and error codes.

### Requirement 13: Showcase pre-read

**User Story:** As the owner, I want every showcase address made searchable in bulk at the batch discount, and a curated set of showcase households pre-read for the demo, so that showcase browsing is fast while total pre-read spend stays near $1.55.

#### Acceptance Criteria

1. WHEN either stage command of the Showcase_Preread starts, THE Showcase_Preread SHALL check that `data/ref/showcases.json` exists, parses, lists at least one ED, lists no ED ID twice, and lists only ED IDs present in the Page_Index for their Covered_City.
2. IF the check of criterion 1 fails, THEN THE Showcase_Preread SHALL print the cause and every offending ED ID, exit with a non-zero status, make no Claude API call and write nothing to the Reader_Cache.
3. WHEN either stage command starts and the check of criterion 1 passes, THE Showcase_Preread SHALL print the number of Boston Showcase_EDs next to the expected 21 and the number of Manhattan Showcase_EDs next to the expected 19.
4. WHEN the scan stage command runs, THE Showcase_Preread SHALL select every Page of every Showcase_ED in the Page_Index, Callback_Sheets included, that has no Page_Scan in the Reader_Cache under the current Scan_Model ID and Prompt_Version.
5. WHEN the read stage command starts, THE Showcase_Preread SHALL check that `data/ref/showcase_pages.json` exists, parses, lists 1 to 60 Pages, lists no Page twice (same ED ID and image file name), and lists only Pages that are in the Page_Index and belong to a Showcase_ED.
6. IF the check of criterion 5 fails, THEN THE Showcase_Preread SHALL print the cause and every offending Page, exit with a non-zero status, make no Claude API call and write nothing to the Reader_Cache.
7. WHEN the read stage command runs, THE Showcase_Preread SHALL select only those Showcase_Pages that have no Household_Reading in the Reader_Cache under the current Read_Model ID and Prompt_Version, and SHALL select no other Page of the Showcase_EDs.
8. IF a Showcase_Page selected by criterion 7 has no Page_Scan in the Reader_Cache under the current Scan_Model ID and Prompt_Version, THEN THE Showcase_Preread SHALL remove that Page from the read stage selection and list its ED ID and image file name in the report as "scan missing".
9. WHEN either stage command has selected its Pages, THE Showcase_Preread SHALL print, before any submission, the number of selected Pages and the estimated cost in US dollars, computed as the number of selected Pages times the per-Page input and output token counts measured in `docs/reader-findings.md` for that stage's model and crop, priced from the Price_Table at the Batch_Price.
10. IF the `--confirm-spend` flag is absent and at least 1 Page is selected, THEN THE Showcase_Preread SHALL print the Page count and estimate of criterion 9, exit with status 0, make no Claude API call and write nothing to the Reader_Cache.
11. WHEN the `--confirm-spend` flag is present and at least 1 Page is selected, THE Showcase_Preread SHALL submit the selected Pages through the Message Batches API with the same models, crops, prompts, schemas and Prompt_Versions as the runtime (the Scan_Model and Address_Crop for the scan stage, the Read_Model and Household_Crop for the read stage), and SHALL write each successful result to the Reader_Cache under the same key the runtime uses for that Page, so that a following Lookup that needs that Page makes 0 model calls for it.
12. IF a batch result for a Page is an error, is canceled, is expired, or does not parse against the schema, THEN THE Showcase_Preread SHALL write nothing to the Reader_Cache for that Page and SHALL list its ED ID, image file name and failure type in the report.
13. WHEN a stage command finishes after a submission, THE Showcase_Preread SHALL print a report with the counts of Pages selected, Pages written to the Reader_Cache, Pages failed and Pages skipped as "scan missing", the actual cost in US dollars from the reported token usage at the Batch_Price, and the list of failed and skipped Pages. It SHALL keep every result already written, exit with status 0 if no Page failed, and exit with a non-zero status if at least 1 Page failed.
14. IF a stage command selects 0 Pages, THEN THE Showcase_Preread SHALL print that no Page needs work because every candidate Page is already cached or was skipped as "scan missing", exit with status 0, make no Claude API call and write nothing to the Reader_Cache, whether or not `--confirm-spend` is present.
15. WHEN a Lookup needs a Page of a Showcase_ED that has no cached Page_Scan, THE Page_Scanner SHALL scan that Page through the normal Lookup path of Requirements 4 to 7 and cache the result, under the same Lookup_Caps and Daily_Budget as any other Page.
16. WHEN the scan stage runs over all Pages of 40 Showcase_EDs listed in the Page_Index and the read stage runs over 60 Showcase_Pages, both against mocked batch responses that carry the token counts measured in `docs/reader-findings.md`, THE Showcase_Preread SHALL print an estimated cost of at most $0.80 for the scan stage and at most $1.50 for the read stage.
17. IF the Boston Showcase_ED count differs from 21 or the Manhattan Showcase_ED count differs from 19, THEN THE Showcase_Preread SHALL print a warning naming each differing city with its actual and expected counts, and continue.
18. IF the Message Batches API rejects the submission or the Anthropic API key is not set in the environment, THEN THE Showcase_Preread SHALL print the cause without printing the key, exit with a non-zero status and write nothing to the Reader_Cache.
19. WHEN a Lookup needs a matched Page of a Showcase_ED that has no cached Household_Reading, THE Household_Reader SHALL read that Page through the normal Lookup path of Requirements 4 to 7 and cache the result, under the same Lookup_Caps and Daily_Budget as any other Page.

### Requirement 14: Offline evaluation and accuracy floors

**User Story:** As the solo builder, I want a free offline score of the reader against the answer keys, so that a hook can catch regressions after every change.

#### Acceptance Criteria

1. WHEN the Reader_Harness runs, THE Reader_Harness SHALL pass each Recorded_Response through the Recording_Adapter and score the adapted results against the Answer_Keys with no network access. House numbers SHALL be scored on the Scan_Entries of each adapted Page_Scan after the Apartment_Rule and before Carry_Forward (Requirement 5). Household fields SHALL be scored on the Person_Records of each adapted Household_Reading, matched to Answer_Key people by line number.
2. IF the Reader_Harness attempts any network connection, THEN THE Reader_Harness SHALL stop and exit with a non-zero code naming the host of the attempted connection, without writing or changing the baseline.
3. THE Reader_Harness SHALL score house numbers with the rules of `pipeline/score.py`. A Scan_Entry is matched to an Answer_Key line at the same line number, or at a line number 1 away when that line has no Answer_Key entry of its own. The house-number denominator is the number of matched Answer_Key entries that have a written house number and are not marked `exclude`. Answer_Key lines with no matching Scan_Entry are reported as a separate "missed lines" count.
4. THE Reader_Harness SHALL score surname and given-name Close_Match, relationship, age, birthplace and occupation with the rules of `pipeline/run_households.py`. Answer_Key fields marked `"?"` are skipped. An Answer_Key person with no Person_Record on the same line counts as wrong in every field. An age is correct when `age_as_written` equals the decimal string of the Answer_Key age.
5. THE Reader_Harness SHALL compute each measure as an unrounded ratio of correct fields to scored fields, and SHALL compare these unrounded ratios against floors and baselines. A measure equal to its floor or baseline passes.
6. IF any gated measure is below its floor, THEN THE Reader_Harness SHALL exit with a non-zero code naming each such measure. The floors are: Sonnet house numbers 0.99, Haiku house numbers 0.97, Sonnet surname Close_Match 0.95 and Sonnet given-name Close_Match 0.95.
7. IF any of the four gated measures is below the ratio stored for it in the committed baseline, THEN THE Reader_Harness SHALL exit with a non-zero code naming each measure that fell. The baseline stores correct and scored counts per measure, starting at Sonnet house numbers 367/369, Haiku house numbers 357/367, and the measured Sonnet surname and given-name Close_Match counts (96% each). Relationship, age, birthplace and occupation are reported but do not gate the run.
8. WHEN the Reader_Harness is run with the `--update-baseline` flag and every floor in criterion 6 passes, THE Reader_Harness SHALL overwrite the committed baseline with the measured correct and scored counts of every measure and the current Answer_Key content hashes.
9. IF the `--update-baseline` flag is absent, or any floor in criterion 6 fails, THEN THE Reader_Harness SHALL leave the committed baseline byte-for-byte unchanged.
10. IF the content hash of an Answer_Key differs from the hash committed with the baseline, THEN THE Reader_Harness SHALL exit with a non-zero code naming that Answer_Key before scoring any page, and SHALL leave the baseline unchanged.
11. THE Reader_Harness SHALL read the Answer_Keys and Recorded_Responses without modifying them, so that their content hashes are identical before and after every run.
12. IF an Answer_Key page has no Recorded_Response, or the Recording_Adapter cannot convert its Recorded_Response (a field present in both the prototype and runtime shapes is missing or has the wrong type), THEN THE Reader_Harness SHALL exit with a non-zero code naming the ED and page. It SHALL neither count that page's fields as wrong nor exclude them from the denominators.
13. WHEN the Reader_Harness finishes scoring, THE Reader_Harness SHALL print one summary line per measure with the correct and scored counts, the unrounded ratio, the floor (or "none") and the baseline ratio. It SHALL also write, for each page, the per-measure correct and scored counts and the list of wrong fields to `tests/results/`. It SHALL exit with code 0 only when every floor and baseline check passes.
14. THE Reader_Harness SHALL finish within 30 s of wall-clock time, measured from command start to process exit, on the builder's development machine with the committed Recorded_Responses.
15. WHEN the Recording_Adapter converts a prototype household Recorded_Response, THE Recording_Adapter SHALL set Legibility to `unknown` and `surname_from_ditto` to false on every Person_Record whose recording lacks those fields. It SHALL set `age_as_written` to the decimal string of the recorded `age` value, or to an empty string when the recorded `age` is null or absent. It SHALL copy every field present in both shapes unchanged. It SHALL set no Legibility to `clear`, `unclear` or `illegible` unless the recording holds that value.
16. WHEN the Recording_Adapter converts a prototype scan Recorded_Response, THE Recording_Adapter SHALL produce the Page_Scan that Requirement 4.2 would produce from the same entries, and that Page_Scan SHALL pass the runtime Page_Scan parser.
17. THE Recording_Adapter SHALL be used only by the Reader_Harness. THE Page_Scanner, THE Household_Reader, THE Reader_Cache and THE Showcase_Preread SHALL make no call to the Recording_Adapter.
18. FOR ALL prototype household Recorded_Responses with integer or absent ages, adapting a recording, then removing the defaulted fields and converting `age_as_written` back to the recorded `age`, SHALL yield the original recorded fields and values (round-trip property).

### Requirement 15: Paid evaluation mode

**User Story:** As the owner, I want a paid re-measurement only when I explicitly approve it, so that prompt changes can be measured without surprise charges.

Plan of record: no paid re-recording is planned in this spec. The offline Reader_Harness scores the existing prototype Recorded_Responses through the Recording_Adapter (Requirement 14). The Paid_Eval mode stays available as an opt-in tool for a later, separately approved run.

#### Acceptance Criteria

1. WHEN the Paid_Eval mode is invoked, THE Reader_Harness SHALL print, before making any model call, the number of planned model calls (one per Answer_Key page per model call type being re-recorded), each model call type with its Prompt_Version, and the estimated total cost in US dollars computed from the Price_Table.
2. IF the Paid_Eval mode is invoked without the `--confirm-spend` flag, THEN THE Reader_Harness SHALL exit with a zero exit status after printing the estimate, having made no model call and written no file.
3. IF the Paid_Eval mode is invoked with `--confirm-spend` and no Anthropic API key is set in the environment, THEN THE Reader_Harness SHALL exit with a non-zero exit status and an error message saying the key is missing, having made no model call and without printing any part of a key value.
4. WHEN the Paid_Eval mode runs with `--confirm-spend`, THE Reader_Harness SHALL call the same runtime scan and read functions, prompts and schemas that the Page_Scanner and Household_Reader use, on every Answer_Key page, and write the raw outputs as new Recorded_Responses to `tests/results/`.
5. WHEN all model calls of a Paid_Eval run have finished, THE Reader_Harness SHALL print the actual cost in US dollars, computed from the reported token usage and the Price_Table, and score the new Recorded_Responses as in Requirement 14.
6. IF any model call in a Paid_Eval run still fails after its retries, THEN THE Reader_Harness SHALL keep the responses already recorded in `tests/results/`, list the failed pages, print the actual cost so far, leave the committed Recorded_Responses unchanged, and exit with a non-zero exit status.
7. IF the Reader_Harness is invoked with both `--confirm-spend` and `--update-recordings` and every model call of the run succeeded, THEN THE Reader_Harness SHALL replace the committed Recorded_Responses with the new ones.
8. IF the Reader_Harness is invoked with `--update-recordings` but without `--confirm-spend`, THEN THE Reader_Harness SHALL exit with a non-zero exit status and an error message saying that `--confirm-spend` is required, having made no model call and left the committed Recorded_Responses unchanged.
9. THE offline test suites, the Kiro hooks and CI SHALL invoke neither the Paid_Eval mode nor the Showcase_Preread.

### Requirement 16: Tests never spend money

**User Story:** As the owner, I want every automated test to run free, so that a hook or CI run can never call the paid API.

#### Acceptance Criteria

1. THE offline test suites of this feature SHALL pass both with `ANTHROPIC_API_KEY` unset and with it set to any value. They SHALL use injected mock model clients and Recorded_Responses, and they SHALL make zero requests to the Claude API. The offline test suites are the Python tests run by `.venv/bin/pytest -q` and the app's TypeScript tests run in single-run (non-watch) mode.
2. IF any test of this feature attempts a network connection to `api.anthropic.com`, THEN THE test run SHALL block the connection before any request is sent, mark that test as failed, and name the test in the failure output.
3. THE Page_Scanner, THE Household_Reader and THE Showcase_Preread SHALL receive the model client and the image fetcher as injected dependencies, so that tests bind them to mocks.
4. WHEN the offline test suites run, THE Reader_Harness SHALL run only in its offline mode on Recorded_Responses. Paid_Eval SHALL run only when the owner invokes it explicitly with its opt-in flag, and it SHALL never run as part of a test suite, hook or CI run.

### Requirement 17: Showcase district selection

**User Story:** As the coordinator, I want the showcase districts chosen by a small script with written, reviewable criteria, so that I can check the list before any money is spent on it.

#### Acceptance Criteria

1. THE Showcase_Selector SHALL read only the local NARA metadata (`data/nara/ma.json` and `data/nara/ny.json`), the committed West_End_Streets list and the Page_Index, and SHALL make no network request and no model call.
2. THE Showcase_Selector SHALL document its selection criteria and the West_End_Streets list in a committed file next to the script, and SHALL print both criteria and the West_End_Streets list each time it runs.
3. WHEN the Showcase_Selector runs, THE Showcase_Selector SHALL determine the ward of each Boston ED from a ward field of the NARA metadata if one exists, and otherwise from the first occurrence of the word "Ward" (case-insensitive), optionally followed by "No." or "#", and then a whole number, in the district name or else in the NARA description text. "Ward 3" SHALL match and "Ward 13" or "Ward 30" SHALL NOT.
4. WHEN the Showcase_Selector runs, THE Showcase_Selector SHALL select as Boston West End EDs every Boston ED whose ward is 3 and whose "Bounded by" clause names at least one boundary, where every boundary it names is on the West_End_Streets list. Names SHALL be compared after normalization with the district-resolver Street_Normalizer. The West_End_Streets list may include non-street boundaries such as the Charles River, which are compared as case-insensitive text with whitespace collapsed.
5. WHEN the Showcase_Selector runs, THE Showcase_Selector SHALL select as Manhattan San Juan Hill EDs every Manhattan ED whose "Bounded by" clause names at least one boundary, where every boundary it names is one of the following: West 59th Street through West 65th Street (inclusive), Amsterdam Avenue, West End Avenue, 11th Avenue, 12th Avenue or the Hudson River. Names SHALL be compared after normalization with the district-resolver Street_Normalizer, and house-number split points SHALL be ignored for this comparison.
6. WHEN the Showcase_Selector runs, THE Showcase_Selector SHALL print, without selecting them, the IDs of Boston EDs whose ward could not be determined and of Boston or Manhattan EDs whose description has no "Bounded by" clause (including `N/A` descriptions), so that the coordinator can review them.
7. WHEN the Showcase_Selector has selected the EDs, THE Showcase_Selector SHALL write `data/ref/showcases.json` with one entry per ED. Each entry SHALL hold the ED ID, the Covered_City, the showcase name (`West End` or `San Juan Hill`), the district name and the NARA description text exactly as it appears in the metadata. Entries SHALL be ordered by Covered_City and then by ED ID, and no ED ID SHALL appear twice.
8. WHEN the Showcase_Selector writes `data/ref/showcases.json`, THE Showcase_Selector SHALL write it deterministically, so that two runs on the same inputs produce byte-identical files (idempotence property).
9. WHEN the Showcase_Selector finishes, THE Showcase_Selector SHALL print the number of selected EDs per showcase next to the expected counts (21 for the West End, 19 for San Juan Hill), and SHALL print a warning naming each showcase whose count differs. A count mismatch SHALL NOT cause a non-zero exit status.
10. IF a selected ED is absent from the Page_Index, or a NARA metadata file is missing or cannot be parsed, THEN THE Showcase_Selector SHALL print the cause and the affected ED IDs or file names, exit with a non-zero status and leave any existing `data/ref/showcases.json` byte-identical.
11. THE Showcase_Selector tests SHALL run on synthetic NARA metadata with synthetic ED IDs, covering at least: a ward taken from a metadata field, a ward taken from the name or description text, "Ward 13" not matching Ward 3, an ED with one boundary outside the allowed list, and an `N/A` description. The tests SHALL NOT read or assert on the real Showcase_EDs list.
12. (Process rule, checked by the coordinator and not by an automated test.) THE coordinator SHALL review the committed `data/ref/showcases.json` and `data/ref/showcase_pages.json` before running the Showcase_Preread with `--confirm-spend`.

### Requirement 18: Read the page header of each matched page

**User Story:** As a user, I want to see when the sheet was started, which sheet it is and who the enumerator was, with the handwritten header as proof, so that the household's page can be placed in time and attributed.

#### Acceptance Criteria

1. WHEN a read request names a Matched_Page and the Reader_Cache holds no Header_Reading for that Page under the current Header_Model ID and header Prompt_Version, THE Household_Reader SHALL send the Page's Header_Crop to the Header_Model in one call, in the same request that reads the Page's households.
2. THE Household_Reader SHALL make at most one successful Header_Model call per Page per header Prompt_Version. It SHALL make no Header_Model call for a Page that is not a Matched_Page, including a Page of a `not_read` Line_Match, and no Header_Model call in a scan request.
3. THE Household_Reader SHALL send the Header_Model only the Header_Crop, and SHALL send no whole or downscaled whole page to any model.
4. THE Household_Reader SHALL use the Header_Model and a structured-output JSON schema whose object holds exactly `date_started`, `sheet_number` and `enumerator_name`, all required, each of type string or null, with no additional properties. The prompt SHALL ask for each value exactly as written in the "Date sheet started", "Sheet number" and "Enumerator's signature" entries, and SHALL tell the model to ignore the "Checked by" entries.
5. IF an entry is blank, illegible, or crossed out with no replacement, THEN THE Household_Reader SHALL return `null` for that field. It SHALL return no guessed, completed, corrected or normalized value: a date such as `4/6/50`, a sheet number such as `21` and a name such as `Evelyn Quinn` SHALL be returned with the spelling and format of the page. IF an entry is crossed out and replaced, THEN THE Household_Reader SHALL return the replacement.
6. WHEN a Header_Model output is parsed, THE Household_Reader SHALL rebuild the Header_Reading from exactly the three fields, SHALL discard every other field before it returns, caches or logs the Header_Reading, SHALL replace a missing field or a field whose value is neither a string nor `null` with `null`, and SHALL replace a string that is empty or only whitespace with `null`. It SHALL leave every other string unchanged. IF the output is not a JSON object or is cut off at the output token limit, THEN the output is structurally invalid under criterion 9.
7. WHEN a Header_Model output is structurally valid, including a Header_Reading whose three fields are all `null`, THE Reader_Cache SHALL store the Header_Reading with no expiry, under a key made of the ED ID, the Page image file name, the Header_Model ID and the header Prompt_Version, and under the `rd:v1:` prefix, before the request that produced it returns. A change to any of these four values SHALL produce a cache miss. Parsing the serialized form back SHALL yield an equal Header_Reading (round-trip property).
8. WHEN a read request names a Matched_Page whose Header_Reading is in the Reader_Cache under the current Header_Model ID and header Prompt_Version, THE Household_Reader SHALL return it with 0 Header_Model calls, 0 S3 requests for the header and $0 added to the Spend_Ledger. A repeated Lookup_Request whose Pages are all cached SHALL therefore make 0 Header_Model calls.
9. IF a Header_Model output is structurally invalid, or the Header_Model call fails or takes longer than 30 s, or the Page image cannot be fetched for the header, THEN THE Household_Reader SHALL retry once. IF the retry also fails, THEN THE Household_Reader SHALL return `header: null` for that Page, add the notice `header_failed` to the response, and write nothing to the Reader_Cache for that header. The failure SHALL NOT change the Lookup_Outcome, the Line_Matches, the Person_Records or the status of any line, and SHALL NOT fail the read request.
10. THE Household_Reader SHALL make every Header_Model call through the same CallGuard, Spend_Ledger and Lookup_Caps as every other model call. Requirements 11.1 to 11.4 and 11.9 apply to it. Each header call SHALL count against `READER_MAX_CALLS`, and SHALL NOT count against `READER_MAX_PAGES`. IF the guard refuses a header call (Daily_Budget, a cap, a missing key or a ledger error), THEN THE Household_Reader SHALL return `header: null` for that Page with the notice of the refusal, and SHALL return the Page's Person_Records as it would without the refusal.
11. THE Household_Reader SHALL make header calls inside the same per-request deadlines as read calls (no new call after 35 s, every attempt over by 50 s). A header call SHALL NOT delay or replace the Read_Model call of the same Page: both calls start together.
12. WHEN a Lookup result holds a Matched_Page, THE Household_Reader SHALL return, on every segment of that Page, the Page's `header` (a Header_Reading or `null`) and a `header_crop_url` that refers to the same ED and Page image file name. A segment of a Page that is not a Matched_Page SHALL carry `header: null`.
13. WHEN a Header_Crop URL for an ED and Page listed in the Page_Index is requested, THE Header_Crop route SHALL return a JPEG Header_Crop within 10 s, with HTTP caching headers that let the CDN keep it for at least 30 days. Two requests for the same ED and Page SHALL return byte-identical images. The route SHALL make no model call.
14. IF the ED or Page of a Header_Crop request is not in the Page_Index, THEN THE Header_Crop route SHALL return HTTP 404 and SHALL make no S3 request.
15. IF the S3 image fetch for a valid Header_Crop request fails or takes more than 8 s, THEN THE Header_Crop route SHALL return an error response indicating that the source page is unavailable, without the 30-day caching headers (`Cache-Control: no-store`), so that a later request can retry.
16. THE Household_Reader SHALL send no header prompt text that mentions race, color or column 9, and SHALL use no request schema, Header_Reading field, cache value or response field for race or color. The offline check of Requirement 12.4 SHALL cover the header prompt and the header schema.
17. WHEN a Lookup of 2 Matched_Pages over 43 uncached Pages runs against mocked model responses at the token counts of the cost scenario plus one header call per Matched_Page, THE Page_Scanner and THE Household_Reader SHALL record an estimated total cost of at most $0.15 for that Lookup in the Spend_Ledger (Requirement 11.8).
18. WHEN a Suppression_List header entry names the ED ID and Page image file name of a Matched_Page, THE Household_Reader SHALL return `header: null` on every segment of that Page in every response, including responses served from the Reader_Cache, and no header field value anywhere in the response. The Page's Person_Records and line statuses SHALL be unaffected, except for the lines that person entries suppress under Requirement 9.6. A person entry SHALL NOT hide the header, and a header entry SHALL NOT hide any person. The `header_crop_url` stays on the segment and returns HTTP 404 under criterion 19.
19. IF the ED and Page image file name of a Header_Crop request match a header entry on the Suppression_List, THEN THE Header_Crop route SHALL return HTTP 404 and SHALL make no S3 request, in the same way as for a Page that is not in the Page_Index (criterion 14).
