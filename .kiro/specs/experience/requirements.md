# Requirements Document

## Introduction

This feature is the whole user-facing interface of The Previous Occupants: a modern microfilm reader for one address. A visitor types a Manhattan or Boston address. The Web_App asks the district resolver (`POST /api/resolve`, spec `district-resolver`) for the 1950 enumeration districts, drives the page reader (`/api/reader/lookup`, `/scan`, `/read`, spec `page-reader`) through its short requests, shows the real address-column strips of the pages while they are read, and then presents the household(s) as a typeset record. Each person sits beside the handwritten line they were read from.

The art direction is owner-approved in `docs/design-direction.md` ("The house remembers"). Fonts and Design_Tokens come from `.kiro/steering/design-system.md` and `docs/design-direction.md`. The static preview `docs/design-preview/index.html` (live test #2: 74 E 7th St, ED 31-533, sheet 7) is used only for the record layout, the type scale and the copy tone. Where these sources and the coordinator decisions of 25 Nov 2026 differ, the coordinator decisions win. Conflicts found while writing this document are listed at the end of the spec summary given to the coordinator, not resolved silently.

The feature has these parts:

1. **Screens**: Home (the question), Reading (the reels), Record, Not_Found_Answer and Partial_Answer (**Amended 25 Nov 2026 (zero-choice lookup)**: these replace Choose a district in the search flow, Requirements 36 to 41), Couldn't place it, two Exhibition_Pages (West End, San Juan Hill), How it works and Removal request, plus a Share_Card image per record.
2. **Address suggestions**: a local, prebuilt Suggestion_Index and an ARIA combobox. No third-party service sees what a visitor types.
3. **New image routes**: the Strip route (reel images), the Page_Image route (full-page viewer) and the Share_Card route. None makes a model call.
4. **Map data**: a Map_Builder script that prebuilds compact per-district street files from Census TIGER for the Then_And_Now_Map.
5. **Removal requests**: a form, a `POST /api/removal` route that stores requests in the existing KV store with a rate limit and a 90-day expiry, and an owner-side listing script. Approved removals go into the existing Suppression_List as ED, file and line only.
6. **Fixture_Mode**: recorded data for development and tests with no network and no model call, refused in production.
7. **Quality gates**: component tests, Playwright end-to-end tests with axe, screenshots for visual review, a JavaScript budget check and a Lighthouse check.

The existing APIs are used as they are, with two approved reader changes:

- Two additive fields in the page-reader result (Requirement 9): the Written_Unit of each line and the Geometry_Source of each segment. The record cannot group households by apartment, or know where the page's geometry came from on a line with no person, without them. The change is additive only: no existing field, type or status code changes meaning, and every existing page-reader test keeps passing.
- A per-client limit on New_Lookups at `POST /api/reader/lookup` (Requirement 29), so that the `rate_limited` state is reachable from real traffic.

Product rules that shape this feature (steering `evidence-and-privacy.md`, `design-system.md`):

- No person is shown without their ED, page image and line number, and the handwritten evidence is one gesture away.
- Names, ages and occupations are shown as written. Uncertain readings are shown as uncertain.
- "We couldn't place this address" is better than a wrong family.
- Race is never extracted, stored, displayed or filtered as text. It may appear only inside the original page image in the full-page viewer.
- Every record has a "report an error / request removal" link, and removals suppress the person.
- Erased neighborhoods are presented plainly and respectfully, with no effects.
- Secrets stay in environment variables. No paid API call runs in tests, hooks, CI or Fixture_Mode.

Out of scope: the MCP server, the paid Showcase_Preread, deployment, user accounts, any city other than Manhattan and Boston, a "browse this district's pages" control, and any change to resolver or reader logic beyond the additive fields of Requirement 9 and the New_Lookup limit of Requirement 29.

**Amended 25 Nov 2026 (zero-choice lookup).** Owner's rule: "You can't expect people to select these options. The user should just input the address; we take care of everything. We also have to deal with addresses that have the same street name in different neighborhoods." A visitor types an address and gets one answer. The Web_App never asks the visitor to choose a district or a neighbourhood and never stops at a list of options. This spec consumes the upstream changes already specified in district-resolver Requirements 22 to 27 (`multi_place`, Place_Labels, Street_Place_Index, `street_position` Candidates for erased addresses, the three remaining `not_placed` cases) and page-reader Requirements 23 to 28 (scan every candidate in Scan_Order, 200-page and 250-call caps, `partial`, Search_Report, Nearby_Households, Absence_Reasons). It makes no further resolver or reader logic change. Incidents that motivated the rule: `15 Kenwood St, Boston` ended on "Choose a district · 29 pages couldn't be checked" after the 40-page cap, and `200 W 63rd St` ended on `not_placed` "matches too many 1950 districts".

## Glossary

Terms from the existing specs keep their meaning: ED, Covered_City, Resolve_Response, Status, Candidate, Side, Boundary_Text, Street_Key, Street_Normalizer, Alias_Table, Vanished_Address, Map_Picker_Fallback, Lookup, Lookup_Id, Lookup_Request, Lookup_Outcome, Page, Page_Index, Callback_Sheet, Address_Crop, Line_Crop, Line_Crop route, Header_Crop, Header_Crop route, Page_Header, Header_Reading, Page_Scan, Scan_Entry, Line_Match, Match_Strength, Written_Street, Street_Basis, Effective_Street, Line_Band, Page_Geometry, Geometry_Source, Geometry_Version, Person_Record, Legibility, Evidence, Reader_Cache, Suppression_List, Report_Link, Daily_Budget, Lookup_Caps, Street_Match, Street_Similarity, Street_Snap, Showcase_EDs, NYC_Boston_Recording. **Amended 25 Nov 2026 (zero-choice lookup):** also Place, Place_ID, Place_Label, Street_Place_Index, Street_Cluster, Scan_Order, Position_Estimate, Erased_Address (district-resolver), and Search_Report, Nearby_Household, Absence_Reason, Address_Line, Blank_Address_Line, Numeric_Value, Unread_Cause (page-reader), with the meanings given there.

- **Web_App**: The Next.js 16 App Router application in `app/`, with React 19 and TypeScript, styled with CSS Modules and CSS custom-property tokens.
- **Design_Tokens**: The nine colour custom properties of `.kiro/steering/design-system.md` (`--ink`, `--paper`, `--paper-2`, `--sepia`, `--smoke`, `--lamp`, `--lamp-soft`, `--oxblood`, `--rule`), plus the easing `cubic-bezier(.2,.7,.1,1)`.
- **Display_Font**, **Text_Font**, **Data_Font**: Instrument Serif, Inter Tight and IBM Plex Mono, self-hosted through `next/font/google`.
- **Reading_Room**: The dark surface (`--ink` ground, lamp vignette) used by Home and the Reading screen.
- **Record_Surface**: The paper surface (`--paper` ground, grain) used by the Record, Choose a district, Couldn't place it, Exhibition_Pages, How it works and Removal request screens.
- **Home**: The screen at `/` with the question "Who lived here before you?", the Address_Form, two Try_Chips and the two Exhibition_Page doors.
- **Address_Form**: The form on Home with a street-address field (the Suggestion_Combobox), a city-or-neighborhood field and a submit button labelled "Read 1950".
- **Try_Chip**: A button on Home that fills the Address_Form with a fixed example: `74 E 7th St, Manhattan` or `200 Bremen St, East Boston`.
- **Coverage_Aliases**: The accepted place names and ZIP ranges of each Covered_City in `data/ref/coverage.json`.
- **Suggestion_Builder**: The offline TypeScript script that builds the Suggestion_Index from committed data, reusing the existing Street_Normalizer (`app/src/lib/resolver/streetKey.ts`), Street_Match and Street_Similarity (`app/src/lib/reader/streets.ts`).
- **Suggestion_Index**: The committed static file the browser loads to produce address suggestions. It holds street names per Covered_City, alias pairs and the Vanished_Street flags.
- **Current_Street**: A street name of a Covered_City in the Street_Name_List (`data/ref/street_names.json` `cities`), or the `new` name of an Alias_Table entry.
- **Street_1950_Name**: A street name that appears as a Side of an ED of a Covered_City in the committed district outlines (`app/data/manhattan.geojson`, `app/data/boston.geojson`).
- **Mentioning_Districts**: For one Street_1950_Name, the EDs whose Sides name it.
- **Vanished_Street**: A Street_1950_Name of a Covered_City for which no TIGER street edge whose name has the same Street_Key lies within 150 m of the Outline of any of its Mentioning_Districts (tested on the Map_Tiles of those districts), and which is not a Typo_Name. **[Amended by nyc-map, Requirement 33.6]** On the Map_App a Vanished_Street is drawn as a Vanished_Segment with its Vanished_Label (nyc-map Requirement 8).
- **Typo_Name**: A Street_1950_Name that is not a Current_Street and whose Street_Similarity to some Current_Street of the same city, or to an Alias_Table name of that city, reaches the Street_Snap threshold, and whose Street_Key core contains no digit. A Street_1950_Name whose core contains a digit is a Typo_Name only when it Street_Matches a Current_Street after the ordinal-suffix rule. Example: `Amsterdan Ave` (Current_Street `Amsterdam Ave`).
- **Undecided_Street**: A Street_1950_Name that is neither a Current_Street nor a Typo_Name and whose Mentioning_Districts all have a null Outline, so that the Vanished_Street test cannot be run.
- **Vanished_Label**: The text `1950 street · no longer on the map`.
- **Suggestion**: One option of the Suggestion_Combobox: the typed house number (if any), a street name and either the Covered_City name or, when the street has 2 or more Places, its Place_Label, optionally with the Vanished_Label. A Suggestion with a Place_Label carries that Place_ID. **Amended 25 Nov 2026 (zero-choice lookup).**
- **Suggestion_Combobox**: The street-address field of the Address_Form with its listbox of Suggestions, built to the WAI-ARIA 1.2 combobox pattern.
- **Lookup_Orchestrator**: The client-side module that calls `/api/resolve`, then `/api/reader/lookup`, `/api/reader/scan` and `/api/reader/read` in sequence, and holds the state of one search.
- **Search**: One run of the Lookup_Orchestrator for one address, from submit to a final screen or a cancel.
- **Reading_Screen**: The screen shown during a Search: the Ledger_Line, the Reel and a cancel control.
- **Ledger_Line**: The status line of the Reading_Screen. It states only facts returned by the APIs or measured in the browser: the current ED, its position among the candidate EDs, the pages read and the page total of the current ED, the pages read and the page total of the whole Lookup, the Place_Label of the current ED when present, the Boundary_Text Sides of the current ED's Candidate, and the Duration_Estimate. **Amended 25 Nov 2026 (zero-choice lookup).**
- **Reel**: The horizontally moving row of Strip_Images of the Pages of the current ED on the Reading_Screen.
- **Strip_Image**: A small grayscale JPEG of the Address_Crop box of one Page, served by the Strip route.
- **Strip route**: The new route handler `GET /api/reader/strip/<ed>/<file>` that returns a Strip_Image. It makes no model call.
- **Record_Page**: The Record screen of one address at its Record_URL.
- **Record_URL**: The stable, shareable URL of a Record_Page, built from the Covered_City and the address as submitted, for example `/record/manhattan/74-e-7th-st`.
- **Household_Group**: The persons of one Line_Match whose lines share one Written_Unit run: a group starts at a line with a non-empty Written_Unit and continues to the line before the next line with a non-empty Written_Unit. Lines before the first written unit form one group labelled "unit not written".
- **Written_Unit**: The `unit` of a line's Scan_Entry after the reader's Unit_Split and Apartment_Rule, exactly as stored, or the empty string. Added to the result by Requirement 9.
- **Person_Row**: The display of one PersonOut on the Record_Page: the typeset fields and its Evidence_Figure.
- **Evidence_Figure**: The evidence image beside a Person_Row: the Line_Crop when the Evidence's Geometry_Source is `detected`, or the Name_Side_Thumbnail when it is `calibrated`.
- **Name_Side_Thumbnail**: A small image of the whole page height and the name side of the page only (x 0% to 52.5% of the page width), served by the Page_Image route with size `thumb`.
- **Calibrated_Caption**: The caption `Sheet S · line N (line numbers are printed in the left margin)`, where S is the Header_Reading `sheet_number` as written, or `image I` (the Evidence `image_index`) when the sheet number is null.
- **Page_Viewer**: The full-page viewer dialog with custom pan and zoom.
- **Page_Image route**: The new route handler `GET /api/reader/page/<ed>/<file>?size=<thumb|preview|full>` that returns a JPEG of a whole Page (or, for `thumb`, its name side) with Suppression_Masks applied. It makes no model call.
- **Suppression_Mask**: An opaque `--paper-2` rectangle painted over the full page width of the Line_Band of a suppressed line on a Page whose Geometry_Source is `detected`, or over the Header_Crop box of a suppressed header, in every image the Web_App's routes derive from a Page.
- **Withheld_Page**: A Page that has at least one line on the Suppression_List and whose Page_Geometry has Geometry_Source `calibrated` or does not exist. The position of a mask is not reliable on such a Page, so the Web_App's routes serve no image derived from it, the Header_Crop included.
- **Withheld_Note**: The text "This page is withheld at the request of a person on it."
- **Line_Outline**: The rectangle drawn in the Page_Viewer at an Evidence's `line_box_pct`.
- **Name_Side_Limit**: The horizontal limit x ≤ 52.5% of the page width (the right edge of the Line_Crop). Every page-derived image except the Page_Viewer's `preview` and `full` images stays within it, so the race column is never shown outside the full page. Under the owner's rule that race appears only inside the original page image, the Line_Crop, the Strip_Image and the Name_Side_Thumbnail may include the race column's left part only as pixels of the original page image that the Record_Page shows beside its context. The Share_Card, which has no such context, uses the stricter Share_Crop_Limit. The limit is strict in pixels: the right edge of every such image's source box is at most `floor(W × 0.525)` for a page W pixels wide, at every width, the Line_Crop included (a Line_Band that ends at 52.5% is not rounded outward past it).
- **Callback_Note**: The note on a Record_Page that the enumerator recorded part of this address on a Callback_Sheet. It is shown only when a Line_Match segment lies on a Page whose Header_Reading `sheet_number` is a whole number of 71 or more.
- **No_Person_Lines**: The lines of a Line_Match segment that have no Person_Record and are not suppressed.
- **Then_And_Now_Map**: The SVG map on the Record_Page and, as the Searched_Districts_Map, on the Not_Found_Answer and the Partial_Answer: today's TIGER streets in an etched style, the 1950 district outline(s) and the address position. **Amended 25 Nov 2026 (zero-choice lookup):** it no longer appears on Choose a district.
- **Map_Builder**: The offline script that writes one Map_Tile file per ED from the TIGER files in `data/tiger/` and the committed outlines.
- **Map_Tile**: The committed static file of one ED: simplified, quantized street lines (with name and street class) inside the ED's Frame_Box.
- **Frame_Box**: The map view of one district in its neighbourhood: the Outline's bounding box grown about its centre to at least 500 m across, or to 1.6 times its size when that is larger (each way), and never less than 150 m beyond the Outline on a side (the Vanished_Street test reads streets up to 150 m out), and then widened on its short side so that height/width is between 0.6 and 1.2. The Map_Builder clips each Map_Tile to it and the Then_And_Now_Map frames its view on it, with the same rule.
- **Street_Label**: A TIGER street name set along its street on the Then_And_Now_Map, in IBM Plex Mono small caps in `--sepia`. **[Amended by nyc-map, Requirement 33.6]** On the Map_App a Street_Label is drawn by the map engine from the Map_Glyphs in the Data_Font, under its 1950 name (nyc-map Requirement 7.3).
- **Vanished_Segment**: The `map_position` segment of a Resolve_Response whose `address_exists_today` is false, drawn dashed in `--oxblood`.
- **Vanished_Address_Label**: The label "not on today's map" in `--oxblood`, shown for an address whose Resolve_Response `address_exists_today` is false, with or without a Vanished_Segment.
- **District_Picker**: **Retired from the search flow 25 Nov 2026 (zero-choice lookup).** Formerly the Choose a district screen: 2 to 4 Candidates on the Then_And_Now_Map, each with its Boundary_Text Sides and actions. Its map drawing survives only as the non-interactive Searched_Districts_Map (Requirement 41).
- **Not_Placed_Screen**: The Couldn't place it screen.
- **Search_Flow**: **[Added 25 Nov 2026 (zero-choice lookup)]** Every screen and state from the submit of the Address_Form to the final screen of a Search: Reading_Screen, Record_Page reached by a Search, Not_Found_Answer, Partial_Answer, Not_Placed_Screen, the not covered screen, each Service_State and the Offline demo screen.
- **Choice_Control**: **[Added 25 Nov 2026 (zero-choice lookup)]** Any control that asks the visitor to pick one of several districts, Places, matches or Candidates before the Search can give its answer: a list of buttons or links per district or Place, a radio group, a select, a selectable map outline, or text that asks the visitor to pick or choose. The cancel control, the Report_Link, the Page_Viewer openers, the Partial_Retry button and links to other pages are not Choice_Controls. **[Amended by nyc-map, Requirement 33.1, 33.4, 33.5, 33.7]** The Map_Controls, the Card_Actions, the Layers_Control checkboxes, the Landmarks_In_View links and the Share button with its link field are not Choice_Controls.
- **Not_Found_Answer**: **[Added 25 Nov 2026 (zero-choice lookup)]** The final screen of a Search whose Lookup_Outcome is `not_found`: one lead sentence, the Pages_Read_List, the Nearby_Households with their Evidence, the Absence_Reason lines and the Searched_Districts_Map.
- **Partial_Answer**: **[Added 25 Nov 2026 (zero-choice lookup)]** The final screen of a Search whose Lookup_Outcome is `partial`: one lead sentence, the counts of pages read and unread per Unread_Cause, the Pages_Read_List, the Nearby_Households read so far and the Partial_Retry button.
- **Pages_Read_List**: **[Added 25 Nov 2026 (zero-choice lookup)]** The part of the Not_Found_Answer and the Partial_Answer that lists, per candidate ED in Scan_Order, the ED ID, its Place_Label when present, the pages read out of its page total, and the image numbers of the pages read.
- **Partial_Retry**: **[Added 25 Nov 2026 (zero-choice lookup)]** The one button of the Partial_Answer, shown when the Search_Report `retry` is `same_search`. It starts a new Search for the same address, city and Place_ID, which reuses every cached Page_Scan and reads only the unread pages.
- **Also_Checked_Line**: **[Added 25 Nov 2026 (zero-choice lookup)]** One sentence on the Record_Page or the Not_Found_Answer of a Search whose Resolve_Response Status was `multi_place`, naming the other Places of the street and whether their pages were read.
- **Searched_Districts_Map**: **[Added 25 Nov 2026 (zero-choice lookup)]** A Then_And_Now_Map that draws, with no selectable element, the outlines of the candidate EDs of a Lookup, each labelled with its ED ID.
- **Lookup_Page_Count**: **[Added 25 Nov 2026 (zero-choice lookup)]** The number of pages read so far in a Lookup: the sum of `scanned` over the `eds` of the latest `progress` the Lookup_Orchestrator received.
- **Duration_Estimate**: **[Added 25 Nov 2026 (zero-choice lookup)]** The remaining time the Ledger_Line states: the unread pages up to the page cap, times the measured seconds per page of this Search (time from sending the first scan request to the latest scan response, divided by the Lookup_Page_Count read in that time).
- **Non_Street_Rules**: **[Added 25 Nov 2026 (zero-choice lookup)]** The one committed list of patterns, shared by the Suggestion_Builder and the Exhibition_Page Street_Index, that identifies names that are not streets a household lived on (Requirement 3.14 to 3.17).
- **Service_State**: One of the designed non-result states: `budget_exhausted`, `rate_limited`, `reader_unavailable`, `source_unavailable`, `geocoder_unavailable`, `network_error`.
- **Share_Crop_Limit**: The horizontal limit x ≤ 36% of the page width, applied to the Share_Card's page crop only. The card travels without its context, so its crop shows the address, name and relationship columns and ends before the race column. The limit is strict in pixels: the right edge of the crop's source box is at most `floor(W × 0.36)` at every width W. It lies inside the Name_Side_Limit.
- **Share_Card**: The 1200 × 630 Open Graph image of a Record_URL, produced with `next/og`.
- **Share_Card route**: The route that renders the Share_Card. It makes no model call, starts no Lookup and makes no network geocoding request; it reads only the Reader_Cache, the Suppression_List and the resolver's Geocode_Cache, and fetches at most one page image from the NARA S3 source.
- **Exhibition_Page**: One of the two pages `/erased/west-end` and `/erased/san-juan-hill`.
- **Exhibition_Text**: The cited page text and footnotes of `docs/content/erased-neighborhoods.md` for one Exhibition_Page.
- **Slum_Label_Sentence**: The sentence of the San Juan Hill Exhibition_Text "In the 1940s the New York City Housing Authority labelled it a slum." with its footnote markers. It is an attributed statement: it names the Housing Authority as the source of the label, contains no quotation marks and no quoted wording, and the page never uses the word in its own voice.
- **Content_Flags**: A committed content file that the Exhibition_Pages read at build time. It holds the flag `slum_label_verified`, which is `true` only when the coordinator has verified the Slum_Label_Sentence. The coordinator verified it on 24 Nov 2026 (secondary sources agree on the attribution, no primary document was found, so the sentence quotes none), and the committed value is `true`. The flag stays so that the sentence can be withdrawn by changing one value.
- **Street_Index**: The list on an Exhibition_Page of the streets named in the Boundary_Text of that neighborhood's Showcase_EDs and, under each street, the 1950 house numbers found in cached Page_Scans of those EDs.
- **How_It_Works_Page**: The page `/how-it-works`.
- **Baseline_Files**: The committed measured results in `tests/baselines/` of the resolver Evaluation_Harness and the Reader_Harness.
- **Removal_Form**: The form at the Report_Link path `/report`.
- **Removal_Request**: One stored submission of the Removal_Form. Every Removal_Request, including its optional contact field, expires 90 days after it was created.
- **Removal_Route**: The new route handler `POST /api/removal`.
- **Removal_List_Script**: The owner-side offline script that lists stored Removal_Requests and prints Suppression_List entries for approved ones.
- **Client_Key**: An HMAC-SHA-256 of the client IP address keyed with the secret environment variable `REMOVAL_HASH_SECRET`, used only for the rate limits of the Removal_Route and of New_Lookups.
- **Cache_Served_Lookup**: A Lookup that the page reader can complete from the Reader_Cache with no model call, as determined when `POST /api/reader/lookup` is received.
- **New_Lookup**: A Lookup that is not a Cache_Served_Lookup.
- **Fixture_Mode**: The mode enabled by the environment variable `READER_FIXTURES=1`, in which `/api/resolve`, the reader routes and the Web_App's new routes serve Fixture_Data with no network access and no model call.
- **Fixture_Data**: The committed recordings Fixture_Mode serves: the NYC_Boston_Recording, the Household_Fixture, the Header_Fixture, the Fixture_Page_Images, the resolver's committed Geocode_Cache (`tests/fixtures/geocode_cache.json`) and the Fixture_Scenarios.
- **Household_Fixture**: The committed Household_Reading of ED 31-533 sheet 7 (file `43290879-New_York-009353-0008.jpg`), lines 1 to 10, transcribed from `docs/design-preview/index.html` (live test #2), with a `source` field stating that origin and that it is not an Answer_Key.
- **Header_Fixture**: The committed Header_Reading of the same Page: `date_started` `April 27`, `sheet_number` `7`, `enumerator_name` `Sidney Kluger`, from the same source.
- **Fixture_Page_Images**: At most 2 committed page images under `app/tests/fixtures/ui/pages/`: ED 31-533 sheet 7 (`43290879-New_York-009353-0008.jpg`) and the Boston NYC_Boston_Key page (ED 15-1029 image 10, `43290879-Massachusetts-170358-0011.jpg`), each re-encoded from the NARA original to 2,400 px wide at JPEG quality about 80 and at most 1.5 MB. Fixture_Mode reads page images only from these files.
- **Fixture_Scenario**: A committed, documented entry that makes one screen or state reachable in Fixture_Mode by a fixed address, for example `found`, `found_unconfirmed`, `partial`, `not_found`, `not_placed`, `not_covered`, `multi_place`, each Service_State and the address that no longer exists. **Amended 25 Nov 2026 (zero-choice lookup):** `incomplete`, `needs_disambiguation` and "`not_found` with 2 to 4 Candidates" are retired.
- **Component_Tests**: The vitest and `@testing-library/react` tests of the Web_App, run by `npm --prefix app run test -- --run`.
- **E2E_Suite**: The Playwright (Chromium only) and `@axe-core/playwright` tests run against `next build && next start` in Fixture_Mode, started by a separate script `scripts/e2e.sh`.
- **Screenshot_Set**: The PNG files the E2E_Suite writes to `tests/results/tmp/ui/`, one per screen and state at each Viewport.
- **Viewport**: 390 × 844 (mobile) or 1440 × 900 (desktop).
- **Budget_Check**: The script that measures the gzipped first-load JavaScript of Home and of the Record_Page from the production build output.
- **Lighthouse_Check**: The script that runs Lighthouse (mobile preset) on Home and on the Record_Page of the `found` Fixture_Scenario in Fixture_Mode and saves the reports to `tests/results/tmp/lighthouse/`.
- **Regression_Check**: The existing script `scripts/regression-check.sh`. It sets `PROPERTY_QUICK=1`.
- **Lamp_Vignette**: The radial lamp glow painted on the Reading_Room surface behind Home and the Reading_Screen.
- **Door_Card**: One of the two Exhibition_Page doors on Home (Requirement 18.9).
- **Home_Print**: The photographic-print image of the printed header band of the Fixture_Page_Image ED 31-533 sheet 7 (`app/tests/fixtures/ui/pages/43290879-New_York-009353-0008.jpg`), shown on Home at a viewport width of 1100 px or more.
- **Print_Builder**: The small deterministic `sharp` script that crops the Home_Print from the Fixture_Page_Image and writes its AVIF and WebP files to `app/public/home/`.
- **Print_Crop_Box**: The source box of the Home_Print in the Fixture_Page_Image, in pixels, committed as constants of the Print_Builder.
- **Print_Caption**: The text "Population Schedule, Form P1 · District 31-533, sheet 7 · April 27, 1950".
- **Cached_Record_Source**: The data the Web_App's server may read to build a Server_Rendered_Record: the offline resolver data, the resolver's Geocode_Cache, the Reader_Cache, the Suppression_List and the Suppression-masked page images those caches already hold (in Fixture_Mode, the Fixture_Data).
- **Server_Rendered_Record**: A Record_Page whose final state (heading, facts list, Header_Crop, Household_Groups with Evidence_Figures, Then_And_Now_Map and Report_Link) is rendered on the server from the Cached_Record_Source, with no Reading_Screen, no Reel and no client-side Lookup.
- **Luminance_Step**: The absolute difference in luma (0 to 255, Rec. 709 weights) between two vertically neighbouring pixel rows of a sampled pixel column of a page screenshot.
- **Direct_Load**: The first navigation of a browser tab to a Record_URL, before any client action.

## Requirements

### Requirement 1: Visual system and app shell

> **Amended by nyc-map** (nyc-map Requirement 33.1): 1.3: the Map_App Panel is a dark surface for search and record. 1.5 and 1.6: `--oxblood` marks the Vanished_Segment and Vanished_Label on the map; `--lamp` is used for the Pin, its halo, the Lamp_Glow, the District_Overlays and the Year_Switch underline. 1.7: the footer credits sit at the Panel foot.

**User Story:** As a visitor, I want every screen to look and behave as one finished product, so that I trust what it shows me.

#### Acceptance Criteria

1. THE Web_App SHALL define the Design_Tokens as CSS custom properties with the values of `.kiro/steering/design-system.md` and SHALL use no other colour value in its stylesheets and SVGs, except inside page-derived images and except transparent or darkened mixes of the Design_Tokens (for the Home_Print's shadow and the Lamp_Vignette).
2. THE Web_App SHALL load the Display_Font, Text_Font and Data_Font through `next/font/google` and SHALL make no request to a font host at runtime.
3. THE Web_App SHALL render Home and the Reading_Screen on the Reading_Room surface and every other screen on the Record_Surface.
4. THE Web_App SHALL render the paper grain as an inline SVG `feTurbulence` texture at an opacity between 3% and 5%, with no image download.
5. THE Web_App SHALL use `--oxblood` only for the Vanished_Label, the Vanished_Segment, the Vanished_Address_Label and the Exhibition_Page doors and headings.
6. THE Web_App SHALL use `--lamp` only for focus indicators, the current strip and the in-flight ticks of the Reel, the Line_Outline, the 1950 district outline and the primary submit button.
7. THE Web_App SHALL show a footer on every screen with the data credits (U.S. National Archives 1950 census population schedules via AWS Open Data; U.S. Census Bureau TIGER/Line 2024), a "Built with Kiro" credit and a link to the Report_Link.
8. THE Web_App SHALL contain no ghost, skull, cobweb or other Halloween imagery and no decorative font other than the Display_Font.

### Requirement 2: Home and the address form

> **Amended by nyc-map** (nyc-map Requirement 33.1): Home at `/` is replaced by Map_Home (nyc-map Requirements 12 to 16).

**User Story:** As a visitor, I want one clear question and one field, so that I can start with my own address in seconds.

#### Acceptance Criteria

1. THE Home SHALL show the heading "Who lived here before you?" in the Display_Font as its single focal point, the Address_Form, the two Try_Chips and links to both Exhibition_Pages and the How_It_Works_Page.
2. WHEN a visitor activates a Try_Chip, THE Address_Form SHALL fill the street-address field and the city-or-neighborhood field with the Try_Chip's example and SHALL move focus to the submit button.
3. THE Address_Form SHALL accept in the city-or-neighborhood field any Coverage_Alias of a Covered_City (case-insensitive) or a five-digit ZIP code.
4. WHEN the visitor submits the Address_Form with an empty street-address field, THE Address_Form SHALL show an inline error on that field, linked with `aria-describedby`, and SHALL start no Search.
5. WHEN the visitor submits the Address_Form with an empty city-or-neighborhood field and the Suggestion selected in the street-address field names a Covered_City, THE Address_Form SHALL use that Covered_City.
6. WHEN the visitor submits a valid Address_Form, THE Lookup_Orchestrator SHALL start a Search with a Resolve_Request whose `address` is the street-address text, whose `city` is the city text when the city text is not a ZIP code, and whose `zip` is the city text when it is a ZIP code.
7. THE Home SHALL cycle the street-address field placeholder through the two Try_Chip examples at most once every 4 seconds, and SHALL show a fixed placeholder when `prefers-reduced-motion: reduce` is set.
8. WHILE a Search is running, THE Home SHALL collapse its eyebrow, heading, intro paragraph and Home_Print (height and opacity, 400 ms, the Design_Tokens easing; instantly when `prefers-reduced-motion: reduce` is set) and SHALL make the collapsed block inert; WHEN the Search ends without a record or is cancelled, THE Home SHALL show them again. THE Home SHALL keep the Address_Form's field values and focus unchanged throughout: the form state is not moved out of the Address_Form.

### Requirement 3: Build the suggestion index

**User Story:** As the owner, I want a small local index of today's streets and the 1950 streets that are gone, so that suggestions are free, private and honest about vanished streets.

#### Acceptance Criteria

1. THE Suggestion_Builder SHALL read only committed files: `data/ref/street_names.json`, `data/ref/aliases.json`, the committed district outlines and the Map_Tiles, and SHALL make no network request.
2. THE Suggestion_Builder SHALL compute every Street_Key with the existing Street_Normalizer and every similarity with the existing Street_Similarity and Street_Match code, and SHALL contain no street normalizer or similarity function of its own.
3. THE Suggestion_Builder SHALL include every Current_Street of each Covered_City in the Suggestion_Index.
4. THE Suggestion_Builder SHALL include every Alias_Table pair of each Covered_City in the Suggestion_Index, so that a query that matches either name of a pair returns the Current_Street with the other name shown as "also" text.
5. THE Suggestion_Builder SHALL compute the Vanished_Street flag per Covered_City from the Mentioning_Districts and the TIGER edge geometry, and SHALL ignore the `in_1950_only` list of `data/ref/street_names.json`.
6. THE Suggestion_Builder SHALL include every Vanished_Street in the Suggestion_Index with the Vanished_Street flag set.
7. THE Suggestion_Builder SHALL exclude every Typo_Name from the Suggestion_Index.
8. THE Suggestion_Builder SHALL include every Undecided_Street in the Suggestion_Index without the Vanished_Street flag and SHALL list each Undecided_Street in its build report.
9. WHEN a Street_1950_Name Street_Matches a Current_Street of the same city, THE Suggestion_Builder SHALL include it only as that Current_Street, without the Vanished_Street flag.
10. WHEN the Suggestion_Builder finishes, THE Suggestion_Builder SHALL write a build report to `tests/results/tmp/` listing, per city, the counts of Current_Streets, alias pairs, Vanished_Streets, Typo_Names and Undecided_Streets, and the name of every Vanished_Street, Typo_Name and Undecided_Street.
11. THE Suggestion_Builder SHALL write a Suggestion_Index whose gzip-compressed size is at most 250 KB, and SHALL exit with a non-zero status and write no file when the limit is exceeded.
12. FOR ALL runs on the same inputs, THE Suggestion_Builder SHALL produce a byte-identical Suggestion_Index.
13. WHEN the Suggestion_Builder runs on the committed inputs, THE Suggestion_Index SHALL not contain `Amsterdan Ave` as a Suggestion street and SHALL flag as Vanished_Street every name of `data/ref/west_end_streets.json` with kind `street` that meets the Vanished_Street definition, and the build report SHALL list each West End street name with its outcome.
14. **[Added 25 Nov 2026 (zero-choice lookup)]** THE Suggestion_Builder SHALL read the committed Street_Place_Index (district-resolver Requirement 22.5) and, for every street with 2 or more Places, SHALL write one Suggestion_Index entry per Place holding the street display name, the Place_ID and the Place_Label, in Place_ID order.
15. **[Added 25 Nov 2026 (zero-choice lookup)]** THE Suggestion_Builder SHALL exclude from the Suggestion_Index every name, whether Current_Street, Alias_Table name, Street_1950_Name or Street_Place_Index name, for which the Non_Street_Rules give a reason, and SHALL list each excluded name with its reason in the build report.
16. **[Added 25 Nov 2026 (zero-choice lookup)]** THE Non_Street_Rules SHALL give a reason for a name, trimmed of leading and trailing whitespace, that matches any of: the existing rules `water`, `limits`, `boundary`, `greenway`, `extended`, `bracket`, `illegible`, `joined` and `interstate`; `feature_code` `^[A-Z][0-9]{2,4}$`, case-sensitive (`N071`, `N113`); `numbered_road` `^Rd\s+([0-9]{1,3}|[A-Z])(\s+[NSEW])?$`, case-sensitive (`Rd 3`, `Rd 7 N`, `Rd O`); `route_number` `^(State|US)\s+(Rte|Hwy)\s+[0-9]+[A-Za-z]?(\s+Alt)?$`, case-insensitive (`State Rte 1a`, `US Rte 9`); `code_pair` `^[0-9]+[A-Za-z]{1,3}\s+[0-9]+$` (`23Ne 2`); `unnamed` `^Unnamed\b`, case-insensitive; and `hov_lane` `\bHov\s+Lane$`, case-insensitive. THE Non_Street_Rules SHALL give no reason for a name made of one capital letter, a space and a street type (`A St`, `K Rd`, `N St`), for `F D R Dr`, or for a numbered street with a direction (`W 59 St`, `W 182 St`).
17. **[Added 25 Nov 2026 (zero-choice lookup)]** WHEN the Suggestion_Builder runs on the committed inputs, THE Suggestion_Index SHALL contain no name that matches `^[A-Z][0-9]{2,4}$` (the committed `data/ref/street_names.json` holds 20 such Boston names, `N071` to `N447`), and no `23Ne 2`, `Rd O`, `Rd 7 N`, `State Rte 1a` or `Unnamed Rd- South Pt`, and SHALL still contain `A St`, `K St`, `N St`, `F D R Dr` and `W 59 St`; a Component_Test SHALL check this.

### Requirement 4: Address suggestions as you type

> **Amended by nyc-map** (nyc-map Requirement 33.1): the Map_Search_Field offers Manhattan Suggestions only. Criteria 6.3 and 40.1 refer to this requirement as amended.

**User Story:** As a visitor, I want address suggestions like a maps search box, so that I can enter my address quickly and correctly, without my input leaving the page.

#### Acceptance Criteria

1. THE Suggestion_Combobox SHALL load the Suggestion_Index from the Web_App's own origin on first focus of the street-address field, and SHALL send no keystroke, query or address to any server while suggesting.
2. WHEN the visitor types in the street-address field, THE Suggestion_Combobox SHALL show at most 8 Suggestions for the current text.
3. WHEN the typed text begins with a house number (digits, optionally followed by one letter or `1/2`), THE Suggestion_Combobox SHALL show that house number, exactly as typed, at the start of every Suggestion.
4. THE Suggestion_Combobox SHALL match ordinal and plain numbers as equal (`7th` and `7`), street types and their abbreviations as equal (`St` and `Street`), `Mt` and `Mount` as equal, and SHALL match a query with no direction against streets with any direction (`7th St` returns `E 7th St` and `W 7th St` in Manhattan).
5. THE Suggestion_Combobox SHALL rank a Suggestion whose Street_Key equals the query's Street_Key before a Suggestion whose name starts with the query, and both before any other match.
6. WHERE a Suggestion's street has the Vanished_Street flag, THE Suggestion_Combobox SHALL show the Vanished_Label in `--oxblood` on a `--paper` or `--paper-2` surface next to that Suggestion.
7. THE Suggestion_Combobox SHALL implement the WAI-ARIA 1.2 combobox pattern: role `combobox` with `aria-expanded`, `aria-controls` and `aria-activedescendant`, a listbox of options, and a live region that announces the number of Suggestions.
8. WHILE the listbox is open, WHEN the visitor presses Arrow Down or Arrow Up, THE Suggestion_Combobox SHALL move the active option down or up, wrapping at the ends.
9. WHILE an option is active, WHEN the visitor presses Enter, THE Suggestion_Combobox SHALL fill the street-address field and the city-or-neighborhood field from that Suggestion (the Place_Label when the Suggestion has one, else the Covered_City name), keep the Suggestion's Place_ID for the Search, close the listbox and keep focus in the street-address field. **Amended 25 Nov 2026 (zero-choice lookup).**
10. WHILE the listbox is open, WHEN the visitor presses Escape, THE Suggestion_Combobox SHALL close the listbox and keep the typed text.
11. WHEN the Suggestion_Index cannot be loaded, THE Suggestion_Combobox SHALL behave as a plain text field and the Address_Form SHALL still submit.
12. THE Suggestion_Combobox SHALL return Suggestions within 50 ms of a keystroke at the 95th percentile, measured by the E2E_Suite over a committed list of at least 50 queries with 4× CPU throttling.
13. THE Suggestion_Combobox SHALL state no claim that the typed house number exists; the house number in a Suggestion is the visitor's input only.
14. **[Added 25 Nov 2026 (zero-choice lookup)]** WHERE a Suggestion has a Place_Label, THE Suggestion_Combobox SHALL show it as `<street> · <Place_Label>` (for example `15 Washington St · Brighton`), and SHALL show one Suggestion per Place of that street, ordered by Place_Label after the ranking of criterion 5.
15. **[Added 25 Nov 2026 (zero-choice lookup)]** WHEN the visitor changes the street-address field or the city-or-neighborhood field after a Suggestion filled them, THE Address_Form SHALL drop the kept Place_ID.
16. **[Added 25 Nov 2026 (zero-choice lookup)]** WHEN the visitor submits the Address_Form without having picked a Suggestion, THE Address_Form SHALL submit the typed address with no Place_ID, and THE Search SHALL run to an answer exactly as for a picked Suggestion.
17. WHILE the listbox is open and no option is active, WHEN the visitor presses Enter, THE Suggestion_Combobox SHALL close the listbox at once and let the form submit the typed text; typing again reopens it (amended 29 Nov 2026: on the live site the list stayed open over the panel when the answer was a Service_State, because focus stays in the field).

### Requirement 5: Orchestrate a search

**User Story:** As a visitor, I want the search to run step by step with honest progress, so that I see what is happening and nothing hangs.

#### Acceptance Criteria

1. WHEN a Search starts, THE Lookup_Orchestrator SHALL send one `POST /api/resolve` request and SHALL show the Reading_Screen.
2. WHEN the Resolve_Response Status is `confident`, `candidates` or `multi_place`, THE Lookup_Orchestrator SHALL send `POST /api/reader/lookup` with the house number and street parsed from the address, the Resolve_Response `city` and every top-level Candidate ED ID in the order returned (Scan_Order, 1 to 6), each tagged with the Place_ID of the Place it came from, or of the Resolve_Response `place` when the Status is not `multi_place`. **Amended 25 Nov 2026 (zero-choice lookup).**
3. WHEN a lookup or scan response holds a `next` batch, THE Lookup_Orchestrator SHALL send `POST /api/reader/scan` with exactly the Pages of that batch, and SHALL send at most one scan request at a time.
4. WHEN a scan response holds a `result` with a non-empty `read_plan`, THE Lookup_Orchestrator SHALL send `POST /api/reader/read` with up to 4 Pages of the read plan at a time until a read response has an empty `remaining` list.
5. WHEN a scan response holds a `result` and no `read_plan`, THE Lookup_Orchestrator SHALL end the Search with that result.
6. IF a reader or resolver request fails with a network error or HTTP 500, THEN THE Lookup_Orchestrator SHALL retry that request once after 2 seconds and, if the retry fails, SHALL end the Search in the `network_error` Service_State.
7. THE Lookup_Orchestrator SHALL send each request with a client timeout of 65 seconds.
8. WHEN the visitor activates the cancel control, THE Lookup_Orchestrator SHALL send no further request for that Search, SHALL ignore the response of any request in flight, and SHALL return to Home with the address and city still filled in.
9. WHEN a Search ends with Lookup_Outcome `found` or `found_unconfirmed`, THE Lookup_Orchestrator SHALL show the Record_Page and SHALL set the browser URL to the Record_URL without a full page load.
10. WHEN a visitor opens a Record_URL directly and the Web_App cannot build a Server_Rendered_Record for it (Requirement 33), THE Web_App SHALL render the address heading on the server and SHALL run a Search for that address with a compact progress indicator in place of the household section.
11. THE Lookup_Orchestrator SHALL keep all Search state in the browser tab and SHALL store no address, result or person value in `localStorage`, `sessionStorage`, cookies or analytics.
12. **[Added 25 Nov 2026 (zero-choice lookup)]** WHEN the visitor submits a Suggestion that carries a Place_ID, or opens a Record_URL that carries one, THE Lookup_Orchestrator SHALL send that Place_ID as the `place` field of `POST /api/resolve`.
13. **[Added 25 Nov 2026 (zero-choice lookup)]** WHEN a scan response holds a `result` with a non-empty `read_plan` and no Line_Match (the Nearby_Household pages of page-reader Requirement 25.6), THE Lookup_Orchestrator SHALL read those pages through criterion 4 before it shows the answer.
14. **[Added 25 Nov 2026 (zero-choice lookup)]** THE Lookup_Orchestrator SHALL move from the resolver response to the final screen with no visitor action other than the cancel control.

### Requirement 6: The reels

> **Amended by nyc-map** (nyc-map Requirement 33.1): 6.11: the Reel fits in the Panel or in the `half` Bottom_Sheet.

**User Story:** As a visitor, I want to watch the real census pages wind past while they are read, so that the wait feels like opening the archive.

#### Acceptance Criteria

1. WHILE the scan of an ED is in progress, THE Reading_Screen SHALL show a Reel of the Strip_Images of the Pages of that ED in image order.
2. THE Reel SHALL have one lamp at a fixed position at the Reel's horizontal centre. THE Strip_Image that is passing under the lamp (the current strip) SHALL be lit with the lamp glow, and every other Strip_Image SHALL be dimmed to about 45% brightness. WHILE a scan request is in flight, THE Reel SHALL mark each Strip_Image of a Page in that request with a small `--lamp` tick above its frame, and SHALL draw no lit border or glow on it for that reason.
3. THE Ledger_Line SHALL show the figures of Requirement 40.1 and the Sides of the current ED's Candidate joined by ` · `, and SHALL show no other figure. **Amended 25 Nov 2026 (zero-choice lookup).**
4. WHEN the Lookup moves to the next candidate ED, including an ED of the next Place in Scan_Order, THE Reading_Screen SHALL replace the Reel with that of the new ED and SHALL update the Ledger_Line, keeping the Lookup totals of Requirement 40.1 running across EDs. **Amended 25 Nov 2026 (zero-choice lookup).**
5. WHEN the scan finishes with at least one Line_Match, THE Reel SHALL stop and THE Ledger_Line SHALL state "Found · " followed by the house number and the number of matched lines.
6. WHEN a read response returns a person whose Evidence has Geometry_Source `detected`, THE Reading_Screen SHALL show that person's Line_Crop outlined in `--lamp` before the transition to the Record_Page.
7. THE Reading_Screen SHALL show a cancel control that is reachable by keyboard and has the accessible name "Cancel the search".
8. THE Reading_Screen SHALL provide a polite live region that announces each change of ED and the end of the scan, at most once every 5 seconds.
9. WHILE `prefers-reduced-motion: reduce` is set, THE Reel SHALL show the Strip_Images as a static stack with no lamp and no current strip, and with the Strip_Images of the Pages in flight marked by the tick only.
10. IF a Strip_Image cannot be loaded, THEN THE Reel SHALL show a blank strip of the same size in its place and continue.
11. WHILE a Search is running, at viewports of 1440 × 900 and 390 × 844 pixels, once the Home hero has collapsed (Requirement 2.8), THE Address_Form, the Ledger_Line and the whole Reel SHALL fit in the first viewport: the bottom edge of the Reel SHALL be at or above the viewport height. THE screenshot script SHALL fail when it is not, for the `reading` `scanning` and `found` states.

### Requirement 7: Strip route

**User Story:** As the owner, I want reel images that are small, cached forever and free, so that the reels cost nothing and load fast.

#### Acceptance Criteria

1. WHEN the Strip route receives an ED and file that are in the Page_Index, THE Strip route SHALL return HTTP 200 with an `image/jpeg` of the Address_Crop box of that Page in grayscale, at most 700 px high and at most 20 KB.
2. THE Strip route SHALL return images with `Cache-Control: public, max-age=31536000, immutable` and `X-Content-Type-Options: nosniff`.
3. IF the ED or file is not in the Page_Index, THEN THE Strip route SHALL return HTTP 404 `not_found` and SHALL make no S3 request.
4. IF the S3 fetch fails, takes more than 8 seconds, or the image cannot be decoded, THEN THE Strip route SHALL return HTTP 502 `source_unavailable` with `Cache-Control: no-store`.
5. THE Strip route SHALL make no model call and SHALL apply every Suppression_Mask of the Page that intersects the Address_Crop box.
6. FOR ALL Strip_Images, THE Strip route SHALL produce no pixel taken from beyond the Name_Side_Limit.
7. IF the Page is a Withheld_Page, THEN THE Strip route SHALL return HTTP 410 `withheld` with `Cache-Control: no-store`, serve no image and make no S3 request.

### Requirement 8: The record

> **Amended by nyc-map** (nyc-map Requirement 33.1): Manhattan records use the Record_Panel layout of nyc-map Requirement 18.

**User Story:** As a visitor, I want to see the people who lived at my address as a calm, typeset record with the original ink beside each name, so that I can trust and feel what I found.

#### Acceptance Criteria

1. THE Record_Page SHALL show the address as submitted as its heading, the Covered_City, and a facts list with the ED ID, the sheet number and line range of each Line_Match segment, and the Header_Reading `date_started` exactly as written.
2. WHERE a Header_Reading of a matched Page has a non-null `enumerator_name`, THE Record_Page SHALL show the Header_Crop from its `header_crop_url` with the caption "The enumerator signed the sheet:" followed by the name exactly as written.
3. WHEN a Header_Reading is null or a header was suppressed, THE Record_Page SHALL omit that header's date, name and Header_Crop and SHALL show the ED and image index in their place.
3a. WHERE a matched Page is a Withheld_Page, THE Record_Page SHALL show no Header_Crop for that Page and SHALL request none, but SHALL keep the header text: the Header_Reading `date_started` in the facts list and, when `enumerator_name` is non-null, "The enumerator signed the sheet:" followed by the name exactly as written, as text without the image (the enumerator's signature is an official's, not a person on the page). THE Header_Crop route SHALL return HTTP 410 `withheld` with `Cache-Control: no-store`, serve no image and make no S3 request for it.
4. THE Record_Page SHALL group the persons of each Line_Match into Household_Groups and SHALL label each group with its Written_Unit exactly as written.
5. THE Record_Page SHALL show for each Person_Row the surname and given name as `Surname, Given` in the Display_Font, and the relationship, age as written, birthplace, occupation and industry, each exactly as in the Person_Record, omitting empty fields.
6. WHERE a Person_Record has `surname_from_ditto` true, THE Record_Page SHALL show the note "surname from the ditto mark above" with that Person_Row.
7. WHERE a Person_Record has Legibility `unclear`, THE Record_Page SHALL show the note "uncertain reading, spelling as written" with that Person_Row.
8. WHERE a Person_Record has Legibility `illegible`, THE Record_Page SHALL show the name as "illegible" and SHALL show no guessed name.
9. THE Record_Page SHALL show no field that is not a Person_Record field, and SHALL show no race information as text.
10. IF a PersonOut has no Evidence or its Evidence lacks the ED, file or line, THEN THE Record_Page SHALL not render that person.
11. WHEN Person_Rows first appear, THE Record_Page SHALL fade each name in from 35% to 100% opacity over 400 to 600 ms with the Design_Tokens easing, staggered by at most 60 ms per row, and SHALL use no per-character typing effect.
12. WHERE a Line_Match has a `street_note`, THE Record_Page SHALL show that note above the match's households, and SHALL show the Written_Streets of the match exactly as written.
13. WHILE the Lookup_Outcome is `found_unconfirmed`, THE Record_Page SHALL show at the top the statement "We found house number N on these pages, but we couldn't confirm the street. Check the handwriting below." with N the house number.
14. WHERE a Line_Match segment has `suppressed_lines`, THE Record_Page SHALL state "N line(s) withheld on request" for that segment and SHALL show nothing else about those lines.
15. WHERE a Line_Match segment has No_Person_Lines, THE Record_Page SHALL list them as "No person recorded on line(s) …" and, only when the segment's Page has Geometry_Source `detected`, SHALL show their Line_Crops.
16. WHERE the Callback_Note condition holds, THE Record_Page SHALL show the Callback_Note "The enumerator came back for part of this address on a later sheet" with the sheet number of each such Page.
17. WHERE a summary sentence is shown, THE Record_Page SHALL build it only from counts in the result (persons, Household_Groups, Line_Matches, sheets) and from Header_Reading values as written.
18. THE Record_Page SHALL show the Report_Link on every Record_Page with the text "Report an error or request removal".
19. WHEN the Resolve_Response `address_exists_today` is false, THE Record_Page SHALL show the Vanished_Address_Label next to the address heading and the Resolve_Response message.
20. WHILE the Record_Page is rendered by the client flow, THE Record_Page SHALL reserve the space of the household section and of the facts list (`.meta`, by a minimum height) before the result arrives so that the arrival of the result moves no element above it. WHILE the Record_Page is a Server_Rendered_Record, THE Record_Page SHALL apply no such reserved minimum height and SHALL size the facts list and the household section to their content.

### Requirement 9: Additive reader result fields

**User Story:** As the builder, I want the reader result to carry the written unit of each line and the geometry source of each segment, so that the record can group households as written and show evidence honestly.

The coordinator approved this reader change on 25 Nov 2026. The change is additive only.

#### Acceptance Criteria

1. THE page reader result SHALL include in each SegmentOut a `units` list with one entry `{ line, unit }` per line of the segment that has a non-empty Written_Unit, with the unit exactly as stored after the Unit_Split and the Apartment_Rule.
2. THE page reader result SHALL include in each SegmentOut a `geometry_source` field equal to the Geometry_Source of the Page_Geometry cached for the segment's Page; WHEN no Page_Geometry is cached and a reading of the Page exists, it SHALL be `calibrated`; otherwise it SHALL be null.
3. THE page reader SHALL keep every existing field, type, meaning and status code of its responses unchanged, so that no existing field changes meaning.
4. WHEN the fields of this requirement are added, THE existing page-reader tests and the Reader_Harness baseline SHALL pass unchanged.
5. THE page reader SHALL omit `units` entries for suppressed lines.

### Requirement 10: Evidence beside each person

**User Story:** As a visitor, I want the handwritten line beside every name, and an honest pointer when the exact line position is only estimated, so that I can check every reading myself.

#### Acceptance Criteria

1. WHERE a person's Evidence has Geometry_Source `detected`, THE Evidence_Figure SHALL show the Line_Crop from the Evidence `line_crop_url` with the caption `SHEET S · LINE N` in the Data_Font.
2. WHERE a person's Evidence has Geometry_Source `calibrated`, THE Record_Page SHALL show the Name_Side_Thumbnail of that Page once per Match_Section, at the top of that sheet's part of the section, with a caption naming the sheet and its line range ("Sheet 7 · lines 1–14 (line numbers are printed in the left margin)"), and the thumbnail SHALL open the Page_Viewer. THE Person_Row of that person SHALL show only its text reference ("Sheet 7 · line 3") and a "See it on the page" button that opens the Page_Viewer with the Calibrated_Caption and no Line_Outline, and SHALL request no image and no Line_Crop.
3. THE Evidence_Figure of a `detected` person SHALL be a button with the accessible name "Open sheet S, line N on the page", where S is the sheet number as written or `image I`. THE "See it on the page" button of a `calibrated` person SHALL have the accessible name "See it on the page: sheet S, line N", so that its name contains its visible text.
4. WHEN the visitor activates an Evidence_Figure, THE Web_App SHALL open the Page_Viewer on that Page.
5. THE Evidence_Figure SHALL give each Line_Crop an `alt` text built only from Person_Record fields (line number, name as written, relationship, age as written, birthplace), and SHALL put no race information in any `alt` text.
6. THE Evidence_Figure SHALL set explicit `width` and `height` attributes on every image so that loading the image moves no other element.
7. IF a Line_Crop or Name_Side_Thumbnail request returns HTTP 502, THEN THE Evidence_Figure SHALL show the text "The page image couldn't be loaded right now" with a retry button, and SHALL keep the ED, sheet and line reference visible.
8. WHERE the Line_Match has Low_Confidence, THE Record_Page SHALL show the note "address read with low confidence" once per Match_Section, next to the sheet reference of that section, and SHALL show it on no Evidence_Figure.
10. WHILE the viewport is narrower than 600 px, THE Evidence_Figure SHALL show a Line_Crop about 52 px high in a horizontally scrollable frame that snaps to its left edge, fades softly at its right edge, scrolls with the keyboard and shows a visible focus ring; from 600 px up it SHALL show the Line_Crop at the width of its column.
9. WHERE a matched Page is a Withheld_Page, THE Record_Page SHALL show the Withheld_Note once per Match_Section and sheet, at the top of that sheet's part of the section in the same place as the Name_Side_Thumbnail of a calibrated sheet, with a caption naming the sheet and its line range ("Sheet 7 · lines 1–14"). THE Person_Row of each person on that Page SHALL show only its text reference ("Sheet 7 · line 3" and the ED), with no Withheld_Note, no "See it on the page" button and no image, and the Record_Page SHALL request no image of that Page. IF a Line_Crop or Name_Side_Thumbnail request of a Page that was not a Withheld_Page when the Record_Page was rendered returns HTTP 410 `withheld`, THEN THE Evidence_Figure SHALL show the Withheld_Note in place of that image.

### Requirement 11: Full-page viewer

**User Story:** As a visitor, I want to open the whole census page with my line outlined and look around it, so that the proof is one gesture away.

#### Acceptance Criteria

1. WHEN the Page_Viewer opens, THE Page_Viewer SHALL show the Page_Image route `preview` image within 1 second on a cached request, and SHALL load the `full` image when the zoom level exceeds the preview's resolution.
2. WHERE the opening Evidence has Geometry_Source `detected`, THE Page_Viewer SHALL draw the Line_Outline at the Evidence `line_box_pct` and SHALL centre the view on it.
3. WHERE the opening Evidence has Geometry_Source `calibrated`, THE Page_Viewer SHALL draw no Line_Outline and SHALL show the Calibrated_Caption.
4. THE Page_Viewer SHALL support pan by pointer drag, touch drag and arrow keys, and zoom by pinch, wheel, the `+` and `-` keys and on-screen buttons, between 1× (whole page fits) and 6×.
5. WHEN the visitor presses `0`, THE Page_Viewer SHALL reset to the whole page.
6. THE Page_Viewer SHALL be a modal dialog with an accessible name naming the ED, sheet and line, SHALL trap focus while open, SHALL close on Escape and on its close button, and SHALL return focus to the Evidence_Figure that opened it.
7. WHEN the Page_Viewer opens, THE Page_Viewer SHALL read as a zoom from the line into the page: its page layer SHALL start with the line band exactly over the crop that was activated (the Line_Crop, the thumbnail or the "See it on the page" button; for a page with no Line_Outline, the top-left of the page, 52.5% wide) and SHALL animate to its final place with a scale-and-translate transform in 450 ms with the design easing token, while the backdrop darkens and the bar and footer fade in; it SHALL NOT be a crossfade of the page. WHEN it closes, THE Page_Viewer SHALL run the same zoom backwards to the crop. THE Page_Viewer SHALL open and close instantly when `prefers-reduced-motion: reduce` is set.
8. THE Page_Viewer SHALL show the text "Original page: U.S. National Archives, 1950 census" and a link to the Evidence `image_url`.
9. IF the Page_Image route returns HTTP 502, THEN THE Page_Viewer SHALL show "The page image couldn't be loaded right now" and a retry button.
10. IF the Page_Image route returns HTTP 410 `withheld`, THEN THE Page_Viewer SHALL show the Withheld_Note and no image, and SHALL offer no retry.
11. THE Web_App SHALL preload the Page_Viewer code and the Page's `preview` image only after the pointer (mouse only) or keyboard focus has stayed on an opener for 150 ms; leaving the opener before then SHALL start no preload, and at most one preload SHALL be in flight at a time. A click SHALL load what it needs without waiting for a preload.

### Requirement 12: Page_Image route

**User Story:** As the owner, I want page images served from our own cached route with removals masked, so that the viewer is fast and honours removal requests.

#### Acceptance Criteria

1. WHEN the Page_Image route receives an ED and file in the Page_Index and size `preview`, THE Page_Image route SHALL return a grayscale JPEG of the whole Page at most 1600 px on the long edge.
2. WHEN the size is `full`, THE Page_Image route SHALL return a grayscale JPEG of the whole Page at most 4000 px on the long edge.
3. WHEN the size is `thumb`, THE Page_Image route SHALL return a grayscale JPEG of the Page from x 0% to the Name_Side_Limit over the full page height, at most 360 px high.
4. WHERE the Page's Geometry_Source is `detected`, THE Page_Image route SHALL paint a Suppression_Mask over the Line_Band of every line of the Page on the Suppression_List, in every size including `preview` and `full`.
5. THE Page_Image route SHALL paint a Suppression_Mask over the Header_Crop box WHEN the Page's header is on the Suppression_List.
6. THE Page_Image route SHALL return images with `Cache-Control: public, max-age=31536000, immutable` and a URL that includes the Geometry_Version and a version of the Suppression_List, so that a new removal changes the URL.
7. IF the ED or file is not in the Page_Index or the size is not one of `thumb`, `preview`, `full`, THEN THE Page_Image route SHALL return HTTP 404 `not_found` and make no S3 request.
8. IF the S3 fetch fails, takes more than 8 seconds or the image cannot be decoded, THEN THE Page_Image route SHALL return HTTP 502 `source_unavailable` with `Cache-Control: no-store`.
9. IF the Suppression_List cannot be loaded, THEN THE Page_Image route SHALL return HTTP 503 `reader_unavailable` and serve no image.
10. THE Page_Image route SHALL make no model call.
11. IF the Page is a Withheld_Page, THEN THE Page_Image route SHALL return HTTP 410 `withheld` with `Cache-Control: no-store` for every size, serve no image and make no S3 request.

### Requirement 13: Then-and-now map

> **Amended by nyc-map** (nyc-map Requirement 33.1): the Then_And_Now_Map is kept for Boston records and the West End page only; the map of the Map_App replaces it for Manhattan.

**User Story:** As a visitor, I want to see my 1950 district drawn over today's streets, including streets that are gone, so that I can see how the place changed.

#### Acceptance Criteria

1. THE Map_Builder SHALL write one Map_Tile per ED of each Covered_City that has a non-null Outline, from the TIGER files in `data/tiger/`, with no network request.
2. THE Map_Builder SHALL simplify and quantize street lines so that every Map_Tile is at most 30 KB gzip-compressed and all Map_Tiles together are at most 20 MB uncompressed, and SHALL exit with a non-zero status and a report of the largest files when either limit is exceeded.
3. FOR ALL runs on the same inputs, THE Map_Builder SHALL produce byte-identical Map_Tiles.
4. WHEN the Record_Page or the District_Picker shows a district, THE Web_App SHALL load only the Map_Tile of that ED, on demand.
5. THE Then_And_Now_Map SHALL draw the streets as `--sepia` hairlines whose width depends on street class, with no tile provider, no map brand and no external request.
6. THE Then_And_Now_Map SHALL draw the 1950 district outline from the Candidate `geometry` with a `--lamp-soft` fill and an edge whose contrast against the map background is at least 3:1.
7. WHEN the Resolve_Response `map_position` is a point, THE Then_And_Now_Map SHALL mark the address with a dot and label it with the address as submitted, and no district label SHALL sit on the dot or its label (the mark, its label, the district labels and the Street_Labels share one collision list).
8. WHERE a Vanished_Segment exists, THE Then_And_Now_Map SHALL draw it dashed in `--oxblood` with the Vanished_Address_Label.
9. WHERE the Resolve_Response `address_exists_today` is false and no Vanished_Segment exists, THE Then_And_Now_Map SHALL show the Vanished_Address_Label with no dashed line, and SHALL still draw the 1950 district outline when the Candidate `geometry` is not null.
10. WHEN the Candidate `geometry` is null, THE Then_And_Now_Map SHALL show the Boundary_Text Sides as text (once: the Record_Page SHALL NOT repeat them for that district below the map) with the statement "This district's outline couldn't be rebuilt from its 1950 description" and SHALL draw no outline.
11. THE Then_And_Now_Map SHALL have role `img` and an accessible name naming the ED and the streets of its Sides, and the Record_Page SHALL show the Sides as text next to the map.
12. THE Then_And_Now_Map SHALL show a legend with the items "1950 district outline" (the amber outline), "Today's streets" (a hairline) and, when the address is marked, "Address", and, when drawn, the Vanished_Segment.
13. THE Then_And_Now_Map SHALL frame its view on the Frame_Box of the drawn districts (with the address), so that the district shows in its neighbourhood, and the Map_Tile of a single district SHALL cover that whole view.
14. THE Then_And_Now_Map SHALL label at most 10 of today's roads in view with their TIGER names as Street_Labels, rotated along the street, placed greedily in this order: the streets of the shown districts' Sides first, then main roads, then longer streets; SHALL place no label over another label, over the address mark or over an ED label, nor partly outside the view; and SHALL label no rail line or water edge. The Street_Labels are decoration for sighted users and SHALL be hidden from assistive technology (the map's accessible name already names the streets of the Sides).

### Requirement 14: Choose a district

**Retired 25 Nov 2026 (zero-choice lookup).** The criteria below no longer apply. No Search_Flow state shows the District_Picker (Requirement 41.1). A `not_found` Lookup_Outcome is shown as the Not_Found_Answer (Requirement 37) and a `partial` one as the Partial_Answer (Requirement 38), whatever the number of Candidates. The map drawing survives only as the non-interactive Searched_Districts_Map (Requirement 41.7). The text is kept for traceability.

**User Story:** As a visitor whose address wasn't found on the pages, I want to see the possible districts on the 1950 map, so that I can look further myself instead of seeing a wrong family.

#### Acceptance Criteria

1. WHEN a Search ends with Lookup_Outcome `not_found` or `incomplete` and the Resolve_Response has 2 to 4 Candidates, THE Web_App SHALL show the District_Picker.
2. THE District_Picker SHALL draw all Candidate outlines on one Then_And_Now_Map, each labelled with its ED ID, and SHALL list each Candidate with its ED ID and its Sides as written.
3. THE District_Picker SHALL state why it is shown: for `not_found`, "We read every page of these districts and didn't find house number N on street S" ("of district ED" instead of "of these districts" when the Search read one district only); for `incomplete`, the number of pages that couldn't be checked.
4. WHERE a Candidate's ED has unchecked Pages in the result, THE District_Picker SHALL offer "Try reading again" (its accessible name adds the district), which starts a Search over that ED only: the same Resolve step, then a Lookup whose candidate list is that ED.
5. THE District_Picker SHALL show no person, household or name.
6. THE District_Picker SHALL make each Candidate selectable by keyboard from the list, and selecting a list item SHALL highlight the matching outline on the map.

### Requirement 15: Couldn't place it, not covered and disambiguation

**User Story:** As a visitor, I want an honest, kind explanation when my address can't be placed, so that I know why and where to go next.

#### Acceptance Criteria

1. WHEN the Resolve_Response Status is `not_placed`, THE Web_App SHALL show the Not_Placed_Screen with the heading "We couldn't place this address in 1950", ONE lead sentence that gives the reason (the Resolve_Response message, one of the three fixed messages of district-resolver Requirement 26.2 to 26.4, without its opening sentence, which only repeats the heading, or, when nothing remains, the statement that the address may lie outside the districts covered), and links to both Exhibition_Pages. **Amended 25 Nov 2026 (zero-choice lookup).** The Not_Placed_Screen SHALL name no district, SHALL state no "matches too many" reason and SHALL ask the visitor to pick or choose nothing.
2. **Retired 25 Nov 2026 (zero-choice lookup).** ~~WHEN a Search ends with Lookup_Outcome `not_found` and the Resolve_Response has exactly 1 Candidate, THE Web_App SHALL show the Not_Placed_Screen with the statement that the address was not found on the pages of that ED, and the ED's Sides.~~ Replaced by Requirement 37: every `not_found`, with any number of Candidates, shows the Not_Found_Answer.
3. WHEN the Resolve_Response Status is `not_covered`, THE Web_App SHALL show "We only cover Manhattan and Boston for now" with the two Try_Chips and SHALL start no reader request.
4. WHEN the Resolve_Response Status is `invalid_request`, THE Address_Form SHALL show an inline error on each field named in `invalid_fields` and SHALL keep the visitor's input.
5. **Retired 25 Nov 2026 (zero-choice lookup).** ~~WHEN the Resolve_Response Status is `needs_disambiguation`, THE Web_App SHALL list each Resolve_Response match with its matched address and ZIP as a button, and WHEN the visitor selects one, THE Lookup_Orchestrator SHALL start a new Search with that ZIP.~~ The district-resolver returns no `needs_disambiguation` (district-resolver Requirement 23.6); same-named streets are scanned as `multi_place` (Requirements 5.2 and 39).
6. THE Not_Placed_Screen SHALL show no person, household or name.

### Requirement 16: Service states

**User Story:** As a visitor, I want limits and outages explained plainly, so that I know whether to wait, retry or come back.

#### Acceptance Criteria

1. WHEN a response holds the notice `budget_exhausted` or the Lookup_Outcome is `budget_exhausted`, THE Web_App SHALL show "Today's reading budget is used up" with the time of the next UTC midnight in the visitor's local time, and SHALL still show every result already returned.
2. WHEN a response holds the notice `cap_pages` or `cap_calls`, THE Web_App SHALL show that the search stopped at its page limit (the `page_cap` of the `LookupStarted` response, 200 by default) or its call limit, SHALL show the unread page counts of the Search_Report, and SHALL state no fixed limit figure other than the `page_cap` returned. **Amended 25 Nov 2026 (zero-choice lookup).**
3. WHEN the Lookup_Outcome is `partial`, THE Web_App SHALL show the Partial_Answer of Requirement 38. **Amended 25 Nov 2026 (zero-choice lookup).** (Formerly: WHEN the Lookup_Outcome is `incomplete`, show the unchecked Pages per ED with a "Try again" button. The outcome `incomplete` is retired, page-reader Requirement 28.)
4. IF any route returns HTTP 429, including `POST /api/reader/lookup` under the New_Lookup limit of Requirement 29, THEN THE Web_App SHALL show the `rate_limited` state with the text "Too many requests right now. Please wait a minute and try again." and SHALL send no automatic retry.
5. IF a reader route returns HTTP 503 `reader_unavailable` or a response holds the notice `reader_unavailable`, THEN THE Web_App SHALL show "The page reader is resting right now" with any cached result already returned and a "Try again" button.
6. IF the Resolve_Response Status is `geocoder_unavailable`, THEN THE Web_App SHALL show "The Census address service isn't answering right now" with a "Try again" button.
7. WHEN the result lists unchecked Pages with status `fetch_failed`, THE Web_App SHALL state that the National Archives image store did not return those pages.
8. WHEN a response holds the notice `header_failed`, THE Record_Page SHALL omit the affected header block and SHALL show the ED and image index instead.
9. THE Web_App SHALL use the fixed message texts of the API error bodies only as fallback text and SHALL show no stack trace, error code dump or internal identifier other than ED IDs and page file names.

### Requirement 17: Shareable record and share card

**User Story:** As a visitor, I want to share the record of my house as a link with an image of the handwriting, so that others can see who lived there.

#### Acceptance Criteria

1. THE Record_Page SHALL have a Record_URL that contains only the Covered_City and a slug of the address as submitted, and no Lookup_Id or person value.
2. THE Record_Page SHALL set Open Graph and Twitter card metadata with the title "Who lived at ADDRESS in 1950?" and the Share_Card image URL.
3. THE Share_Card route SHALL render the title "Who lived at ADDRESS in 1950?" in the Display_Font over a crop of handwriting, with the product name, and SHALL show no typed person name. THE title SHALL never break inside the address: the address and the text "in 1950?" that follows it are joined with no-break spaces (U+00A0) so the title wraps only after "at" ("Who lived at / 74 E 7th St in 1950?"), and the font size SHALL shrink for a long address rather than let the address break.
4. THE Share_Card route SHALL take the handwriting crop only from a Page with a cached Page_Geometry of Geometry_Source `detected`, only from the Line_Bands of the matched lines, and only within the Share_Crop_Limit (x from 6% to 36% of the page width).
5. IF any line within the crop area is on the Suppression_List, or no cached Page_Scan, Household_Reading and detected Page_Geometry exist for the address, THEN THE Share_Card route SHALL render the title on the Reading_Room surface with no page-derived image.
6. THE Share_Card route SHALL make no model call, start no Lookup and make no network geocoding request, and SHALL read only the Reader_Cache, the Suppression_List, the resolver's Geocode_Cache and at most one page image fetched from the NARA S3 source, using no pixel of that page image from beyond the Share_Crop_Limit.
7. THE Share_Card route SHALL return the image with `Cache-Control: public, max-age=86400`.

### Requirement 18: Erased neighborhood pages

> **Amended by nyc-map** (nyc-map Requirement 33.1): San Juan Hill is the Map_Exhibition (nyc-map Requirement 24); 18.9: the West End page stays, unlinked from the Map_App (nyc-map Requirement 25).

**User Story:** As a visitor, I want a quiet, sourced page for the West End and San Juan Hill with their 1950 addresses, so that I can explore neighborhoods that were cleared.

#### Acceptance Criteria

1. THE Exhibition_Page SHALL show the Exhibition_Text of its neighborhood verbatim, except as stated in criterion 10, with each footnote marker linked to its numbered source and each source linked to its URL.
2. THE Exhibition_Page SHALL show the "Further reading" list of `docs/content/erased-neighborhoods.md`.
3. THE Exhibition_Page SHALL use no animation, sound, parallax or effect beyond the shared focus and hover styles.
4. THE Exhibition_Page SHALL show the Street_Index, listing every street named in the Boundary_Text Sides of the neighborhood's Showcase_EDs in alphabetical order, in title case, in two or three columns on a wide screen and one at 390 px, without the names that the Suggestion_Builder's non-street rules reject (a river, a boundary of a play ground, an "extended" stub, or several streets joined in one entry).
5. WHERE cached Page_Scans exist for Pages of the neighborhood's Showcase_EDs, THE Street_Index SHALL list under each street the house numbers whose Effective_Street has an exact Street_Match with that street, each linked to its Record_URL.
6. WHILE no cached Page_Scan exists for any Page of the neighborhood's Showcase_EDs, THE Street_Index SHALL show the statement "The pages of these districts haven't been read yet. You can still search any address on these streets." and one compact row per Showcase_ED, such as "District 15-168 · Bounded by Green, Chardon, Cambridge, Lynde", built from the "Bounded by" clause of its Boundary_Text and never showing the raw description.
7. THE Exhibition_Page SHALL show no person, name or household that does not come from a Household_Reading in the Reader_Cache, and SHALL show no placeholder or sample person.
8. THE Exhibition_Page SHALL build the Street_Index without any model call.
9. THE Home SHALL link to each Exhibition_Page through a door showing the neighborhood name, the city and one sourced sentence from the Exhibition_Text.
10. WHILE the Content_Flags value `slum_label_verified` is `false` or missing, THE San Juan Hill Exhibition_Page SHALL omit the Slum_Label_Sentence and any footnote used only by that sentence, and THE Home door SHALL not use that sentence.
11. WHEN the Content_Flags value `slum_label_verified` is `true`, THE San Juan Hill Exhibition_Page SHALL show the Slum_Label_Sentence verbatim from the Exhibition_Text.

### Requirement 19: How it works

**User Story:** As a visitor or judge, I want the method, the measured accuracy and the sources in plain words, so that I can judge how far to trust a result.

#### Acceptance Criteria

1. THE How_It_Works_Page SHALL explain the five steps (address, district, pages, reading, record) in plain language.
2. THE How_It_Works_Page SHALL show the measured accuracy figures (house numbers, names close match, Manhattan resolver, Boston resolver) read at build time from the Baseline_Files, each with its count and total, with the measurement source files named once in a footnote under the table, and SHALL contain no accuracy figure typed by hand. The resolver figures SHALL be read from `tests/baselines/resolver_runtime.json` (`counts`, and `results` for the number placed in a single district and the number of confident but wrong placements) and the names figure SHALL add the surname and given-name close matches of `tests/baselines/reader_baseline.json`.
3. THE How_It_Works_Page SHALL credit the National Archives 1950 census, the AWS Open Data bucket `nara-1950-census`, the U.S. Census Geocoder, Census TIGER/Line 2024 and Anthropic Claude, and SHALL describe the use of Kiro specs, steering and hooks.
4. THE How_It_Works_Page SHALL explain the privacy rules: public record under the 72-year rule, no race as text, removal on request, and that typed addresses are not stored with a person.
5. THE How_It_Works_Page SHALL state that a removal hides the person on this site only, and that the original page image stays public at the U.S. National Archives.

### Requirement 20: Removal request form

**User Story:** As a person named in a record, or their relative, I want to ask for a correction or removal without an account, so that I can protect my family's privacy.

#### Acceptance Criteria

1. THE Removal_Form SHALL ask for the request type (`remove` or `error`), the Record_URL or address, an optional ED, file and line, a message of at most 2,000 characters, and an optional contact of at most 200 characters labelled as optional.
2. WHEN the Removal_Form is opened from a Person_Row's report action, THE Removal_Form SHALL prefill the Record_URL, ED, file and line of that person.
3. THE Removal_Form SHALL show no email address of the owner anywhere and SHALL submit only to the Removal_Route.
4. WHEN the Removal_Route accepts a request, THE Removal_Form SHALL show "Thank you. We'll review this request, and removals are applied to all results." and SHALL show no request identifier.
5. IF the Removal_Route rejects a field, THEN THE Removal_Form SHALL show an inline error on that field and keep the visitor's input.
6. THE Removal_Form SHALL be fully usable without JavaScript-only widgets: native form controls, visible labels and keyboard operation.
7. THE Removal_Form SHALL state in plain words, before the submit button, that the request and the optional contact are deleted 90 days after submission, that an approved removal keeps only the district, page file and line number, and that the original page stays public at the U.S. National Archives.

### Requirement 21: Removal route

**User Story:** As the owner, I want removal requests stored safely with abuse limits, so that I can act on every genuine request.

#### Acceptance Criteria

1. THE Removal_Route SHALL accept only `POST` with content type `application/json` and a body of at most 8,192 bytes.
2. WHEN the Removal_Route receives a valid request, THE Removal_Route SHALL store a Removal_Request in the existing KV store with the submitted fields, the UTC time and a random identifier, with a KV expiry of 90 days after creation that covers every stored field including the contact, and SHALL return HTTP 202.
3. IF a field is missing, too long or malformed, or a given ED, file and line is not in the Page_Index with line 1 to 30, THEN THE Removal_Route SHALL return HTTP 400 `invalid_request` with the names of the invalid fields and store nothing.
4. IF the honeypot field of the Removal_Form is non-empty, THEN THE Removal_Route SHALL return HTTP 202 and store nothing.
5. IF a Client_Key has made 5 accepted requests in the last 10 minutes, or 100 requests were accepted in the current UTC day, THEN THE Removal_Route SHALL return HTTP 429 and store nothing.
6. THE Removal_Route SHALL store the Client_Key only as a rate-limit counter with an expiry of at most 24 hours, and SHALL store and log no raw IP address.
7. IF `REMOVAL_HASH_SECRET` is not set or the KV store cannot be reached, THEN THE Removal_Route SHALL return HTTP 503 and store nothing.
8. THE Removal_Route SHALL log only the outcome code and the duration, and SHALL log no field value of the request.

### Requirement 22: Owner removal listing

**User Story:** As the owner, I want to list removal requests and turn approved ones into suppressions, so that removals take effect through the existing mechanism.

#### Acceptance Criteria

1. WHEN the owner runs the Removal_List_Script, THE Removal_List_Script SHALL print every stored Removal_Request, oldest first, with its identifier, time, type, Record_URL, ED, file, line, message and contact.
2. WHEN the owner runs the Removal_List_Script with `--approve <id>` for a request that names an ED, file and line, THE Removal_List_Script SHALL print the Suppression_List entry for that line in the format of `data/ref/suppressions.json`, holding only the ED, file and line, and SHALL not edit any file.
3. WHEN the owner runs the Removal_List_Script with `--delete <id>`, THE Removal_List_Script SHALL delete that Removal_Request from the KV store.
4. THE Removal_List_Script SHALL make no model call and SHALL read credentials only from environment variables.
5. WHEN a Suppression_List entry is committed and deployed, THE Record_Page, the Page_Image route, the Strip route and the Share_Card route SHALL show no part of the suppressed line except the Suppression_Mask, the Withheld_Note and the withheld-lines statement.

### Requirement 23: Race column and page-image privacy

**User Story:** As the owner, I want race to appear only inside the original full page, so that the product never presents race outside its source.

#### Acceptance Criteria

1. FOR ALL images produced by the Strip route, the Page_Image route with size `thumb` and the Line_Crop route, THE Web_App SHALL include no pixel from beyond the Name_Side_Limit, and THE right edge of the source box of each of them SHALL be at most `floor(W × 0.525)` at every page width W, with no overshoot of one pixel for the Line_Crop. FOR ALL images produced by the Share_Card route, THE Web_App SHALL include no pixel from beyond the Share_Crop_Limit, and THE right edge of the source box SHALL be at most `floor(W × 0.36)` at every page width W.
2. THE Web_App SHALL show page content beyond the Name_Side_Limit only in the Page_Viewer's `preview` and `full` images.
3. THE Web_App SHALL contain no text, `alt` text, `aria-label`, metadata or log field that states a person's race.
4. THE E2E_Suite SHALL verify for the `found` Fixture_Scenario that the width-to-page ratio of every Strip_Image and Name_Side_Thumbnail stays within the Name_Side_Limit and every Share_Card crop stays within the Share_Crop_Limit.

### Requirement 24: Fixture mode

**User Story:** As the builder, I want the whole interface to run on recorded data with no network and no model call, so that development and tests are free and repeatable.

#### Acceptance Criteria

1. WHILE Fixture_Mode is on, THE reader routes, `/api/resolve`, the Strip route, the Page_Image route, the Share_Card route and the Removal_Route SHALL serve only Fixture_Data and in-memory stores, and SHALL make no network request and no model call.
2. IF `READER_FIXTURES=1` and `VERCEL_ENV=production` are both set, THEN every route SHALL refuse Fixture_Mode, return HTTP 503 `reader_unavailable` for reader and image routes, and log the code `fixture_refused`.
3. WHILE Fixture_Mode is on, THE reader routes SHALL serve Page_Scans from the NYC_Boston_Recording, the Household_Reading from the Household_Fixture and the Header_Reading from the Header_Fixture, through the existing reader logic with an injected fixture cache and a null model client.
4. WHILE Fixture_Mode is on, THE reader routes SHALL treat every Page of a Fixture_Scenario's ED that has no recording as scanned with no entries, so that the `found` Fixture_Scenario for 74 E 7th St, Manhattan finishes with Lookup_Outcome `found`.
5. THE Household_Fixture and the Header_Fixture SHALL each carry a `source` field stating "transcribed from docs/design-preview/index.html (live test #2); not an answer key".
6. THE Fixture_Data SHALL include a Fixture_Scenario for each of (**Amended 25 Nov 2026 (zero-choice lookup)**: `incomplete`, `needs_disambiguation` and the two Candidate-count variants of `not_found` are replaced by the scenarios of Requirement 42.1): `found`, `found_unconfirmed`, `partial`, `not_found`, `not_placed`, `not_covered`, `multi_place`, `budget_exhausted`, `rate_limited`, `reader_unavailable`, `source_unavailable`, `geocoder_unavailable`, an address with `address_exists_today` false, a Page with Geometry_Source `calibrated`, a suppressed line on a `detected` Page, and a Withheld_Page.
7. THE Web_App SHALL show a visible "Fixture data" badge on every screen WHILE Fixture_Mode is on. Home and How_It_Works_Page SHALL stay statically prerendered, so they SHALL evaluate Fixture_Mode when they are built: a server that runs in Fixture_Mode SHALL be built in Fixture_Mode too, and every other screen SHALL evaluate it per request.
8. THE Reader_Harness baseline and the Answer_Keys SHALL not be read or changed by Fixture_Mode.
9. THE Fixture_Page_Images SHALL be at most 2 files under `app/tests/fixtures/ui/pages/`, each 2,400 px wide, JPEG quality about 80 and at most 1.5 MB.
10. WHILE Fixture_Mode is on, THE Strip route, the Page_Image route, the Line_Crop route and the Header_Crop route SHALL read page images only from the Fixture_Page_Images, and SHALL return HTTP 502 `source_unavailable` for any other Page.
11. THE Component_Tests SHALL verify that line-geometry detection returns Geometry_Source `detected` on each Fixture_Page_Image.
12. IF Fixture_Mode is on and the Resolve_Request names an address that is not in the recorded Geocode_Cache, THEN THE Web_App SHALL show an "Offline demo" screen instead of the `geocoder_unavailable` Service_State. The screen SHALL say "This copy of the app runs on recorded data, so it only knows the addresses recorded for the demo. Try 74 E 7th St, Manhattan.", SHALL offer one button that runs that search and the "Try another address" button back to Home, SHALL make no geocoder request, and SHALL show no person. Outside Fixture_Mode the `geocoder_unavailable` state, its text and its HTTP 503 are unchanged.

### Requirement 25: Accessibility

> **Amended by nyc-map** (nyc-map Requirement 33.1): 25.2: secondary text on the dark Panel uses `--smoke`.

**User Story:** As a visitor who uses a keyboard or a screen reader, I want every screen fully usable, so that the record is open to everyone.

#### Acceptance Criteria

1. THE Web_App SHALL meet WCAG 2.2 AA contrast for all text: at least 4.5:1 for normal text and 3:1 for large text, against the surface the text is on.
2. THE Web_App SHALL use `--smoke` for text only on the Reading_Room surface, and SHALL use `--sepia` for secondary text on the Record_Surface.
3. THE Web_App SHALL show a visible focus indicator on every focusable element with a contrast of at least 3:1 against adjacent colours: a `--lamp` ring on the Reading_Room surface, and a `--lamp` ring paired with a `--sepia` outer ring on the Record_Surface.
4. THE Web_App SHALL make every action operable by keyboard alone, in a logical focus order, with no keyboard trap other than the open Page_Viewer dialog.
5. THE Record_Page SHALL give each Person_Row an accessible text of the form "NAME, RELATIONSHIP, age AGE. Sheet S, line N, district ED.", with name, relationship and age as written.
6. THE Web_App SHALL provide a "Skip to content" link, one `h1` per screen, landmark regions and `lang="en"`.
7. WHEN the E2E_Suite runs axe on each screen and state of the Screenshot_Set at both Viewports, THE Web_App SHALL have zero axe violations.

### Requirement 26: Motion

> **Amended by nyc-map** (nyc-map Requirement 33.1): 26.1: the Flight of nyc-map Requirement 13 is the map's camera move.

**User Story:** As a visitor sensitive to motion, I want the interface to stay still when I ask for it, so that I can use it comfortably.

#### Acceptance Criteria

1. THE Web_App SHALL use the Design_Tokens easing and durations between 300 and 700 ms for its transitions, except the Reel's continuous movement and the lamp flicker.
2. THE Web_App SHALL vary the lamp vignette luminance by less than 3% and at no more than 1 change per second.
3. WHILE `prefers-reduced-motion: reduce` is set, THE Web_App SHALL disable the Reel movement, the lamp flicker, the name fade, the Page_Viewer transition and the placeholder cycling, and SHALL show their final states.
4. THE Web_App SHALL make no information available only through motion.
5. THE Web_App SHALL use CSS for all motion and SHALL add the Motion library only where a design document states why CSS cannot produce the effect.

### Requirement 27: Performance budgets

> **Amended by nyc-map** (nyc-map Requirement 33.1): the budgets of nyc-map Requirement 29 apply to the Map_App routes.

**User Story:** As a visitor on a phone, I want the pages to load fast and not jump, so that the experience feels finished.

#### Acceptance Criteria

1. THE Budget_Check SHALL fail WHEN the gzip-compressed first-load JavaScript of Home exceeds 170 KB, excluding the Suggestion_Index data file and `noModule` scripts. Rationale (amended from 120 KB): a bare Next 16.4.6 + React 19.3.1 page with no app code measures 135.4 KB gzip, so 120 KB is unreachable; LCP < 2.0 s and CLS < 0.05 in the Lighthouse_Check remain the real performance bar.
2. THE Budget_Check SHALL fail WHEN the gzip-compressed first-load JavaScript of the Record_Page exceeds 170 KB (amended from 150 KB, same rationale as criterion 1).
3. THE Lighthouse_Check SHALL fail WHEN any of the performance, accessibility, best-practices or SEO scores of Home is below 100, or WHEN the performance score of the cached `found` Record_Page (a Server_Rendered_Record, Requirement 33, loaded directly) is below 94, or its accessibility, best-practices or SEO score is below 95 (mobile preset, Fixture_Mode, production build). Rationale (amended 26 Nov 2026, replaces the earlier Record_Page performance floor of 90; measured figures accepted by the coordinator): the earlier floor of 90 existed only because the client flow had to run the resolve, lookup, scan and read chain before the first image could start (measured LCP 3.62 s); a Server_Rendered_Record removes that chain. It does not return to 95 or 2.5 s, because the LCP element is the header crop, and the display crops are the same JPEGs the reader read, which the product keeps as an evidence property (no lighter re-encode for display). Lighthouse's simulated slow-4G LCP for them is the bar's figure; the observed LCP is about 0.1 s.
4. THE Lighthouse_Check SHALL fail WHEN the Largest Contentful Paint of Home is 1.2 s or more, or of the cached `found` Record_Page (simulated, as Lighthouse reports it) is 3.2 s or more (amended from 2.0 s for Home and from 4.0 s for the Record_Page, same rationale as criterion 3), or the Cumulative Layout Shift of either page is 0.05 or more. THE Lighthouse_Check SHALL also fail WHEN the Cumulative Layout Shift of Home is not 0.
5. THE E2E_Suite SHALL measure the layout shift from the moment the `found` result arrives until the last name has developed, and SHALL fail WHEN that shift is 0.01 or more.
6. THE Web_App SHALL load the Suggestion_Index, the Map_Tile, the Strip_Images and the Page_Viewer code only after Home's first render.

### Requirement 28: Tests and review artefacts

> **Amended by nyc-map** (nyc-map Requirement 33.1): 28.11: `maplibre-gl` is an allowed dependency of the Map_App.

**User Story:** As the builder, I want fast unit tests, a separate end-to-end run and screenshots of every state, so that regressions are caught and the coordinator can review the visuals.

#### Acceptance Criteria

1. THE Component_Tests SHALL cover the Suggestion_Index query rules of Requirement 4.3 to 4.5, the Household_Group grouping, the Evidence_Figure choice between Line_Crop and Name_Side_Thumbnail, the Record_Page rules of Requirement 8.5 to 8.10 and 8.14 to 8.16, the Lookup_Orchestrator sequencing, retry and cancel, and each Service_State message.
2. THE Component_Tests SHALL include a test that the Suggestion_Builder output for the committed inputs excludes `Amsterdan Ave` and reports each West End street.
3. THE Component_Tests SHALL include tests of the Removal_Route validation, honeypot, rate limit and 503 cases with an in-memory store.
4. THE E2E_Suite SHALL run every Fixture_Scenario at both Viewports and SHALL save the Screenshot_Set to `tests/results/tmp/ui/` with file names `<screen>-<state>-<width>.png`.
5. THE E2E_Suite SHALL cover keyboard-only completion of a Search for 74 E 7th St, opening and closing the Page_Viewer, and submitting the Removal_Form.
6. THE E2E_Suite SHALL fail WHEN any request leaves the local server during the run.
7. THE Regression_Check SHALL run the Component_Tests and SHALL not run the E2E_Suite, the Lighthouse_Check or the Budget_Check, which run only from the separate script `scripts/e2e.sh`.
8. THE Regression_Check SHALL finish in at most 50 seconds in total on the owner's machine.
9. THE Component_Tests added by this feature SHALL add at most 10 seconds to the Regression_Check run time, and its property tests SHALL use the reduced iteration count WHILE `PROPERTY_QUICK=1` is set.
10. THE Component_Tests, the E2E_Suite, the Budget_Check and the Lighthouse_Check SHALL make no call to the Anthropic API and SHALL need no API key.
11. THE Web_App SHALL add packages only from the npm registry, and only Playwright, `@axe-core/playwright`, `@testing-library/react`, its peer packages, a DOM environment for vitest and Lighthouse beyond the current dependencies, unless a design document states why another is needed.
12. THE Screenshot_Set SHALL include, at 1440 px only, four frames of the Page_Viewer opening, `viewer-opening-0-1440.png`, `viewer-opening-120-1440.png`, `viewer-opening-240-1440.png` and `viewer-opening-450-1440.png`, taken with the animations paused 0, 120, 240 and 450 ms after the click on an opener, so that the zoom from the line into the page can be reviewed.
13. **[Added 25 Nov 2026 (zero-choice lookup)]** THE Screenshot_Set SHALL include, at both Viewports, `scenario-not-found-kenwood`, `scenario-not-found-nearby`, `scenario-partial`, `scenario-multi-place-washington`, `scenario-erased-w63` and `reading-multi-district` (scan responses held with a local `page.route` delay while the second candidate ED is scanned), and SHALL no longer include `scenario-incomplete`, `scenario-not-found-candidates`, `scenario-not-found-one-candidate` or `scenario-needs-disambiguation`.

### Requirement 29: Per-client limit on new lookups

**User Story:** As the owner, I want each visitor limited in how many new, uncached lookups they can start, so that one client cannot spend the daily budget.

The coordinator approved this reader change on 25 Nov 2026. It adds a status to `POST /api/reader/lookup` and changes no existing field.

#### Acceptance Criteria

1. WHEN `POST /api/reader/lookup` receives a request for a New_Lookup from a Client_Key that has started 10 New_Lookups in the last 60 minutes, THE page reader SHALL return HTTP 429 `rate_limited`, SHALL start no Lookup and SHALL make no S3 request and no model call.
2. THE page reader SHALL count a Lookup toward the limit of criterion 1 only when the Lookup is a New_Lookup.
3. WHEN `POST /api/reader/lookup` receives a request for a Cache_Served_Lookup, THE page reader SHALL serve the request whatever the Client_Key's New_Lookup count.
4. THE page reader SHALL store the Client_Key only as a rate-limit counter with an expiry of at most 24 hours, and SHALL store and log no raw IP address.
5. IF `REMOVAL_HASH_SECRET` is not set, THEN THE page reader SHALL return HTTP 503 `reader_unavailable` for New_Lookups.
6. WHILE Fixture_Mode is on, THE page reader SHALL apply the limit of criterion 1 with an in-memory store, so that the `rate_limited` Fixture_Scenario is reached through the same code path.
7. THE Component_Tests SHALL cover the 10th and 11th New_Lookup of one Client_Key within 60 minutes, a Cache_Served_Lookup after the limit is reached, and a second Client_Key that is not limited.

### Requirement 30: Lamp vignette without a seam

> **Amended by nyc-map** (nyc-map Requirement 33.1): retired from `/`: Map_Home has no Lamp_Vignette Home styles.

**User Story:** As a visitor, I want the dark reading room to be one smooth surface, so that no hard edge cuts across the page.

#### Acceptance Criteria

1. THE Lamp_Vignette SHALL fade to the `--ink` ground at a luminance equal to that of `--ink` before the edge of its box, at every page height and in every Home state (default, suggestions open, Search running, error, Not_Placed_Screen link back), so that no edge of the Lamp_Vignette box is visible.
2. THE Lamp_Vignette SHALL be sized or positioned so that it ends no sooner than the bottom of the page content and no seam appears at 900 px high at a 1440 px viewport, at 844 px high at a 390 px viewport, or in the Home state with suggestions open at 390 px.
3. WHEN the E2E_Suite takes the screenshots `home-default`, `home-suggestions` and `reading-scanning` at both Viewports, THE E2E_Suite SHALL sample one pixel column that crosses no content box (outside the heading, the form, the doors, the Home_Print, the Reel and the footer text boxes) over the full page height and SHALL fail on any Luminance_Step greater than 3 between neighbouring rows of that column.
4. WHILE `prefers-reduced-motion: reduce` is not set, THE Lamp_Vignette flicker SHALL keep the limits of Requirement 26.2 and SHALL not move the fade-out edge into the visible area.

### Requirement 31: Equal door cards

> **Amended by nyc-map** (nyc-map Requirement 33.1): retired from `/`: Map_Home has one Door_Card, inside the Panel.

**User Story:** As a visitor, I want the two neighborhood doors to look like a matched pair, so that neither seems more important.

#### Acceptance Criteria

1. WHILE the viewport is 600 px wide or more, THE Home SHALL lay out the two Door_Cards in one row with equal heights, whatever the length of the sentence in either card.
2. WHILE the viewport is narrower than 600 px, THE Home SHALL stack the two Door_Cards in one column, each at the full width of the content column.
3. WHEN the E2E_Suite runs the `home-default` scenario at 1440 px, THE E2E_Suite SHALL fail WHEN the heights of the two Door_Cards differ by 1 px or more.

### Requirement 32: Home_Print, a real 1950 artifact under the lamp

> **Amended by nyc-map** (nyc-map Requirement 33.1): retired from `/`: Map_Home shows no Home_Print.

**User Story:** As a visitor, I want to see one real piece of the 1950 census on the first screen, so that the question has a physical object behind it.

#### Acceptance Criteria

1. THE Print_Builder SHALL crop the Home_Print from the Fixture_Page_Image `43290879-New_York-009353-0008.jpg` with the Print_Crop_Box, so that the crop holds the State, County and E.D. boxes ("31-533"), the form title line "FORM P1 · U.S. DEPARTMENT OF COMMERCE · 1950 CENSUS OF POPULATION AND HOUSING", the date "April 27" and "SHEET NUMBER 7", and ends above the "FOR HEAD OF HOUSEHOLD" row.
2. THE Print_Builder SHALL write the Home_Print to `app/public/home/` as an AVIF file and a WebP fallback, each at most 40 KB (40 × 1024 bytes), with no network request, and FOR ALL runs on the same inputs SHALL produce byte-identical files.
3. THE Component_Tests SHALL verify that the bottom edge of the Print_Crop_Box lies above the first population line of the Fixture_Page_Image (the top of the "FOR HEAD OF HOUSEHOLD" row) and that the crop includes no pixel of any population line, so that no person's name, age, occupation or race column appears in the Home_Print.
4. WHERE the viewport is 1100 px wide or more, THE Home SHALL show the Home_Print beside the heading and the Address_Form, rotated by about -2.5 degrees, with a soft, warm, low shadow and no border, so that it reads as a photographic print lying on a table.
5. WHERE the Home_Print is shown, THE Lamp_Vignette centre SHALL move to a point between the heading and the Home_Print, so that the heading and the Home_Print share one light, and the Lamp_Vignette SHALL fall on the Home_Print.
6. WHERE the Home_Print is shown, THE Home SHALL let the Home_Print extend past the right edge of the viewport, and the Home_Print SHALL overlap no part of the heading, the Address_Form or the Door_Cards and SHALL cause no horizontal scroll at any viewport width.
7. WHERE the Home_Print is shown, THE Home SHALL show the Print_Caption below or beside it in the Data_Font in small caps in `--smoke` on the `--ink` ground (`--sepia` on `--ink` is 1.3 : 1 and fails WCAG AA).
8. THE Home_Print SHALL have a real `alt` text that describes it as the printed header of a 1950 census population schedule for district 31-533, sheet 7, dated April 27, and SHALL contain no person's name.
9. WHILE the viewport is narrower than 1100 px, THE Home SHALL neither render the Home_Print nor download any Home_Print file, using a `<picture>` element with a media condition or a CSS rule that triggers no download.
10. WHEN Home first renders and `prefers-reduced-motion: reduce` is not set, THE Home_Print SHALL develop in over 600 ms with the Design_Tokens easing, from 0% opacity and a slight blur to 100% opacity and no blur, and SHALL then stay still; WHILE `prefers-reduced-motion: reduce` is set, THE Home_Print SHALL show its final state at once.
11. WHEN a Search starts, THE Home_Print SHALL fade out together with the hero collapse of Requirement 2.8, and WHEN the Search is cancelled or ends in an error or a screen other than the Record_Page, THE Home_Print SHALL return.
12. THE Home_Print SHALL have its box reserved by explicit `width` and `height` attributes or an aspect ratio, so that its loading moves no element and Home's Cumulative Layout Shift is 0.
13. THE Home SHALL keep the heading as its Largest Contentful Paint element, or SHALL load the Home_Print with high fetch priority, so that Home's Largest Contentful Paint is below 1.2 s in the Lighthouse_Check.
14. THE Home SHALL keep the first-load JavaScript budget of Requirement 27.1 and SHALL add no JavaScript for the Home_Print beyond what is needed to hide it during a Search.
15. THE Home_Print SHALL be the only page-derived image shown on Home, and THE Web_App SHALL show no race information as text in the Print_Caption, the `alt` text or any other text of the Home_Print.
16. THE Print_Crop_Box SHALL start inside the paper on the left, top and right: at the first column and row whose median luminance over a band of the edge is above 60 (the worst of 12 bands, plus a 10 px inset), so that no black microfilm border remains in the Home_Print. Its bottom edge stays as in criterion 1.
17. THE Print_Builder SHALL map the grayscale of the crop to a duotone from `#2E241B` (shadows) to `#F3EDE1` (highlights), after flattening the scan's uneven lighting, with the contrast kept slightly soft, so that the Home_Print reads as a print in the product's palette and not as a cold scan.
18. WHERE the Home_Print is shown at a viewport of 1440 px × 900 px, THE Home_Print SHALL be about 720 px wide, and its width SHALL scale with the viewport width (400 px at 1100 px, at most 960 px). Its highest corner SHALL be level with the top of the eyebrow, its left edge SHALL be at least 56 px right of the right edge of the intro paragraph, and it SHALL bleed 10% to 15% of its width past the right edge of the viewport. THE Home_Print and its Print_Caption SHALL intersect none of the heading, the intro paragraph, the Address_Form controls or the Door_Cards at 1100, 1280, 1440 and 1920 px, with no horizontal scroll.
19. THE Home_Print SHALL carry a soft, warm, low-intensity radial highlight of the lamp's light centred over its left third, and a soft warm two-layer shadow (a tight contact shadow and a wide soft one); text contrast SHALL stay at WCAG AA and axe SHALL report no violation.
20. THE Print_Caption SHALL be aligned to the visible left edge of the rotated Home_Print, just under it.

### Requirement 33: Server-rendered cached records

**User Story:** As a visitor who opens a shared link, I want the page to open on the answer, so that I don't wait through a search that has already been done.

#### Acceptance Criteria

1. WHEN a visitor makes a Direct_Load of a Record_URL, and the Cached_Record_Source alone resolves the address to one district through the offline resolver data and the Geocode_Cache, and the Reader_Cache holds a Lookup result for that address with Lookup_Outcome `found` or `found_unconfirmed`, THE Web_App SHALL render the final Record_Page state on the server as a Server_Rendered_Record.
2. THE Server_Rendered_Record SHALL contain the address heading, the facts list, the Header_Crop, the Household_Groups with their Evidence_Figures and Line_Crops, the Then_And_Now_Map, the notes of Requirement 8 that apply, and the Report_Link, in the same markup that the client flow produces for the same result.
3. THE Server_Rendered_Record SHALL show no Reading_Screen and no Reel, and THE client SHALL run no resolve, lookup, scan or read request for it.
4. THE Server_Rendered_Record SHALL make no model call, SHALL construct no model client, SHALL call `fetch` for nothing outside the cache and store reads of the Cached_Record_Source, and SHALL fetch no Page_Image beyond what the cache already holds.
5. THE client SHALL hydrate the Server_Rendered_Record's markup without a mismatch warning and without replacing the markup.
6. IF the server cannot build a Server_Rendered_Record, because the address does not resolve to one district offline, no cached Lookup result exists, a cached Page_Scan or Household_Reading is missing, or the Cached_Record_Source cannot be read, THEN THE Web_App SHALL fall back to the client flow of Requirement 5.10 exactly as it was, with no change of behaviour and no error shown.
7. WHILE Fixture_Mode is on, THE Fixture_Data SHALL count as the Cached_Record_Source, so that the `found` Fixture_Scenario is a Server_Rendered_Record.
8. WHEN a visitor starts a Search from Home, THE Lookup_Orchestrator SHALL run the full Reading_Room sequence of Requirements 5 and 6 unchanged, including for an address that has a cached record.
9. THE Component_Tests SHALL verify that the server path of criterion 1 never constructs the reader's model client and never calls `fetch` for anything outside the cache and store reads, with `fetch` and the model client replaced by recorders.
10. THE E2E_Suite SHALL verify that a Direct_Load of the `found` Record_URL, before any client action, shows the household and the Line_Crops, shows no Reel and sends no request to `/api/resolve`, `/api/reader/lookup`, `/api/reader/scan` or `/api/reader/read`, and SHALL save the screenshot `record-found-direct`.
11. THE E2E_Suite SHALL measure the layout shift of a Direct_Load of the cached `found` Record_Page from navigation start until the last name has developed, and SHALL fail WHEN that shift is 0.01 or more (Requirement 27.5 continues to apply to the client flow).
12. WHEN the suppression list names a line of a Server_Rendered_Record, THE Web_App SHALL apply the same withholding rules as in the client flow (Requirements 8.14, 10.9 and 22.5).

### Requirement 34: Test hygiene

**User Story:** As the builder, I want the tests to clean up after themselves, so that the scratch folder does not fill with leftovers.

#### Acceptance Criteria

1. WHEN a Component_Test creates a temporary directory under `tests/results/tmp/` (whatever its prefix, including `ds-bad-`, `refresh-`, `ds-index-`, `route-no_coverage-`, `copy-data-`, `ds-`, `how-it-works-`, `cache-` and `route-full-`), THE Component_Test SHALL remove that directory in `afterEach`, `finally` or fixture teardown, also when the test fails.
2. WHEN the Regression_Check has finished, THE Regression_Check SHALL leave no directory under `tests/results/tmp/` that the Component_Tests created, whatever its prefix.
3. THE Component_Tests SHALL contain a check that fails WHEN any directory that did not exist when the run started remains under `tests/results/tmp/` after the suite, whatever its prefix.

### Requirement 35: Checkpoint for the polish items

**User Story:** As the coordinator, I want one checkpoint that proves the polish items work together, so that I can review the screens and approve.

#### Acceptance Criteria

1. WHEN the polish items of Requirements 30 to 34 are complete, THE Regression_Check SHALL pass and SHALL finish in at most 50 seconds.
2. WHEN the polish items of Requirements 30 to 34 are complete, THE script `scripts/e2e.sh` SHALL pass, including the Budget_Check and the Lighthouse_Check with the amended bars of Requirement 27.
3. THE Screenshot_Set SHALL contain `home-default`, `home-suggestions`, `reading-scanning` and `record-found` at both Viewports, and `record-found-direct` (Requirement 33.10) at both Viewports.

### Requirement 36: Zero-choice search flow

**[Added 25 Nov 2026 (zero-choice lookup)]**

**User Story:** As a visitor, I want to type an address and get one answer, so that I never have to pick a district or a neighbourhood I know nothing about.

#### Acceptance Criteria

1. WHEN a Search ends, THE Web_App SHALL show exactly one final screen from this set: the Record_Page, the Not_Found_Answer, the Partial_Answer, the Not_Placed_Screen, the not covered screen, a Service_State, the Offline demo screen of Requirement 24.12, or Home with the inline errors of Requirement 15.4.
2. THE Web_App SHALL render no Choice_Control in any Search_Flow state.
3. WHEN the Resolve_Response Status is `multi_place`, THE Lookup_Orchestrator SHALL start the Lookup over the top-level `candidates` with no visitor action, and THE Reading_Screen SHALL show the Resolve_Response message ("This street name exists in more than one neighbourhood. We'll check the census pages of each in turn.") as plain text above the Ledger_Line.
4. WHEN the top-level Candidates have Basis `street_position` (district-resolver Requirement 25), THE Lookup_Orchestrator SHALL start the Lookup over all of them (at most 4) with no visitor action, and THE Reading_Screen and the final screen SHALL show the Resolve_Response message ("This address no longer exists. …") as plain text with the Vanished_Label, with no effect and no motion other than the Reel.
5. IF the Resolve_Response Status is not one of the statuses of district-resolver Requirement 10.13, THEN THE Web_App SHALL show the Not_Placed_Screen with the default reason of Requirement 15.1, SHALL render no Choice_Control, and SHALL log the code `unexpected_status` with the status value only.
6. WHEN a Search ends with Lookup_Outcome `not_found` or `partial`, THE Web_App SHALL show the Not_Found_Answer or the Partial_Answer whatever the number of Candidates, Places or districts read.

### Requirement 37: Not-found answer

> **Amended by nyc-map** (nyc-map Requirement 33.1): 37.7: amended by nyc-map Requirement 2 (`also_on` counts only lines with the house number written on them).

**[Added 25 Nov 2026 (zero-choice lookup)]**

**User Story:** As a visitor whose address is not on the pages, I want one plain answer with the neighbours that were there and the handwritten proof, so that I know what was read and what the pages show near my number.

#### Acceptance Criteria

1. WHEN a Search ends with Lookup_Outcome `not_found`, THE Not_Found_Answer SHALL show the address as its heading and the Search_Report `message` as its one lead sentence, verbatim (for example "We read all 71 pages of the two 1950 districts around 15 Kenwood St and didn't find number 15.").
2. THE Not_Found_Answer SHALL show the Pages_Read_List, in which every page of every candidate ED appears once among the pages read, and the page counts equal the Search_Report `pages_read` and `total_pages` per ED and in total.
3. WHEN the Search_Report `nearby` list is not empty, THE Not_Found_Answer SHALL show a section headed "Nearby on {street}" with one block per Nearby_Household in the Search_Report order, each labelled "Nearby number, not the address you asked for" and showing the house number as written, the ED ID, the page image number and the first and last line.
4. THE Not_Found_Answer SHALL show each Person_Record of a Nearby_Household as a Person_Row with its Evidence_Figure, ED ID, page image and line number under Requirement 10, with names, ages and occupations as written and uncertain readings shown as uncertain under Requirement 8.7 and 8.8.
5. IF a Nearby_Household has Line_Status `not_read` or `read_failed`, THEN THE Not_Found_Answer SHALL show the Line_Crops of its lines with the text "These lines weren't read." and no Person_Row.
6. WHEN a line of a Nearby_Household is in the Suppression_List, THE Not_Found_Answer SHALL show no Person_Row and no Line_Crop for that line and SHALL state "N line(s) withheld on request" for that Nearby_Household as in Requirement 8.14.
7. WHEN a Nearby_Household has `also_on` entries, THE Not_Found_Answer SHALL show one text line per entry, "Also written in district {ED}, image {n}, line {line}", with no Person_Row.
8. WHEN the Search_Report `reasons` list is not empty, THE Not_Found_Answer SHALL show a section headed "Why it may be missing" with one line per reason, in the Search_Report order, whose text is the fixed fragment of page-reader Requirement 26.2 to 26.6 for that code with the evidence values filled in, and SHALL show no reason text that does not come from a reason code.
9. THE Not_Found_Answer SHALL show the Searched_Districts_Map of the candidate EDs and the Report_Link.
10. THE Not_Found_Answer SHALL show no race value as text and no Person_Record other than those of the Nearby_Households.
11. WHEN the Search_Report `nearby` list is empty, THE Not_Found_Answer SHALL omit the nearby section and SHALL keep the lead sentence, the Pages_Read_List, the reasons and the Searched_Districts_Map.

### Requirement 38: Partial answer

> **Amended by nyc-map** (nyc-map Requirement 33.1): 38.2: amended by nyc-map Requirement 3 (the partial answer states its counts once, in its lead).

**[Added 25 Nov 2026 (zero-choice lookup)]**

**User Story:** As a visitor whose search stopped before every page was read, I want to know exactly how much was read and why the rest wasn't, and to resume with one button, so that I am not told my address is absent when it may not be.

#### Acceptance Criteria

1. WHEN a Search ends with Lookup_Outcome `partial`, THE Partial_Answer SHALL show the address as its heading and the Search_Report `message` as its one lead sentence, verbatim.
2. THE Partial_Answer SHALL show the Search_Report `pages_read` and `total_pages` and, for each Unread_Cause with a non-zero count in `unread_by_cause`, the count with its fixed text: `fetch_failed` "the National Archives image store didn't return them", `scan_failed` "they couldn't be scanned", `cap_pages` "the search reached its {page_cap}-page limit", `cap_calls` "the search reached its limit of reading calls", `daily_budget` "today's reading budget ran out".
3. THE Partial_Answer SHALL show the Pages_Read_List with, per ED, the unread page count.
4. THE Partial_Answer SHALL show the Nearby_Households of the Search_Report under Requirement 37.3 to 37.7.
5. THE Partial_Answer SHALL show no "Why it may be missing" section and no text stating that the address is absent from the census pages.
6. WHERE the Search_Report `retry` is `same_search`, THE Partial_Answer SHALL show the Partial_Retry button with the text "Read the remaining {n} pages", where n is `total_pages` minus `pages_read`.
7. WHEN the visitor activates the Partial_Retry button, THE Lookup_Orchestrator SHALL start a new Search with the same address, city field and Place_ID.
8. WHEN the Search_Report `stop` is `daily_budget`, THE Partial_Answer SHALL also show the `budget_exhausted` statement of Requirement 16.1 with the next UTC midnight in the visitor's local time.
9. THE Partial_Answer SHALL show the Searched_Districts_Map and the Report_Link, and no Choice_Control.

### Requirement 39: Same-named streets without a choice

**[Added 25 Nov 2026 (zero-choice lookup)]**

**User Story:** As a visitor in Boston, where Washington St runs through several neighbourhoods, I want the app to work out which one I mean or check each in turn, and tell me what it checked, so that I get one answer without choosing.

#### Acceptance Criteria

1. WHEN a Search started with a Place_ID ends with Lookup_Outcome `found` or `found_unconfirmed`, THE Record_Page SHALL show the Place_Label after the street in its facts list (for example `Washington St · Brighton`).
2. WHEN a Search whose Resolve_Response Status was `multi_place` ends with Lookup_Outcome `found` or `found_unconfirmed`, THE Record_Page SHALL show the Place_Label of the Place where the household was found and one Also_Checked_Line.
3. THE Also_Checked_Line SHALL name, as "We also checked {street} in {labels}.", each other listed Place with at least one page read, and SHALL name, as "{street} also runs through {labels}; we didn't read those pages because we found the address here first.", each listed Place with no page read, joining labels with ", " and " and ".
4. WHEN the Resolve_Response `place_total` is greater than the number of listed Places, THE Also_Checked_Line SHALL add "{street} runs through {k} other neighbourhoods we didn't check.", where k is `place_total` minus the number of listed Places.
5. WHEN a Search whose Resolve_Response Status was `multi_place` ends with Lookup_Outcome `not_found` or `partial`, THE Not_Found_Answer or the Partial_Answer SHALL group the Pages_Read_List by Place in Scan_Order and SHALL show the Also_Checked_Line in the form "We checked {street} in {labels}." for the Places with pages read.
6. WHEN a Search ran with a Place_ID, THE Record_URL SHALL carry that Place_ID in the query parameter `place`, and WHEN a Record_URL with a `place` parameter is opened, THE Web_App SHALL resolve with that Place_ID.
7. FOR ALL Record_URLs with a `place` parameter, decoding the Record_URL and encoding it again SHALL give the same Record_URL (round-trip property).
8. THE Also_Checked_Line SHALL contain neither "pick" nor "choose" and SHALL hold no link or button.

### Requirement 40: Honest progress for long lookups

**[Added 25 Nov 2026 (zero-choice lookup)]**

**User Story:** As a visitor whose lookup covers 150 to 200 pages, I want the reading screen to show what is being read and how long it will take, from real counts, so that I wait knowingly for a couple of minutes.

#### Acceptance Criteria

1. WHILE a scan is in progress, THE Ledger_Line SHALL show the current ED ID, its position among the candidate EDs ("district 2 of 3"), the Place_Label of the current ED when present, the pages read and the page total of the current ED, and the Lookup_Page_Count with the Lookup page total from the `LookupStarted` `total_pages` ("38 of 150 pages").
2. FOR ALL sequences of `progress` values received in one Search, THE Ledger_Line SHALL show a Lookup_Page_Count that never decreases and that equals the sum of `scanned` over the `eds` of the latest `progress` (monotonic-counter property).
3. WHEN the Lookup ends, THE Lookup_Page_Count last shown SHALL equal the Search_Report `pages_read` or, for a found Lookup, the pages read before the scan stopped.
4. THE Reading_Screen SHALL show no progress bar, percentage or count that is derived from elapsed time alone or that advances between API responses.
5. WHEN the first scan response of a Search has arrived and unread pages remain, THE Ledger_Line SHALL show the Duration_Estimate as "About {m} minutes left" with m rounded up to whole minutes, or "Less than a minute left" when the estimate is under 60 seconds, and SHALL update the estimate only when a scan response arrives.
6. WHILE no scan response of the Search has arrived, THE Ledger_Line SHALL show "{total} pages across {n} districts" and, WHEN total is at least 100, the sentence "This can take a few minutes.", and SHALL show no Duration_Estimate.
7. WHEN the `LookupStarted` `page_cap` is lower than its `total_pages`, THE Ledger_Line SHALL state "We'll read up to {page_cap} of {total_pages} pages."
8. WHEN some pages of the Lookup have failed (`EdProgress.failed`), THE Ledger_Line SHALL show their count as "· {k} couldn't be read" and SHALL not count them in the Lookup_Page_Count.
9. WHILE the Lookup_Orchestrator sends read requests, THE Ledger_Line SHALL state "Reading the household on {k} pages" for a found Lookup, or "Reading the nearby numbers on {k} pages" for a Nearby_Household read, where k is the number of pages in the read plan.

### Requirement 41: What the zero-choice rule retires, and what stays

**[Added 25 Nov 2026 (zero-choice lookup)]**

**User Story:** As the owner, I want every leftover choice screen removed from the search and every screen with another purpose kept for that purpose, so that the rule holds without losing the browsing features.

#### Acceptance Criteria

1. THE Web_App SHALL render the District_Picker ("Choose a district", "Select one to see where it lay on the map", "Try reading again" per district) in no Search_Flow state.
2. THE Web_App SHALL contain no handling of the Status `needs_disambiguation` and no Disambiguate screen, and THE Fixture_Data SHALL contain no `needs_disambiguation` Fixture_Scenario.
3. THE Web_App SHALL contain no `not_found_candidates` path: a `not_found` Lookup_Outcome SHALL always lead to the Not_Found_Answer.
4. THE Web_App SHALL contain no handling of the Lookup_Outcome `incomplete`; the Partial_Answer SHALL take its place, and the Fixture_Scenario `incomplete` SHALL be replaced by `partial`.
5. THE Web_App SHALL state no Lookup_Caps figure as fixed text (100 pages, 120 calls, 40 pages); every limit shown SHALL be the `page_cap` of the `LookupStarted` response.
6. THE Not_Placed_Screen SHALL show only the reasons of Requirement 15.1, and THE Web_App SHALL contain no text "matches too many 1950 districts" and no not-placed text stating that the address was not found on the pages read.
7. THE Web_App SHALL keep the District_Picker's map drawing as the Searched_Districts_Map on the Not_Found_Answer and the Partial_Answer, as evidence of what was read, with no selectable outline and no button.
8. THE Web_App SHALL keep the Then_And_Now_Map on the Record_Page, the Exhibition_Page Street_Index with its house-number links to Record_URLs (browse by street outside the Search_Flow), and the Try_Chips on Home and on the not covered screen, as they are.
9. THE Component_Tests SHALL include a test that fails when the Web_App source under `app/src` contains the strings `needs_disambiguation`, `not_found_candidates`, "Choose a district", "Select one to see where it lay" or "matches too many", or the Lookup_Outcome literal `"incomplete"`.

### Requirement 42: Zero-choice scenarios and checkpoint

**[Added 25 Nov 2026 (zero-choice lookup)]**

**User Story:** As the owner, I want the incidents and the same-named-street case reproducible offline and checked in one pass, so that I can approve the change without a paid call.

#### Acceptance Criteria

1. THE Fixture_Data SHALL include these Fixture_Scenarios: `not_found_kenwood` (15 Kenwood St, Boston, the 2 candidate EDs of the incident, every page of both scanned, Lookup_Outcome `not_found` with a Search_Report whose `total_pages` equals the Page_Index count of the 2 EDs); `not_found_nearby` (a Manhattan house number on E 7th St that is absent from the recorded pages of ED 31-533 and whose Nearby_Households lie on sheet 7, chosen from the recording and recorded in `scenarios.json`); `partial` (a scripted Lookup with 2 `fetch_failed` pages, stopped by `daily_budget`, with `retry` `same_search`); `multi_place_washington` (a Boston Washington St address with a `multi_place` Resolve_Response of 2 or 3 Places); and `erased_w63` (200 W 63rd St, Manhattan, with `street_position` Candidates).
2. THE Fixture_Scenarios of criterion 1 SHALL use real Place_Labels, ED IDs and Page_Index page counts from the committed data, SHALL take every Nearby_Household person from the Household_Fixture, and SHALL contain no invented Person_Record.
3. THE `scripts/e2e.sh` run SHALL run every Fixture_Scenario of criterion 1 at both Viewports and SHALL assert, for each, that no Choice_Control is rendered.
4. WHEN the zero-choice items of Requirements 36 to 41 are complete, `.venv/bin/pytest -q`, `RUN_SLOW=1 .venv/bin/pytest -q tests/test_resolver_regression.py` (Manhattan at least 15 of 17, Boston at least 7 of 18), the Regression_Check (at most 50 seconds) and `scripts/e2e.sh` SHALL pass, and the Screenshot_Set SHALL hold the entries of Requirement 28.13.
5. THE checks of criterion 4 SHALL make no call to the Anthropic API; a run that needs a paid call SHALL wait for the owner's approval.
