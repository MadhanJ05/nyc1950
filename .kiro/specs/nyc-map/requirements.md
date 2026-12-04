# Requirements Document

## Introduction

This feature turns the Manhattan side of The Previous Occupants into **"1950 New York"**: a full-screen map in the style of a premium map app, where everything shown is 1950. A visitor types a Manhattan address in the search bar. The map flies to that ground as it looked in the 1951 aerial survey, the 1950 enumeration district is outlined, and a side panel shows who lived there in April 1950, read from the census pages with the handwritten line beside every name. A then-and-now slider compares the 1951 aerial with today's, and a year switch adds the 1924 survey.

The owner decided this on 25 Nov 2026 and approved a first-pass mock, `docs/design-preview/map-mock-1440.jpg` (a static frame built from real tiles, 1440 × 900). The mock shows: a full-bleed 1951 aerial toned in the product duotone (`#2E241B` to `#F3EDE1`, slightly soft) with film grain, a vignette and a warm lamp glow centred on the pin; a dashed `--lamp` outline of district 31-533 with a mono small-caps label along one edge; a pin with a soft halo and a paper tag "74 E 7TH ST · APRIL 1950"; a 424 px left panel with the brand line "THE PREVIOUS OCCUPANTS · NEW YORK · 1950", the search field and a dark card (eyebrow "APRIL 1950 · DISTRICT 31-533 · SHEET 7", the heading "Ten people lived at *74 East 7th Street.*", a one-line sub, four person rows each with line number, name, meta line and name-side ink crop, "6 more on this sheet" with the callback note, and the enumerator and date line at the foot); a vertical then-and-now divider with "1951" and "TODAY" tags; a segmented "1924 · 1951 · TODAY" switch at top right; and the attribution "Aerial survey 1951 · © City of New York, CC BY 4.0 · Census: National Archives" at bottom right.

The feature builds on the `experience` spec as it stands after group 12 (zero-choice lookup, commit d969262) and reuses its components (`SearchApp`, `ReadingScreen`, `Reel`, `LedgerLine`, `RecordView`, `MatchSection`, `PersonRow`, `EvidenceFigure`, `PageViewer`, `answer/*`, `Combobox`, `Exhibition`), its routes, its Fixture_Mode, its Record_URLs, its Server_Rendered_Records and its quality gates. It changes no resolver logic. It makes one small page-reader change (Requirement 2, the `also_on` rule). It adds four things that do not exist yet:

1. **A map engine and a tile proxy.** MapLibre GL JS, pinned, loaded lazily, fed only by the Web_App's own `/api/tiles/{layer}/{z}/{x}/{y}` route, which adds the NYC key on the server, tones the tiles once with `sharp` and lets the CDN cache them for good.
2. **A year-built index.** A committed, deterministic Lot_Index built from NYC PLUTO 26v3, so the panel can say honestly when today's building went up after the census.
3. **New map surfaces.** Map_Home at `/`, the Manhattan Record_URLs as map records, and the San Juan Hill exhibition as a map, each with a desktop panel and a mobile bottom sheet.
4. **A static first paint.** A committed, pre-rendered, toned 1951 Hero_Image, so that the first paint never waits for the map engine.

Requirements 1 to 6 carry over the open items of group 12 and form the first task group.

### Amendment of 25 Nov 2026: a map app set in 1950

The owner's direction of 25 Nov 2026: "We're designing Google Maps of the 1950s for New York", and then "add landmarks too". The first version of this document treated the map as a stage for the census lookup. This amendment makes the map something a person explores freely, with the census household as its richest card. Each requirement is judged by one question: would this feel like Google Maps, set in 1950?

The amendment adds Requirements 37 to 55 and amends Requirements 1, 4 to 7, 12 to 15, 17 to 20, 23, 24, 26 to 31 and 33 to 36. It adds:

5. **Free exploring.** Map_Home opens on an explorable Manhattan. Pan and zoom work everywhere inside the Manhattan_Tile_Bounds with no search (Requirement 37).
6. **1950 street names on every street.** Street_Labels along the street lines, avenues from zoom 13 and every street from zoom 15, with the name the street carried in 1950 where it differs from today, and the streets that are gone drawn dashed with their names (Requirements 38 to 42).
7. **Tap anything.** A tap or click finds the nearest PLUTO lot and opens a Place_Card with its address, year built, 1950 district, 1950 neighbourhood and nearest landmark, and one action, "See who lived here in April 1950", which runs the same Search as typing the address (Requirements 43 to 45).
8. **Neighbourhoods and landmarks of 1950.** Neighbourhood_Labels with the names New Yorkers used circa 1950, and a landmarks layer of places as they stood in 1950, many gone today, each opening a Landmark_Card with its sources (Requirements 46 to 51).
9. **A link that carries the view**, and a **Layers_Control** (Requirements 52 and 53), with budgets for the new map data (Requirement 54) and the visual fixes of the answer screens that the Map_App re-hosts (Requirement 55).

Findings from the committed data that shaped the amendment (checked 25 Nov 2026):

- The 1950 NARA district descriptions write "Avenue of the Americas" 59 times and "6th Ave" never. TIGER 2024 names the same edges both "6th Ave" (86 feature names) and "Ave of the Americas" (87). The Alias_Table entry for this pair has `old` "6th Ave" and `new` "Avenue of the Americas", the reverse of 1950 usage, so the Street_Labels take their 1950 names from a new Street_Name_Table and not from the direction of Alias_Table entries.
- The 1950 descriptions write "Lenox Ave" (63 Sides), "7th Ave" (about 130) and "8th Ave" (about 150) in Harlem, where TIGER 2024 has Lenox Ave (edges FULLNAME, 42 edges, with "Malcolm X Blvd" only as a featnames alternate; the official name today is Malcolm X Blvd), Adam Clayton Powell Jr Blvd and Frederick Douglass Blvd. The Alias_Table has none of these pairs. "4th Ave" (15 Sides) is in the Alias_Table as today's Park Ave S.
- West End Avenue already carried that name in 1950 north of 59th Street, and 11th Avenue below it, as today. TIGER 2024 spells it "W End Ave" (its parser reads "West" as a direction), and the same happens to "E End Ave" and "Central Park W". The Street_Labels use display names, not TIGER's abbreviated FULLNAME.
- No city-wide Vanished_Segment data exists. A Vanished_Segment today is one block segment that the Block_Rule returns for one Vanished_Address. Requirement 41 adds a builder for all vanished numbered-street blocks.
- The Stuyvesant Town grid was gone before April 1950: ED 31-949 is described as one superblock "E. 20th extended, East River, E. 14th, Ave. C", with no inner street. Its old streets are therefore not drawn as 1950 streets; Stuyvesant Town (opened 1947) belongs in the landmarks layer as 1950 housing.
- The district-resolver spec already uses "landmark" for a kind of non-street Side (a park or cemetery boundary). The Landmark of this document is a different thing, defined in the Glossary.

Product rules that shape this feature (steering `product.md`, `evidence-and-privacy.md`, `design-system.md`, `tech.md`):

- No person is shown without their ED, page image and line number, and the handwritten line crop is one gesture away. The map itself shows no person.
- Names, ages and occupations are shown as written. Uncertain readings are shown as uncertain. No "corrected" name.
- No picker, ever (owner rule, 25 Nov 2026). The Year_Switch, the Compare_Slider and the map controls change the view only, never the answer.
- Race is never extracted, stored, displayed or filtered as text.
- Every record carries the Report_Link. Removals suppress the person on the map surfaces too.
- Erased neighborhoods are presented plainly, with no effects.
- Secrets stay in environment variables. `NYC_API_KEY` reaches no browser, log, test fixture or response.
- No paid API call in tests, hooks, CI or Fixture_Mode. No test touches the network.
- No person is drawn on the map. Landmarks and neighbourhoods carry no private individual.
- One answer, no picker: a Place_Card offers one action, never a choice of districts. The Layers_Control changes what is drawn, never the answer.

### Assumptions (decided by the author in a headless run; listed again with the questions and decisions at the end)

- A1. Decided: `.kiro/steering/design-system.md` and `tech.md` now describe the map pages (commit 1b12431). On the Map_App pages the owner's decision of 25 Nov 2026 and the mock win: the record sits on a dark panel over an aerial (Q1).
- A2. Decided: person names keep the `Surname, Given` order of experience Requirement 8.5 ("Prostak, John"), which matches the ink beside them, although the mock shows "John Prostak" (Q2).
- A3. The panel lists every person. The mock's "6 more on this sheet" becomes a disclosure button that reveals the remaining Person_Rows in place (Q3).
- A4. On Map_Home, MapLibre loads on the first Map_Intent, not by itself after load, so that an untouched Home keeps its Lighthouse score. On a Map_Record it loads after the panel's Largest Contentful Paint, because the visitor came to see the place (Q5).
- A5. The Lot_Index matches by address only (house number and Street_Key). PLUTO has no lot polygons, so an erased address such as 200 W 63rd St gets no year-built statement (Q7).
- A6. A PLUTO year at or before 1950 that is divisible by 5 counts as an Approximate_Year. Years after 1950 are always shown exactly (Q8).
- A7. Boston is not featured but keeps working: its Record_URLs and the West End page keep their experience-spec layouts. A Boston address typed on Map_Home goes to its Boston Record_URL (Q19).
- A8. The fixture address for a building put up after 1950 is 331 E 6th St (PLUTO `yearbuilt` 2012, lot 1004480040), which resolves to the recorded ED 31-533, where E 6th St is a Side. The first candidate was 92 E 7th St (PLUTO `yearbuilt` 2009, lot 1004340010), but the design's point-in-polygon check on the committed `manhattan.geojson` places it in ED 31-549/31-551, which has no recording, so it was replaced under the fallback of Q14.
- A9. The Washington St multi-place fixture is Boston and deferred. This spec leaves it as it is.
- A10. The map is north-up with rotation and pitch disabled. The 1951 aerial is a vertical survey, and a north-up map keeps the labels and the attribution simple.
- A11. Map labels drawn along lines (Street_Labels, District_Labels, Neighbourhood_Labels and landmark names) use MapLibre symbol layers with glyph files generated offline from the project's own OFL fonts and served from the Web_App's origin, because hundreds of line-placed labels need the engine's collision and line placement. The Pin_Tag, Layer_Tags and Map_Notices stay DOM text. This amends the first version's "no glyphs" rule and the `design-system.md` line "Labels are DOM text in our fonts"; the rule that nothing is fetched from a third-party host is unchanged (Q24).
- A12. Street_Labels have no drawn street line under them, except for Vanished_Streets. The aerial shows the streets; the label is placed along the invisible TIGER line.
- A13. A Street_Label shows a street only when the street is known to have existed in 1950 (Label_Eligible), and shows the 1950 name. A street whose 1950 existence the data cannot show gets no label rather than a guessed one.
- A14. Reverse_Lookup matches lot centroids, because PLUTO 26v3 has no lot polygons (A5). A tap on a large building far from its centroid may find a neighbouring lot or none. MapPLUTO polygons would fix this later (Q27).
- A15. The Camera_URL is written with `history.replaceState`, so moving the map adds no history entries. Leaving a Map_Record for a card is the one `pushState`, so that Back returns to the record.
- A16. The Landmark_Table is compiled from cited sources and committed by the coordinator. This feature writes its schema, the validator, the builders and a test fixture, and invents no landmark, date or note.

## Glossary

Terms of the existing specs keep their meaning, in particular (experience) Web_App, Design_Tokens, Display_Font, Text_Font, Data_Font, Reading_Room, Record_Surface, Home, Suggestion_Index, Suggestion_Combobox, Suggestion, Try_Chip, Lookup_Orchestrator, Search, Search_Flow, Reading_Screen, Ledger_Line, Reel, Strip_Image, Record_Page, Record_URL, Household_Group, Person_Row, Evidence_Figure, Name_Side_Thumbnail, Page_Viewer, Suppression_Mask, Withheld_Page, Withheld_Note, Name_Side_Limit, Share_Crop_Limit, Share_Card, Callback_Note, No_Person_Lines, Then_And_Now_Map, Map_Tile, Frame_Box, Vanished_Street, Vanished_Segment, Vanished_Label, Vanished_Address_Label, Not_Found_Answer, Partial_Answer, Pages_Read_List, Partial_Retry, Searched_Districts_Map, Choice_Control, Lookup_Page_Count, Duration_Estimate, Service_State, Exhibition_Page, Exhibition_Text, Street_Index, Content_Flags, How_It_Works_Page, Report_Link, Fixture_Mode, Fixture_Data, Fixture_Scenario, Fixture_Page_Images, Household_Fixture, Header_Fixture, Component_Tests, E2E_Suite, Screenshot_Set, Viewport, Budget_Check, Lighthouse_Check, Regression_Check, Server_Rendered_Record, Cached_Record_Source, Direct_Load, Home_Print, Client_Key; (district-resolver) ED, Candidate, Side, Boundary_Text, Street_Key, Street_Normalizer, Alias_Table, Resolve_Response, `map_position`, `address_exists_today`, Position_Estimate, Erased_Address, Geocode_Cache; (page-reader) Lookup, Lookup_Outcome, Page, Page_Index, Line_Match, Person_Record, Legibility, Evidence, Geometry_Source, Reader_Cache, Suppression_List, Search_Report, Nearby_Household, Address_Line, Unread_Cause, Carry_Forward; (census-mcp) Census_MCP, Tool, Read_Only_Tool, Tool_Error.

- **Map_App**: The Manhattan map surfaces of the Web_App: Map_Home, Map_Record and Map_Exhibition.
- **Map_Home**: The screen at `/`: the Map_View with the Panel showing the Home_Card. It replaces the reading-room Home of experience Requirement 2.
- **Map_Record**: The Record_Page of a Manhattan Record_URL (`/record/manhattan/<slug>`), shown as the Map_View with the Record_Panel.
- **Map_Exhibition**: The San Juan Hill Exhibition_Page (`/erased/san-juan-hill`), shown as the Map_View with the Exhibition_Text and Street_Index in the Panel.
- **Map_View**: The full-bleed map region of a Map_App screen: the aerial layers, the Map_Overlays, the Map_Texture, the Map_Controls and the Attribution_Line.
- **Map_Engine**: MapLibre GL JS (npm package `maplibre-gl`), at one exact version.
- **Map_Chunk**: The JavaScript and CSS that the browser loads to start the Map_Engine on a Map_App screen: the Map_Engine and the Web_App's map code. The Map_Chunk is never part of the first-load JavaScript of a route.
- **Map_Intent**: The first of these events on Map_Home: a pointer down, pointer move, wheel or touch start over the Map_View; focus or input in the Map_Search_Field; a key press anywhere on the page; or the submit of a Search.
- **Aerial_Layer**: One of the three layer IDs `1951`, `1924` and `today`. Each maps to one Upstream_Layer: `1951` to `photo:1951`, `1924` to `photo:1924`, `today` to `photo:2024`. **[Amended 30 Nov 2026: Today and the Compare_Slider removed at the owner's reques: the map draws only `1951` and `1924`; the Tile_Proxy still serves `today`, and no screen requests it.]**
- **Historic_Layer**: The Aerial_Layers `1951` and `1924`.
- **Upstream_Tile_Service**: NYC's GeoServer Tile Services API (TMS), root `https://api.nyc.gov/geoserver/gwc/service/tms/1.0.0/`, with tile URL `<root><layer>@EPSG%3A900913@jpeg/{z}/{x}/{y_tms}.jpeg`, where `<layer>` is the URL-encoded Upstream_Layer (`photo%3A1951`) and `y_tms = 2^z − 1 − y`. Requests carry the header `Ocp-Apim-Subscription-Key`. Imagery © City of New York, licence CC BY 4.0.
- **NYC_API_KEY**: The environment variable that holds the Upstream_Tile_Service subscription key, set in `app/.env.local` locally and in the hosting environment in production.
- **Tile_Proxy**: The new route handler `GET /api/tiles/{layer}/{z}/{x}/{y}` (Node runtime). It returns one toned 256 × 256 tile of an Aerial_Layer in the XYZ scheme.
- **Tile_Address**: The tuple (layer, z, x, y) of one Tile_Proxy request.
- **Canonical_Integer**: A decimal integer written with the digits 0 to 9 only, with no sign, no leading zero (except the number 0 itself) and at most 6 digits.
- **Proxied_Zoom_Range**: The zoom levels the Tile_Proxy serves: 11 to 18 inclusive. The Map_Engine upscales the zoom-18 tiles above zoom 18.
- **Manhattan_Tile_Bounds**: The longitude and latitude box made from the bounding box of every Manhattan ED outline in the committed `manhattan.geojson`, grown by 1,000 m on each side. It is committed as four constants, and a Component_Test recomputes it from the outlines. **[Amended 1 Dec 2026]** The Manhattan_Tile_Bounds stay the bounds of everything Manhattan-only (the Reverse_Lookup, the 1924 survey, the Shoreline_1950); the tiles and the camera use the City_Tile_Bounds (Requirement 63).
- **City_Tile_Bounds**: **[Added 1 Dec 2026]** The bbox of the five boroughs in the committed `data/ref/nyc_boroughs.json` (TIGER 2024, water to the legal line), grown by 1,000 m on each side by the Manhattan_Tile_Bounds formula: `[-74.270691, 40.467595, -73.688321, 40.926688]`. The 1951 survey covers it (Requirement 63).
- **City_Coverage**: **[Added 1 Dec 2026]** The committed `coverage` Map_Data file: per survey year, the `--ink` ground outside the photographed city (1951: the five boroughs less the open sea; 1924: Manhattan) and the rings of its soft edge (Requirement 63).
- **Tone_Map**: **[Amended 26 Nov 2026: the Colour_Tone and the Light_Grade replace the Duotone and the Muted_Tone; see Requirement 56.]** The fixed per-pixel colour mapping the Tile_Proxy applies. For a Historic_Layer it is the Duotone: grayscale, then fixed levels per layer, then a map from `#2E241B` (shadows) to `#F3EDE1` (highlights) with the contrast kept slightly soft. For `today` it is the Muted_Tone: saturation reduced to at most half and a warm shift toward the Duotone, so that the today side sits in the palette.
- **No_Data**: The blank near-white areas of a Historic_Layer tile that the survey never photographed (chiefly New Jersey and the outer harbour). The Tone_Map finds them from the tile's own pixels only (near-white local mean, low chroma, a flat neighbourhood, connected to and thick at the tile edge), never by place or coordinates, and draws them as `--ink` with grain. Amended 29 Nov 2026 (task 20): the survey photographed all of Manhattan, so no pixel within 2 px of the Land_Mask (the 1950 Manhattan enumeration district outlines, carried in the Colour_Mask_Data) is No_Data; a flat bright roof cut by a tile edge had passed the pixel test and was drawn as ink.
- **Tone_Version**: An 8-hex-digit hash of the Tone_Map constants and the Upstream_Layer names. Tile URLs carry it as the query parameter `v`.
- **Colour_Tone**: **[Added 26 Nov 2026]** The Tone_Map of a Historic_Layer from 26 Nov 2026: lightness from each source pixel, colour from the ramp of its Map_Class in the steering's "Map palettes" table (Requirement 56). It replaces the Duotone.
- **Map_Class**: One of `no_data`, `water`, `park`, `street` and `built`, the class whose ramp colours a Colour_Tone pixel.
- **Class_Mask**: The per-tile coverage (0 to 255 per pixel) of `water`, `park` or `street`, rasterised from the Colour_Mask_Data at absolute world-pixel positions.
- **Colour_Mask_Data**: The committed server-only vector file `data/ref/colour_masks.json`: 1950 water, parks and streets with drawn widths, for the Manhattan_Tile_Bounds.
- **Light_Grade**: **[Added 26 Nov 2026]** The Tone_Map of the `today` layer from 26 Nov 2026: hue kept, saturation at 85 %, lightness through fixed levels. It replaces the Muted_Tone.
- **Original_View**: The Then_Layer photograph as taken: the gray value through the levels only, no colour (Requirement 57).
- **Base**: The map's base view, Photo (the colour photo, default) or Map (the Drawn_Map), chosen with the Base_Switch.
- **Base_Switch**: The compact control on the map with the options "Photo" and "Map" (Requirement 60). A Map_Control.
- **Drawn_Map**: The vector 1950 map drawn when the Base is Map (Requirement 58).
- **Basemap_Set**: The Map_Data file of the Drawn_Map's land, piers, water, parks and rail (`basemap.<sha8>.json`).
- **Shoreline_1950**: The 1950 water and pier polygons built by the Shoreline_Builder from TIGER water and the Shoreline_Tile_Set (Requirement 59).
- **Shoreline_Tile_Set**: The raw zoom 15 tiles of the 1951 aerial along the shoreline, recorded once by the coordinator for the Shoreline_Builder.
- **Fallback_Tile**: A fully transparent 256 × 256 PNG that the Tile_Proxy returns in place of an aerial tile it cannot produce, with the response header `X-Tile-Fallback: 1`.
- **Tile_Log_Code**: One of the fixed log codes of the Tile_Proxy: `tile_upstream_error`, `tile_upstream_rate_limited`, `tile_upstream_timeout`, `tile_upstream_no_imagery`, `tile_decode_failed`, `tiles_unconfigured`, `tile_fixture_missing` and `fixture_refused`.
- **Demo_Area**: One of the two areas the Fixture_Tile_Set covers: the East Village around 74 E 7th St (with the post-1950 fixture address), and San Juan Hill (the Frame_Box of its 20 Showcase_EDs, 31-323 to 31-345).
- **Fixture_Tile_Set**: The committed raw upstream tiles under `app/tests/fixtures/map-tiles/<layer>/<z>/<x>/<y>.jpg`, with a `manifest.json` (Tile_Addresses, byte sizes, SHA-256) and a `README.md` that gives the CC BY 4.0 attribution. It covers the Home_Camera and, for each Demo_Area, the Landing_Camera zooms at both Viewports.
- **Tile_Recorder**: The coordinator-run script that downloads the Fixture_Tile_Set once from the Upstream_Tile_Service with `NYC_API_KEY`. It is free and the only map code that uses the network outside the Tile_Proxy. No test runs it.
- **Hero_Image**: The committed, pre-rendered, toned 1951 aerial of Manhattan that Map_Home paints before the Map_Engine loads: one desktop file and one mobile file, each in AVIF and WebP.
- **Hero_Builder**: The deterministic, offline script that stitches the Fixture_Tile_Set tiles of the Home_Camera, tones them with the Tile_Proxy's own Tone_Map, and writes the Hero_Image files.
- **Home_Camera**: The committed camera (centre and zoom per Viewport class) of Map_Home before any Search. It frames Manhattan south of 110th Street, so that both Demo_Areas are in view at both Viewports.
- **Landing_Camera**: The camera at the end of a Flight: centred on the Pin, at the zoom that fits the shown district outlines (and the Pin) inside the visible map area, clamped to 16 to 17 (**[Amended 26 Nov 2026, coordinator]**: 18 drew the aerial upscaled), north-up, with no pitch.
- **Flight**: The eased camera move from the current camera to the Landing_Camera.
- **Panel**: The left column of a Map_App screen at viewports 900 px wide or more: 424 px wide, with an opaque dark ground, holding the brand line, the Map_Search_Field and the screen's content.
- **Bottom_Sheet**: The form the Panel takes below 900 px: a sheet over the bottom of the Map_View with three Sheet_States.
- **Sheet_State**: One of `peek` (the sheet shows its handle and first heading, 132 px high), `half` (50% of the small viewport height) and `full` (the small viewport height minus the 72 px of the floating Map_Search_Field).
- **Map_Search_Field**: The single address field of the Map_App, at the top of the Panel (top of the screen on mobile). It is a Suggestion_Combobox over the Manhattan Suggestions only.
- **Home_Card**: The Panel content of Map_Home before a Search: the `h1` "Who lived here before you?", one lede sentence, the Try_Chip `74 E 7th St, Manhattan`, the San Juan Hill door and a link to the How_It_Works_Page.
- **Record_Panel**: The Panel content of a found Search or a Map_Record: the Panel_Eyebrow, the Summary_Heading, the sub line, the Post_1950_Notice when it applies, the Household_Groups, the Line_Accounting notes, the Callback_Note, the Enumerator_Foot, the facts list and the Report_Link.
- **Panel_Eyebrow**: The Data_Font small-caps line `APRIL 1950 · DISTRICT <ED> · SHEET <S>` (or `SHEETS <S1>, <S2>` when the Line_Matches span several sheets), with sheet numbers as written, or `IMAGE <I>` when a sheet number is null.
- **Summary_Heading**: The Display_Font `h1` of the Record_Panel, built from the count of displayed persons and the Address_Phrase, for example "Ten people lived at *74 East 7th Street.*"
- **Address_Phrase**: The address as submitted, with only its leading direction letter (`E`, `W`, `N`, `S`) and its trailing street type (`St`, `Ave`, `Pl`, `Rd`, `Blvd`, `Dr`, `Ter`, `Sq`) spelled out (`East`, `Street`), and otherwise unchanged. When either token is not in these lists, the Address_Phrase is the address as submitted.
- **Person_Disclosure**: The button after the fourth Person_Row of a Record_Panel that has more than four persons: "Show the other N on this sheet" (or "…on these sheets"), with `aria-expanded`.
- **Line_Accounting**: The rule that every line from the first to the last line of a shown Line_Match segment or Nearby_Household is shown in exactly one of five ways: as a Person_Row; as a withheld line ("N line(s) withheld on request"); as a No_Person_Line (with its Line_Crop when the Page's Geometry_Source is `detected`); as an Unread_Line; or as a person line that the record cannot show (experience Requirement 8.10), which is counted in the statement "N line(s) couldn't be shown".
- **Unread_Line**: A line of a shown segment or Nearby_Household for which the reading holds no Person_Record because the line was not read (Line_Status `not_read` or `read_failed`, or the line lies outside the lines the Household_Reading covers). Unread_Lines are stated as "These lines weren't read: lines …", with their Line_Crops when the Geometry_Source is `detected`.
- **Enumerator_Foot**: The last line of the Record_Panel, "Enumerator <name as written> · <date_started as written>, 1950", with the Header_Crop beside it under experience Requirement 8.2 and 8.3a.
- **District_Overlay**: The drawing of one 1950 ED outline on the Map_View, with its District_Label.
- **District_Label**: The Data_Font small-caps text `DISTRICT <ED> · 1950` of a District_Overlay.
- **Pin**: The mark of the address position (`map_position` point, or the Position_Estimate of an Erased_Address) on the Map_View.
- **Estimated_Pin**: The Pin of an address whose position is a Position_Estimate (Candidate Basis `street_position`): a hollow, dashed ring with no solid core.
- **Pin_Tag**: The paper label beside the Pin: `<ADDRESS> · APRIL 1950` for a found Search, `<ADDRESS>` for any other outcome, with `· ABOUT HERE` added for an Estimated_Pin.
- **Map_Street_Label**: Superseded by Street_Label (amendment of 25 Nov 2026). The first version drew at most 6 Side-street names; Requirement 40 now labels every Label_Eligible street.
- **Map_Overlays**: The District_Overlays, the District_Layer, the Pin, the Pin_Tag, the Place_Pin, the Street_Labels, the Vanished_Streets, the Vanished_Segment, the Neighbourhood_Labels, the Landmark_Markers, the Landmark_Lines and the Exhibition_Markers.
- **Map_Texture**: The film grain, the vignette and the Lamp_Glow drawn over the aerial layers. None of them is baked into a tile.
- **Lamp_Glow**: The soft warm radial light centred on the Pin, drawn with `--lamp-soft`.
- **Compare_Slider**: The then-and-now control: a vertical Divider across the Map_View with a round handle. The Then_Layer shows to the left of the Divider and `today` to its right. **[Amended 30 Nov 2026: Today and the Compare_Slider removed at the owner's reques: the Compare_Slider no longer exists; the map shows one aerial at a time.]**
- **Divider**: The vertical line of the Compare_Slider. Its position is a value from 0 to 100, the percentage of the visible map area's width that lies left of it. **[Amended 30 Nov 2026: Today and the Compare_Slider removed at the owner's reques: no Divider any more.]**
- **Then_Layer**: The Historic_Layer selected by the Year_Switch (`1951` by default, or `1924`).
- **Year_Switch**: The segmented control `1924 · 1951 · TODAY` at the top right of the Map_View. **[Amended 30 Nov 2026: Today and the Compare_Slider removed at the owner's reques: the Year_Switch is `1924 · 1951`.]**
- **Map_Controls**: The Year_Switch, the Compare_Slider with its two Layer_Tags, the zoom-in and zoom-out buttons, the Layers_Control, the What_Is_Here_Control and the Bottom_Sheet handle. They change the view only. None of them is a Choice_Control. **[Amended 30 Nov 2026: Today and the Compare_Slider removed at the owner's reques: the Compare_Slider and its Layer_Tags are no longer Map_Controls.]**
- **Layer_Tag**: The small tags "1951" (or "1924") and "TODAY" on either side of the Divider. Each is a button that moves the Divider to show only its side. **[Amended 30 Nov 2026: Today and the Compare_Slider removed at the owner's reques: no Layer_Tags any more.]**
- **Attribution_Line**: The text that credits the sources of the Map_View: "Aerial survey <year> · © City of New York, CC BY 4.0 · Streets: U.S. Census Bureau TIGER/Line · Building years: NYC PLUTO, NYC Open Data · Census: National Archives", where `<year>` names the aerial years in view (for example "1951 and 2024"), followed by "· Landmarks: sources on each card" while the Landmark_Layer is on.
- **Map_Notice**: A short status text in a corner of the Map_View about the map only, for example the tile error notice.
- **PLUTO_Extract**: The file `data/pluto/pluto_manhattan.json` (gitignored), downloaded by `data/fetch_data.sh` from NYC Open Data dataset `64uk-42ks` (PLUTO 26v3), Manhattan lots only.
- **Lot_Index_Builder**: The deterministic, offline TypeScript script that builds the Lot_Index from the PLUTO_Extract with the existing Street_Normalizer.
- **Lot_Index**: The committed file `data/ref/lot_index.json` (copied to `app/data/` by `copy-data.mjs`). It maps each Lot_Key to one Lot_Entry.
- **Lot_Key**: `<house number>|<Street_Key>`: the house number as written by PLUTO, trimmed and upper-cased (`97 1/2`, `15A`), and the Street_Key of the PLUTO street name.
- **Lot_Entry**: `{ bbl, year, approximate, conflict, lat, lon }`. `year` is the PLUTO `yearbuilt`, `approximate` is true for an Approximate_Year, `conflict` is true when lots with different years share the Lot_Key, and `lat` and `lon` are the PLUTO lot centroid.
- **Approximate_Year**: A PLUTO `yearbuilt` value at or before 1950 that is divisible by 5. Such years are often coarse estimates for old buildings (in the extract, 5,880 lots carry 1910 and 4,163 carry 1900). The count of Approximate_Years that this document and the design quote is replaced by the figure the Lot_Index_Builder report measures (Requirement 19.13).
- **Lot_Match**: The Lot_Entry whose Lot_Key equals the house number and Street_Key of the Lookup's parsed address, directly or through the Alias_Table. There is at most one.
- **Post_1950_Building**: A Lot_Match whose `year` is greater than 1950 and whose `conflict` is false.
- **Post_1950_Notice**: The first sentence of the Record_Panel, the Not_Found_Answer or the Partial_Answer for a Post_1950_Building, for example "This building went up in 2012, after the census."
- **Lot_Route**: The new route handler `GET /api/lot?house=<h>&street=<s>` that returns the Lot_Match of a Manhattan address, or `null`.
- **Exhibition_Marker**: A small house-number mark on the Map_Exhibition for a Street_Index entry that has a Record_URL and a position.
- **Map_Lighthouse_Pages**: The pages the Lighthouse_Check measures for this feature: Map_Home (`/`), the cached `found` Map_Record (`/record/manhattan/74-E-7th-St`) and the Map_Exhibition (`/erased/san-juan-hill`).
- **Map_Chunk_Budget**: The gzip-compressed size limit of the Map_Chunk, measured by the Budget_Check.
- **Fixture_Geometry_Snapshot**: A committed copy of the Page_Geometry that `computeGeometry` returns for the Fixture_Page_Image of ED 31-533 sheet 7, used by the Fixture_Mode seeding in place of decoding the image at every start.

Terms added by the amendment of 25 Nov 2026:

- **Explore_Mode**: The state of a Map_App screen in which the visitor pans, zooms and taps the map with no Search running. Map_Home starts in it.
- **Map_Data**: The committed, offline-built files that the Map_Chunk loads lazily from the Web_App's origin: the District_Set, the Avenue_Label_Set, the Street_Label_Set, the Vanished_Street_Set, the Landmark_Set and the Map_Glyphs. Each file name carries a content hash.
- **Map_Data_Budget**: The gzip-compressed size limit of one Map_Data file, measured by the Budget_Check (Requirement 54).
- **District_Set**: The Map_Data file of every Manhattan 1950 ED outline with a geometry, with its ED ID and nothing else.
- **District_Layer**: The drawing of the District_Set in Explore_Mode, fainter than a District_Overlay, switched by the Layers_Control.
- **Street_Name_Table**: The committed file `data/ref/street_names_1950.json`, compiled by the coordinator from cited sources and seeded from the Alias_Table and the 1950 Sides. It holds the 1950 names of renamed streets (`renames`), the display names that replace TIGER's abbreviated names (`display`), the Street_Keys of the major crosstown streets (`major`) and the TIGER names to leave unlabelled (`exclude`), each with a source.
- **Display_Name**: The name a label or a Place_Card shows for a TIGER street: the TIGER FULLNAME, replaced by its `display` entry of the Street_Name_Table when there is one ("W End Ave" becomes "West End Ave").
- **Name_1950**: The name a street carried in 1950: its `renames` entry of the Street_Name_Table for the stretch the entry covers, otherwise its Display_Name.
- **Today_Name**: **[Added 25 Nov 2026, second coordinator round, answer 3]** The name a label shows after "· today": the `today_label` of the `renames` entry that covers the line's TIGER name and stretch when that `today_label` is not null (the official name today when it differs from the TIGER name, for example "Malcolm X Blvd" for TIGER "Lenox Ave"), otherwise the street's Display_Name.
- **Label_Eligible**: A TIGER street of feature class S1100, S1200 or S1400 that the 1950 data shows existed in 1950: its Street_Key matches a Side of a Manhattan outline with the outline builder's Side matcher (aliases included), or it is the `today` name of a `renames` entry, or its line lies inside the union of the Manhattan 1950 outlines; and it has no `exclude` entry.
- **Avenue_Class**: A Label_Eligible street whose street type is Ave, Blvd or Dr, or whose name is Broadway, Bowery or Park Row, or whose Street_Key is in the `major` list of the Street_Name_Table.
- **Street_Label_Builder**: The deterministic, offline script that builds the Avenue_Label_Set and the Street_Label_Set from TIGER 2024 edges, the Street_Name_Table and the committed outlines.
- **Avenue_Label_Set**: The Map_Data file of the Avenue_Class lines for zoom 13 and above.
- **Street_Label_Set**: The Map_Data file of every Label_Eligible line for zoom 15 and above.
- **Street_Label**: A street name drawn along its street line on the Map_View, showing the Name_1950, with "· today <Today_Name>" after it when the two differ. (The experience spec's Street_Label on the Then_And_Now_Map keeps its meaning there.)
- **Vanished_Street**: Here, a stretch of a 1950 street that is not on today's map, drawn dashed with its name. (The experience spec's Vanished_Street, a Suggestion street with no road today, keeps its meaning for Suggestions.)
- **Vanished_Street_Builder**: The deterministic, offline script that builds the Vanished_Street_Set from the Block_Rule, its intersections, TIGER 2024 edges and the 1950 Sides.
- **Vanished_Street_Set**: The Map_Data file of the Vanished_Streets, each with its 1950 name and the EDs whose Sides name it.
- **Map_Glyphs**: The glyph files (`.pbf`, the MapLibre signed-distance-field format) of the Label_Fonts for the character range U+0000 to U+00FF, generated offline from the OFL font files of the pinned `@fontsource` development dependencies and served from `/map-glyphs/` on the Web_App's origin.
- **Label_Fonts**: IBM Plex Mono (the Data_Font) for Street_Labels and District_Labels, and Inter Tight (the Text_Font) for Neighbourhood_Labels and landmark names.
- **Glyph_Builder**: The deterministic, offline script that writes the Map_Glyphs.
- **Map_Icons**: The project's own small SVG icons, one per Landmark kind, drawn into the Map_Engine from the Map_Chunk with no sprite file.
- **Reverse_Lookup**: Finding the Lot_Point nearest to a map position within the Reverse_Radius.
- **Lot_Point**: One lot of the Lot_Index as Reverse_Lookup sees it: its BBL, its centroid, its Display_Address and its Lot_Entry. Lots that share a BBL form one Lot_Point.
- **Reverse_Radius**: 50 m, measured on the ground from the tap position to a Lot_Point centroid.
- **Reverse_Grid**: The server-side spatial index of the Lot_Points, built in memory from the Lot_Index on first use, with square cells of 100 m.
- **Display_Address**: The address of a Lot_Point as the Place_Card shows it and a Search takes it: the house number, then the Display_Name of the Lot_Key's Street_Key formatted by the existing Street_Normalizer ("74 E 7th St"). For a lot whose Lot_Keys cover a range, the lowest and highest numbers joined by an en dash ("242–248 W 64th St").
- **Search_Address**: The address a Place_Card's primary action submits: the Display_Address, using the lowest house number for a range, with the city `Manhattan`.
- **Lot_Photo**: **[Added 30 Nov 2026]** The 1939–41 NYC tax photograph of a lot (NYC Municipal Archives, 1940s Tax Department photographs, REC 0040), found by the lot's BBL and shown resized at the top of the Place_Card, the Place_Facts and the Map_Record, with the Archives' credit.
- **Photo_Route**: **[Added 30 Nov 2026]** The route handler `GET /api/photo?bbl=<BBL>` that finds a Lot_Index lot's Lot_Photo at the Municipal Archives' Preservica portal and answers it as a resized JPEG, or 404 when the lot has none.
- **Here_Route**: The new route handler `GET /api/here` that answers a Reverse_Lookup (`?lat=&lon=`) or a Lot_Point by BBL (`?bbl=`) with the facts of a Place_Card.
- **Place_Card**: The Panel (or Bottom_Sheet) card of a tapped place: the Display_Address or the "no lot" statement, the year built, the 1950 districts with their Sides, the Neighbourhood_1950, the Nearest_Landmark, the primary action and the Municipal Archives link-out.
- **Place_Pin**: The mark of a Place_Card's Lot_Point centroid, or of the tap position when no lot is found.
- **Place_Action**: The one primary action of a Place_Card with a lot: the button "See who lived here in April 1950".
- **What_Is_Here_Control**: The button "What's here?" that runs a Reverse_Lookup at the centre of the visible map area, for keyboard and screen-reader use, with a crosshair shown at that centre while the map canvas or the button has focus.
- **Neighbourhood_1950**: The `name_1950` of the Neighbourhood whose point is nearest to a position, within 1,500 m.
- **Nearest_Landmark**: The Landmark with a Point geometry nearest to a position, within 300 m, with its distance rounded to 10 m.
- **Landmark_Table**: The committed file `data/ref/landmarks_1950.json`, compiled by the coordinator from cited sources, holding the Landmarks and the Neighbourhoods of Requirement 47.
- **Landmark**: One entry of the Landmark_Table's `landmarks`: a place as it stood in April 1950, standing, operating or under construction then, many gone today. (Not the district-resolver's `landmark` Side kind.)
- **Neighbourhood**: One entry of the Landmark_Table's `neighborhoods`: a name New Yorkers used circa 1950 for part of Manhattan, with a label point.
- **Landmark_Validator**: The offline check that a Landmark_Table meets the schema and rules of Requirement 47.
- **Landmark_Builder**: The deterministic, offline script that validates the Landmark_Table, places Landmarks given only by a Corner_Text, builds Landmark_Lines from their routes, and writes the Landmark_Set and its report.
- **Corner_Text**: A `location_text` of the form `<street> & <street>` or `<street> and <street>`, naming one street corner.
- **Route**: The structured route of a line Landmark: a list of legs `{ along, from, to }`, each naming a TIGER street and two cross streets or places.
- **Landmark_Line**: The line geometry the Landmark_Builder makes for a Landmark with a Route, by following the TIGER 2024 edges of each leg's `along` street between the corners of `from` and `to`.
- **Landmark_Set**: The Map_Data file of the placed Landmarks (with their Landmark_Lines) and the placed Neighbourhoods, holding only the fields the Map_App shows.
- **Landmark_Marker**: The Map_Icon and name label of a Landmark with a Point geometry, shown from its `min_zoom`.
- **Landmark_Layer**: The Landmark_Markers and Landmark_Lines, switched by the Layers_Control.
- **Landmark_Card**: The Panel (or Bottom_Sheet) card of a Landmark: name, today's name, its state in 1950, its fate, the note, the sources as links and the Compare_Action. **[Amended 30 Nov 2026: Today and the Compare_Slider removed at the owner's reques: no Compare_Action.]**
- **Compare_Action**: The button "Compare with today" of a Landmark_Card, which centres the map on the Landmark and puts the Divider through it. **[Amended 30 Nov 2026: Today and the Compare_Slider removed at the owner's reques: the Landmark_Card has no Compare_Action any more.]**
- **Neighbourhood_Label**: The name of a Neighbourhood drawn at its point from zoom 11 to below 15, with a second, smaller line "today: <name_today>" when the Neighbourhood's `name_today` is not null and differs. **[Amended 1 Dec 2026, owner: the "today:" line was dropped on 29 Nov (Req 61.7); the neighbourhoods of the other boroughs and Manhattan's further names come from the Place_Names of Requirement 64.]**
- **Landmarks_In_View**: The Panel list, in text, of the Landmarks whose Point or Landmark_Line is in the visible map area.
- **Layers_Control**: The button "Layers" over the Map_View that opens a small group of four checkboxes, "1950 districts", "Landmarks", "Street names" and "Neighbourhoods", each switching one map layer on or off.
- **Camera_URL**: The query parameters of a Map_App URL that carry the view: `at=<lat>,<lon>,<zoom>z`, and at most one of `place=<BBL>` or `landmark=<id>`.
- **Card_Actions**: The close button, the Place_Action, the Compare_Action, the "Share" button (Requirement 52.9) and the link-outs of a Place_Card or Landmark_Card. None of them is a Choice_Control. **[Amended 30 Nov 2026: Today and the Compare_Slider removed at the owner's reques: no Compare_Action.]**
- **Landmark_Fixture**: The small committed test file `app/tests/fixtures/map/landmarks_fixture.json`: a valid Landmark_Table holding entries copied unchanged from the committed Landmark_Table for the Demo_Areas, used by the E2E_Suite and the Component_Tests. Invalid tables for the Landmark_Validator tests are generated in the tests and never committed.

Terms added 2 Dec 2026 (Requirement 67, Walk the block):

- **Block_Route**: The route handler `GET /api/block?bbl=<BBL>[&t=<Photo_Token>]` that returns the listing of a block's lots from the Municipal Archives' Preservica portal.
- **Thumb_Route**: The route handler `GET /api/photo/thumb?io=<IO_uuid>&t=<Thumb_Token>` that returns a lot photograph's portal thumbnail (150 × 150 PNG).
- **Thumb_Token**: The HMAC token that admits a Thumb_Route request, validated by the same secret as the Photo_Token.
- **Block_Walk**: The modal dialog that shows every lot of a block's photos in order, stepped with Previous building / Next building buttons or arrow keys, with a filmstrip of thumbnails.
- **Block_Listing**: The list of lots on one block returned by the Block_Route, each with its BBL, lot number, 1940 address, Photo_Token and Thumb_Route URL.

## Requirements

### Requirement 1: Every line of a shown household is accounted for

**[Carry-over from experience group 12]**

**User Story:** As a visitor, I want every handwritten line of my address and of the nearby numbers to be either a person, a stated gap or a withheld line, so that nothing on the page is silently dropped.

#### Acceptance Criteria

1. FOR ALL shown Line_Match segments of a Record_Panel or Record_Page, and FOR ALL Nearby_Households of a Not_Found_Answer or Partial_Answer, THE Web_App SHALL show every line from the first to the last line under exactly one Line_Accounting category (line-accounting property).
2. WHEN a Nearby_Household has a Person_Record for some of its lines and not for others, THE Not_Found_Answer SHALL show the Person_Rows of the read lines and SHALL state each other line as an Unread_Line ("These lines weren't read: lines …") when the Household_Reading did not cover it, or as a No_Person_Line ("No person recorded on line(s) …") when the Household_Reading covered it and returned no Person_Record, and SHALL show no Line_Crop without either a Person_Row or one of those statements beside it.
3. WHEN a Nearby_Household has no Person_Record and its Line_Status is `no_persons`, THE Not_Found_Answer SHALL state "No person recorded on line(s) …" with the Line_Crops, and SHALL show no Line_Crop without that statement.
4. WHEN the Record_Panel of the `found` Fixture_Scenario (74 E 7th St, world `main`) is shown, THE Record_Panel SHALL show lines 1 to 10 as Person_Rows, line 12 as "1 line withheld on request", and each of lines 11, 13 and 14 with its Line_Crop under the Line_Accounting statement that the Household_Reading's coverage data supports: "No person recorded on lines 11, 13 and 14" for lines the reading covered and found no Person_Record on, or "These lines weren't read: lines …" for lines the reading did not cover. The statement SHALL be chosen from the coverage data, not from a fixed rule, and THE Record_Panel SHALL drop none of lines 11 to 14.
5. THE Web_App SHALL state "No one at home", or any other reason why a line holds no person, only when that text comes from a field of the reader result. The reader result has no such field today, so the Web_App SHALL show the Line_Crops of those lines and let the handwriting speak.
6. THE Component_Tests SHALL check criterion 1 as a property over generated segments and Nearby_Households (line ranges, Person_Records on some lines, suppressed lines, Line_Status values, Geometry_Source values), and SHALL check criterion 4 on the Fixture_Data.
7. **[Added 25 Nov 2026, coordinator answer 4]** WHILE Fixture_Mode is on, THE Fixture_Mode seeding SHALL take the coverage of the fixture Household_Reading from the `transcribed_lines` declaration of the Household_Fixture, so that the Line_Accounting statements of criterion 4 follow the lines the fixture actually transcribed.

### Requirement 2: The "also written" count counts only written numbers

**[Carry-over from experience group 12. Amends page-reader Requirement 25 and experience Requirement 37.7.]**

**User Story:** As a visitor, I want to know where else my number was written, without the count being inflated by lines that only carry a number forward, so that the hint means what it says.

#### Acceptance Criteria

1. THE page reader SHALL add to a Nearby_Household's `also_on` list only runs whose first line has the house number written on that line, and SHALL leave out runs whose house number comes only from the Carry_Forward of an earlier line or page.
2. THE Not_Found_Answer and the Partial_Answer SHALL show one text line per `also_on` entry, "Also written in district {ED}, image {n}, line {line}", for at most 5 entries in `also_on` order, followed by "and {k} more" when more remain, and SHALL show no count of lines.
3. THE Web_App SHALL contain no text "also appears on" followed by a line count.
4. THE Component_Tests SHALL include a property over generated Address_Line sequences that every `also_on` entry starts at a line with a written house number, and an example in which a run carried over a page break adds no `also_on` entry.
5. WHEN the change of criterion 1 is made, THE existing page-reader tests, apart from the `also_on` expectations this requirement changes, and the Reader_Harness baseline SHALL pass unchanged.

### Requirement 3: The partial answer says each number once

**[Carry-over from experience group 12. Amends experience Requirement 38.2.]**

**User Story:** As a visitor whose search stopped early, I want the counts stated once, plainly, so that the answer reads as one calm statement.

#### Acceptance Criteria

1. THE Partial_Answer SHALL show the Search_Report `message` verbatim as its lead sentence and SHALL not repeat the `pages_read` and `total_pages` figures, or a per-cause count already stated in that message, anywhere else in the answer.
2. THE Partial_Answer SHALL keep the Pages_Read_List per ED, the budget statement of experience Requirement 38.8 and the Partial_Retry button of experience Requirement 38.6.
3. THE Component_Tests SHALL verify for the `partial` Fixture_Scenario that the text of the answer outside the Pages_Read_List contains the figures of `pages_read` and of `total_pages` exactly once each.

### Requirement 4: A short, calm progress line

**[Carry-over from experience group 12. Amends experience Requirements 6.3 and 40.1.]**

**User Story:** As a visitor waiting for the pages to be read, I want one short line of progress and a quieter line for the rest, so that the wait feels calm rather than busy.

#### Acceptance Criteria

1. WHILE a scan is in progress, THE Ledger_Line SHALL show one primary line: "District {ED} · sheet {k} of {n}" for a Lookup of one ED, or "District {ED} · {i} of {m} districts" for a Lookup of several EDs. **[Amended 25 Nov 2026: see criterion 6 for the line before the first finished sheet]**
2. WHILE a scan is in progress, THE Ledger_Line SHALL show at most one detail line, in the Data_Font at the size of the labels in `--smoke`, holding the Lookup_Page_Count with the Lookup page total ("38 of 150 pages") when the Lookup has several EDs, the Duration_Estimate when it exists, and "· {k} couldn't be read" when pages have failed.
3. THE Ledger_Line SHALL keep the counter, the estimate and the cap rules of experience Requirement 40.2 to 40.9, and SHALL not show the Boundary_Text Sides while a scan is in progress (the Sides appear in the Record_Panel facts list and in the map's accessible text).
4. FOR ALL Fixture_Scenarios, THE primary line SHALL be at most 40 characters and the detail line at most 48 characters.
5. THE Ledger_Line SHALL change its text only when an API response arrives, and SHALL use no animation on the figures other than the 300 ms opacity fade of a changed line (none under `prefers-reduced-motion: reduce`).
6. **[Added 25 Nov 2026]** WHILE no sheet of a one-ED Lookup has finished scanning, THE Ledger_Line SHALL show the primary line "District {ED} · {n} sheets" (for example "District 31-533 · 34 sheets"), and SHALL show "sheet {k} of {n}" only from the first finished sheet on, so that the line never reads "sheet 0 of {n}".

### Requirement 5: Headroom on the Record_Page

**[Carry-over from experience group 12]**

**User Story:** As the owner, I want the Record_Page to load only what its state needs, so that it has headroom above its Lighthouse floor before the map arrives.

#### Acceptance Criteria

1. THE Web_App SHALL load the code of the Not_Found_Answer, the Partial_Answer, the Not_Placed_Screen, the not covered screen, the Service_State screens, the Reading_Screen and the Page_Viewer only when the state that shows them is reached, and SHALL include none of them in the first-load JavaScript of the Record_Page.
2. THE Budget_Check SHALL list the first-load chunks of the Record_Page and SHALL fail WHEN any of them contains the code of a component of criterion 1.
3. WHEN the first task group of this feature is complete, THE Lighthouse_Check SHALL report a performance score of at least 96 for the cached `found` Record_Page, measured before the Map_Engine is added. **[Waived 25 Nov 2026, coordinator answer 1: the group 1 checkpoint measured 94; the Manhattan Record_Page becomes the Map_Record, which Requirement 29.9 measures in the performance task group. This criterion is kept for its history and is no longer a gate.]**
4. THE Server_Rendered_Record SHALL keep its markup and its hydration rules (experience Requirement 33.2 and 33.5) when its code is split.

### Requirement 6: A faster regression check

**[Carry-over from experience group 12]**

**User Story:** As the builder, I want the regression check to stay well inside its 50-second limit, so that new map tests do not push it over.

#### Acceptance Criteria

1. THE Fixture_Mode seeding SHALL read the Page_Geometry of ED 31-533 sheet 7 from the Fixture_Geometry_Snapshot and SHALL not decode the Fixture_Page_Image to compute it at start.
2. THE Component_Tests SHALL include one test that computes the Page_Geometry from the Fixture_Page_Image and fails WHEN it differs from the Fixture_Geometry_Snapshot.
3. WHEN the first task group of this feature is complete, THE Regression_Check SHALL finish in at most 42 seconds on the owner's machine, so that later groups keep at least 8 seconds of margin under the 50-second limit of experience Requirement 28.8. **[Amended 25 Nov 2026, coordinator answer 3: superseded by criterion 5 for every later group.]**
4. THE Component_Tests added by this feature after the first task group SHALL add at most 5 seconds in total to the Regression_Check with `PROPERTY_QUICK=1`.
5. **[Added 25 Nov 2026]** WHEN any task group after the first is complete, THE Regression_Check SHALL finish in at most 45 seconds on the owner's machine, and SHALL never take more than the hard cap of 50 seconds.

### Requirement 7: Map engine

**User Story:** As the owner, I want an open-source map engine with no account and no paid service, so that the map costs nothing and depends on nothing I don't control.

#### Acceptance Criteria

1. THE Web_App SHALL use the Map_Engine `maplibre-gl` from the npm registry, pinned in `app/package.json` to the exact version `6.18.0` with no range prefix (or to `5.24.1` only when 6.18.0 exceeds the Map_Chunk_Budget or blocks a required feature), and SHALL use no Google, Mapbox or other map service, SDK or account.
2. THE Map_Engine SHALL take its raster sources only from the Tile_Proxy and its overlay data, Map_Data and Map_Glyphs only from the Web_App's own origin, and THE Map_App SHALL make no request to any other host. **[Amended 25 Nov 2026]**
3. THE Map_App SHALL draw the Pin_Tag, the Layer_Tags and the Map_Notices as DOM text in the self-hosted fonts, SHALL draw the District_Labels, Street_Labels, Neighbourhood_Labels and Landmark_Marker names with Map_Engine symbol layers using only the Map_Glyphs (Requirement 42), and SHALL request no glyph, sprite or style file from any other host and no sprite file at all. **[Amended 25 Nov 2026, Assumption A11]**
4. THE Web_App SHALL load the Map_Chunk with a dynamic import, so that the Map_Chunk is not part of the first-load JavaScript or CSS of any route.
5. THE Map_Engine SHALL run north-up with drag rotation, touch rotation and pitch disabled.
6. THE Map_Engine SHALL keep the camera inside the Manhattan_Tile_Bounds and between zoom 11 and zoom 19.5, and SHALL set the bounds of each raster source to the Manhattan_Tile_Bounds and its maximum zoom to 18, so that it requests no tile outside the Proxied_Zoom_Range or the Manhattan_Tile_Bounds. **[Amended 1 Dec 2026, owner: whole city ("it doesn't load the full map. even if I zoom out"; "do it only for 1951 for now"): see Requirement 63]** The camera stays over the survey in view (the City_Tile_Bounds for 1951, the Manhattan_Tile_Bounds for 1924), zooms out no further than that survey in view (Requirement 63.4) and in no case below 8.5; the raster sources are bounded by the City_Tile_Bounds.
7. THE amendment of experience Requirement 28.11 (packages) SHALL add `maplibre-gl` as the one package this feature adds to the runtime dependencies.
8. **[Added 25 Nov 2026]** THE Map_Engine SHALL let the visitor pan and zoom anywhere inside the Manhattan_Tile_Bounds on every Map_App screen, in Explore_Mode and after a Search, with mouse drag, wheel, pinch, double-tap, the keyboard and the zoom buttons. **[Amended 1 Dec 2026, owner: whole city ("it doesn't load the full map. even if I zoom out"; "do it only for 1951 for now"): see Requirement 63]** Anywhere over the survey in view.

### Requirement 8: Tile proxy requests

**User Story:** As the owner, I want one narrow tile route that only serves known layers inside Manhattan, so that the key is used only for what the map needs.

#### Acceptance Criteria

1. WHEN the Tile_Proxy receives a request whose layer is an Aerial_Layer, whose z is a Canonical_Integer in the Proxied_Zoom_Range, whose x and y are Canonical_Integers from 0 to 2^z − 1, whose tile extent intersects the Manhattan_Tile_Bounds, and whose query holds no parameter other than `v`, THE Tile_Proxy SHALL answer with a toned tile or a Fallback_Tile under Requirements 9 and 10.
2. IF the layer is not an Aerial_Layer, or z, x or y is not a Canonical_Integer in its range, or the query holds a parameter other than `v`, THEN THE Tile_Proxy SHALL return HTTP 404 with the JSON body `{"error":"not_found"}` and SHALL make no upstream request.
3. IF the tile extent does not intersect the Manhattan_Tile_Bounds, THEN THE Tile_Proxy SHALL return HTTP 404 `not_found` and SHALL make no upstream request. **[Amended 1 Dec 2026, owner: whole city ("it doesn't load the full map. even if I zoom out"; "do it only for 1951 for now"): see Requirement 63]** The City_Tile_Bounds, and the Proxied_Zoom_Range is 10 to 18; a 1924 tile wholly outside the Manhattan_Tile_Bounds is answered with the `--ink` ground and no upstream request (Requirement 63.3).
4. THE Tile_Proxy SHALL build the upstream URL only from the Upstream_Tile_Service root, the Upstream_Layer of the allowlisted layer and the validated integers z, x and `y_tms = 2^z − 1 − y`, and SHALL accept no other part of the request into the upstream URL.
5. THE Tile_Proxy SHALL answer only `GET` and `HEAD`, and SHALL return HTTP 405 for any other method.
6. THE Tile_Proxy SHALL send the `NYC_API_KEY` value only in the `Ocp-Apim-Subscription-Key` request header to the Upstream_Tile_Service, and SHALL put it in no URL.

### Requirement 9: Tile toning and caching

**User Story:** As a visitor, I want the old aerials in the product's warm print tones with no seams, and served fast from the CDN, so that the map feels like one photograph.

#### Acceptance Criteria

1. WHEN the upstream tile of a Historic_Layer is received and decoded, THE Tile_Proxy SHALL apply the Duotone with `sharp` and return a 256 × 256 `image/jpeg` of at most 45 KB.
2. WHEN the upstream tile of the `today` layer is received and decoded, THE Tile_Proxy SHALL apply the Muted_Tone and return a 256 × 256 `image/jpeg` of at most 45 KB.
3. FOR ALL tiles of one Aerial_Layer, THE Tone_Map SHALL map each source pixel outside the No_Data area to its output colour by the same fixed function, using no statistic of the tile, so that two equal source pixels give equal output pixels in any two tiles and adjacent tiles show no seam (pure per-pixel property).
4. FOR ALL Duotone output pixels outside the No_Data area, THE colour SHALL lie on the line from `#2E241B` to `#F3EDE1` within a tolerance of 3 per channel before JPEG encoding.
5. FOR ALL Muted_Tone output pixels, THE HSL saturation SHALL be at most half the saturation of the source pixel.
6. WHEN the request's `v` equals the current Tone_Version, THE Tile_Proxy SHALL return the toned tile with `Cache-Control: public, max-age=31536000, s-maxage=31536000, immutable`, `CDN-Cache-Control: public, max-age=31536000, immutable` and `X-Content-Type-Options: nosniff`, so that the Vercel CDN caches it (Vercel caches a function response at the CDN only when `s-maxage` or `CDN-Cache-Control` is present; `max-age` alone reaches only the browser).
7. WHEN the request's `v` is missing or differs from the current Tone_Version, THE Tile_Proxy SHALL return the toned tile with `Cache-Control: public, max-age=300, s-maxage=300` and `CDN-Cache-Control: public, max-age=300`.
8. THE Map_App SHALL request every tile with the current Tone_Version as `v`.
9. THE Tile_Proxy SHALL copy no header of the upstream response into its own response, and SHALL write no metadata of the upstream image into the toned tile.
10. THE Tile_Proxy SHALL bake no grain, vignette or Lamp_Glow into any tile, except that it SHALL draw the No_Data area of a Historic_Layer tile as `--ink` with a fixed grain seeded only by the pixel position, so that the same source tile gives byte-identical output on every run (change approved by the coordinator, 26 Nov 2026).

### Requirement 10: Tile proxy failures and the key

**User Story:** As the owner, I want upstream trouble to show as a quiet gap in the map instead of an error, and the key never to leave the server, so that a bad minute upstream costs nothing and leaks nothing.

#### Acceptance Criteria

1. IF the upstream request fails, returns a status other than 200, 404 or 429, returns a body larger than 1 MB, or returns a body that does not decode as an image, THEN THE Tile_Proxy SHALL return HTTP 200 with a Fallback_Tile, `Cache-Control: public, max-age=60, s-maxage=60`, `CDN-Cache-Control: public, max-age=60` and `X-Tile-Fallback: 1`, and SHALL log `tile_upstream_error` or `tile_decode_failed`.
2. IF the upstream request returns HTTP 429, THEN THE Tile_Proxy SHALL return a Fallback_Tile with `Cache-Control: public, max-age=60, s-maxage=60` and `CDN-Cache-Control: public, max-age=60`, SHALL log `tile_upstream_rate_limited`, and SHALL not retry.
3. IF the upstream request returns HTTP 404, THEN THE Tile_Proxy SHALL return a Fallback_Tile with `Cache-Control: public, max-age=86400, s-maxage=86400` and `CDN-Cache-Control: public, max-age=86400` and SHALL log `tile_upstream_no_imagery`.
4. IF the upstream request takes more than 8 seconds, THEN THE Tile_Proxy SHALL abort it, return a Fallback_Tile with `Cache-Control: public, max-age=60, s-maxage=60` and `CDN-Cache-Control: public, max-age=60` and log `tile_upstream_timeout`.
5. IF `NYC_API_KEY` is not set and Fixture_Mode is off, THEN THE Tile_Proxy SHALL return a Fallback_Tile with `Cache-Control: no-store`, SHALL log `tiles_unconfigured` and SHALL make no upstream request.
6. THE Tile_Proxy SHALL answer every request of Requirement 8.1 with an image and SHALL return no HTML error page, stack trace or upstream body.
7. THE Tile_Proxy SHALL log only a Tile_Log_Code, the layer, z, the upstream HTTP status when there is one, and the elapsed milliseconds, and SHALL log no x, no y, no URL, no header, no client address and no key.
8. FOR ALL Tile_Proxy responses, including those for failing, rate-limited, slow, oversized and erroring upstream responses whose bodies, headers or error messages contain the key, THE response headers, the response body and every log line SHALL contain no byte sequence of the `NYC_API_KEY` value (key-secrecy property).
9. THE production build output (the HTML, the client chunks, the CSS and the source maps under `.next/static`) SHALL contain neither the `NYC_API_KEY` value nor the host `api.nyc.gov`, and the Component_Tests SHALL check this on a build made with an obvious fake key.
10. THE `.env.example` file SHALL name `NYC_API_KEY` with an empty value and a comment, and no committed file SHALL contain a value for it.

### Requirement 11: Map tiles in Fixture_Mode

**User Story:** As the builder, I want the map to run on committed tiles with no network, so that the demo, the tests and the screenshots are free and repeatable.

#### Acceptance Criteria

1. WHILE Fixture_Mode is on, THE Tile_Proxy SHALL read raw tiles only from the Fixture_Tile_Set, SHALL apply the same Tone_Map as outside Fixture_Mode, and SHALL make no network request.
2. IF Fixture_Mode is on and the Tile_Address is not in the Fixture_Tile_Set, THEN THE Tile_Proxy SHALL return a Fallback_Tile with `X-Tile-Fallback: 1`, SHALL log `tile_fixture_missing` and SHALL make no network request.
3. IF `READER_FIXTURES=1` and `VERCEL_ENV=production` are both set, THEN THE Tile_Proxy SHALL refuse Fixture_Mode, return HTTP 503 and log `fixture_refused`, as experience Requirement 24.2 requires of the image routes.
4. THE Fixture_Tile_Set SHALL hold, for the Aerial_Layers `1951` and `today`, every tile that the Map_View requests at the Home_Camera at both Viewports and, for each Demo_Area, every tile that it requests at the Landing_Camera of the Demo_Area's scenarios at both Viewports, with the zoom levels on either side of a fractional landing zoom; for `1951` and `today` also the cameras of the Screenshot_Set entries that these cameras do not cover (amended 29 Nov 2026, task 19.2: the `map-explore-z16` `east-village` camera and the Search landings of the `rate_limited` and `address_not_on_map` Fixture_Scenarios, the latter resolved by the real resolver over the committed data with no geocoder request); and for the Aerial_Layer `1924`, the Landing_Camera tiles of each Demo_Area only. **[Amended 30 Nov 2026: Today and the Compare_Slider removed at the owner's reques: for `1951` only where this criterion says `1951` and `today`; the `today` tiles were removed from the Fixture_Tile_Set.]**
5. THE Fixture_Tile_Set SHALL hold at most 900 tiles and at most 12 MB in total, and THE Tile_Recorder SHALL exit with a non-zero status and write nothing when either limit would be exceeded.
6. THE Tile_Recorder SHALL read `NYC_API_KEY` from the environment only, SHALL write it to no file, SHALL write the tiles and `manifest.json` with sorted keys and no timestamp, and SHALL be run only by the coordinator, outside any agent session, so that the key never enters an agent session.
7. THE Component_Tests SHALL verify that every Fixture_Tile_Set file is listed in `manifest.json` with its SHA-256, and that no file of the Fixture_Tile_Set and no fixture under `app/tests/fixtures/` contains the string `Ocp-Apim` or a value read from `NYC_API_KEY` when one is set.
8. THE Component_Tests and the E2E_Suite SHALL make no request to the Upstream_Tile_Service, and the Component_Test setup SHALL fail any test that calls `fetch` with a URL on `api.nyc.gov`.
9. **[Added 25 Nov 2026]** THE Fixture_Tile_Set SHALL gain tiles for the explore features only where a Landmark_Fixture camera (the Compare_Action camera of the Landmark used by the E2E_Suite) needs tiles that criterion 4 does not already hold, and THE Tile_Recorder's dry plan SHALL list those added tiles separately; the limits of criterion 5 stay. **[Amended 30 Nov 2026: Today and the Compare_Slider removed at the owner's reques: the Landmark_Fixture camera stays (the Landmark_Card screens open there), for `1951` only.]**

### Requirement 12: The map view

**User Story:** As a visitor, I want a full-screen 1951 aerial in warm print tones, lit like a photograph on a table, so that I feel I'm looking at the city as it was.

#### Acceptance Criteria

1. THE Map_View SHALL fill the whole viewport behind the Panel or the Bottom_Sheet on every Map_App screen.
2. THE Map_View SHALL show the Then_Layer left of the Divider and the `today` layer right of it, under Requirement 21. **[Amended 30 Nov 2026: Today and the Compare_Slider removed at the owner's reques: THE Map_View SHALL show the Then_Layer the Year_Switch selects over the whole Map_View; Requirement 21 is withdrawn.]**
3. THE Map_View SHALL draw over the aerial layers a static film grain as an inline SVG `feTurbulence` texture at an opacity between 3% and 5%, and a vignette that darkens the edges of the Map_View toward `--ink`, neither of which receives pointer events.
4. WHILE a Pin is shown on Map_Home or a Map_Record, THE Map_View SHALL draw the Lamp_Glow centred on the Pin, moving with the Pin, with no flicker.
5. THE Map_View SHALL show the Attribution_Line under Requirement 31.
6. THE Map_View SHALL show zoom-in and zoom-out buttons with the accessible names "Zoom in" and "Zoom out", each at least 44 × 44 px, so that zoom works with a single pointer and no drag.
7. THE Panel SHALL have an opaque ground of `--ink` or a darkened mix of `--ink` and `--sepia`, with no backdrop blur, so that text contrast is measured against a known colour.
8. THE Map_App SHALL keep the Design_Tokens as its only colours (experience Requirement 1.1), with the Duotone end points `#2E241B` and `#F3EDE1` being the `--sepia` and `--paper` tokens.
9. **[Added 25 Nov 2026]** THE Map_View SHALL place the Year_Switch, the Layers_Control and the What_Is_Here_Control together at its top right (below the floating Map_Search_Field below 900 px), and the zoom buttons at its right edge, so that none of them covers the Panel, the Attribution_Line or another control.
10. **[Added 25 Nov 2026]** WHILE the Map_View is in Explore_Mode, THE Map_View SHALL draw the District_Layer, the Street_Labels, the Vanished_Streets, the Neighbourhood_Labels and the Landmark_Layer of every layer the Layers_Control has on, at the zooms their requirements give.

### Requirement 13: Map overlays

**User Story:** As a visitor, I want the 1950 district, my address and the old street names drawn clearly over the photograph, so that I can see where the household lived and what the street was called.

#### Acceptance Criteria

1. WHILE the zoom is below 14, THE District_Overlay SHALL be drawn as a solid 1 px `--lamp` line at 70% opacity, with no fill and no District_Label.
2. WHILE the zoom is from 14 to below 16, THE District_Overlay SHALL be drawn as a 1.5 px `--lamp` line dashed 6 px on and 4 px off, with its District_Label at the outline's interior label point.
3. WHILE the zoom is 16 or more, THE District_Overlay SHALL be drawn as a 1.5 px `--lamp` line dashed 6 px on and 4 px off with a `--lamp-soft` fill, and its District_Label SHALL run along the outline's longest edge in view, rotated to that edge, reading left to right (rotation between −90 and 90 degrees).
4. WHEN the Candidate `geometry` of a shown district is null, THE Map_View SHALL draw no District_Overlay for that district, and THE Panel SHALL show its Sides with the statement of experience Requirement 13.10.
5. THE Pin SHALL be a 12 px `--paper` dot with a 2 px `--lamp` ring and a soft `--lamp-soft` halo of 28 px radius, and an Estimated_Pin SHALL be a 14 px hollow ring dashed in `--lamp` with no dot.
6. THE Pin_Tag SHALL be set in the Data_Font small caps in `--sepia` on a `--paper` chip beside the Pin, with the text defined in the Glossary, and SHALL not cover the Pin.
7. WHILE the zoom is 16 or more, THE Map_View SHALL draw at most 6 Map_Street_Labels for the streets of the Sides of the shown districts, placed along today's street line of the same Street_Key from the Map_Tiles, with no label over another label, the Pin, the Pin_Tag or a District_Label. **[Superseded 25 Nov 2026 by Requirement 40: every Label_Eligible street gets a Street_Label, and the Sides of a shown district are labelled by the same rule.]**
8. WHERE a Map_Street_Label's 1950 name differs from today's name of the same street (an Alias_Table pair), THE Map_Street_Label SHALL show the 1950 name with a second, smaller line "today: <today's name>". **[Superseded 25 Nov 2026 by Requirement 40.4: the 1950 name comes from the Street_Name_Table, and the today name follows on the same line.]**
9. WHERE a Vanished_Segment exists, THE Map_View SHALL draw it as a dashed `--oxblood` line on a 1 px `--paper` casing with the Vanished_Label on a `--paper` chip in `--oxblood`, on both sides of the Divider. **[Amended 25 Nov 2026: the Vanished_Streets of Requirement 41 use the same line style.]** **[Amended 30 Nov 2026: Today and the Compare_Slider removed at the owner's request: one aerial, so no Divider sides or `TODAY` view.]**
10. THE Map_Overlays SHALL be drawn once over both sides of the Divider, at the same screen positions on both sides. **[Amended 25 Nov 2026, second coordinator round, answer 6: "drawn once" means each overlay appears once to the visitor, with no visible seam at the Divider; the Then_Layer map and the today map may each draw identical copies under one camera.]** **[Amended 30 Nov 2026: Today and the Compare_Slider removed at the owner's reques: one map, so once over the one aerial.]**
11. THE Map_View SHALL show every text label on a chip or with a halo so that its contrast against its own backing is at least 4.5:1, and SHALL give the District_Overlay line a contrast of at least 3:1 against the `--sepia` end of the Duotone.
12. THE Map_Overlays SHALL show no person's name, age, occupation or other Person_Record value, and no race information.
13. WHEN a Search shows several districts (a Not_Found_Answer, a Partial_Answer or a Lookup over several EDs), THE Map_View SHALL draw every candidate district's District_Overlay with its District_Label, with no selectable outline and no button (experience Requirement 41.7).
14. **[Added 25 Nov 2026]** WHILE the Layers_Control has "1950 districts" on and the zoom is 14 or more, THE Map_View SHALL draw the District_Layer as a 1 px `--lamp` line at 35% opacity with no fill, with each District_Label from zoom 17 (**[Amended 26 Nov 2026, coordinator: from 16 the labels buried the Street_Labels]**), so that every 1950 district can be seen while exploring; the District_Overlays of a Search or record SHALL be drawn over it in the style of criteria 1 to 3 whether the layer is on or off.
15. **[Added 25 Nov 2026]** THE Map_View SHALL place no Street_Label, District_Label, Neighbourhood_Label or Landmark_Marker over the Pin, the Pin_Tag or the Place_Pin, and SHALL let the District_Labels of a Search or record take precedence over every other label where two collide.
16. **[Added 25 Nov 2026, coordinator's visual issue list]** WHEN a Search shows several District_Overlays, THE Map_View SHALL draw every candidate that has a geometry (all four for the `erased_w63` scenario), SHALL fit all of them with the Pin_Tag inside the visible map area with no part of the Pin_Tag clipped, and SHALL place their District_Labels so that no two overlap.

### Requirement 14: Map loading and error states

**User Story:** As a visitor on a slow connection or during an outage, I want the map to show what it has and say plainly when the photographs aren't coming, so that I'm never left staring at a broken map.

#### Acceptance Criteria

1. WHILE the Map_Chunk has not loaded, THE Map_Home SHALL show the Hero_Image, and THE Map_Record and THE Map_Exhibition SHALL show the `--ink` ground with the film grain.
2. WHEN the Map_Engine has rendered its first frame with the visible Then_Layer tiles loaded, THE Map_View SHALL cross-fade from the Hero_Image or the `--ink` ground to the live map over 300 ms, or at once under `prefers-reduced-motion: reduce`.
3. WHEN a tile arrives, THE Map_View SHALL fade it in over 300 to 600 ms (the "develop"), or at once under `prefers-reduced-motion: reduce` and on the Map_Exhibition.
4. WHEN at least half of the tiles of the Then_Layer requested for the current view are Fallback_Tiles, THE Map_View SHALL show the Map_Notice "The 1951 aerial isn't loading right now. The census record is not affected." (with the year of the Then_Layer), and SHALL remove it WHEN that share drops below half.
5. IF the Map_Chunk fails to load or the Map_Engine cannot create a WebGL context, THEN THE Map_View SHALL keep the Hero_Image or the `--ink` ground, SHALL show the Map_Notice "The map can't start in this browser." (at 900 px or more with "Search still works." after it), and THE Panel SHALL keep working. **[Amended 29 Nov 2026, task 21.8: shorter, true on Map_Home too (there is no record "below" there), and the Map_Chunk is not requested at all when a probe finds no WebGL, so the notice shows at once.]**
6. THE Map_View SHALL show no error page, stack trace or HTTP status for any map failure, and SHALL not change the Search, its Lookup_Outcome or the Panel content because of a map failure.
7. **[Added 25 Nov 2026]** IF a Map_Data file or a Map_Glyphs file fails to load, THEN THE Map_View SHALL keep working without the layers that need it, THE Layers_Control SHALL state "not loading right now" beside each such layer, and THE Panel SHALL keep working.
8. **[Added 25 Nov 2026]** WHILE Street_Labels, Neighbourhood_Labels or Landmark_Markers are still loading, THE Map_View SHALL draw no placeholder text, and SHALL show each label set at once when it is ready (with the 300 ms fade of criterion 3, none under `prefers-reduced-motion: reduce`).

### Requirement 15: Map_Home

**User Story:** As a visitor, I want the first screen to be the map of 1950 New York with one search bar, so that I can start with my own address straight away.

#### Acceptance Criteria

1. THE Map_Home SHALL show the Map_View at the Home_Camera (or at the Camera_URL camera, Requirement 52) in Explore_Mode and the Panel with the brand line "THE PREVIOUS OCCUPANTS" and "NEW YORK · 1950", the Map_Search_Field, the Home_Card and the Landmarks_In_View list. **[Amended 25 Nov 2026]**
2. THE Home_Card SHALL show the `h1` "Who lived here before you?" in the Display_Font, one lede sentence, the Try_Chip `74 E 7th St, Manhattan`, a door to the Map_Exhibition with one sourced sentence from its Exhibition_Text, and a link to the How_It_Works_Page.
3. THE Map_Home SHALL show no Boston Try_Chip, no West End door and no Boston Suggestion.
4. WHEN a visitor activates the Try_Chip, THE Map_Search_Field SHALL be filled with `74 E 7th St, Manhattan` and focus SHALL move to the search button.
5. THE Map_Home SHALL stay statically prerendered, with the Fixture_Mode badge decided at build time (experience Requirement 24.7).
6. THE Map_Home SHALL replace the reading-room Home of experience Requirements 2, 30, 31 and 32: the Lamp_Vignette, the Door_Cards pair and the Home_Print SHALL no longer be shown on `/`.
7. WHEN the visitor uses the browser's back navigation from a Record_URL reached by a Search to `/`, THE Map_Home SHALL show the Home_Card in the Panel, keep the current camera, and remove the Pin and the District_Overlays.
8. **[Added 25 Nov 2026]** WHEN a Place_Card or a Landmark_Card is closed on Map_Home, THE Panel SHALL show the Home_Card again, keep the camera, and remove the Place_Pin.

### Requirement 16: The map search field

**User Story:** As a visitor, I want to type my Manhattan address in one field, with suggestions that never leave my browser, so that the search feels like a map app's.

#### Acceptance Criteria

1. THE Map_Search_Field SHALL be a Suggestion_Combobox under experience Requirement 4 that shows only Suggestions whose Covered_City is Manhattan.
2. WHEN a Suggestion is selected, THE Map_Search_Field SHALL hold `<house number as typed> <street>, Manhattan`, with the city part shown in a lighter weight as in the mock.
3. WHEN the visitor submits the Map_Search_Field, THE Map_App SHALL take the text before the last comma as the address and the text after it as the city or ZIP, and SHALL use `Manhattan` as the city when the text holds no comma.
4. WHEN the city part is a Coverage_Alias or ZIP of Boston, THE Map_App SHALL navigate to the Boston Record_URL of that address, which runs the experience-spec Search on the Boston Record_Page.
5. WHEN the submitted address part is empty, THE Map_Search_Field SHALL show an inline error linked with `aria-describedby` and SHALL start no Search.
6. THE Map_Search_Field SHALL have a visible search button with the accessible name "Search 1950", reachable by keyboard.
7. THE Map_Search_Field SHALL send no keystroke or query to any server while suggesting (experience Requirement 4.1).

### Requirement 17: A search on the map

**User Story:** As a visitor, I want the map to fly to my address while the census pages are read, and the household to appear beside the place, so that the search feels like arriving.

#### Acceptance Criteria

1. WHEN a Search starts on a Map_App screen, THE Lookup_Orchestrator SHALL run the Search of experience Requirement 5 unchanged, and THE Panel SHALL show the Reading_Screen (the Ledger_Line, the Reel and the cancel control) in place of the Home_Card or the previous record.
2. WHEN the Resolve_Response holds a position (a `map_position` point or segment, or a Position_Estimate), THE Map_View SHALL start a Flight to the Landing_Camera of that position and the candidate districts, lasting 1.5 to 1.7 seconds with the Design_Tokens easing, while the pages are being read.
3. WHILE `prefers-reduced-motion: reduce` is set, THE Map_View SHALL move to the Landing_Camera at once with no Flight.
4. WHEN the camera reaches the Landing_Camera, THE Map_View SHALL show the District_Overlays of the candidate districts (fading in over 500 ms) and then the Pin and the Pin_Tag (scaling from 0.6 to 1 over 300 ms), or both at once under `prefers-reduced-motion: reduce`.
5. WHEN the Resolve_Response holds no position, THE Map_View SHALL keep its camera, SHALL draw the District_Overlays of the candidate districts that have a geometry, and SHALL fit them in view with the same Flight rules.
6. THE Landing_Camera SHALL keep the Pin inside the visible map area: right of the Panel at 900 px or more, and above the Bottom_Sheet in its `half` Sheet_State below 900 px.
7. WHEN the Search ends with Lookup_Outcome `found` or `found_unconfirmed`, THE Panel SHALL show the Record_Panel under Requirement 18, and THE Lookup_Orchestrator SHALL set the browser URL to the Record_URL (experience Requirement 5.9).
8. WHEN the Search ends with Lookup_Outcome `not_found` or `partial`, THE Panel SHALL show the Not_Found_Answer or the Partial_Answer of experience Requirements 37 and 38 as amended by Requirements 1 to 3, with the Searched_Districts_Map replaced by the District_Overlays on the Map_View, and with the Pin_Tag showing the address only.
9. WHEN the Search ends in the Not_Placed_Screen, the not covered screen, a Service_State or the Offline demo screen, THE Panel SHALL show that screen, and THE Map_View SHALL keep its camera and show no Pin and no District_Overlay.
10. WHEN the visitor cancels the Search, THE Panel SHALL show the Home_Card again (or the previous record on a Map_Record) with the Map_Search_Field text kept, and THE Map_View SHALL keep its camera and remove the Pin and the District_Overlays of the cancelled Search.
11. WHEN a Search starts from a Map_Record, THE Map_View SHALL fly from the current camera to the new Landing_Camera.
12. THE Search on the map SHALL render no Choice_Control in any Search_Flow state, and THE Map_Controls SHALL not count as Choice_Controls.
13. WHEN the Map_View reaches the Landing_Camera, THE Map_App SHALL announce in a polite live region "Map moved to {address}, district {ED}" once, with the ED list joined by "and" for several districts.
14. **[Added 25 Nov 2026]** WHEN a Search starts from a Place_Action, THE Lookup_Orchestrator SHALL run the same Search, with the same limits, caching and cost, as a Search of the Search_Address typed into the Map_Search_Field, and THE Map_Search_Field SHALL show the Search_Address.
15. **[Added 25 Nov 2026]** WHILE a Search is running or its answer is shown, THE Map_View SHALL stay explorable under Requirement 7.8, and a pan or zoom by the visitor SHALL change neither the Search nor the Panel content.

### Requirement 18: The record panel

**User Story:** As a visitor, I want the household set out like a museum label beside the place, with the ink of every line, so that I can trust and feel what I found.

#### Acceptance Criteria

1. THE Record_Panel SHALL show, top to bottom: the Panel_Eyebrow, the Summary_Heading, the sub line "Read from the census taker's handwriting. Every name sits beside its line of ink.", the Post_1950_Notice when Requirement 20 applies, the Household_Groups with their Person_Rows, the Line_Accounting statements, the Callback_Note when experience Requirement 8.16 applies, the facts list, the Enumerator_Foot and the Report_Link.
2. THE Summary_Heading SHALL read "{Count} people lived at {Address_Phrase}." (or "One person lived at {Address_Phrase}." for one person), with Count written as a word from two to twenty and as digits above twenty, counting only the Person_Rows the Record_Panel displays.
3. WHILE the Lookup_Outcome is `found_unconfirmed`, THE Summary_Heading SHALL read "{Count} people were recorded at number {N}." and THE Record_Panel SHALL show the statement of experience Requirement 8.13 under it.
4. THE Person_Row in the Record_Panel SHALL show the line number as `L{n}` in the Data_Font, the name as `Surname, Given` in the Display_Font under experience Requirement 8.5 to 8.8, a meta line of the relationship, the age as written, "born" followed by the birthplace, and the occupation and industry joined by ", ", each exactly as in the Person_Record and with empty fields omitted, and the Evidence_Figure under experience Requirement 10.
5. WHERE the Record_Panel has more than four Person_Rows, THE Record_Panel SHALL show the first four and the Person_Disclosure, and WHEN the visitor activates the Person_Disclosure, THE Record_Panel SHALL show the remaining Person_Rows in place, move focus to the first of them, and set `aria-expanded` to true.
6. THE Record_Panel SHALL render every Person_Row in the server-rendered markup, including those behind the Person_Disclosure.
7. THE facts list SHALL hold the ED ID, the Sides of the district as text, the sheet number and line range of each Line_Match segment, the Header_Reading `date_started` as written, and, under Requirement 20.6, the year the building there today was built.
8. THE Record_Panel SHALL keep every rule of experience Requirements 8, 10 and 11 that concerns content: no field that is not a Person_Record field, no race as text, no person without Evidence, the withheld-lines statement, the Withheld_Page rules, the low-confidence note, the street note, the Page_Viewer opening from every Evidence_Figure, and the person report action of experience Requirement 20.2.
9. THE Record_Panel SHALL scroll inside the Panel or the Bottom_Sheet, and SHALL keep the Map_Search_Field visible above it.
10. THE Record_Panel SHALL use `--paper` for primary text and `--smoke` for secondary text on its dark ground, and the Line_Crops SHALL keep their page colours.
11. THE Record_Panel SHALL not show the Then_And_Now_Map SVG, because the Map_View shows the district; the Then_And_Now_Map SHALL stay on the Boston Record_Page.
12. **[Added 25 Nov 2026, coordinator answer 5]** THE Record_Panel and the Not_Found_Answer SHALL show under each Line_Crop of an Unread_Line or a No_Person_Line a caption in the Data_Font at label size, "Line {n} · not read" or "Line {n} · no person recorded", so that every crop without a Person_Row names its line and its Line_Accounting category.
13. **[Added 25 Nov 2026, coordinator's visual issue list]** WHILE the Lookup_Outcome is `found_unconfirmed`, THE Record_Panel SHALL place the statement of experience Requirement 8.13 directly under the Summary_Heading and the Household_Groups directly under it, with no empty block between them taller than the Panel's normal paragraph spacing.
14. **[Added 25 Nov 2026]** WHEN a Record_Panel is shown, THE Map_View SHALL keep its explore behaviour, and a tap on the map SHALL open a Place_Card under Requirement 44.9 without changing the Record_URL's record until the visitor leaves it.

### Requirement 19: Build the year-built index

**User Story:** As the owner, I want a small committed index from PLUTO that says when each Manhattan building went up, built the same way every time, so that the panel can be honest about buildings newer than the census.

#### Acceptance Criteria

1. THE `data/fetch_data.sh` script SHALL download the PLUTO_Extract from `https://data.cityofnewyork.us/resource/64uk-42ks.json` with the Socrata query `$select=bbl,address,zipcode,yearbuilt,yearalter1,yearalter2,numfloors,unitsres,bldgclass,landuse,latitude,longitude&$where=borough='MN'&$limit=50000` to `data/pluto/pluto_manhattan.json`, skipping the download when the file is already there, as its other downloads do.
2. THE Lot_Index_Builder SHALL read only the PLUTO_Extract and committed files, SHALL make no network request, and SHALL compute every Street_Key with the existing Street_Normalizer and no normalizer of its own.
3. THE Lot_Index_Builder SHALL write to the Lot_Index only the Lot_Key and the Lot_Entry fields `bbl`, `year`, `approximate`, `conflict`, `lat` and `lon`, with `approximate` true only for an Approximate_Year (a year at or before 1950 that is divisible by 5), and SHALL write no owner name or other field of the PLUTO_Extract.
4. WHEN a PLUTO address starts with a house-number range (`242-248 WEST 64 STREET`) whose ends have the same parity and differ by at most 40, THE Lot_Index_Builder SHALL write one Lot_Key per house number of that parity in the range.
5. WHEN several PLUTO lots give the same Lot_Key, THE Lot_Index_Builder SHALL keep the lot with the lowest BBL among those with a non-zero year, and SHALL set `conflict` to true when their non-zero years differ.
6. FOR ALL PLUTO records of the input, THE Lot_Index_Builder SHALL either write at least one Lot_Key for the record or list the record in its build report with exactly one reason (`no_house_number`, `no_street_key`, `no_year`, `no_position`, `range_too_wide` or `duplicate_lower_priority`), and THE report's counts SHALL add up to the number of input records (totality property).
7. FOR ALL runs on the same PLUTO_Extract, in any record order, THE Lot_Index_Builder SHALL write a byte-identical Lot_Index with sorted keys and no timestamp (determinism property).
8. FOR ALL Lot_Keys in the Lot_Index, looking up the house number and street of the PLUTO record it came from SHALL return its Lot_Entry (round-trip property).
9. THE Lot_Index_Builder SHALL write its report to `tests/results/tmp/lot-index-report.json` with the input count, the counts per reason, the count of Post_1950_Buildings and of Approximate_Years, and SHALL exit with a non-zero status and write no Lot_Index when the Lot_Index is larger than 4 MB uncompressed.
10. WHEN the Lot_Index_Builder runs on the committed PLUTO_Extract, THE Lot_Index SHALL give the Lot_Key of `74 EAST 7 STREET` the year 1897, the Lot_Key of `92 EAST 7 STREET` the year 2009 and the Lot_Key of `331 EAST 6 STREET` the year 2012, and a Component_Test SHALL check all three on the committed Lot_Index.
11. THE Lot_Index SHALL be read only on the server and SHALL not be sent to the browser as a file.
12. **[Added 25 Nov 2026]** THE Lot_Index SHALL hold everything Reverse_Lookup needs with no new field: the server SHALL derive each Lot_Point from the Lot_Entries that share a BBL (centroid from their `lat` and `lon`, Display_Address from their Lot_Keys), so that the 4 MB cap of criterion 9 and the field list of criterion 3 stay unchanged.
13. **[Added 25 Nov 2026, coordinator answer 7]** WHEN the data foundations checkpoint runs the Lot_Index_Builder on the committed PLUTO_Extract, THE checkpoint SHALL record the measured counts of Approximate_Years and Post_1950_Buildings from the build report, and those measured figures SHALL replace the estimated counts in the design.
14. **[Added 25 Nov 2026]** FOR ALL Lot_Points, formatting the Display_Address of a single-number Lot_Point and computing its Lot_Key SHALL give a Lot_Key of that Lot_Point (Display_Address round-trip property).

### Requirement 20: Year built in the panel

**User Story:** As a visitor whose building went up after 1950, I want to be told so first, plainly, so that I understand why the people on the page lived in a building that is no longer there.

#### Acceptance Criteria

1. THE Lot_Route SHALL return HTTP 200 with the Lot_Match `{ year, approximate, conflict }` of a Manhattan house number and street, or `{ "lot": null }` when there is none, SHALL return HTTP 400 for a missing or overlong parameter (house over 12 characters, street over 80), SHALL make no network request and no model call, and SHALL send `Cache-Control: public, max-age=86400, s-maxage=86400` and `CDN-Cache-Control: public, max-age=86400`, so that the Vercel CDN caches it. **[Amended 25 Nov 2026, coordinator answer 6]** **[Amended 30 Nov 2026: the 200 body also carries the Lot_Match's `bbl`, a public tax lot number and no person value, so the Record_Panel of a client Search can show the Lot_Photo (Requirement 62.4).]**
2. WHEN a Search on the map ends and its address has a Post_1950_Building, THE Panel SHALL show the Post_1950_Notice as the first sentence of the Record_Panel, the Not_Found_Answer or the Partial_Answer, before any household.
3. THE Post_1950_Notice SHALL read "This building went up in {year}, after the census.", with the exact year (a year after 1950 is never an Approximate_Year, so the notice never says "about" or "around"), followed by "In April 1950 the census found {Count} people at number {N}:" on a Record_Panel, or "The census pages of April 1950 don't show number {N}; here is what they show nearby." on a Not_Found_Answer with Nearby_Households.
4. FOR ALL Lot_Matches, THE Panel SHALL show the Post_1950_Notice if and only if the Lot_Match `year` is greater than 1950 and its `conflict` is false (after-1950 property).
5. WHEN the Lot_Match `conflict` is true or there is no Lot_Match, THE Panel SHALL show no year-built text.
6. WHEN a Record_Panel has a Lot_Match with `year` from 1 to 1950 and `conflict` false, THE facts list SHALL show the row "Built" with "{year} (NYC PLUTO)", with "about {year}" for an Approximate_Year, and SHALL show no other sentence about the year. **[Amended 1 Dec 2026, owner: "it should not show like THIS LOT TODAY … its 1950": the row was "Building there today: built {year} (NYC PLUTO)"]**
7. WHEN the Map_App shows a Post_1950_Building, THE Then_Layer SHALL stay the default `1951` so that the old buildings are in view, and THE Post_1950_Notice SHALL add no claim about what stood on the lot.
8. WHEN a Lot_Match exists with `year` from 1 to 1950 and its centroid lies within 150 m of the resolver's `map_position` point, THE Pin SHALL be placed at the Lot_Match centroid; otherwise THE Pin SHALL be placed at the resolver's position.
9. THE Server_Rendered_Record SHALL read the Lot_Index directly on the server, so that a Direct_Load shows the Post_1950_Notice with no client request.
10. **[Added 25 Nov 2026]** WHEN a Place_Card shows a Lot_Point, THE Place_Card SHALL apply criteria 4 to 6 to its Lot_Entry: the sentence "This building went up in {year}, after the census." for a Post_1950_Building, otherwise "Built {year} (NYC PLUTO)" or "Built about {year} (NYC PLUTO)" for a year from 1 to 1950 with `conflict` false, and no year text otherwise.

### Requirement 21: Then and now

**User Story:** As a visitor, I want to drag a line across the map to compare 1951 with today, by mouse, touch or keyboard, so that I can see what changed on my block.

**[Amended 30 Nov 2026: Today and the Compare_Slider removed at the owner's request]** Requirement 21 is withdrawn in full: no Compare_Slider, Divider, Layer_Tags, `today` map or Compare_Action. The owner: "remove today. if they want today ppl can go to google maps." The criteria below are kept as history only; none of them applies.

#### Acceptance Criteria

1. THE Compare_Slider SHALL show the Then_Layer left of the Divider and the `today` layer right of it, over the whole height of the Map_View.
2. FOR ALL cameras during pan, zoom and Flight, THE two sides of the Divider SHALL show the same ground: a point on the Divider SHALL appear at the same screen position in the Then_Layer and in the `today` layer to within 1 px (camera-sync property).
3. THE Compare_Slider handle SHALL have role `slider`, the accessible name "Compare {Then_Layer year} with today", `aria-valuemin` 0, `aria-valuemax` 100, `aria-valuenow` equal to the Divider position rounded to a whole number, `aria-orientation` `horizontal`, and an `aria-valuetext` of the form "{year} on the left, {p}% of the map".
4. WHILE the Compare_Slider handle has focus, THE Compare_Slider SHALL move the Divider by 2 on Arrow Left or Arrow Right, by 10 on Page Up or Page Down, to 0 on Home and to 100 on End, clamped to 0 to 100.
5. THE Compare_Slider SHALL move the Divider by pointer drag and touch drag on the handle or the Divider line, and THE handle SHALL have a hit target of at least 44 × 44 px.
6. WHEN the visitor activates the Then_Layer's Layer_Tag, THE Divider SHALL move to 100, and WHEN the visitor activates the "TODAY" Layer_Tag, THE Divider SHALL move to 0, so that both comparisons work with a single pointer and no drag.
7. THE Divider SHALL start at 78 on Map_Home and Map_Records, and at 50 on the Map_Exhibition.
8. FOR ALL Divider positions, THE width of the Then_Layer area SHALL equal the Divider position times the visible map area's width divided by 100, to within 1 px, and SHALL not decrease when the position increases (monotonic property).
9. WHILE the Divider moves, THE Map_App SHALL make no layout shift outside the Map_View and SHALL use no transition on the Divider other than direct manipulation.
10. THE Compare_Slider SHALL appear only after the Map_Engine has loaded, and SHALL reserve no space in the page layout.
11. **[Added 25 Nov 2026]** WHEN the Compare_Action of a Landmark_Card is activated, THE Map_View SHALL select `1951` in the Year_Switch if `TODAY` was selected, keep `1924` or `1951` otherwise, move the camera so that the Landmark is in the visible map area at a zoom of at least its `min_zoom` plus 1, and set the Divider so that it passes through the Landmark's Point (or the midpoint of its Landmark_Line in view), clamped to 10 to 90.

### Requirement 22: The year switch

**User Story:** As a visitor, I want to switch between 1924, 1951 and today, so that I can see my street at three moments.

**[Amended 30 Nov 2026: Today and the Compare_Slider removed at the owner's request]** The Year_Switch has two years, 1924 and 1951. Criterion 1 reads "two native radio inputs labelled \"1924\" and \"1951\""; criterion 2 reads "THE Map_View SHALL show that Aerial_Layer as the Then_Layer over the whole Map_View"; criterion 3 is withdrawn; criterion 6 names the one survey in view. A state or caller that asks for `today` gets `1951`.

#### Acceptance Criteria

1. THE Year_Switch SHALL be a group of three native radio inputs labelled "1924", "1951" and "TODAY", in a fieldset with the accessible name "Aerial year", operable with the arrow keys.
2. WHEN `1924` or `1951` is selected, THE Map_View SHALL use that Aerial_Layer as the Then_Layer of the Compare_Slider.
3. WHEN `TODAY` is selected, THE Map_View SHALL show the `today` layer over the whole Map_View and SHALL hide the Compare_Slider and remove it from the focus order.
4. THE Year_Switch SHALL mark the selected year with a `--lamp` underline and SHALL default to `1951` on every page load.
5. THE Year_Switch SHALL keep the selected year across Searches within one tab and SHALL store it in no `localStorage`, `sessionStorage`, cookie or URL.
6. WHEN the selected year changes, THE Attribution_Line SHALL name the aerial years in view.
7. THE Year_Switch SHALL change no Search, Lookup or Panel content.

### Requirement 23: Record_URLs on the map

**User Story:** As a visitor who opens a shared link, I want the map to open at the address with the answer already in the panel, so that I don't wait through a search or a flight.

#### Acceptance Criteria

1. WHEN a visitor makes a Direct_Load of a Manhattan Record_URL that can be a Server_Rendered_Record (experience Requirement 33.1), THE Web_App SHALL render the Record_Panel on the server with the content of Requirement 18, and THE client SHALL hydrate it with no mismatch and send no resolve, lookup, scan or read request.
2. WHEN the Map_Engine starts on such a Direct_Load, THE Map_View SHALL start at the Landing_Camera of the record's district and Pin with no Flight, and SHALL show the District_Overlay and the Pin once the first frame is drawn.
3. WHEN a visitor makes a Direct_Load of a Manhattan Record_URL that cannot be a Server_Rendered_Record, THE Web_App SHALL render the address heading in the Panel on the server and run the Search of experience Requirement 5.10 in the Panel, and THE Map_View SHALL fly to the Landing_Camera when the Resolve_Response arrives.
4. THE Map_Record SHALL keep the Record_URL format, the Open Graph and Twitter metadata and the Share_Card of experience Requirement 17 unchanged.
5. THE Boston Record_URLs SHALL keep the Record_Page layout of the experience spec, with the Record_Surface and the Then_And_Now_Map.
6. THE Map_Record SHALL load the Map_Chunk after the Panel's Largest Contentful Paint has rendered, without waiting for a Map_Intent.
7. **[Added 25 Nov 2026]** WHEN a Manhattan Record_URL carries a Camera_URL, THE Map_View SHALL start at the Camera_URL camera in place of the Landing_Camera, and THE Record_Panel SHALL be unchanged.

### Requirement 24: San Juan Hill on the map

**User Story:** As a visitor, I want to see San Juan Hill in 1951 against today's Lincoln Center, with its history and its streets beside it, so that I understand what was erased.

#### Acceptance Criteria

1. THE Map_Exhibition SHALL show the Map_View framed on the Frame_Box of the 20 San Juan Hill Showcase_EDs with their District_Overlays, at a static camera with no Flight, and the Compare_Slider at 50. **[Amended 30 Nov 2026: Today and the Compare_Slider removed at the owner's reques: no Compare_Slider; the exhibition shows 1951 (the Year_Switch still offers 1924).]**
2. THE Map_Exhibition Panel SHALL show the San Juan Hill Exhibition_Text with its footnotes and sources, the "Further reading" list and the Street_Index, under experience Requirement 18.1, 18.2 and 18.4 to 18.11.
3. THE Map_Exhibition SHALL use no Lamp_Glow, no vignette, no tile fade, no Flight and no motion other than the visitor's own pan, zoom, slider and sheet actions (experience Requirement 18.3).
4. WHEN a Street_Index entry has a Record_URL, THE Map_Exhibition SHALL link it to that Map_Record.
5. WHERE a Street_Index entry has a Record_URL and a position from the Geocode_Cache or from the resolver's offline Position_Estimate, THE Map_Exhibition SHALL draw an Exhibition_Marker with its house number only, which opens the same Record_URL and is reachable by keyboard in Street_Index order.
6. WHILE no cached Page_Scan exists for the Showcase_EDs, THE Map_Exhibition SHALL show the statement of experience Requirement 18.6 and no Exhibition_Marker.
7. THE Map_Exhibition SHALL show no person, name or household on the map or in the Panel other than through the Record_URL links (experience Requirement 18.7).
8. THE Map_Exhibition SHALL build its Street_Index and its marker positions with no model call and no network request.
9. **[Added 25 Nov 2026]** THE Map_Exhibition SHALL be explorable under Requirement 7.8, with the Street_Labels, the Vanished_Streets of the San Juan Hill blocks, the Neighbourhood_Label "San Juan Hill" and the Landmark_Layer, and a tap SHALL open a Place_Card or a Landmark_Card in its Panel with a "Back to San Juan Hill" link that restores the Exhibition_Text.
10. **[Added 25 Nov 2026]** THE Landmarks, Landmark_Cards and Neighbourhood_Labels shown on the Map_Exhibition SHALL keep the plain historical framing of experience Requirement 18.3 and the Exhibition_Text: no effect, no motion other than the visitor's own, and no wording that the Landmark_Table does not hold.

### Requirement 25: Boston and the West End stay, unfeatured

**User Story:** As the owner, I want Boston to keep working where it already works without being promoted, so that nothing breaks while New York takes the stage.

#### Acceptance Criteria

1. THE `/erased/west-end` Exhibition_Page SHALL keep its experience-spec layout and content at its URL, and THE Map_App SHALL link to it from no screen.
2. THE Boston Record_URLs, the `/api/resolve` and reader routes for Boston, and the Boston Fixture_Scenarios SHALL keep their behaviour and their tests unchanged.
3. THE How_It_Works_Page SHALL state that the map covers Manhattan and that Boston records remain at their own pages.
4. THE not covered screen SHALL keep its text of experience Requirement 15.3 and SHALL show only the Manhattan Try_Chip on the Map_App.

### Requirement 26: Mobile bottom sheet

**User Story:** As a visitor on a phone, I want a full-screen map with the record in a sheet I can pull up or down, so that the map and the household both fit on a small screen.

#### Acceptance Criteria

1. WHILE the viewport is narrower than 900 px, THE Map_App SHALL show the Map_View full screen, the Map_Search_Field floating at the top, the Year_Switch below it on the right, and the Panel content in the Bottom_Sheet.
2. THE Bottom_Sheet SHALL have a handle button with the accessible name "Show more" (or "Show less" in the `full` Sheet_State) and `aria-expanded` true only in the `full` Sheet_State.
3. WHEN the visitor drags the handle or the sheet's top edge by pointer or touch, THE Bottom_Sheet SHALL follow the pointer and, on release, settle on the nearest Sheet_State, or on the next one in the direction of a flick faster than 0.5 px per ms.
4. WHILE the handle has focus, THE Bottom_Sheet SHALL move one Sheet_State up on Arrow Up and down on Arrow Down, and SHALL step through `peek`, `half` and `full` on Enter or Space.
5. THE Bottom_Sheet SHALL start in `peek` on Map_Home, in `half` on a Map_Record and on the Map_Exhibition, and SHALL move to `half` when a Search starts.
6. THE Bottom_Sheet SHALL move by CSS transform only, settling over 300 ms with the Design_Tokens easing, or at once under `prefers-reduced-motion: reduce`, so that its movement causes no layout shift.
7. WHEN the Sheet_State changes, THE Map_View SHALL update its padding so that the Pin stays inside the visible map area above the sheet.
8. WHILE the viewport is narrower than 900 px, THE Compare_Slider, the Year_Switch and the zoom buttons SHALL work by touch, and the Divider SHALL span the visible map area above the sheet. **[Amended 30 Nov 2026: Today and the Compare_Slider removed at the owner's reques: the Year_Switch and the zoom buttons only.]**
9. WHILE the Bottom_Sheet is in its `full` Sheet_State, THE Attribution_Line SHALL appear at the foot of the sheet; in the other Sheet_States it SHALL appear on the map just above the sheet's top edge.
10. **[Added 25 Nov 2026]** WHEN a Place_Card or a Landmark_Card opens below 900 px, THE Bottom_Sheet SHALL show the card and move to `half`, and THE Map_View SHALL keep the Place_Pin or the Landmark inside the visible map area above the sheet.
11. **[Added 25 Nov 2026]** WHILE the viewport is narrower than 900 px, THE Layers_Control and the What_Is_Here_Control SHALL work by touch, each with a hit target of at least 44 × 44 px, and the open Layers_Control SHALL fit inside the visible map area above the Bottom_Sheet.

### Requirement 27: Accessibility of the map

**User Story:** As a visitor who uses a keyboard or a screen reader, I want the panel to tell me everything the map shows, so that the map is a picture and never the only source.

#### Acceptance Criteria

1. THE Panel SHALL state in text everything the Map_View conveys: the address, each shown ED with its Sides, whether the Pin is a Position_Estimate ("The position is estimated from the 1950 district description."), the Vanished_Label when a Vanished_Segment is drawn, the Post_1950_Notice, the aerial years in view, the open Place_Card or Landmark_Card, and the Landmarks_In_View. **[Amended 25 Nov 2026]**
2. THE Map_View SHALL be a region with the accessible name "Aerial map of {district or Manhattan}, {years in view}", and SHALL describe in a visually hidden paragraph what is drawn on it. **[Amended 30 Nov 2026: Today and the Compare_Slider removed at the owner's reques: {years in view} is the one Then_Layer, "1951" or "1924".]**
3. THE Map_App SHALL keep this focus order: skip link, brand link, Map_Search_Field, search button, Panel content, Year_Switch, Layers_Control, What_Is_Here_Control, Compare_Slider, the Layer_Tags, the map canvas (arrow keys pan, `+` and `-` zoom), the zoom buttons, the Attribution_Line links. **[Amended 25 Nov 2026]** **[Amended 30 Nov 2026: Today and the Compare_Slider removed at the owner's reques: without the Compare_Slider and the Layer_Tags: What_Is_Here_Control, then the map canvas.]**
4. THE Map_App SHALL provide a "Skip to the record" link (or "Skip to the panel" when no record is shown) that moves focus to the Panel's `h1`.
5. THE Map_App SHALL meet WCAG 2.2 AA contrast for all Panel text against its ground, and for all map text against its chip or halo (Requirement 13.11).
6. THE Map_App SHALL show a visible `--lamp` focus ring with at least 3:1 contrast on every focusable element, including the slider handle, the Layer_Tags, the Year_Switch inputs, the zoom buttons, the sheet handle and the Exhibition_Markers. **[Amended 25 Nov 2026: also the Layers_Control and its checkboxes, the What_Is_Here_Control, the Card_Actions and the Landmarks_In_View links.]** **[Amended 30 Nov 2026: Today and the Compare_Slider removed at the owner's reques: no slider handle or Layer_Tags any more.]**
7. WHEN the E2E_Suite runs axe on every Map_App screen and state of the Screenshot_Set at both Viewports, THE Map_App SHALL have zero axe violations.
8. THE Exhibition_Markers SHALL be links with the accessible name "{house number} {street}, record", and SHALL be listed in the same order in the Panel's Street_Index.
9. **[Added 25 Nov 2026]** WHILE the map canvas has keyboard focus, THE Map_App SHALL open the Place_Card of the visible map area's centre on Enter, as the What_Is_Here_Control does, and SHALL show the crosshair of the What_Is_Here_Control at that centre.
10. **[Added 25 Nov 2026]** WHEN a Place_Card or a Landmark_Card opens, THE Map_App SHALL move focus to the card's heading and announce the heading in the polite live region once; WHEN the card is closed by its close button or by Escape, focus SHALL return to the control or the Landmarks_In_View link that opened it, or to the map canvas after a tap.
11. **[Added 25 Nov 2026]** THE Landmarks_In_View list SHALL give every Landmark a link with the accessible name "{name}, 1950 landmark" that opens its Landmark_Card, so that every Landmark on the map can be reached without pointing at it.
12. **[Added 25 Nov 2026]** THE Map_View's visually hidden description SHALL name the layers that are on and the number of Landmarks in view, and SHALL never be the only place where a Street_Label's 1950 name is given; the Place_Card SHALL state the Name_1950 of its street in text when it differs from the Display_Name.

### Requirement 28: Motion on the map

**User Story:** As a visitor sensitive to motion, I want the map to stay still when I ask for it, so that flying across the city never makes me uncomfortable.

#### Acceptance Criteria

1. WHILE `prefers-reduced-motion: reduce` is set, THE Map_App SHALL replace the Flight with an instant camera move, show tiles, District_Overlays, the Pin and the live map at once, settle the Bottom_Sheet at once and disable the Map_Engine's inertia after pan.
2. THE Map_App SHALL use the Design_Tokens easing for the Flight, the cross-fade, the tile develop, the overlay entrances and the sheet.
3. THE amendment of experience Requirement 26.1 SHALL allow the Flight to last 1.5 to 1.7 seconds, the one transition longer than 700 ms.
4. THE Map_App SHALL make no information available only through motion, and SHALL draw no flicker on the Map_View.
5. **[Added 25 Nov 2026]** WHEN a Place_Card, a Landmark_Card or a Camera_URL moves the camera, THE Map_View SHALL use the Flight rules of Requirement 17.2 and 17.3 when the target is outside the visible map area, and an eased move of at most 600 ms when it is inside, or an instant move under `prefers-reduced-motion: reduce`.

### Requirement 29: Performance

**User Story:** As a visitor on a phone, I want the map screen to paint at once and stay still, so that it feels finished before the map engine has even loaded.

#### Acceptance Criteria

1. THE Hero_Builder SHALL stitch the `1951` tiles of the Home_Camera from the Fixture_Tile_Set, tone them with the Tile_Proxy's Tone_Map, and write a desktop Hero_Image (1600 × 1000 px) and a mobile Hero_Image (780 × 1688 px), each as AVIF of at most 70 KB (desktop) or 45 KB (mobile) and as WebP of at most 110 KB or 70 KB, with no network request.
2. FOR ALL runs on the same Fixture_Tile_Set, THE Hero_Builder SHALL write byte-identical files (determinism property).
3. THE Map_Home SHALL show the Hero_Image through a `<picture>` element with a media condition at 900 px, explicit `width` and `height`, and `fetchpriority="high"`, covering the viewport with `object-fit: cover` centred on the Home_Camera centre.
4. WHEN the Map_Engine replaces the Hero_Image, THE Map_View SHALL place the Home_Camera so that every ground point appears at the same screen position in the Hero_Image and in the live map to within 2 px at both Viewports, and the E2E_Suite SHALL check this for two committed reference points.
5. THE Map_Home SHALL request no part of the Map_Chunk before the first Map_Intent, and THE Map_Record SHALL request it only after its Largest Contentful Paint. **[Amended 25 Nov 2026: WHEN Map_Home is loaded with a Camera_URL, it SHALL request the Map_Chunk after its Largest Contentful Paint without waiting for a Map_Intent, as the Map_Record does, and the Hero_Image alignment of criterion 4 SHALL apply only at the Home_Camera.]**
6. THE Budget_Check SHALL fail WHEN the gzip-compressed first-load JavaScript of Map_Home, of the Map_Record or of the Map_Exhibition exceeds 170 KB, or WHEN any first-load chunk of those routes contains the Map_Engine code.
7. THE Budget_Check SHALL measure the Map_Chunk separately and SHALL fail WHEN its gzip-compressed JavaScript exceeds 300 KB or its CSS exceeds 12 KB. **[Amended 25 Nov 2026: the Map_Icons, the Street_Label, Landmark and Layers_Control code count inside these 300 KB; the Map_Data and Map_Glyphs are measured under Requirement 54.]**
8. THE Lighthouse_Check SHALL fail for Map_Home WHEN its accessibility, best-practices or SEO score is below 100, its performance score is below 98, its Largest Contentful Paint is 1.8 s or more, or its Cumulative Layout Shift is not 0. Rationale: the Largest Contentful Paint element becomes the Hero_Image instead of the heading, a real photograph of at most 70 KB that adds about 0.3 s on Lighthouse's simulated mobile network; the target remains 100, and the floor of 98 records that honestly.
9. THE Lighthouse_Check SHALL fail for the cached `found` Map_Record (a Server_Rendered_Record, loaded directly) WHEN its performance score is below 94, its accessibility, best-practices or SEO score is below 95, its simulated Largest Contentful Paint is 3.2 s or more, or its Cumulative Layout Shift is not 0. Rationale: the floors of experience Requirement 27.3 and 27.4 stay; the Map_Chunk now loads on this page after its Largest Contentful Paint, and its parse on Lighthouse's 4× throttled CPU adds blocking time that the headroom of Requirement 5.3 is there to absorb. The target remains 96.
10. THE Lighthouse_Check SHALL fail for the Map_Exhibition WHEN its performance score is below 90, any other score is below 95, or its Cumulative Layout Shift is not 0, and SHALL save its report with the others.
11. THE Lighthouse_Check SHALL print, for each Map_Lighthouse_Page, the Total Blocking Time and the main-thread time of the Map_Chunk next to the scores.
12. THE Map_App SHALL keep the Cumulative Layout Shift of Map_Home, the Map_Record and the Map_Exhibition at exactly 0, with the Panel, the Map_Controls, the Map_Notices and the Bottom_Sheet positioned so that their appearance moves no other element; THE E2E_Suite SHALL measure the layout-shift sum on each of those pages with a `PerformanceObserver` and require exactly 0, and WHEN a page measures above 0 the run SHALL report the element that shifts. The CLS floor of 0 SHALL never be loosened.
13. THE E2E_Suite SHALL measure, on the local production build at 1440 × 900, the time from the first Map_Intent on Map_Home to the first live map frame, and SHALL fail WHEN it exceeds 1.5 s. **[Amended 25 Nov 2026: the first live map frame needs the Then_Layer tiles only; no Map_Data file or Map_Glyphs file is on its critical path.]**
14. **[Added 25 Nov 2026]** THE E2E_Suite SHALL measure, at 1440 × 900 on the local production build, the time from the first live map frame at the Home_Camera to the Avenue_Labels and Neighbourhood_Labels being drawn, and SHALL fail WHEN it exceeds 1.0 s.
15. **[Added 25 Nov 2026]** WHILE the visitor pans or zooms over Street_Labels at zoom 15 or more, THE Map_App SHALL cause no main-thread task longer than 100 ms, measured by a Long Tasks `PerformanceObserver` in the E2E_Suite during a scripted two-second pan at 1440 × 900 on the local production build, so that exploring stays smooth.

### Requirement 30: Privacy and evidence on the map

**User Story:** As the owner, I want the map surfaces to keep every evidence and privacy rule exactly as the record pages do, so that the new look changes nothing that matters.

#### Acceptance Criteria

1. THE Map_App SHALL show every person only in the Panel, with the ED, page image and line number and the Evidence_Figure of experience Requirement 10, and SHALL show no person value on the Map_View.
2. THE Map_App SHALL keep the Name_Side_Limit, the Share_Crop_Limit, the Suppression_Masks and the Withheld_Page rules of experience Requirements 7, 12, 17, 22 and 23 for every page-derived image it shows, and SHALL add no new page-derived image route.
3. THE Map_App SHALL show no race information as text in any label, `alt` text, `aria-label`, accessible description, Map_Notice or log field.
4. WHEN the Suppression_List names a line of a shown record, THE Record_Panel SHALL apply the same withholding as the Record_Page (experience Requirements 8.14, 10.9 and 33.12).
5. THE Map_App SHALL store no address, result, person value, camera or Divider position in `localStorage`, `sessionStorage`, cookies or analytics (experience Requirement 5.11). **[Amended 25 Nov 2026: see criterion 8 for the one thing the URL may hold.]**
6. THE Lot_Index, the Lot_Route and the Tile_Proxy SHALL hold and return no person value.
7. THE Report_Link SHALL appear on every Record_Panel, Not_Found_Answer and Partial_Answer, and every Person_Row SHALL keep its person report action.
8. **[Added 25 Nov 2026]** THE Map_App URL SHALL hold only what the visitor chose to share by moving the map or opening a card: the Record_URL path where there is one, and the Camera_URL. It SHALL hold no person value, no search text typed but not submitted, no Divider position, no Year_Switch selection and no Layers_Control state, and THE Map_App SHALL still write nothing to `localStorage`, `sessionStorage` or cookies.
9. **[Added 25 Nov 2026]** THE Landmark_Table, the Landmark_Set, the Neighbourhood_Labels, the Place_Card and the Here_Route SHALL hold and show no Person_Record value, no private individual and no race information; a Landmark may name a public building, institution, business or public work, and its note may name no private person.
10. **[Added 25 Nov 2026]** THE Here_Route SHALL log only a fixed log code, whether a Lot_Point was found and the elapsed milliseconds, and SHALL log no position, BBL, address or client address.
11. **[Added 25 Nov 2026]** THE Place_Card SHALL read no census page and start no Lookup until the visitor activates the Place_Action.

### Requirement 31: Attribution and credits

**User Story:** As the owner, I want every source credited where it is used, as its licence requires, so that the project is honest about whose work it shows.

#### Acceptance Criteria

1. THE Map_View SHALL show the Attribution_Line at its bottom right (or above the Bottom_Sheet on mobile) on every Map_App screen and state, in the Data_Font at the size of the labels, with a contrast of at least 4.5:1 against its backing.
2. THE Attribution_Line SHALL link "CC BY 4.0" to the licence text and "NYC PLUTO" to the NYC Open Data dataset page, with link names that state their targets.
3. WHILE the Map_Engine has not loaded, THE Map_Home SHALL still show the Attribution_Line for the Hero_Image ("Aerial survey 1951 · © City of New York, CC BY 4.0 · Census: National Archives").
4. THE How_It_Works_Page SHALL credit the NYC aerial surveys of 1924, 1951 and 2024 (© City of New York, CC BY 4.0, through the NYC GeoServer Tile Services API), NYC PLUTO 26v3 (NYC Open Data), MapLibre GL JS (its licence named), and the existing sources of experience Requirement 19.3, and SHALL explain in plain words how the year built is used and that PLUTO years of old buildings are often estimates. **[Amended 30 Nov 2026: Today and the Compare_Slider removed at the owner's reques: the surveys of 1924 and 1951 only; the 2024 aerial is shown nowhere.]**
5. THE Map_App SHALL link out to the NYC Municipal Archives 1940s tax photographs only as a text link "See this lot in 1940 at the Municipal Archives" built from the Lot_Match BBL, and SHALL embed, proxy, cache or thumbnail none of those photographs. **[Amended 30 Nov 2026: owner approved showing resized, credited tax photos; non-commercial use is exempt from licensing per the DORIS Permission to Publish page. Requirement 62 replaces this criterion: the Lot_Photo is shown in the app, resized and cached, with the credit, and its dialog links to the Archives.]**
6. THE footer credits of experience Requirement 1.7 SHALL appear on Map_App screens at the foot of the Panel or the Bottom_Sheet, with the Report_Link and the How_It_Works_Page link.
7. **[Added 25 Nov 2026]** THE How_It_Works_Page SHALL also credit U.S. Census Bureau TIGER/Line 2024 for the street lines and street names, state in plain words how the 1950 street names were chosen (the 1950 district descriptions and the cited Street_Name_Table) and that streets whose 1950 existence the data cannot show are left unlabelled, credit the sources of the Landmark_Table, credit the Label_Fonts IBM Plex Mono and Inter Tight by name and name the SIL Open Font License under which both are used, and state that Reverse_Lookup finds the nearest lot centre and can miss on large buildings.
8. **[Added 25 Nov 2026]** THE Landmark_Card SHALL list the Landmark's sources as links whose names are the source titles.
9. **[Added 25 Nov 2026]** WHERE a Landmark_Line was drawn from a Route, THE Landmark_Card SHALL carry the line "Route drawn along today's streets from the 1950 description; approximate."

### Requirement 32: A read-only year-built tool for the MCP server

**[Amends census-mcp Requirements 1.3 and 9.2]**

**User Story:** As a developer, I want to ask the MCP server when a Manhattan building was built, so that I can check the Lot_Index against an address from the editor.

#### Acceptance Criteria

1. THE Census_MCP SHALL register a fifth Read_Only_Tool, `get_year_built`, with the inputs `house_number` and `street`, which returns the Lot_Match `{ bbl, year, approximate, conflict }` from the committed Lot_Index or a text result stating that no lot matches.
2. THE `get_year_built` Tool SHALL make no network request, write no file and make no model call, and SHALL return a Tool_Error naming the field for a missing or overlong input.
3. THE `.kiro/settings/mcp.json` registrations SHALL add `get_year_built` to their `autoApprove` lists, and the Evidence_Auditor agent SHALL keep its four tools unchanged.
4. THE Census_MCP tests SHALL cover `get_year_built` for `74 E 7th St` (1897), `92 E 7th St` (2009), `331 E 6th St` (2012) and an address with no lot, and the protocol smoke test SHALL list five Tools.

### Requirement 33: Changes to the experience spec

**User Story:** As the coordinator, I want every experience requirement this feature changes to be named, so that the two specs never contradict each other silently.

#### Acceptance Criteria

1. WHEN this feature is implemented, THE experience requirements SHALL carry an amendment note "Amended by nyc-map" at each of these points: 1.3 (the Map_App Panel is a dark surface for search and record), 1.5 and 1.6 (`--oxblood` on the map for the Vanished_Segment and Vanished_Label; `--lamp` for the Pin, its halo, the Lamp_Glow, the District_Overlays and the Year_Switch underline), 1.7 (footer credits in the Panel foot), 2 (Home replaced by Map_Home for `/`), 4 (Manhattan-only Suggestions on the Map_Search_Field), 6.3 and 40.1 (Requirement 4), 6.11 (the Reel fits in the Panel or the `half` Bottom_Sheet), 8 (the Record_Panel layout of Requirement 18 for Manhattan records), 13 (the Then_And_Now_Map kept for Boston records and the West End page only), 18 and 18.9 (the San Juan Hill page as the Map_Exhibition, the West End unlinked), 25.2 (secondary text on the dark Panel uses `--smoke`), 26.1 (the Flight), 27 (Requirement 29), 28.11 (`maplibre-gl`), 30 to 32 (retired from `/`), 37.7 (Requirement 2), 38.2 (Requirement 3) and the Choice_Control definition (Map_Controls excluded).
2. THE experience Requirements 5, 9 to 12, 16, 17, 19 to 24, 29, 33 to 36 and 39 to 42 SHALL apply unchanged to the Map_App, except where this document names an amendment.
3. WHEN Map_Home replaces the reading-room Home, THE Web_App SHALL remove the components and assets that only the old Home used (the Home_Print component and files, the Door_Card pair, the Lamp_Vignette Home styles), with their tests, in the same task group, and SHALL keep the Print_Builder only if another screen uses its output.
4. THE property test of experience Property 16 ("no choice control") SHALL exclude the Map_Controls by their role and accessible name, and SHALL still fail on any other radio group, select, button list or selectable outline in a Search_Flow state.
5. **[Added 25 Nov 2026]** THE property test of criterion 4 and Property 18 of this feature SHALL also exclude the Card_Actions, the Layers_Control checkboxes and the Landmarks_In_View links by their role and accessible name, and SHALL still fail on any control that selects, ranks or offers a district, a Candidate or a neighbourhood as the answer to a Search.
6. **[Added 25 Nov 2026]** WHEN this amendment is implemented, THE coordinator SHALL update the `design-system.md` Maps bullet "there are no glyphs … Labels are DOM text in our fonts" to the rule of Requirement 7.3 and Assumption A11, and THE experience spec SHALL carry an "Amended by nyc-map" note at its Street_Label and Vanished_Street glossary entries naming the Map_App meanings of this document.
7. **[Added 25 Nov 2026, second coordinator round, answer 14]** THE property test of criterion 4 and Property 18 of this feature SHALL also exclude the "Share" button of the Place_Card, the Landmark_Card and the Record_Panel, and its read-only link field, by their role and accessible name.

### Requirement 34: Component tests for this feature

**User Story:** As the builder, I want the risky logic of the map covered by fast offline tests and properties, so that the proxy and the index stay correct as the map grows.

#### Acceptance Criteria

1. THE Component_Tests SHALL include these required property tests: Tile_Proxy validation and allowlist (Requirement 8.1 to 8.3: generated layers, zooms, coordinates, query strings, with a fetch spy that records no upstream request for any rejected or out-of-bounds Tile_Address); the TMS y conversion (Requirement 8.4); key secrecy (Requirement 10.8); per-pixel toning (Requirement 9.3); Lot_Index determinism (Requirement 19.7), totality (Requirement 19.6) and round trip (Requirement 19.8); and the after-1950 rule (Requirement 20.4) over generated years, including 1950, 1951, Approximate_Years and conflicts.
2. THE Component_Tests SHALL include these required property tests: Line_Accounting (Requirement 1.1), the `also_on` rule (Requirement 2.4), the Divider monotonic width (Requirement 21.8), and the Hero_Image alignment arithmetic (Requirement 29.4) over generated viewport sizes. **[Amended 30 Nov 2026: Today and the Compare_Slider removed at the owner's reques: the Divider property went with Requirement 21.]**
3. THE Component_Tests SHALL include example tests for each Tile_Proxy failure of Requirement 10.1 to 10.5, the Fixture_Mode tile rules of Requirement 11, the Lot_Route, the Post_1950_Notice texts, the Summary_Heading and Address_Phrase rules, the Person_Disclosure, the Year_Switch, the Compare_Slider keys, the Bottom_Sheet keys and the Ledger_Line lengths.
4. THE Component_Tests SHALL make no network request and no model call, and SHALL run the Map_Engine nowhere (the map logic they test is pure or uses a stub of the Map_Engine).
5. THE property tests of this feature SHALL start with `// Feature: nyc-map, Property N: <title>` and use `numRuns: QUICK ? 20 : 100` with the repository's `PROPERTY_QUICK` and `PROPERTY_SEED` pattern.
6. **[Added 25 Nov 2026]** THE Component_Tests SHALL include these required property tests: Reverse_Lookup returns the Lot_Point nearest to the position when one lies within the Reverse_Radius and none otherwise, equal to a brute-force search over all Lot_Points (Requirement 43.2, 43.3); the Display_Address round trip (Requirement 19.14); the Camera_URL parse and format round trip and the rejection of malformed values (Requirement 52.3, 52.4); every Landmark in the Landmark_Set has at least one source and comes from a valid Landmark_Table entry (Requirement 47, 48); the Landmark_Validator accepts exactly the tables that meet Requirement 47 (generated valid and invalid tables); and every label text in the Avenue_Label_Set, the Street_Label_Set, the Vanished_Street_Set and the Landmark_Set is a name the input data holds (Requirement 38.7, 41.6, 46.4).
7. **[Added 25 Nov 2026]** THE Component_Tests SHALL include these required property tests: the Street_Label_Builder, the Vanished_Street_Builder, the Landmark_Builder and the Glyph_Builder's character check are deterministic over any input order (Requirement 38.8, 41.7, 48.6); and Neighbourhood_1950 and Nearest_Landmark return the nearest entry within their radius and none outside it.
8. **[Added 25 Nov 2026]** THE Component_Tests SHALL include example tests for the Here_Route (lot, no lot, bad parameters, cache headers), the Place_Card texts (each year case, no lot, outside the districts, several districts, a range lot), the Landmark_Card texts and Compare_Action, the Layers_Control keys and states, the What_Is_Here_Control, the Street_Name_Table cases of Requirement 38.10, and the committed Landmark_Fixture passing the Landmark_Validator.

### Requirement 35: End-to-end flows and screenshots

**User Story:** As the coordinator, I want the main map journeys run in a real browser with screenshots at both sizes, so that I can review the look and catch regressions before the deadline.

#### Acceptance Criteria

1. THE E2E_Suite SHALL run, in Fixture_Mode with the Fixture_Tile_Set, these flows at both Viewports: search for 74 E 7th St → Flight → Landing_Camera with the District_Overlay of 31-533 and the Pin → Record_Panel with the Summary_Heading "Ten people lived at 74 East 7th Street."; the Compare_Slider by keyboard, by pointer drag and by the Layer_Tags; the Year_Switch to `1924` and to `TODAY`; a Direct_Load of `/record/manhattan/74-E-7th-St` with no resolve, lookup, scan or read request and no Flight; the Map_Exhibition with its Street_Index; the Bottom_Sheet at 390 px by touch drag and by keyboard; and the post-1950 Fixture_Scenario showing "This building went up in 2012, after the census." first.
2. THE E2E_Suite SHALL run the `not_found_nearby`, `partial`, `erased_w63`, `not_placed`, `not_covered`, each Service_State and the Offline demo Fixture_Scenarios on Map_Home at both Viewports, and SHALL assert for each that no Choice_Control is rendered.
3. THE E2E_Suite SHALL replace the Tile_Proxy responses with Fallback_Tiles through a local `page.route` in one flow and SHALL assert the Map_Notice of Requirement 14.4 and an unchanged Record_Panel.
4. THE E2E_Suite SHALL assert under `prefers-reduced-motion: reduce` that the camera reaches the Landing_Camera within one animation frame of the Resolve_Response and that no tile fade runs.
5. THE E2E_Suite SHALL assert that Map_Home requests no Map_Chunk file before the first Map_Intent, and that no Tile_Proxy response in any flow has HTTP status 404.
6. THE E2E_Suite SHALL fail WHEN any request leaves the local server (experience Requirement 28.6).
7. THE Screenshot_Set SHALL include, at 390 and 1440 px: `map-home-hero` (before the Map_Chunk), `map-home-live`, `map-home-suggestions`, `map-reading-scanning`, `map-reading-flight` (mid-Flight, animations paused), `map-record-found`, `map-record-found-direct`, `map-record-disclosed`, `map-slider-30`, `map-year-1924`, `map-year-today`, `map-record-post1950`, `map-not-found-nearby`, `map-partial`, `map-erased-w63`, `map-tiles-down`, `map-exhibition-san-juan-hill`, and at 390 px only `map-sheet-peek`, `map-sheet-half` and `map-sheet-full`. **[Amended 25 Nov 2026: criterion 12 adds the explore screenshots.]** **[Amended 30 Nov 2026: Today and the Compare_Slider removed at the owner's reques: without `map-slider-30` and `map-year-today`; the `map-compare`, `map-landmark-compare` and `map-label-straddle` screens went too.]**
8. THE Fixture_Data SHALL include a Fixture_Scenario `post_1950` for 331 E 6th St, Manhattan (Assumption A8), resolving to the recorded ED 31-533, whose resolve and reader answers come from the committed resolver data and the recording with no invented Person_Record, and the Fixture_Tile_Set SHALL cover its Landing_Camera.
9. **[Added 25 Nov 2026]** THE E2E_Suite SHALL run these explore flows in Fixture_Mode at both Viewports: Map_Home panned and zoomed by pointer and keyboard with the Avenue_Labels and Neighbourhood_Labels at zoom 13 and the Street_Labels at zoom 16 in the East Village; a tap on the lot of 74 E 7th St → Place_Card with "Built 1897 (NYC PLUTO)" and district 31-533 → Place_Action → the Search → the Record_Panel "Ten people lived at 74 East 7th Street."; the What_Is_Here_Control and Enter on the focused canvas reaching the same Place_Card; a tap where no lot lies within the Reverse_Radius showing the no-lot Place_Card with no Place_Action; a Landmark_Marker of the Landmark_Fixture → Landmark_Card → Compare_Action moving the Divider through it; a Camera_URL with `place=` and one with `landmark=` restoring the camera and the card on a fresh load; and each layer of the Layers_Control switched off and on.
10. **[Added 25 Nov 2026]** THE E2E_Suite SHALL run at 390 px a tap → Place_Card in the Bottom_Sheet at `half` → Place_Action → the Record_Panel in the sheet.
11. **[Added 25 Nov 2026]** THE E2E_Suite SHALL assert in every explore flow that no request leaves the local server, that every Map_Data and Map_Glyphs request is answered from the Web_App's origin with HTTP 200, and that opening a Place_Card sends no lookup, scan or read request until the Place_Action.
12. **[Added 25 Nov 2026]** THE Screenshot_Set SHALL also include, at 390 and 1440 px: `map-explore-z13`, `map-explore-z16`, `map-place-card`, `map-place-card-post1950`, `map-place-no-lot`, `map-place-to-record`, `map-landmark-card`, `map-landmark-compare`, `map-shared-link-restored`, `map-layers-open`, `map-layers-off`, and at 390 px only `map-sheet-place-card`; every camera of these screenshots SHALL lie inside the Fixture_Tile_Set coverage of Requirement 11.4 or a Landmark_Fixture camera added under Requirement 11.9.

### Requirement 36: Checkpoints

**User Story:** As the owner, I want every task group to end with the same checks, so that each step can be reviewed and nothing costs money.

#### Acceptance Criteria

1. WHEN a task group of this feature is complete, THE Regression_Check SHALL pass and finish in at most 50 seconds (at most 42 seconds after the first group, Requirement 6.3). **[Amended 25 Nov 2026, coordinator answer 3: at most 45 seconds from the second group on, with 50 seconds as the hard cap (Requirement 6.5).]**
2. WHEN a task group of this feature is complete, `scripts/e2e.sh` SHALL pass, including the Budget_Check and the Lighthouse_Check with the floors of Requirement 29, and the screenshots of that group SHALL be written to `tests/results/tmp/ui/` and reviewed once at both Viewports.
3. WHEN a task group changes the page reader (Requirement 2), `.venv/bin/pytest -q` and the Reader_Harness baseline SHALL pass unchanged.
4. THE checks of this requirement SHALL make no call to the Anthropic API and no request to the Upstream_Tile_Service; the Tile_Recorder SHALL be run by the coordinator (approved), and any paid call SHALL wait for the owner's approval.
5. **[Added 25 Nov 2026]** WHEN a task group that adds explore features is complete, its checkpoint SHALL also run the offline builders that group adds (Street_Label_Builder, Vanished_Street_Builder, Glyph_Builder, Landmark_Builder) and check that their committed outputs are byte-identical to a fresh run, and SHALL review the group's explore screenshots at 390 and 1440 px once.
6. **[Added 25 Nov 2026]** THE explore features SHALL be built in the same task groups as the map island and Map_Home they extend (Requirements 37 to 54 alongside Requirements 12 to 17), not in a group after the record panel, and THE Lot_Index additions of Requirement 19.12 to 19.14 SHALL be built in the data foundations group.

### Requirement 37: Explore the map

**[Added 25 Nov 2026: map app]**

**User Story:** As a visitor, I want to open the map and wander 1950 Manhattan freely, without having to search first, so that it feels like a real map app set in 1950.

#### Acceptance Criteria

1. WHEN the Map_Engine has started on Map_Home, THE Map_View SHALL be in Explore_Mode at the Home_Camera (or the Camera_URL camera), and pan and zoom SHALL work anywhere inside the Manhattan_Tile_Bounds with no Search.
2. WHILE the Map_Chunk has not loaded, THE Map_Home SHALL keep the Hero_Image as its first paint, and the first pointer down, pointer move, wheel or touch start over the Hero_Image SHALL count as the Map_Intent that loads the Map_Chunk (Requirement 29.5).
3. WHEN the visitor taps or clicks the Map_View (a pointer down and up within 6 px and 500 ms, not on a Map_Control), THE Map_App SHALL open the Landmark_Card of the Landmark_Marker under the pointer, or of the Landmark_Line within 12 px of it, and otherwise SHALL run a Reverse_Lookup at that position and open the Place_Card.
4. THE Map_App SHALL treat a drag, a pinch, a double-tap, a double-click and a wheel as camera moves only, and SHALL open no card for them.
5. WHILE no card is open, THE Panel SHALL show the Home_Card on Map_Home, the Record_Panel on a Map_Record and the Exhibition_Text on the Map_Exhibition, each with the Landmarks_In_View list under it.
6. WHEN the camera reaches the edge of the Manhattan_Tile_Bounds, THE Map_View SHALL stop the camera there, and SHALL show the `--ink` ground with the film grain wherever no tile covers the view. **[Amended 1 Dec 2026, owner: whole city ("it doesn't load the full map. even if I zoom out"; "do it only for 1951 for now"): see Requirement 63]** The edge of the survey in view.
7. THE Map_App SHALL keep the Map_Chunk loading rules of Requirement 29.5, so that exploring adds nothing to the first-load JavaScript of any route.

### Requirement 38: 1950 street names

**[Added 25 Nov 2026: map app]**

**User Story:** As a visitor, I want the streets labelled with the names they carried in 1950, so that the map reads like a map of that year and not of today.

#### Acceptance Criteria

1. THE Street_Name_Table SHALL have the form `{ version, compiled, renames: [ { today, name_1950, today_label, extent, sources } ], display: [ { tiger, display } ], major: [ <street name> ], exclude: [ { tiger, reason } ] }`, where `today` and `tiger` are TIGER 2024 FULLNAMEs of Manhattan edges, `today_label` is null or a string giving the official name today when it differs from the `today` TIGER name **[Added 25 Nov 2026, second coordinator round, answer 3]**, `extent` is null or `{ from, to }` naming two TIGER cross streets that bound the renamed stretch, and `sources` is a list of `{ title, url, evidence }` with at least one entry whose `url` starts with `https://`.
2. THE Street_Label_Builder SHALL check the Street_Name_Table before building and SHALL exit with a non-zero status, naming each failing entry, WHEN a `renames` entry's `name_1950` matches no Side of a Manhattan outline under the outline builder's Side matcher and no Alias_Table name, WHEN a `today`, `tiger`, `from` or `to` name is not a TIGER 2024 Manhattan edge name, WHEN an entry has no source, or WHEN two entries cover the same TIGER name and stretch.
3. THE Street_Name_Table SHALL hold, each with its sources as verified by the coordinator, entries for at least: Lenox Ave (**[Amended 25 Nov 2026, second coordinator round, answer 3]** TIGER 2024 names it "Lenox Ave", so the entry is `{ today: "Lenox Ave", name_1950: "Lenox Ave", today_label: "Malcolm X Blvd", … }`); 7th Ave north of Central Park (today Adam Clayton Powell Jr Blvd); 8th Ave north of Central Park (today Frederick Douglass Blvd); 4th Ave from E 14th St to E 32nd St (today Park Ave S); Avenue of the Americas for the TIGER names "6th Ave" and "Ave of the Americas", with no today part; and the `display` entries "W End Ave" → "West End Ave", "E End Ave" → "East End Ave", "Central Park W" → "Central Park West" and "Ave of the Americas" → "Avenue of the Americas".
4. THE Street_Label_Builder SHALL take each Street_Label's Name_1950 from the `renames` entry that covers the line's TIGER name and stretch, or otherwise the Display_Name, and SHALL never choose a name from the `old` or `new` direction of an Alias_Table entry.
5. THE Street_Label_Builder SHALL label only Label_Eligible streets, from TIGER 2024 edges of feature class S1100, S1200 or S1400, and SHALL label no ramp, service drive, walkway, path or unnamed edge.
6. THE Street_Label_Builder SHALL write a report to `tests/results/tmp/street-labels-report.json` with the count of labelled streets per eligibility reason (Side match, `renames` entry, inside the 1950 outlines), the list of street names that are eligible only because their line lies inside the 1950 outlines (for the coordinator to review), and every excluded name with its reason.
7. FOR ALL labels the Street_Label_Builder writes, THE label text SHALL be the Name_1950 of a TIGER street of its input, optionally followed by "· today" and that street's Today_Name (its covering `renames` entry's non-null `today_label`, else its Display_Name), and SHALL contain no other name (label-provenance property).
8. FOR ALL runs on the same inputs, in any input order, THE Street_Label_Builder SHALL write byte-identical files with sorted keys and no timestamp (determinism property).
9. THE Street_Label_Builder SHALL read only committed files and the TIGER files of `data/tiger/`, SHALL make no network request, and SHALL exit with a non-zero status WHEN a label text holds a character outside U+0020 to U+00FF.
10. WHEN the Street_Label_Builder runs on the committed inputs, THE Component_Tests SHALL find on the committed label sets: the TIGER street Lenox Ave labelled "Lenox Ave · today Malcolm X Blvd" (the today part from its `today_label`); the TIGER street W End Ave labelled "West End Ave" with no today part; the TIGER streets 6th Ave and Ave of the Americas labelled "Avenue of the Americas" with no today part; Park Ave S at E 20th St labelled "4th Ave · today Park Ave S"; and no label for N End Ave or S End Ave (Battery Park City, built on landfill after 1950).
11. **[Added 25 Nov 2026, second coordinator round, answer 3]** IF a `renames` entry's `today_label` is neither null nor a non-empty string different from its `today` name, or holds a character outside U+0020 to U+00FF, THEN THE Street_Label_Builder SHALL exit with a non-zero status naming that entry.

### Requirement 39: The street line data

**[Added 25 Nov 2026: map app]**

**User Story:** As the owner, I want the street lines for the labels in small, cached files that load only when needed, so that street names cost the Home screen nothing.

#### Acceptance Criteria

1. THE Street_Label_Builder SHALL write the Avenue_Label_Set and the Street_Label_Set as GeoJSON FeatureCollections under `app/public/map-data/`, with a content hash in each file name, one Feature per label run (the TIGER edges of one Name_1950 and Display_Name merged where they meet), and only the properties `n` (Name_1950), `t` (the today Display_Name, present only when it differs) and `c` (`avenue` or `street`).
2. THE Street_Label_Builder SHALL simplify the Avenue_Label_Set lines with a tolerance of 8 m and the Street_Label_Set lines with a tolerance of 2 m (Douglas-Peucker on the ground), and SHALL write coordinates with 5 decimal places.
3. THE Avenue_Label_Set SHALL be at most 40 KB and the Street_Label_Set at most 200 KB gzip-compressed, and THE Street_Label_Builder SHALL exit with a non-zero status and write neither file when either limit would be exceeded. Rationale: the unmerged, unsimplified Manhattan road edges of TIGER 2024 measured 174 KB gzip at 5 decimal places on 25 Nov 2026.
4. THE Map_App SHALL request the Avenue_Label_Set only after the first live map frame while "Street names" is on, and the Street_Label_Set only when the zoom first reaches 14.5 while "Street names" is on, and SHALL include neither in the Map_Chunk.
5. THE Web_App SHALL serve every Map_Data file from its own origin with `Cache-Control: public, max-age=31536000, immutable`.
6. THE Fixture_Mode and the E2E_Suite SHALL use the same committed Map_Data files as production, with no network request.

### Requirement 40: Street labels on the map

**[Added 25 Nov 2026: map app. Supersedes Requirement 13.7 and 13.8.]**

**User Story:** As a visitor, I want every street named along its line, avenues first and side streets as I zoom in, so that I can find my way around 1950 Manhattan.

#### Acceptance Criteria

1. WHILE "Street names" is on and the zoom is 13 or more, THE Map_View SHALL draw a Street_Label along every Avenue_Class line in view.
2. WHILE "Street names" is on and the zoom is 15 or more, THE Map_View SHALL draw a Street_Label along every Label_Eligible line in view.
3. THE Street_Label SHALL be set in the Data_Font in capitals with letter spacing, rotated to its line and kept upright (rotation between −90 and 90 degrees), repeated along a long line no closer than 300 px, and SHALL not overlap another label.
4. WHERE a Street_Label's Name_1950 differs from its Today_Name, THE Street_Label SHALL show the Name_1950 followed on the same line by "· today <Today_Name>" at a smaller size.
5. THE Street_Labels SHALL have a contrast of at least 4.5:1 against their halo, and SHALL be drawn once (as in Requirement 13.10) at the same screen positions on both sides of the Divider and on the `TODAY` view, so that the 1950 names stay readable over today's aerial. **[Amended 30 Nov 2026: Today and the Compare_Slider removed at the owner's request: one aerial, so no Divider sides or `TODAY` view.]**
6. WHILE a Search or a record shows District_Overlays, THE Map_View SHALL give the Street_Labels of their Sides priority over the other Street_Labels.
7. THE Map_View SHALL draw no street line under a Street_Label (Assumption A12).

### Requirement 41: Streets that are gone

**[Added 25 Nov 2026: map app]**

**User Story:** As a visitor, I want the 1950 streets that no longer exist drawn where they ran, with their names, so that I can see what was erased.

#### Acceptance Criteria

1. THE Vanished_Street_Builder SHALL make a Vanished_Street of a block of a numbered street of the Block_Rule (the stretch between two consecutive avenues of a rule) WHEN no TIGER 2024 edge of the same Street_Key lies within 20 m of the block's midpoint, AND a Side of a Manhattan 1950 outline within 30 m of the block names that street under the outline builder's Side matcher, so that a block is drawn only when the 1950 descriptions show it. **[Amended 26 Nov 2026, coordinator, task 6.8]** "Within 30 m of the block" is measured from the block's middle half (25 % to 75 % of its length), so an outline that touches the block only at an avenue corner does not count.
2. THE Vanished_Street_Builder SHALL take each block corner from the Block_Rule `intersections`, or, WHEN a corner is missing, from the crossing of the straight line through the street's two nearest existing corners with the avenue's TIGER 2024 line, **[Amended 26 Nov 2026, coordinator, task 6.8]** or, WHEN the street has fewer than two corners of its own (the whole street is gone, as E 114th St under Jefferson Houses), by interpolating by street number between the nearest existing corners of the streets below and above it at the same avenue, at most 4 numbers apart, and SHALL list a block whose corner it cannot make in its report with the reason `corner_unresolved`.
3. THE Vanished_Street_Builder SHALL merge consecutive vanished blocks of one street into one line, and SHALL write the Vanished_Street_Set with, for each line, its 1950 name and the EDs whose Sides name it.
4. THE Vanished_Street_Builder SHALL list each Vanished_Street of a street that is not a numbered Block_Rule street in its report with the reason `no_geometry_source` and SHALL draw no line for it.
5. WHILE "Street names" is on and the zoom is 14 or more, THE Map_View SHALL draw each Vanished_Street in the style of Requirement 13.9 with its 1950 name along it in `--oxblood` on a `--paper` halo, on both sides of the Divider. **[Amended 30 Nov 2026: Today and the Compare_Slider removed at the owner's request: one aerial, so no Divider sides or `TODAY` view.]**
6. FOR ALL lines of the Vanished_Street_Set, THE name SHALL be a Side name of an ED the line lists (label-provenance property).
7. FOR ALL runs on the same inputs, THE Vanished_Street_Builder SHALL write a byte-identical Vanished_Street_Set (determinism property), with no network request.
8. WHEN the Vanished_Street_Builder runs on the committed data, THE Vanished_Street_Set SHALL hold no line inside ED 31-949 (Stuyvesant Town, already one superblock in 1950), and its report SHALL list every Vanished_Street that touches the San Juan Hill Showcase_EDs for the checkpoint review.

### Requirement 42: Map glyphs and icons from our own origin

**[Added 25 Nov 2026: map app. Amends Requirement 7.3.]**

**User Story:** As the owner, I want the map's labels and icons drawn from our own fonts and files, so that the map needs no third-party host.

#### Acceptance Criteria

1. **[Amended 25 Nov 2026, second coordinator round, answer 2]** THE Glyph_Builder SHALL generate the Map_Glyphs offline from the latin-subset WOFF files, at weights 500 and 600, of the OFL-licensed `@fontsource/ibm-plex-mono` and `@fontsource/inter-tight` packages, installed as development dependencies pinned to exact versions, for at most four font stacks and only the range U+0000 to U+00FF, and SHALL write them under `app/public/map-glyphs/<font stack>/0-255.pbf`.
2. THE Map_Engine style SHALL set its `glyphs` URL to the Web_App's own `/map-glyphs/` path, and SHALL use no `sprite`.
3. THE Glyph_Builder SHALL write each Map_Glyphs file at a size of at most 120 KB uncompressed, and SHALL exit with a non-zero status when one would be larger.
4. THE Component_Tests SHALL check that every label text of the committed Avenue_Label_Set, Street_Label_Set, Vanished_Street_Set and Landmark_Set uses only characters in U+0020 to U+00FF, and **[Amended 25 Nov 2026, second coordinator round, answer 2]** that both `@fontsource` font packages are pinned to exact versions in `app/package.json` `devDependencies` and that each package's licence file names the SIL Open Font License.
5. THE Map_App SHALL draw the Map_Icons from SVG held in the Map_Chunk, added to the Map_Engine with no network request, at most 16 icons of at most 1.5 KB of SVG source each.
6. THE Glyph_Builder SHALL make no network request, and any package it uses SHALL be a development dependency pinned to an exact version; no test SHALL run the Glyph_Builder, and its output SHALL be committed.

### Requirement 43: Reverse lookup

**[Added 25 Nov 2026: map app]**

**User Story:** As a visitor, I want to tap a building and have the map know which lot it is, so that I can ask who lived there without typing its address.

#### Acceptance Criteria

1. WHEN the Here_Route receives `?lat=<lat>&lon=<lon>` with a position inside the Manhattan_Tile_Bounds, THE Here_Route SHALL return HTTP 200 with `{ lot, districts, neighbourhood, landmark, vanished }`: the Lot_Point found by Reverse_Lookup as `{ bbl, address, search_address, year, approximate, conflict, lat, lon }` or null; the ED and Sides of every Manhattan outline that contains the Lot_Point centroid (or the position when `lot` is null), sorted by ED; the Neighbourhood_1950 with its `name_today`, or null; the Nearest_Landmark as `{ id, name, distance_m }`, or null; and the Vanished_Street within 20 m of the position as `{ name, from, to }`, or null. **[Amended 1 Dec 2026, owner: whole city ("it doesn't load the full map. even if I zoom out"; "do it only for 1951 for now"): see Requirement 63]** Inside the City_Tile_Bounds; the answer names the `borough` (Requirement 63.6).
2. THE Reverse_Lookup SHALL return the Lot_Point whose centroid is nearest to the position by ground distance, among those within the Reverse_Radius, and the one with the lowest BBL when two are equally near.
3. IF no Lot_Point centroid lies within the Reverse_Radius, THEN THE Here_Route SHALL return `lot: null` with the other fields still filled.
4. WHEN the Here_Route receives `?bbl=<BBL>` with a 10-digit BBL, THE Here_Route SHALL return the same object for that Lot_Point, or HTTP 404 `{"error":"not_found"}` when no Lot_Point has that BBL.
5. IF a parameter is missing, is not a decimal number with at most 6 decimal places, lies outside the Manhattan_Tile_Bounds, or the query mixes `bbl` with `lat` or `lon`, THEN THE Here_Route SHALL return HTTP 400 `{"error":"bad_request"}`. **[Amended 1 Dec 2026, owner: whole city ("it doesn't load the full map. even if I zoom out"; "do it only for 1951 for now"): see Requirement 63]** Outside the City_Tile_Bounds.
6. THE Here_Route SHALL round the position to 5 decimal places before the lookup, SHALL make no network request and no model call, SHALL read the Lot_Index, the outlines and the Landmark_Set only on the server, and SHALL send `Cache-Control: public, max-age=86400, s-maxage=86400` and `CDN-Cache-Control: public, max-age=86400`.
7. THE Reverse_Grid SHALL be built in memory from the Lot_Index on the first request, within 300 ms on the owner's machine, and SHALL answer a Reverse_Lookup within 20 ms.
8. FOR ALL positions inside the Manhattan_Tile_Bounds, THE Reverse_Lookup SHALL return the same Lot_Point as a brute-force search over every Lot_Point, or none when the brute-force search finds none within the Reverse_Radius (reverse-lookup property).
9. WHEN a Lot_Point is found, THE Map_View SHALL place the Place_Pin at its centroid; WHEN none is found, THE Map_View SHALL place a hollow, dashed Place_Pin at the tap position.

### Requirement 44: The Place_Card

**[Added 25 Nov 2026: map app]**

**User Story:** As a visitor, I want a card for the place I tapped, with what the map knows about it in 1950 and one way to see who lived there, so that I can explore and then ask.

#### Acceptance Criteria

1. WHEN a Reverse_Lookup finds a Lot_Point, THE Place_Card SHALL show, top to bottom: the heading with the Address_Phrase of its Display_Address; the year text of Requirement 20.10; "In 1950 this street was {Name_1950}." when the Name_1950 differs from the Display_Name; the 1950 districts with their Sides as text; the Neighbourhood_1950 as "Neighbourhood in 1950: {name} (nearest named area)", with "today: {name_today}" when it differs; the Nearest_Landmark as "Nearest 1950 landmark: {name}, {distance} m", which opens its Landmark_Card; the Place_Action; the text link "See this lot in 1940 at the Municipal Archives" built from the BBL; and a close button. **[Amended 1 Dec 2026, owner: "its not today ryt, its 1950": the Place_Card and the Place_Facts carry the eyebrow "In 1950" (was "This lot today · in 1950" and "This place today · in 1950"), and the Neighbourhood line ends at "(nearest named area)" with no present-day name.]**
2. THE Place_Card SHALL offer exactly one Place_Action, and WHEN the Lot_Point lies in several districts it SHALL state them as text ("In 1950: districts 31-549 and 31-551") with no control per district, because the Search reads every candidate itself.
3. WHEN the Place_Action is activated, THE Map_App SHALL start the Search of the Search_Address under Requirement 17.14, and THE Place_Card SHALL read no census page and start no Lookup before that.
4. WHERE the Lot_Point's Lot_Keys cover a range of house numbers, THE Place_Card SHALL show the range in its heading and SHALL state "The search reads number {lowest}." above the Place_Action.
5. WHEN no Lot_Point is found and the position lies inside a 1950 outline, THE Place_Card SHALL show the heading "No building lot here", the sentence "No lot centre lies within 50 m of this spot.", the districts, the Neighbourhood_1950 and the Nearest_Landmark, and SHALL show no Place_Action and no Municipal Archives link.
6. WHEN the Here_Route returns a Vanished_Street, THE Place_Card SHALL state "{name} between {from} and {to} ran here in 1950 and is no longer on the map." in `--paper` text with a short dashed `--oxblood` rule beside it as the key to the map line (`--oxblood` text on the `--ink` Panel would fall below 4.5:1).
7. WHEN no Lot_Point is found and the position lies inside no 1950 outline, THE Place_Card SHALL show the heading "Outside the 1950 districts" with the Neighbourhood_1950 and the Nearest_Landmark when they exist, and no Place_Action.
8. IF the Here_Route fails or does not answer within 8 seconds, THEN THE Place_Card SHALL state "This spot couldn't be looked up right now." with the close button, and THE Map_View SHALL keep working.
9. WHEN a card opens on a Map_Record, THE Map_App SHALL push one history entry with the URL `/` and the Camera_URL of the card, and SHALL show a "Back to {address}" link in the card, so that the browser's back navigation and that link return to the record with its Record_Panel unchanged.
10. WHEN the Place_Card is closed by its close button or by Escape, THE Panel SHALL show the content it showed before the card, and THE Map_View SHALL remove the Place_Pin.
11. WHILE the Here_Route answer is pending, THE Place_Card SHALL show its heading area at its final height with the text "Looking up this spot", so that the card's arrival moves no other element of the Panel.

### Requirement 45: What's here, by keyboard

**[Added 25 Nov 2026: map app]**

**User Story:** As a visitor who uses a keyboard or a screen reader, I want to ask what is at the centre of the map, so that I reach the same Place_Card as someone who taps.

#### Acceptance Criteria

1. THE Map_View SHALL show the What_Is_Here_Control as a visible button with the accessible name "What's here?", at least 44 × 44 px, in the focus order of Requirement 27.3.
2. WHEN the What_Is_Here_Control is activated, THE Map_App SHALL run a Reverse_Lookup at the centre of the visible map area (the map area outside the Panel or above the Bottom_Sheet) and open the same Place_Card as a tap at that point.
3. WHILE the What_Is_Here_Control or the map canvas has keyboard focus, THE Map_View SHALL show a crosshair at the centre of the visible map area, hidden from assistive technology.
4. WHILE the map canvas has keyboard focus, THE arrow keys SHALL pan the map by 100 px and `+` and `-` SHALL zoom by one level, so that the crosshair can be moved to any place.

### Requirement 46: Neighbourhoods of 1950

**[Added 25 Nov 2026: map app]**

**User Story:** As a visitor, I want the neighbourhoods named as New Yorkers named them around 1950, with today's name as a quiet second line, so that I learn what the city called itself then.

#### Acceptance Criteria

1. WHILE "Neighbourhoods" is on and the zoom is from 11 to below 15, THE Map_View SHALL draw a Neighbourhood_Label at the point of every placed Neighbourhood in view, in the Text_Font in widely spaced capitals with a halo of at least 4.5:1 contrast.
2. WHERE a Neighbourhood's `name_today` is not null and differs from its `name_1950`, THE Neighbourhood_Label SHALL show a second, smaller line "today: {name_today}" (for example "today: East Village").
3. THE Neighbourhood_Labels SHALL not overlap one another, the Pin, the Pin_Tag or the Place_Pin, and SHALL yield to the District_Labels of a Search.
4. FOR ALL Neighbourhood_Labels, THE text SHALL be the `name_1950` and `name_today` of a Neighbourhood of the Landmark_Table and nothing else (label-provenance property).
5. THE Landmark_Builder SHALL list each Neighbourhood with a null `point` in its report with the reason `no_point`, and THE Map_View SHALL draw no label for it.
6. FOR ALL positions, THE Neighbourhood_1950 SHALL be the Neighbourhood whose point is nearest by ground distance among those within 1,500 m, or none (nearest-neighbourhood property).

### Requirement 47: The landmark table and its validator

**[Added 25 Nov 2026: map app]**

**User Story:** As the coordinator, I want a strict schema and validator for the landmark data I compile, so that no landmark reaches the map without a source and a checked position.

#### Acceptance Criteria

1. THE Landmark_Table SHALL have the form `{ version, compiled, landmarks: [ … ], neighborhoods: [ … ] }`, with `version` the integer 1 and `compiled` an ISO date.
2. THE Landmark_Table SHALL give each Landmark the fields `id`, `name`, `name_today` (string or null), `kind` (`station`, `arena`, `stadium`, `theatre`, `hotel`, `market`, `el`, `highway`, `pier`, `building`, `housing`, `institution`, `park`, `island` or `other`), `status_1950` (`standing`, `under_construction` or `operating`), `fate`, `fate_kind` (`demolished`, `standing`, `renamed`, `closed` or `moved`), `built` (**[Amended 25 Nov 2026, second coordinator round, answer 17]** a string of at most 80 characters kept exactly as the source states it, for example "1906–1908" or "1890; rebuilt after a 1911 fire", or null), `built_year` (an integer or null: the first four-digit year that `built` states), `geometry` (`{ "type": "Point", "coordinates": [lon, lat] }` or null), `coord_source`, `location_text`, `route_text` (string or null), `route` (a Route or null), `note`, `sources` (a list of `{ title, url, evidence }`), `confidence` (`high` or `medium`) and `min_zoom` (a number from 11 to 18), and no other field. The `route` field is added to the owner's schema because a free-text `route_text` cannot be turned into a line deterministically; `route_text` stays as the human description.
3. THE Landmark_Table SHALL give each Neighbourhood the fields `id`, `name_1950`, `name_today` (string or null), `point` (`[lon, lat]` or null), `point_source`, `note`, `sources` and `confidence`, and no other field.
4. THE Landmark_Validator SHALL reject the Landmark_Table, listing every violation with its JSON path, WHEN an `id` is not unique within its list or does not match `^[a-z0-9]+(-[a-z0-9]+)*$`; WHEN an entry has no source, or a source `url` does not start with `https://`, or a source has an empty `title` or `evidence`; WHEN a Point or `point` lies outside the Manhattan_Tile_Bounds; WHEN a `note` is longer than 160 characters; WHEN a `name` or `name_1950` is longer than 60 characters, or a `fate` longer than 60; WHEN a `kind` of `el` or `highway` has no `route` or a non-null `geometry`; WHEN any other `kind` has a `route`; WHEN `built_year` is later than 1950 and `status_1950` is not `under_construction`; WHEN `built` is longer than 80 characters; WHEN `built_year` is not the first four-digit year stated in `built`, or is not null when `built` is null or states no four-digit year; WHEN a non-null `geometry` or `point` has an empty `coord_source` or `point_source`; WHEN a field is missing, has the wrong type, or is not in criteria 2 and 3; or WHEN a name shown on the map holds a character outside U+0020 to U+00FF.
5. THE Landmark_Validator SHALL accept every Landmark_Table that meets criteria 1 to 4, and THE Component_Tests SHALL check this as a property over generated valid tables and tables with one generated violation each (validator property).
6. THE Landmark_Validator SHALL run in the Landmark_Builder, in the Regression_Check on the committed Landmark_Table and Landmark_Fixture, and in no network context.
7. THE Landmark_Table SHALL be compiled and committed by the coordinator from cited sources (Assumption A16), and THE executing sessions SHALL write no Landmark, Neighbourhood, date, fate or note into it.

### Requirement 48: Placing landmarks and building their lines

**[Added 25 Nov 2026: map app]**

**User Story:** As the owner, I want landmarks without coordinates placed from the street data, and the elevated lines drawn along their routes, so that the map shows them where they stood.

#### Acceptance Criteria

1. WHEN a Landmark has a null `geometry`, no `route`, and a `location_text` that is a Corner_Text, THE Landmark_Builder SHALL place it at that corner, taken from the Block_Rule `intersections` or else from the TIGER 2024 node shared by edges of both streets within 15 m, and SHALL record the `coord_source` "corner of {a} and {b}, TIGER/Line 2024".
2. IF a Landmark has a null `geometry`, no `route`, and a `location_text` that is not a Corner_Text or whose corner cannot be found, THEN THE Landmark_Builder SHALL leave it out of the Landmark_Set and list it in its report with the reason `unplaced`.
3. WHEN a Landmark has a `route`, THE Landmark_Builder SHALL make its Landmark_Line by following, for each leg, the TIGER 2024 edges of the `along` street between the corners of `from` and `to` (found as in criterion 1), joining the legs in order, simplified with a tolerance of 5 m and written with 5 decimal places.
4. IF any leg of a Route cannot be followed, THEN THE Landmark_Builder SHALL list it in its report: **[Amended 26 Nov 2026, coordinator]** with the reason `route_partial` and the failing legs when at least three quarters of the legs are followed (the Landmark_Line is drawn without those legs), and otherwise with the reason `route_unresolved`, leaving the Landmark out.
5. THE Landmark_Builder SHALL write the Landmark_Set under `app/public/map-data/` with a content hash in its name, and a server copy under `app/data/` for the Here_Route, holding for each Landmark only `id`, `name`, `name_today`, `kind`, `status_1950`, `fate`, `fate_kind`, `built`, `note`, `sources`, `confidence`, `min_zoom`, its geometry and whether the geometry came from a Route, and for each Neighbourhood only `id`, `name_1950`, `name_today` and `point`.
6. FOR ALL runs on the same Landmark_Table and street data, in any entry order, THE Landmark_Builder SHALL write a byte-identical Landmark_Set and report (determinism property), with no network request.
7. FOR ALL Landmarks in the Landmark_Set, THE Landmark SHALL come from a Landmark_Table entry that passed the Landmark_Validator and SHALL carry at least one source (landmark-source property).
8. WHILE no Landmark_Table is committed, THE Landmark_Builder SHALL write an empty Landmark_Set and report it, THE Landmark_Layer SHALL draw nothing, and THE E2E_Suite SHALL build its Landmark_Set from the Landmark_Fixture.

### Requirement 49: Landmarks on the map

**[Added 25 Nov 2026: map app]**

**User Story:** As a visitor, I want the great places of 1950 marked on the map, many of them gone, so that I can find the old Penn Station or the Third Avenue El and see what is there now.

#### Acceptance Criteria

1. WHILE "Landmarks" is on and the zoom is at least a Landmark's `min_zoom`, THE Map_View SHALL draw its Landmark_Marker: the Map_Icon of its `kind` with its `name` beside it in the Text_Font.
2. THE Landmark_Marker of a Landmark whose `fate_kind` is `demolished`, `closed` or `moved` SHALL use `--oxblood` for its icon ground, a `standing` or `renamed` one `--sepia`, and an `under_construction` one a dashed outline, each with at least 3:1 contrast against the aerial behind its halo.
3. WHEN two Landmark_Markers collide, THE Map_View SHALL keep the one with the lower `min_zoom` (then the lower `id`), and SHALL hide a name before its icon.
4. WHILE "Landmarks" is on and the zoom is 12 or more, THE Map_View SHALL draw each Landmark_Line in view, an `el` as a 3 px `--sepia` line with a 1 px `--paper` casing and cross ticks, a `highway` as a double `--sepia` line on a `--paper` casing, each with at least 3:1 contrast against the Duotone.
5. THE Landmark_Marker hit target SHALL be at least 44 × 44 px on touch and 24 × 24 px with a mouse.
6. THE Landmark_Layer SHALL show no person and no Person_Record value (Requirement 30.9).

### Requirement 50: The Landmark_Card

**[Added 25 Nov 2026: map app]**

**User Story:** As a visitor, I want a card that tells me what a landmark was in 1950, what became of it and where that comes from, and lets me compare it with today, so that the map teaches me something true.

#### Acceptance Criteria

1. WHEN a Landmark_Card opens, THE Landmark_Card SHALL show, top to bottom: the `name` as its heading; "Today: {name_today}" when it is not null; the state line "Standing in April 1950", "Operating in April 1950" or "Under construction in April 1950" from `status_1950`; "Built {built}" when `built` is not null; the `fate` as written; the `note`; the route line of Requirement 31.9 when it applies; the sources of Requirement 31.8; the Compare_Action; and a close button. **[Amended 30 Nov 2026: Today and the Compare_Slider removed at the owner's reques: no Compare_Action.]**
2. THE Landmark_Card SHALL show only text that the Landmark_Set holds, plus the fixed texts of this requirement, and SHALL generate no description of its own.
3. WHERE a Landmark's `confidence` is `medium`, THE Landmark_Card SHALL add the line "Some details are less certain; see the sources."
4. WHEN the Compare_Action is activated, THE Map_View SHALL apply Requirement 21.11. **[Amended 30 Nov 2026: Today and the Compare_Slider removed at the owner's reques: withdrawn.]**
5. WHEN a Landmark_Card opens for a Landmark that is outside the visible map area (from the Landmarks_In_View list, a Nearest_Landmark link or a Camera_URL), THE Map_View SHALL move to it under Requirement 28.5.
6. WHEN the Landmark_Card is closed by its close button or by Escape, THE Panel SHALL show the content it showed before the card.

### Requirement 51: Landmarks in view, as text

**[Added 25 Nov 2026: map app]**

**User Story:** As a visitor who cannot see the map, I want the landmarks in view listed in the panel, so that the landmarks layer is never only a picture.

#### Acceptance Criteria

1. WHILE "Landmarks" is on, THE Panel SHALL show the Landmarks_In_View under the heading "Landmarks in view": at most 12 Landmarks, nearest to the centre of the visible map area first, each as a link "{name}" with its `fate` after it as text.
2. WHEN more than 12 Landmarks are in view, THE Landmarks_In_View SHALL end with "and {k} more; zoom in to see them".
3. WHEN no Landmark is in view, THE Landmarks_In_View SHALL state "No 1950 landmarks in view."
4. WHILE "Landmarks" is off, THE Landmarks_In_View SHALL state "Landmarks are switched off." in place of the list.
5. THE Landmarks_In_View SHALL update at most once per 300 ms after the camera stops, SHALL make no live-region announcement, and SHALL move no element above it in the Panel.

### Requirement 52: A link that carries the view

**[Added 25 Nov 2026: map app]**

**User Story:** As a visitor, I want the address bar to hold the view and the open card, so that pasting the link opens the same place for someone else.

#### Acceptance Criteria

1. THE Camera_URL SHALL be written as `at=<lat>,<lon>,<zoom>z`, with latitude and longitude at exactly 5 decimal places and the zoom at up to 2 decimal places with no trailing zero (for example `at=40.72680,-73.98620,17z`), followed by `place=<10-digit BBL>` when a Place_Card with a lot is open or `landmark=<id>` when a Landmark_Card is open.
2. WHEN the camera stops moving or a card opens or closes, THE Map_App SHALL update the Camera_URL with `history.replaceState` at most once per 500 ms, keeping the path (and the Record_URL path on a Map_Record), and SHALL add no history entry except under Requirement 44.9.
3. FOR ALL cameras inside the Manhattan_Tile_Bounds with a zoom from 11 to 19.5, parsing the formatted Camera_URL SHALL give the camera rounded to the precision of criterion 1, and FOR ALL canonical Camera_URL strings, formatting the parsed value SHALL give the same string (round-trip property). **[Amended 1 Dec 2026, owner: whole city ("it doesn't load the full map. even if I zoom out"; "do it only for 1951 for now"): see Requirement 63]** Inside the City_Tile_Bounds, zoom 8.5 to 19.5.
4. IF a Camera_URL value is malformed, lies outside the Manhattan_Tile_Bounds, has a zoom outside 11 to 19.5, holds both `place` and `landmark`, or names an unknown BBL or Landmark, THEN THE Map_App SHALL ignore that value (using the Home_Camera, the Landing_Camera or no card), SHALL show no error, and SHALL write the canonical Camera_URL at its next update. **[Amended 1 Dec 2026, owner: whole city ("it doesn't load the full map. even if I zoom out"; "do it only for 1951 for now"): see Requirement 63]** Outside the City_Tile_Bounds or a zoom outside 8.5 to 19.5.
5. WHEN a page loads with `place=`, THE Map_App SHALL ask the Here_Route by BBL and open that Place_Card with its Place_Pin, at the `at` camera when present or else centred on the Lot_Point at zoom 17.
6. WHEN a page loads with `landmark=`, THE Map_App SHALL open that Landmark_Card, at the `at` camera when present or else centred on the Landmark at its `min_zoom` plus 1.
7. THE Map_Home SHALL stay statically prerendered with the same HTML for every Camera_URL, and SHALL read the Camera_URL only on the client.
8. THE Map_App SHALL ignore and drop every other query parameter of a Map_App URL at its next Camera_URL update, except the parameters of the Record_URL format of experience Requirement 17.
9. **[Added 25 Nov 2026, second coordinator round, answer 14]** WHEN a visitor activates the "Share" button of the Place_Card, the Landmark_Card or the Record_Panel, THE Map_App SHALL copy the page's absolute URL with its current canonical Camera_URL using `navigator.clipboard.writeText`, and SHALL announce "Link copied" in a polite live status region.
10. **[Added 25 Nov 2026, second coordinator round, answer 14]** IF the clipboard API is unavailable or the write is rejected, THEN THE Map_App SHALL show the same URL in a read-only text field beside the "Share" button with the whole text selected.

### Requirement 53: The layers control

**[Added 25 Nov 2026: map app]**

**User Story:** As a visitor, I want to turn the districts, landmarks, street names and neighbourhoods on and off, like a real map's layer button, so that I can see the photograph clean or fully annotated.

#### Acceptance Criteria

1. THE Layers_Control SHALL be a button with the accessible name "Layers", `aria-expanded` and `aria-controls`, at least 44 × 44 px, that opens a fieldset with the accessible name "Map layers" holding four native checkboxes: "1950 districts", "Landmarks", "Street names" and "Neighbourhoods".
2. THE four layers SHALL be on at every page load, and THE Layers_Control SHALL keep their state across Searches within one tab and store it in no `localStorage`, `sessionStorage`, cookie or URL.
3. WHEN a checkbox changes, THE Map_View SHALL show or hide its layer at once, and THE Layers_Control SHALL change no Search, Lookup or Panel content other than the Landmarks_In_View statement of Requirement 51.4.
4. WHEN Escape is pressed inside the open Layers_Control, or the visitor activates outside it, THE Layers_Control SHALL close and return focus to its button.
5. THE open Layers_Control SHALL be at most 240 px wide, SHALL lie over the Map_View only, and SHALL move no element outside the Map_View.
6. THE Layers_Control SHALL never hide the District_Overlays, the Pin or the Pin_Tag of a Search or record (Requirement 13.14), and SHALL never choose a district.

### Requirement 54: Map data budgets and loading

**[Added 25 Nov 2026: map app. Amends Requirement 29.]**

**User Story:** As a visitor on a phone, I want the street names and landmarks to arrive quickly without slowing the first paint, so that the map stays fast while it gets richer.

#### Acceptance Criteria

1. THE Budget_Check SHALL fail WHEN, gzip-compressed, the District_Set exceeds 60 KB, the Avenue_Label_Set 40 KB, the Street_Label_Set 200 KB, the Vanished_Street_Set 20 KB or the Landmark_Set 40 KB, or WHEN a Map_Glyphs file exceeds 120 KB uncompressed or there are more than four, and SHALL print each size with its limit. Rationale: the outlines of the 2,072 Manhattan EDs that have a geometry measured 49 KB gzip with only their ED IDs on 25 Nov 2026.
2. THE Map_App SHALL request each Map_Data file only after the first live map frame, only while its layer is on, and only once its layer's first zoom is reached (District_Set at 13.5, Avenue_Label_Set at 13, Street_Label_Set at 14.5, Vanished_Street_Set at 14, Landmark_Set at 11), and SHALL request each Map_Glyphs file only when a label that needs it is first drawn.
3. THE Map_Data and Map_Glyphs transferred at the Home_Camera before any camera move by the visitor SHALL total at most 250 KB gzip-compressed, measured by the E2E_Suite.
4. THE Map_Data and Map_Glyphs SHALL be part of no route's first-load JavaScript or CSS and of no Map_Chunk file.
5. THE builders of the Map_Data and Map_Glyphs SHALL write committed outputs, and THE Component_Tests SHALL fail WHEN a committed Map_Data file name's hash does not match its content.

### Requirement 55: The answer screens re-hosted on the map

**[Added 25 Nov 2026: coordinator's visual issue list. Fixed in the Map_App Panel, not on the retiring pages.]**

**User Story:** As a visitor whose search ends in something other than a clean find, I want the answer to look as finished as the found record, so that an honest miss feels as careful as a hit.

#### Acceptance Criteria

1. THE Offline demo screen and the Fixture_Mode miss screen in the Panel SHALL set their body text in the Text_Font, and only their heading in the Display_Font.
2. THE Partial_Answer in the Panel SHALL state that the reading limit was reached once only, with the budget statement of experience Requirement 38.8 and the Search_Report `message` not both saying it.
3. THE Partial_Retry button ("Search again") in the Panel SHALL be separated from the text above it by the Panel's block spacing, SHALL have a hit target of at least 44 × 44 px, and SHALL touch no other element.
4. THE `found_unconfirmed` Record_Panel SHALL meet Requirement 18.13, and THE `erased_w63` and multi-district answers SHALL meet Requirement 13.16.
5. WHEN the task group that re-hosts an answer screen in the Panel completes, its checkpoint SHALL review that screen's screenshots at 390 and 1440 px for the issues of this requirement.

### Requirement 56: The colour photo

**[Added 26 Nov 2026: owner direction "we're gonna colorise it, and digitize it in a modern premium way!", the choice "Colour photo + map view". Written by the coordinator: Kiro reached its monthly request limit. References: `docs/design/colour-and-map-view/`, steering "Colour, not duotone" and "Map palettes".]**

**User Story:** As a visitor, I want the 1951 and 1924 photographs in colour, coloured from what the map data says each place is, so that the city reads like a modern map app set in 1950 and not like an archive print.

#### Acceptance Criteria

1. WHEN the upstream tile of a Historic_Layer is received and decoded, THE Tile_Proxy SHALL apply the Colour_Tone and return a 256 × 256 `image/jpeg` of at most 45 KB. The Colour_Tone replaces the Duotone of Requirement 9.1 and 9.4; the Duotone is retired.
2. THE Colour_Tone SHALL take each output pixel's lightness from its own source pixel only (the gray value through the fixed per-layer levels, soft curve and gamma of the Tone_Map constants, measured once from the Fixture_Tile_Set and never per tile), and its colour from the ramp of the pixel's Map_Class in the steering's "Map palettes" table, so that no colour is invented and none comes from a model.
3. THE Map_Class of a pixel SHALL be, in this priority, `no_data` (the No_Data area of Requirement 9.10), `water`, `park`, `street` (zoom 15 and above only) and `built`, with `water`, `park` and `street` taken from Class_Masks rasterised from the Colour_Mask_Data at the pixel's world position. The Colour_Mask_Data also carries the Land_Mask (amended 29 Nov 2026, task 20), which only bounds the No_Data area and colours nothing.
4. FOR ALL pairs of adjacent tiles at one zoom, THE Class_Mask coverage of a world pixel SHALL be the same whichever of the two tiles computes it, including the margin of each tile beyond its own edge (mask seam property).
5. THE Colour_Tone SHALL draw `built` as a mix of the stone and brick ramps whose brick weight is a fixed function of the pixel's own lightness, `water` with its lightness compressed toward the middle of the water ramp so that the surface reads calm, and `street` (zoom 15 and above) at 55 % over the colour beneath it.
6. FOR ALL output pixels before JPEG encoding whose Class_Mask coverages are all 0 or 1, THE colour SHALL lie within 3 per channel of its class ramp at the pixel's lightness (for `built`, of the mix of the stone and brick ramps), and no output pixel SHALL hold a colour outside the span of the palette ramps (palette property).
7. FOR ALL raw tiles, THE Colour_Tone SHALL return byte-identical output for the same raw bytes, address and Tone_Version (determinism property), and THE Tone_Version SHALL change whenever the Colour_Tone constants, its algorithm version or the Colour_Mask_Data change.
8. THE Colour_Tone SHALL use at most 60 ms of CPU time per tile at the 95th percentile over the Fixture_Tile_Set on the development machine, decode and encode included and the upstream fetch excluded, and THE Tile_Proxy SHALL load and index the Colour_Mask_Data at most once per server instance.
9. THE Colour_Mask_Data SHALL be at most 3 MB uncompressed, SHALL be read only on the server, and SHALL appear in no client bundle and under no public path.
10. WHEN the upstream tile of the `today` layer is received, THE Tile_Proxy SHALL apply the Light_Grade, which keeps every pixel's hue, lowers its saturation to 85 % and maps its lightness through fixed levels, so that today stays in true colour and sits with the colour photo. The Light_Grade replaces the Muted_Tone of Requirement 9.2 and 9.5.
11. THE Hero_Image SHALL be rebuilt from the Fixture_Tile_Set with the Colour_Tone, within the size caps of Requirement 29.
12. THE Fixture_Tile_Set SHALL stay raw, and Fixture_Mode SHALL colour its tiles when it serves them, as it tones them now.
13. THE Colour_Tone SHALL show neither defect of the coordinator's mock: no brown patch on open water near the piers, and no light line along the edge of the No_Data area.

### Requirement 57: The original photograph

**[Added 26 Nov 2026: owner's question "shall we keep that previously shown preview?"; coordinator's answer: keep the true original, drop the sepia.]**

**User Story:** As a visitor, I want to see the photograph exactly as it was taken, so that I can tell the archive's evidence from the colour the map adds.

#### Acceptance Criteria

1. WHILE the Base is Photo, THE Map_View SHALL show a "Show original" toggle button with `aria-pressed`, which shows the Original_View of the Then_Layer in place of the colour photo while it is pressed.
2. THE Original_View SHALL be the source pixel's gray value through the Colour_Tone's levels only, with no colour, served by the Tile_Proxy for the tile address with `tone=original`, under the cache rules of Requirement 9.6 and 9.7.
3. WHEN a pointer holds the button for 250 ms or more, THE Map_View SHALL show the Original_View until the pointer is released and then restore the previous state; a shorter press SHALL toggle it, and Enter or Space SHALL toggle it from the keyboard.
4. THE Map_App SHALL request no Original_View tile before the toggle is first used, and SHALL keep the loaded tiles for the rest of the page load.
5. WHILE the Base is Map, THE "Show original" toggle SHALL be hidden and the Original_View off.
6. THE How_It_Works_Page SHALL state that the colour is an interpretation drawn from map data (water, parks and streets from public map files; roofs from the photograph's own light and dark), that no colour comes from a model, and that "Show original" shows the photograph as taken.

### Requirement 58: The drawn 1950 map

**[Added 26 Nov 2026: owner's choice "Colour photo + map view".]**

**User Story:** As a visitor, I want a clean drawn map of 1950 New York beside the photograph, so that the city reads like a modern map app's Map view, with the streets, water and parks of that year.

#### Acceptance Criteria

1. WHILE the Base is Map, THE Map_View SHALL draw the Drawn_Map from committed Map_Data with MapLibre vector layers only: the raster layers hidden and no request to `/api/tiles` made (no-tile property).
2. THE Drawn_Map SHALL draw, bottom to top: other land, Manhattan land, water (from Shoreline_1950), parks with their edge, the 1950 streets with casings by class, the Vanished_Streets dashed in `--oxblood`, rail, the Third Avenue El and the West Side Elevated Highway (from the Landmark_Set routes once they exist), the District_Layer, and every label layer of Requirements 40, 41 and 46.
3. THE Drawn_Map SHALL use only the colours of the steering's "Map view (light paper)" table, and its labels SHALL be `--sepia` on a `--paper` halo; the District_Layer stays `--lamp` and the Vanished_Streets `--oxblood`.
4. THE Drawn_Map SHALL draw no building footprint, because no 1950 footprint set exists and today's footprints did not all stand in 1950; THE How_It_Works_Page SHALL say so.
5. THE Basemap_Set SHALL be at most 120 KB gzip, SHALL be requested only when the Drawn_Map is first shown (or at the first live frame when the page opens with the Base set to Map), and SHALL be parsed in the Map_Engine worker.
6. THE Drawn_Map SHALL keep the camera, bounds and zoom range of Requirement 37, and switching Base SHALL keep the camera.

### Requirement 59: The 1950 shoreline

**[Added 26 Nov 2026: today's TIGER water is wrong for 1950. Battery Park City is landfill of the 1970s and 1980s, and the 1950 piers were different.]**

**User Story:** As a visitor, I want the water's edge and the piers as they were in 1951, so that neither view draws land that did not exist yet.

#### Acceptance Criteria

1. THE Shoreline_Builder SHALL build Shoreline_1950, the 1950 water polygons of the Manhattan_Tile_Bounds, offline and with no network, from TIGER 2024 AREAWATER and, where recorded, the Shoreline_Tile_Set: within 400 m of the TIGER shoreline, each pixel of the 1951 aerial is water or land by a fixed rule, seeded by TIGER water, and the result is vectorised and simplified at 2 m.
2. THE Shoreline_Builder SHALL keep the 1950 piers as land and SHALL make the Battery Park City landfill water, so that a point at 40.7115, −74.0170 is water in Shoreline_1950.
3. WHERE the Shoreline_Tile_Set has not been recorded, THE Shoreline_Builder SHALL fall back to TIGER water with a sourced correction list (Battery Park City at least), and SHALL report `shoreline_tiles_missing`.
4. THE Shoreline_Builder SHALL write a report listing each area where Shoreline_1950 differs from TIGER water by more than 2,000 m², with its area and kind (land in 1950, water in 1950), and a review image for the coordinator.
5. FOR ALL runs on the same inputs, THE Shoreline_Builder SHALL write byte-identical output (determinism property).
6. THE Colour_Mask_Data and the Basemap_Set SHALL take their water from Shoreline_1950.

### Requirement 60: The Base_Switch

**[Added 26 Nov 2026.]**

**User Story:** As a visitor, I want to switch between the photograph and the drawn map the way a map app switches Satellite and Map, so that I can read the same place both ways.

#### Acceptance Criteria

1. THE Map_View SHALL show the Base_Switch, a compact control on the map with two options, "Photo" and "Map", with "Photo" the default; within Photo, the Then_Layer (1951 by default, or 1924) stays the Year_Switch's choice.
2. WHEN the Base changes, THE Map_View SHALL cross-fade between the bases over 300 ms (none under reduced motion) and SHALL keep the camera, the overlays, the open card and the Layers_Control state.
3. THE Camera_URL SHALL carry `base=map` WHILE the Base is Map and no `base` otherwise; FOR ALL Camera_URLs, parsing and formatting SHALL round-trip the Base, and a malformed `base` value SHALL be ignored (base round-trip property). This amends Requirement 52.1 and the "no layer state" rule of task 9.13 for this one value.
4. THE Base_Switch and the "Show original" toggle SHALL be Map_Controls, excluded from Property 18 by role and accessible name like the Year_Switch.
5. THE Base_Switch SHALL be keyboard operable, SHALL have hit targets of at least 44 × 44 px, and SHALL name its options to screen readers ("Base map: Photo", "Base map: Map").
6. **[Amended 26 Nov 2026, coordinator, as built]** WHILE the Base is Map, THE Map_View SHALL show the Drawn_Map alone, like a map app's Map view: the Compare_Slider, the Year_Switch and the `today` map are hidden and no tile is requested (Requirement 58.1); the Compare_Action switches the Base to Photo first. **[Amended 30 Nov 2026: Today and the Compare_Slider removed at the owner's reques: no Compare_Slider, `today` map or Compare_Action to hide.]**
7. THE Layers_Control SHALL keep its four overlays, separate from the Base_Switch.


### Requirement 61: Map-first shell

**[Added 29 Nov 2026, owner feedback on the live site: "it ain't slick like Google Maps … I couldn't scroll over and move over … I search and hit enter, it doesn't show … be ambitious". Design calls delegated to the coordinator.]**

**User Story:** As a visitor, I want the 1950 map to behave like the map app I already know, live under my hand from the first second and with a search box over it, so that exploring 1950 New York feels like using Google Maps in 1950.

#### Acceptance Criteria

1. THE Map_App SHALL request the Map_Chunk on every screen, Map_Home included, once the page has painted (after the load event, in an idle period, at most 1.5 s later), without waiting for a Map_Intent; a Map_Intent before then SHALL start it at once. This replaces the Map_Home rule of Requirement 29.5; the Hero_Image stays the first paint until the first map frame.
2. FROM 900 px, THE Panel SHALL be a floating card over a full-viewport Map_View: 12 px from the top and left edges, 400 px wide, as tall as its content up to the viewport height less 24 px (scrolling inside beyond that), with rounded corners and a shadow, and the map visible around and below it. The camera's left padding stays PANEL_WIDTH (424 px). Requirement 12.7 (opaque ground, no blur) still holds.
3. THE Home_Card SHALL be compact: the brand line, a one-line question, a one-sentence lede, the Map_Search_Field, and one row of chips (the Try_Chip and the San Juan Hill door as a chip), with "How it works" and the credits reachable from it; from 900 px its height SHALL leave at least half of the viewport height of map visible below it.
4. BELOW 900 px, THE Map_Search_Field of Map_Home SHALL float at the top of the screen over the map (within the 72 px Search band), and the Bottom_Sheet SHALL hold the rest of the Home_Card at peek; a Search SHALL leave the sheet at half with the map and the Pin visible above it.
5. BELOW 900 px, THE Attribution_Line SHALL be one line that scrolls sideways (instead of five stacked lines over the map); every credit and licence link of Requirement 31 stays in it, and a focused link scrolls into view. From 900 px it keeps its place right of the Panel.
6. WHEN a Search resolves to a position, THE Panel (or Bottom_Sheet) SHALL show the Place_Facts of that position at once, before and independent of the census lookup: the address, the year built, the 1950 district or districts, the 1950 street name where it differs, the neighbourhood in 1950 and the nearest 1950 landmark, from the Here_Route; the census result follows under them. A Service_State of the reader SHALL appear in that census part only, so the Place_Facts stay.
7. THE Neighbourhood_Labels SHALL show the 1950 name only (no "today:" line on the map; the Place_Card still says what the area is called today).
8. ON Map_Home, THE Map_Search_Field SHALL stay above whatever the Panel shows (the Home_Card, the Reading_Screen, the Record or an answer) and SHALL keep the address searched, so the visitor can always search again, as in a map app; the Try_Chip shows only before the first Search, and the field's button is an arrow whose accessible name stays "Search 1950".
9. ON a Map_Record and the Map_Exhibition, THE Panel (or the top of the screen below 900 px) SHALL show a search bar in the same place, whose submit goes to Map_Home with `?q=<address>` by client navigation (the map stays mounted); Map_Home SHALL put that text in its Map_Search_Field, start the Search and remove `q` from the URL.
10. BELOW 900 px, THE map controls SHALL be one row under the Search band, "What's here?" and "Layers"; the Base_Switch, "Show original" and the Year_Switch SHALL be shown inside the menu that "Layers" opens, above the layer checkboxes (the Layer_Tags still name the years in view), and a tap on them SHALL not close the menu. From 900 px the controls stay as they are. **[Amended 30 Nov 2026: Today and the Compare_Slider removed at the owner's reques: no Layer_Tags; the Attribution_Line names the year in view.]**


### Requirement 62: The Lot_Photo

**[Added 30 Nov 2026, owner: "I want it to be like google maps, where we tap a building, it shows the pics." The owner approved showing resized, credited copies; the DORIS Permission to Publish page exempts non-commercial use from licensing and asks for the credit "Item Name, Collection, Courtesy of the Municipal Archives, City of New York".]**

**User Story:** As a visitor, I want to tap a building on the 1950 map and see a photograph of it from that time, the way a map app shows a place's photo, so that the address in the census becomes a building I can see.

#### Acceptance Criteria

1. THE Photo_Route SHALL answer `GET /api/photo?bbl=<BBL>` for a query of exactly one `bbl` that is a Manhattan BBL and a Lot_Index lot, and SHALL answer any other query HTTP 404 without any request to the Archives. **[Amended 1 Dec 2026, owner: "add photos for all boroughs": the query is `bbl`, then optionally `v` (the current photo URL version), `t` (a Photo_Token) and `meta=1`, in that order; the BBL may be of any of the five boroughs; a Manhattan BBL SHALL be a Lot_Index lot, a BBL of another borough SHALL carry the Photo_Token the Here_Route signed for its tap (HMAC-SHA256 of the BBL, 16 hex, keyed by `PHOTO_TOKEN_SECRET` or `REMOVAL_HASH_SECRET`); any other query SHALL be answered HTTP 404 without any request to the Archives.]**
2. FOR a lot it has not seen, THE Photo_Route SHALL search the Municipal Archives' portal for the file name `nynyma_rec0040_<borough>_<block, 5 digits>_<lot, 4 digits>`, take only a result whose identifier is that name (or that name and a letter), download that record (at most 8 s for the search, 15 s for the download, 10 MB, no retry, a generic User-Agent), trim the film's dark edge (at most 6 % of a side) and answer a greyscale JPEG 900 px wide, cached for a year (`public, max-age=31536000, s-maxage=31536000, immutable`); a lot with no such result SHALL be HTTP 404 cached for a day; a failed, slow or non-JPEG answer from the Archives SHALL be HTTP 502 with `no-store` and no upstream text.
3. WHEN a Place_Card opens on a lot, THE Place_Card SHALL show that lot's Lot_Photo above its heading in a 4:3 frame with rounded corners, cropped toward the building, with the caption "Photographed 1939–41 · Courtesy of the Municipal Archives, City of New York"; while the spot is looked up the empty frame SHALL hold its place, so the heading does not move when the photo comes; the Place_Facts of a Search SHALL show the same.
4. WHEN the Record_Panel of a Manhattan address has a Lot_Match, THE Record_Panel SHALL show the lot's Lot_Photo under the heading and the sub line: on a server-rendered Map_Record from the server's Lot_Match, rendered on the server so the photo loads with the page; after a client Search from the Lot_Route's `bbl` (Requirement 20.1 as amended).
5. WHEN the visitor activates the Lot_Photo, THE Map_App SHALL show the whole photo in a modal dialog with the full credit ("Block 448, Lot 21, 1940s Tax Department photographs, Courtesy of the Municipal Archives, City of New York") and a link "See this photo at the Municipal Archives" to the portal search for its file name; Escape, the Close button or a click outside the photo SHALL close only the dialog, and focus SHALL return to the photo.
6. WHEN the Photo_Route answers 404, THE frame SHALL give way to one line, "No 1940 photo for this lot"; on any other failure, "The 1940 photo couldn't load right now". No text of the Lot_Photo SHALL say 1950: the photos were taken 1939–41. THE How_It_Works_Page SHALL credit the 1940s Tax Department photographs and say in plain words that the city took them between 1939 and 1941, that they are found by today's block and lot, and that a lot merged or renumbered since has none.
7. THE Photo_Route SHALL remember each lot's record (and "no photo" for 30 days) in the Upstash store when it is configured, else in the instance's memory, so a lot is searched at most once; concurrent requests for one lot SHALL share one archive fetch.
8. THE Photo_Route SHALL make at most 800 archive lookups a UTC day (3,000 until 1 Dec 2026: a resize costs about 0.25 s of CPU, and 800 keeps a crawler at the cap inside the Vercel Hobby plan) (counted in the store) and at most 4 at once per instance with 24 waiting; beyond either it SHALL answer HTTP 503 `{"error":"capped"}` or `{"error":"busy"}`, cached 60 s.
9. IN Fixture_Mode, THE Photo_Route SHALL serve only the Fixture_Photo_Set (`app/tests/fixtures/photos/`, recorded byte for byte from the live route by `scripts/record-photos.ts`, size and SHA-256 checked) and SHALL make no network request; with `VERCEL_ENV=production` it SHALL refuse with HTTP 503. No Component_Test SHALL reach the Archives' host (the network guard blocks it).
10. A Photo_Route log line SHALL hold a code and timings only: no URL, BBL, record reference, upstream text, store URL or token.
11. **[Added 1 Dec 2026, owner: "add photos for all boroughs"]** WHEN a tap lands in another borough, THE Here_Route SHALL ask NYC Planning Labs GeoSearch (`/v2/reverse`, the tapped point only, a generic User-Agent, 3.5 s) for the nearest address, SHALL take its BBL only when it lies within 50 m and in the tapped borough, and SHALL add `photo_lot: { bbl, t }` to its answer; a failed lookup SHALL leave `photo_lot` out and cache the answer 5 minutes, not a day; in Fixture_Mode it SHALL answer from `app/tests/fixtures/geosearch/points.json` with no network request.
12. **[Added 1 Dec 2026]** WHEN a Place_Card opens on such a lot, THE Place_Card SHALL ask the Photo_Route's meta answer (`&meta=1`: the portal search only, `{ "title": … }`, the Archives' 1940 title kept with the record, cached 30 days) and SHALL show the borough as its eyebrow, the 1940 title as its heading (title case, a bare street number given its ordinal: "343 Tompkins Avenue", "30-13 31st Avenue"), else "Block {block}, Lot {lot}", never GeoSearch's label (it can be a modern co-name), then the Lot_Photo as in criterion 3 and the line that the 1950 census on this map covers Manhattan only, with no Place_Action; a lot with no photo SHALL show "No 1940 photo for this lot" with no photo request. The credit of a lot outside Manhattan SHALL name its borough ("Brooklyn, Block 1820, Lot 9, 1940s Tax Department photographs, Courtesy of the Municipal Archives, City of New York").

### Requirement 63: The whole city

**[Added 1 Dec 2026, owner: "When I open the live site, it doesn't load the full map. even if I zoom out", then "do it only for 1951 for now".]** The map stopped at Manhattan plus 1 km: zoomed out it showed a jagged rectangle of photograph on black. The City of New York's 1951 survey covers all five boroughs (checked through the NYC tile service on 1 Dec 2026 in Brooklyn, Queens, the Bronx and Staten Island at zoom 11, 13 and 16; New Jersey answers blank). The 1924 survey stays Manhattan-only for now, by the owner's choice.

**User Story:** As a visitor, I want to zoom out and see the whole city of 1951, the way a map app shows the whole city, so that Manhattan sits in the city it belonged to and the map never looks broken at its edge.

#### Acceptance Criteria

1. THE Tile_Proxy SHALL serve both historic layers inside the City_Tile_Bounds (the bbox of the five boroughs in the committed `data/ref/nyc_boroughs.json`, grown by 1,000 m, recomputed by a test) at zoom 10 to 18, and THE raster sources SHALL carry those bounds.
2. THE Map_View SHALL draw the City_Coverage (the committed `coverage` Map_Data file built offline by `pipeline/build_city_coverage.py` from TIGER/Line 2024 county subdivisions and AREAWATER, public domain) over both Bases from the first frame: the `--ink` ground outside the five boroughs' outline (water to the legal line) and over the open sea the 1951 survey only partly photographed (the Atlantic Ocean, the Lower New York Bay and Long Island Sound), with a soft edge that fades from `--ink` over 3 px at zoom 9 and below to 10 px from zoom 14, and no tile-step cut-off.
3. WHILE the year in view is 1924, THE City_Coverage SHALL cover everything outside Manhattan's outline, THE Tile_Proxy SHALL answer a 1924 tile wholly outside the Manhattan_Tile_Bounds with the `--ink` ground and no upstream or fixture read, and THE Attribution_Line SHALL say "Aerial survey 1924 (Manhattan only)".
4. THE Map_View SHALL stop zooming out where the survey in view fits the visible map area beside the Panel or above the `peek` sheet with 16 px to spare on each side (about zoom 10 on the desktop Viewport and 8.75 on the phone one for 1951; Manhattan's fit for 1924), SHALL keep the camera centre over that survey's bounds, and SHALL update both when the year or the viewport changes.
5. THE Colour_Mask_Data SHALL hold the water (TIGER 2024 AREAWATER of the four outer boroughs outside the Manhattan box) and parks (TIGER AREALM) of the whole city, so the outer boroughs get the same Colour_Tone; streets and the Land_Mask stay Manhattan's (the survey has real gaps in the outer boroughs, which stay `--ink`).
6. WHEN the visitor taps a spot outside Manhattan, THE Here_Route SHALL answer with its `borough` (or null outside the city) and no lot, district, neighbourhood, landmark or vanished street, and THE Place_Card SHALL show the borough's name with "The 1951 aerial shows the whole city. The 1950 census on this map covers Manhattan only." (outside the city: "Outside New York City", "The 1951 city survey stops at the city line."), with no Place_Action.
7. THE Drawn_Map SHALL show the land and water of all five boroughs (no street or rail outside Manhattan), and THE Hero_Image SHALL be built with the City_Coverage drawn over it, so the first live frame matches it.
8. THE How_It_Works_Page SHALL say in plain words that the 1951 photograph covers the whole city, the 1924 photograph Manhattan only, and that the districts, street names, landmarks, building years and photos and the census search are Manhattan's.
9. AFTER each production deploy, THE coordinator SHALL run `node scripts/warm-tiles.mjs <origin>`, which asks once for the 1951 tiles of both Home_Cameras, one zoom out from each and the whole city at the zoom-out limit (at most 400, six at a time, the live Tone_Version), so a new deployment's empty CDN cache never makes the first visitor wait.

### Requirement 64: The Label_Hierarchy

**[Added 1 Dec 2026, owner: "only some place has names printed on the map . do u know in google maps, the main names of places is displayed and as we zoom in every place gets seen", then "Go ahead".]** Names come in tiers like a map app's, every one a 1950 name with a source, street names staying Manhattan-only because the outer boroughs' street data carries only today's names.

**User Story:** As a visitor, I want the big names of 1950 at the whole-city zoom and more names as I zoom in, down to the house numbers, so that the map reads like a map of the city in 1950 at every zoom.

#### Acceptance Criteria

1. THE Map_View SHALL draw the Place_Names of the committed `names` Map_Data file (built offline by `pipeline/build_place_names.py` from `data/ref/place_names_1950.json`) from the zoom-out limit: the five boroughs, in 1950 names (the Borough of Richmond, with "Staten Island" as a second line), the major water, and the big places of 1950 (among them Central Park, Prospect Park, Idlewild Airport, LaGuardia Field, Coney Island, Ebbets Field, the Polo Grounds, Yankee Stadium, Flushing Meadow Park, Welfare Island and Bedloe's Island), each class from its first zoom and the boroughs until zoom 12.5.
2. THE Map_View SHALL draw the neighbourhood names of all five boroughs from zoom 12 to below 15 (Manhattan's 35 Neighbourhoods of the Landmark_Set keep zoom 11), and THE Place_Name_Table SHALL hold a neighbourhood only when its name is in the 1939 WPA "New York City Guide" (the quoted passage kept as `attested_1939`) or when a dated `basis` says why it was in use in 1950 (Stuyvesant Town, opened 1947; an older village or estate name).
3. THE Map_View SHALL draw the places of 1950 of the `places` Map_Data file from zoom 15, each a dot and its name: Wikidata (CC0) stations, churches, synagogues, theatres, hospitals, museums, libraries and schools with a coordinate in the city that opened by 1 April 1950 and had not closed before it; a station by the first part of today's name (a later suffix such as "MetroTech" dropped); any other place only when its name stands alone in the 1939 Guide.
4. THE Map_View SHALL draw from zoom 17.5 the house number of every Manhattan lot whose building stood in 1950 (Lot_Index year 1 to 1950, no conflict), from the `numbers` Map_Data file.
5. THE Place_Name_Table SHALL list the names in use today that did not exist in April 1950 (SoHo, Tribeca, the East Village, DUMBO, Roosevelt Island, Liberty Island, JFK among them) as `rejected`, and no drawn label SHALL be one of them.
6. WHEN two labels collide, THE Map_View SHALL keep the bigger name: a borough over water, water over a big place, a big place over a Landmark, a Landmark over a neighbourhood, a neighbourhood over a place of 1950, a street over a house number (the layer order of design section 27), and within a layer the lower rank.
7. THE Layers_Control's "Neighbourhoods" SHALL switch the Place_Names, "Landmarks" the places of 1950 and "Street names" the house numbers; the new labels SHALL fade in like the other label sets (Req 28.4) and follow the Base's label colours (Req 58.3), water names in the water colour on the photograph.
8. THE `names`, `places` and `numbers` files SHALL stay within 24 KB, 40 KB and 320 KB gzip, be requested from zoom 0, 14.5 and 17 while their toggle is on, and hold only U+0020-U+00FF.
9. THE How_It_Works_Page SHALL credit the 1939 Guide, Wikidata and Wikipedia for the names and say in plain words that street names are drawn for Manhattan only.

### Requirement 65: The Landmark_Photo

**[Added 1 Dec 2026, owner: "why there's no photos for the hotels, theatre and others?"]** A Landmark is filed in the 1939–41 tax photographs under its 1940 block and lot, which for most of them (demolished, merged into a bigger lot) is no lot of today, so a tap on the site never finds it. Each Landmark's photo is found once by hand and checked by eye.

**User Story:** As a visitor, I want a 1950 hotel, theatre or station to show its own photograph when I open it, like a map app's place photo, so that I see the building that stood there.

#### Acceptance Criteria

1. THE Landmark_Photo_Table (`data/ref/landmark_photos.json`) SHALL list a Landmark only with the 1940 Manhattan BBL and the Archives file of a photograph that was looked at and shows that Landmark (its `shows` line says what); a Landmark with no such photo is left out, and the table says why each group is left out.
2. THE Landmark_Builder SHALL put that BBL as `photo` on the Landmark's map feature and on the server copy, and SHALL stop with nothing written on an entry for an unknown Landmark, a Landmark listed twice, a BBL outside Manhattan or malformed, or a file that is not that lot's own photo (its file name, with at most one letter).
3. THE Landmark_Card SHALL show a Landmark's photo as the Lot_Photo (Req 62.3 to 62.6: the 4:3 frame, the credit, the whole photo in a dialog), in the Place_Card's photo place, and nothing in its place for a Landmark without one.
4. THE Photo_Route SHALL look up a Landmark_Photo lot like a Lot_Index lot (Req 62.2), and no other lot that is not in the Lot_Index; an unreadable server copy leaves only the Landmark_Photo lots out.
5. THE Fixture_Photo_Set SHALL hold the Hotel Astor's photo, made with the Photo_Route's own resize from the Archives' file, for the E2E_Suite.

### Requirement 66: 1950 New York (the name and the first screen)

**[Added 2 Dec 2026, owner direction "now we developed, a google map of 1950. Now our niche should not be a previous occupant. from here we should smart pivot to a winning finish of our project".]** The owner chose the name **1950 New York** for the site, video and Devpost, and approved the new address nyc1950.vercel.app (already live; previous-occupants.vercel.app was removed from the project on the owner's direction the same evening, so nyc1950.vercel.app is the only address). The census household stays as the richest content of a Manhattan Place_Card, but it is no longer the product's headline. Judge every requirement by one question: "Would this feel like Google Maps, set in 1950?"

**User Story:** As a visitor, I want the site to feel like Google Maps of 1950 New York from the moment it loads, so that I know I'm exploring the city as it was in 1950.

#### Acceptance Criteria

1. EVERY user-visible product name "The Previous Occupants" SHALL become "1950 New York": the root layout's `metadata.title` (default "1950 New York", template "%s · 1950 New York"), the brand link in `components/map/MapShell.tsx`, the share-card views (`lib/images/shareCardView.tsx`), both opengraph-image routes and the record pages' titles, the How it works page, the Footer, and any other UI text found with a search for "Previous Occupants" under `app/src`. Not renamed: internal identifiers (`Symbol.for("previous-occupants.…")` keys, package names, file names, data attributes, test ids, log prefixes), `docs/` history, earlier spec text.
2. THE site description (`metadata.description`) SHALL be exactly: "New York City in 1950: every street under its 1950 name, the 1951 aerial survey, 1939–41 photographs of its buildings, its lost landmarks and, in Manhattan, the 1950 census."
3. THE Panel brand line SHALL be "1950 New York" (the brand link, same style as today), and the second line ("New York · 1950") SHALL be removed: the name already says it.
4. MAP_HOME's Home_Card (`app/(map)/page.tsx`) SHALL have the h1 "Walk New York <em>in 1950.</em>" (same classes; the em is the italic display face as today). The lede SHALL be exactly: "Every street under its 1950 name, the 1951 aerial survey and a photograph of its buildings from 1939–41. Tap any building, or type a Manhattan address to meet the people who lived there in April 1950." The search field, Try_Chip, San Juan Hill door and How it works link SHALL stay as they are.
5. THE README's first heading and one-line intro SHALL say "1950 New York" and describe the map (two sentences at most); the rest of the README is left for the coordinator.
6. TESTS: every component and unit test that asserts the old name or the old h1/lede SHALL be updated to the new words; one test SHALL check that `metadata.title` and `metadata.description` are exactly criteria 1 and 2; e2e specs under `app/e2e/` that assert the old h1, title or brand SHALL be updated (search for "Previous Occupants" and "before you").

### Requirement 67: Walk the block

**[Added 2 Dec 2026, owner direction: "we're designing Google Maps of the 1950s".]** The owner's Google-Maps test: a map app lets you look along the street. We have a 1939–41 tax photograph of nearly every lot, filed by block and lot, and lot numbers run around the block. So from any building's photo you can step lot by lot around the block as the tax photographer walked it, including every building demolished since. Example the coordinator checked on 2 Dec 2026: today's Lincoln Center stands on Manhattan block 1134; the Municipal Archives hold 53 photos for block 1134 (lots 11–27 are 147 down to 109 West 62 Street, lot 29 is 60–74 Columbus Avenue, lots 38–56 are 106 up to 144 West 63 Street, lots 61–64 are 75 down to 69 Amsterdam Avenue): San Juan Hill, building by building, before it was cleared.

Facts about the portal (checked 2 Dec 2026):
- A block search is `https://nycrecords.access.preservica.com/?s=nynyma_rec0040_<boro>_<block5>_%2A`; later pages are `?pg=<N>&s=…` (pg 1 is the first page). 24 results per page. `lib/photos/search.ts` `parseSearchPage` already parses a page into `{io, title, identifier}`.
- Each result item carries a thumbnail `https://nycrecords.access.preservica.com/download/thumbnail/IO_<uuid>?fallback-thumbnail=1`: a 150 × 150 PNG (the photo letterboxed, about 15 KB), served `cache-control: public; max-age=1800`.
- A lot photographed more than once has lettered files (`…_0043a`, `…_0043b`); a block search also returns later subdivided lots (lot 104, 122).

**User Story:** As a visitor, I want to walk lot by lot around a block as the tax photographer did, so that I can see every building that stood there in 1939–41, including those that are gone.

#### Acceptance Criteria

1. THE Block_Route `GET /api/block?bbl=<BBL>[&t=<Photo_Token>]` SHALL admit the same lot as the Photo_Route (a Manhattan BBL in `lotBbls`, i.e. the Lot_Index and Landmark_Photo lots; any borough with a valid Photo_Token). It SHALL read the block's search pages in order until a page has fewer than 24 results, at most 12 pages; each page under the Photo_Route's search timeout and size cap, user agent and concurrency Gate; each page SHALL count as one lookup against DAILY_FETCH_CAP. It SHALL keep only identifiers matching `^nynyma_rec0040_<boro>_<block5>_\d{4}[a-z]?$`, one entry per lot (the plain file, else the first lettered suffix: the same rule as `findRecord`), ordered by lot number. Answer 200 JSON `{ "boro": 1, "block": 1134, "lots": [ { "bbl": "1011340011", "lot": 11, "title": "147 West 62 Street" | null, "t": "<Photo_Token of that BBL>", "thumb": "/api/photo/thumb?io=IO_…&t=<Thumb_Token>" } ] }`. Cache: CDN 30 days, and the listing in the Photo_Store 30 days (`blk:v1:<boro><block5>`, one per block). It SHALL also seed the Photo_Store record of each lot (io and title), so a later Photo_Route request for that lot skips its search. Errors as the Photo_Route's (404 not admitted, 503 capped or busy with Retry-After, 502 upstream). Fixture_Mode SHALL serve a recorded listing only. Log lines SHALL hold a code and timings only.
2. THE Photo_Route admission SHALL accept a Manhattan BBL that is not in `lotBbls` WHEN it carries a valid Photo_Token, so the lots a Block_Route lists (including lots that no longer exist) show their photo. Nothing else about the Photo_Route SHALL change.
3. THE Thumb_Route `GET /api/photo/thumb?io=<IO_uuid>&t=<Thumb_Token>` SHALL validate Thumb_Token = first 16 hex of HMAC-SHA256(secret, "lot-thumb:v1:" + io) with the Photo_Token's secret (lib/photos/token.ts). It SHALL fetch the portal thumbnail (8 s, at most 256 KB, image/png or image/jpeg only), answer it unchanged with a year of CDN cache. It SHALL have its own daily cap (propose a number, e.g. 6,000) and use the Gate. Fixture_Mode SHALL serve recorded thumbnails.
4. THE Block_Walk viewer SHALL show a "Walk the block" text button under the caption of any loaded Lot_Photo, and under the "No 1940 photo for this lot" line (a lot with no photo of its own can stand on a photographed block) (the Place_Card's and the Landmark_Card's), `data-walk-open`. It SHALL open a modal dialog (the photo dialog's look; full screen on a phone) holding: the current lot's photo (the Photo_Route URL with that lot's `t`), its 1940 address as the heading (`archiveTitlePhrase(title)`, else `lotName(bbl)`), a position line ("Lot 15 · 12 of 47 on block 1134"), the caption and the credit (`PHOTO_TEXT.caption`, `photoCredit(bbl)`), Previous building / Next building buttons (also ← and → keys, and a horizontal swipe on the photo on touch screens), and a filmstrip of every lot's thumbnail (a horizontal row of buttons, current one outlined and scrolled into view; a tap jumps there). It SHALL start at the card's lot (or the nearest lot number), wrap from the last lot to the first (lot order goes around the block), prefetch the next and previous photos, announce each step's address politely, and return focus to the button on close. Loading, "no other photos on this block" and error states SHALL have fixed words in a `WALK_TEXT` constant. The viewer code SHALL be imported on click only, so Map_Home's first-load JS does not grow (Req 29). Reduced motion: no slide animation. A step SHALL never be blank: the lot's thumbnail SHALL show at once, scaled up, and the full photo SHALL replace it when it loads; WHEN the full photo answers 404 or fails, the thumbnail SHALL stay with the note "Only a small copy of this photo could be shown".
5. FIXTURES and recording SHALL include a recorded listing of block 1016 (the Hotel Astor's block; its photo 1010160036 is already a fixture) under `app/tests/fixtures/blocks/`, its thumbnails, and an extension of `app/scripts/record-photos.ts` that records them (the coordinator runs it; it needs the network).
6. TESTS: Component_Tests SHALL cover the Block_Route (paging stop rule, the identifier filter, one entry per lot, lot order, admission, caps, cache headers, store seeding), the Thumb_Route (token, size cap, content type), the Photo_Route's new admission, and the viewer (step, wrap, keys, filmstrip jump, focus return, announcements); one e2e step in `app/e2e/mapFlows.spec.ts` at 390 and 1440 px: the Hotel Astor's card, "Walk the block", Next building, the heading changes to the next lot's 1940 address.

### Requirement 68: Search finds places

**[Added 3 Dec 2026 (23:00 ET), owner: "okay start the tonight plan" after the coordinator's finish plan.]** The coordinator typed into the live Map_Search_Field what a judge types first: "Hotel Astor", "Ebbets Field", "Penn Station" and "San Juan Hill" gave no Suggestions, "Harlem" gave only Harlem River Dr, and "350 5th Ave" offered a misread district description ("W. 137th 5th Ave. W. 136th Lenox Ave") as a street. A map app's search finds places by name. The names are already the map's own: 41 Landmarks, 29 Neighbourhood Landmarks, 206 Neighbourhood labels, the boroughs, 48 named areas (parks, islands, squares, airfields, ballparks) and 613 Place_Labels.

**User Story:** As a visitor, I want to type the name of a 1950 place and go there, so that I can find the Hotel Astor, Harlem or San Juan Hill without knowing an address

#### Acceptance Criteria

1. THE Place_Index SHALL be built in the browser from the Map_Data files the map draws (`landmarks`, `names`, `places`, by their names in `lib/map/dataManifest.json`) plus the Erased_Neighbourhood San Juan Hill (its page `/erased/san-juan-hill`, also found as "Lincoln Center" and "Lincoln Square"); a Neighbourhood Landmark is also found by its present-day name and is then shown with "today: <name>"; a Landmark is also found by the other name in its brackets and by its spoken name ("Penn Station", "Grand Central"); water labels are left out. It loads on the field's first focus, never in Map_Home's first-load JS, and nothing typed is sent anywhere.
2. THE Place Suggestions SHALL match the whole name, the start of the name, or (three letters or more) the start of a word of the name; none for text that starts with a house number or is under two letters; a station only for three letters or more; at most four, the best match first, then San Juan Hill, Landmarks, Neighbourhoods, boroughs, named areas, places and stations, then the shorter name; one station per name.
3. THE Suggestion list SHALL show whole areas and Landmarks before the street Suggestions and stations and other places after them, eight rows at most; a place row shows its name and, under it, what it is ("1950 landmark · Hotel", "1950 neighbourhood", "Ballpark", "Erased for Lincoln Center" in the Vanished_Label colour); its accessible name is its visible parts joined by commas. Street Suggestions are unchanged, except that Manhattan names starting with an abbreviated direction and a period (misread district descriptions) are left out.
4. WHEN Enter is pressed with no Suggestion chosen and the text is the whole name (or another name) of the Erased_Neighbourhood, a Landmark, a Neighbourhood, a borough or a named area, THE field SHALL go to that place and start no Search; never for a station or a place (street names such as "Broadway" are stations too), and never for an address.
5. WHEN a place is chosen, THE map SHALL fly to it (the Panel padding keeps it in the visible area) and say "Map moved to <name>" on arrival; a Landmark or Neighbourhood Landmark SHALL open its Landmark_Card (the Panel is told by the `po:card` event even before the live map has loaded); San Juan Hill SHALL open its page. No resolver or reader request is made.
6. WHEN another page's search bar sends a place name to Map_Home (`?q=`), THE Map_Search_Bar SHALL go to the place as in 68.4; an address starts the Search at once, as before.
7. THE Block_Walk filmstrip SHALL ask once more, after 1.5 s and with `r=1` added (a new request; a busy answer may be cached for a minute), for a thumbnail that failed (found on the live site 2 Dec 2026: a 48-lot strip fills from a cold Thumb_Route).
8. TESTS: Component_Tests SHALL cover the Place_Index on the committed Map_Data (matching, kinds, the "today" line, no places for addresses, Enter rules), the list order, the misread-name filter (Boston's "N. Russell" kept), the field (choosing a place, Enter on a place and on an address, streets only without a place handler), goToPlace and the filmstrip retry; an E2E test at 390 and 1440 px SHALL choose "Hotel Astor" from the Suggestions (its Landmark_Card opens, the camera moves, no Search request) and send "Lincoln Center" with Enter (San Juan Hill's page opens).

## Open questions and decisions

Items marked **Decided** were settled by the coordinator and are stated in the requirements above. The others keep the default this document applies until the owner decides otherwise.

1. **Q1. Steering and the mock. Decided:** `design-system.md` and `tech.md` now describe the map pages (commit 1b12431). On the Map_App pages the mock wins (A1).
2. **Q2. Name order. Decided:** `Surname, Given`, which matches the ink (A2).
3. **Q3. "6 more on this sheet". Decided:** four Person_Rows, then a Person_Disclosure that reveals the rest in place (Requirement 18.5). All rows are in the server markup.
4. **Q4. Home Lighthouse score. Decided:** performance floor 98 with a target of 100, LCP under 1.8 s, CLS exactly 0 (Requirement 29.8). CLS is exactly 0 on every Map_App page (Requirement 29.12).
5. **Q5. When the map loads on Home. Decided:** on the first Map_Intent only, with no idle loading. An idle load would put the Map_Engine's parse inside Lighthouse's blocking-time window.
6. **Q6. Record Lighthouse floor.** Default: keep 94, aim for 96 (Requirements 5.3 and 29.9).
7. **Q7. Year built for erased addresses (200 W 63rd St, Lincoln Center). Decided:** no year-built statement, because the match is by address only. MapPLUTO lot polygons would allow "this spot is now part of a lot built in 1962"; that is a later addition.
8. **Q8. Approximate years. Decided:** `approximate` is true only for a year at or before 1950 that is divisible by 5, shown as "about {year}". Years after 1950 are shown exactly, so the Post_1950_Notice never says "about" (Requirements 19.3, 20.3).
9. **Q9. Years of 1950 or earlier. Decided:** one quiet fact, "Built 1897 (NYC PLUTO)" (was "Building there today: built 1897 (NYC PLUTO)" until 1 Dec 2026), and no sentence.
10. **Q10. The 1924 layer. Decided:** proxy z11–18 like the others, and treat upstream 404 as no imagery (a Fallback_Tile cached for a day). The Tile_Recorder records which zooms exist.
11. **Q11. NYC API quotas. Decided:** CDN caching (Requirements 9.6, 9.7, 10.1–10.4), no retries, short-cached Fallback_Tiles, and `tile_upstream_rate_limited` logs to watch.
12. **Q12. MapLibre version. Decided:** `maplibre-gl` `6.18.0`, pinned exactly (the newest release at least two weeks old; 5.x is superseded), with code written against its typings. Fallback to `5.24.1` only when 6.18.0 exceeds the 300 KB Map_Chunk_Budget or blocks a required feature, with the reason reported (Requirement 7.1).
13. **Q13. Committed tile fixtures. Decided:** at most 900 tiles and 12 MB of raw CC BY 4.0 tiles in git, with an attribution README.
14. **Q14. The post-1950 fixture address. Decided:** 331 E 6th St (PLUTO lot 1004480040, built 2012), which resolves to the recorded ED 31-533. The first default, 92 E 7th St (PLUTO 2009), falls in ED 31-549/31-551 by point-in-polygon on the committed `manhattan.geojson`, and that district has no recording. The richer "built in 2009, here are the neighbours" demo at 92 E 7th St would need a paid recording of ED 31-549/31-551, which is out of scope for this feature. 92 E 7th St stays a Lot_Index lookup check (Requirements 19.10 and 32.4).
15. **Q15. "No one at home" lines. Decided:** the page writes "No one at home, see sheet 72" on lines 11–14 of 74 E 7th St, but the reader has no field for it, so the Web_App shows no "No one at home" text. Lines 11, 13 and 14 show their crops under the statement the Household_Reading's coverage data supports ("No person recorded on lines …" when covered, "These lines weren't read: lines …" when not); line 12 stays withheld (Requirement 1.4). A reader field for such notes would be a page-reader change for later.
16. **Q16. Following callback sheets 72, 74 and 75. Decided:** out of scope. The Callback_Note stays as in experience Requirement 8.16.
17. **Q17. Retiring the Home_Print.** Default: remove the component, its files and its tests with the old Home (Requirement 33.3).
18. **Q18. `get_year_built` in the MCP server.** Default: add it (Requirement 32). It is small, read-only and useful for checking PLUTO matches.
19. **Q19. A Boston address typed on Map_Home.** Default: go to its Boston Record_URL, which keeps the old layout and Search (Requirement 16.4).
20. **Q20. Other boroughs.** Default: the existing not covered text. No borough-specific wording until other boroughs are planned.
21. **Q21. Exhibition_Marker positions.** Default: only from the Geocode_Cache or the resolver's offline Position_Estimate, and only once the showcase pages are pre-read. The pre-read is a paid run; the owner decides later, and until then the Map_Exhibition is built without markers (Requirement 24.6).
22. **Q22. The Panel breakpoint. Decided:** panel layout at 900 px and up, Bottom_Sheet below.
23. **Q23. Default Divider position. Decided:** 78 on Home and records, which matches the mock and keeps the Pin on the 1951 side; 50 on the Map_Exhibition.

Questions added by the amendment of 25 Nov 2026 (map app). Each keeps the default stated until the owner or the coordinator decides otherwise.

24. **Q24. Label rendering.** **Decided 25 Nov 2026 (second coordinator round):** the default, already applied to the steering in commit a7dc7e9. Default: MapLibre symbol layers with self-hosted Map_Glyphs for every line-placed label; DOM for the Pin_Tag, Layer_Tags and Map_Notices (Assumption A11, Requirement 7.3). The coordinator updates the `design-system.md` Maps bullet (Requirement 33.6). Small caps become capitals with letter spacing, because signed-distance-field glyphs carry no OpenType small-caps feature.
25. **Q25. Avenue of the Americas.** **Decided 25 Nov 2026 (second coordinator round):** the default (answer 4). The 1950 district descriptions write "Avenue of the Americas" and never "6th Ave", and it was the official name from 1945. Default: label Sixth Avenue "Avenue of the Americas" with no "today" part, because it is also today's official name. The Alias_Table entry that calls "6th Ave" the old name stays as it is for the resolver; the coordinator may want to reword its `source`.
26. **Q26. Streets whose 1950 existence is uncertain.** Default: label a street only when it is Label_Eligible (a Side match, a `renames` entry, or a line inside the 1950 outlines), and send the "inside the outlines only" list to the coordinator for review, adding `exclude` entries for streets built after 1950 inside old blocks.
27. **Q27. Reverse_Radius and large buildings.** **Decided 25 Nov 2026 (second coordinator round):** the default. Default: 50 m to the lot centroid, the nearest within it, none otherwise. A tap on a large building far from its centroid can find a neighbour or nothing. MapPLUTO lot polygons would allow point-in-lot matching; that is a later addition with its own size budget.
28. **Q28. A tap on a post-1950 superblock** (Lincoln Center, Stuyvesant Town). **Decided 25 Nov 2026 (second coordinator round):** the default. Default: the Place_Card shows today's lot address, the after-1950 sentence and the Place_Action for that address, which usually ends in an honest not-found answer. A "1950 address at this spot" from the Block_Rule would be better but needs a rule for non-numbered streets; left for later.
29. **Q29. Range lots** ("242–248 W 64th St"). **Decided 25 Nov 2026 (second coordinator round):** the default. Default: the heading shows the range and the Place_Action searches the lowest number, saying so. Alternative: search every number of the range in one Search, which changes the Lookup contract.
30. **Q30. Neighbourhood on the Place_Card.** Default: the nearest Neighbourhood point within 1,500 m, shown as "(nearest named area)", because the Landmark_Table holds points and no boundaries, and 1950 neighbourhood edges were never official.
31. **Q31. Non-numbered vanished streets** (for example the streets cleared for the World Trade Center site, around Radio Row and Washington Market, after 1950). Default: not drawn; the Vanished_Street_Builder reports them as `no_geometry_source`. A later Street_Name_Table field with hand-traced, sourced geometry could add them.
32. **Q32. San Juan Hill blocks.** **Decided 25 Nov 2026 (second coordinator round):** the default; the coordinator reviews the block list. Amsterdam Houses (opened 1948) already covered W 61st to W 64th Street between Amsterdam and West End Avenues in 1950, and Lincoln Center (from 1959) cleared the blocks east of Amsterdam. Default: Requirement 41.1 draws a block only when an adjacent 1950 Side names its street, so the 1950 descriptions decide; the checkpoint reviews the list.
33. **Q33. Landmark data before the coordinator commits it.** **Decided 25 Nov 2026 (second coordinator round):** the table is committed (`ab6daf9`); the coordinator adds the `route` legs and corner `location_text` values, and until then a failing Landmark_Validator blocks only the landmark work of the map task group that builds it, not the earlier groups (answer 1). Default: the Landmark_Layer is built and tested against the Landmark_Fixture, the shipped Landmark_Set stays empty until `data/ref/landmarks_1950.json` is committed, and the Landmark_Fixture holds only entries copied from the committed table (so the explore E2E flows for landmarks wait for it).
34. **Q34. Glyph tool.** **Decided 25 Nov 2026 (second coordinator round):** no TTF is committed; the Glyph_Builder reads the latin-subset WOFF files, weights 500 and 600, of the exact-pinned, OFL-licensed `@fontsource/ibm-plex-mono` and `@fontsource/inter-tight` development dependencies (Requirement 42.1, answer 2). Superseded default: a pinned development dependency or a small script that writes MapLibre glyph PBFs from the committed TTF files; the committed TTF files and their OFL texts are fetched once by the coordinator. The design names the tool.
35. **Q35. Where the Camera_URL appears.** Default: on Map_Home, Map_Records and the Map_Exhibition. On a Map_Record, opening a card pushes one entry to `/` so that Back returns to the record (Requirement 44.9).
36. **Q36. A "Copy link" button.** **Decided 25 Nov 2026 (second coordinator round):** a "Share" button on the Place_Card, the Landmark_Card and the Record_Panel copies the Camera_URL (Requirement 52.9, answer 14). Superseded default: none; the address bar holds the link. A button on the cards could be added later.
37. **Q37. Regression time budget.** **Decided 25 Nov 2026 (second coordinator round):** the target stays at most 45 s; an executing session may go up to the 50 s hard cap without asking, and every checkpoint reports the measured time. Group 1 measured 42 s and the limit is now 45 s, which leaves about 3 s for every test this amendment adds, below the 5 s of Requirement 6.4. Default: keep the 45 s limit, keep sharp-backed and builder properties at 20 runs or fewer, and run the slow builders' determinism checks over small generated inputs, not the full TIGER files; the coordinator may raise the limit toward the 50 s cap if needed.
38. **Q38. Landmark notes and history.** **Decided 25 Nov 2026 (second coordinator round):** the default (answer 16). Default: the Landmark_Validator rejects unknown fields and the coordinator reviews notes for private individuals and race wording; neighbourhood history beyond one sentence belongs in the Exhibition_Text with its footnotes.
39. **Q39. Default layers.** **Decided 25 Nov 2026 (second coordinator round):** the default (answer 15). Default: all four on, districts drawn faintly from zoom 14. If the owner finds the districts busy while exploring, "1950 districts" could start off.
40. **Q40. Landmarks_In_View on Map_Records.** Default: shown at the Panel foot under the record, below the Report_Link, so that the record stays first.

41. **Q41. Where the colour comes from on roofs.** Default (coordinator): from the pixel's own lightness only, a stone and brick mix (design 23.4); no per-block statistic, which would make seams.
42. **Q42. Streets of the other boroughs.** Default: the Colour_Tone uses every county edges file present in `data/tiger/` (task 6A.1 fetches Brooklyn, Queens and the Bronx); the Drawn_Map draws only Manhattan's streets (from the label sets) and other land plain.
43. **Q43. Recording the Shoreline_Tile_Set.** Default: the coordinator records it once with the NYC key (free, the same upstream as the Tile_Proxy, about 350 tiles); without it the Shoreline_Builder falls back to TIGER water with the sourced corrections (Req 59.3).
