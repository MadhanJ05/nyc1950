# Requirements Document

## Introduction

The district resolver turns a modern street address in Manhattan or Boston into the 1950 census enumeration district(s) (ED) that contained it. Later features use the ED to find the handwritten census pages.

The feature has three parts:

1. **Outline_Builder** (offline, Python, `pipeline/`). It rebuilds a polygon outline for every 1950 district from NARA boundary text and Census TIGER/Line files, and commits the result as GeoJSON in `data/outlines/`. Findings in `docs/resolver-findings.md` show that building outlines at request time takes 2 to 37 s per Manhattan address, so all outlines are precomputed.
2. **Runtime_Resolver** (TypeScript, Next.js route handlers on Vercel). It geocodes the address with the US Census Geocoder, runs point-in-polygon against the shipped outlines, uses the side of the street to break ties between districts on either side of a boundary street, and returns ranked candidates with a confidence. It also covers addresses that no longer exist, and offers 2 to 4 candidates for a "pick your district on the 1950 map" backup.
3. **Evaluation_Harness**. It runs the 64 fixture addresses offline and free, and enforces the accuracy floors from the steering rules. A separate, explicitly run refresh command fetches the fixture geocoder responses once.

Measured starting point (21 Nov 2026, `pipeline/tiger2.py`): Manhattan 15 of 17 (every address that still exists), Boston 7 of 18. Remaining Boston failures are caused by city-limit and park boundaries, renamed or vanished streets, duplicate street names, irregular outlines and side-of-street cases.

Most Manhattan addresses sit on a street that is itself a district boundary. The geocoded point lies on the street centerline, so it is within tolerance of the districts on both sides and would never be confident on its own. The Census Geocoder's geographies response names the 2020 census block on the address's side of the street, and the Runtime_Resolver uses that block's interior point to break the tie.

A result of 2 to 4 candidate districts (Status `candidates`) is an expected, successful outcome, not a failure. The next feature (the page finder) scans the address columns of the pages of every candidate district, and the handwritten house number decides the district. The Map_Picker_Fallback is the backup path, used only when that page scan finds nothing.

Design guidance: prefer the simplest design that meets the acceptance criteria. The Outline_Builder extends `pipeline/tiger2.py` rather than rewriting it.

Product rules that shape this feature:

- A confident wrong answer is worse than an honest miss, so the resolver never returns a single confident district when the evidence is ambiguous.
- Addresses that no longer exist (demolished blocks, for example West End and San Juan Hill) must still work.
- Everything runs on free services. The resolver makes no Claude calls and makes no OpenStreetMap Overpass calls at runtime.

Out of scope for this feature: cities other than Manhattan and Boston, reading census pages, choosing census pages (the page finder), the map-picker UI itself, and the block-list or neighbour fallback for districts that have no boundary text.

## Glossary

- **ED**: A 1950 census enumeration district, identified by an ID such as `31-1450` (Manhattan) or `15-1029` (Boston).
- **Boundary_Text**: The `description` field of an ED in the NARA state metadata, of the form `Bounded by <side>; <side>; ...`.
- **Boundary_Parser**: The part of the Outline_Builder that parses Boundary_Text into Sides.
- **Side**: One boundary element of an ED parsed from Boundary_Text. A Side has a street name (or a non-street feature name) and optional Split_Points.
- **Split_Point**: A house-number marker inside a Side, for example `to and including dwelling at house number 160` or `from and excluding dwelling at house number 62`. A Split_Point fixes a corner of the ED on that street.
- **Street_Key**: The normalized triple (direction, core name, street type) of a street name, for example `W. 103rd St` becomes (`w`, `103rd`, `st`).
- **Street_Normalizer**: The function, implemented once in Python (Outline_Builder) and once in TypeScript (Runtime_Resolver), that turns a street name into a Street_Key.
- **TIGER_Network**: The street, railroad and water edges plus alternate names from the Census TIGER/Line 2024 edges and featnames files in `data/tiger/`.
- **TIGER_Landmarks**: The TIGER/Line boundary and landmark layers (county and place boundaries, area landmarks such as parks) used for non-street boundaries.
- **Outline_Builder**: The offline Python program in `pipeline/`, extending `pipeline/tiger2.py`, that produces the Outline_Dataset.
- **Outline**: The polygon geometry of one ED, or null when the ED is unresolved.
- **Outline_Dataset**: The committed GeoJSON files in `data/outlines/`, one FeatureCollection per city, with one Feature per ED.
- **Quality_Flag**: The value `exact`, `approximate` or `unresolved` stored on every Outline.
- **Reason_Code**: A machine-readable code stating why an Outline is not `exact`. Allowed values are `no_boundary_text`, `institution_only`, `street_not_found`, `street_vanished`, `ambiguous_street`, `corner_not_found`, `corner_not_cached`, `city_limits_unresolved`, `non_street_boundary_unresolved`, `too_few_corners`, `invalid_geometry`, `no_streets_parsed`, `direction_flip`, `corner_no_intersection`, `corner_near_miss`, `corner_geocode_failed`, and `corner_ambiguous`.
- **Alias_Table**: The committed data file mapping historical street names to modern TIGER names per city, and marking streets that no longer exist.
- **Corner_Cache**: The committed file of geocoded Split_Point corner coordinates, so that a rebuild needs no network.
- **Census_Geocoder**: The free US Census Geocoder, called server-side only because it has no CORS support.
- **Geographies_Response**: A Census_Geocoder response from the geographies address endpoint (return type `geographies`, layers including 2020 Census Blocks). For each Geocode_Match it holds the matched address and point, the `tigerLine` object (`side` of `L` or `R`, and `tigerLineId`) and the 2020 census block containing the address with its interior point (`INTPTLAT`, `INTPTLON`).
- **Geocode_Match**: One address match returned by the Census_Geocoder, with matched address, ZIP, pre-direction, latitude and longitude of the street-centerline point, and, when present in a Geographies_Response, its Side_Point.
- **Side_Point**: The interior point (`INTPTLAT`, `INTPTLON`) of the 2020 census block that the Geographies_Response gives for a Geocode_Match, when present. Because the block lies on the address's side of the street, the Side_Point shows which side of a boundary street the address is on. Null when the response has no block or no interior point.
- **Direction_Flip**: A Geocode_Match whose pre-direction (E or W) differs from the pre-direction in the requested address.
- **Coverage_Table**: The committed data file listing, for each Covered_City, its accepted place-name aliases, the state code sent to the Census_Geocoder, and its ZIP codes.
- **Covered_City**: One of the two launch cities, `manhattan` or `boston`.
- **Trailing_State**: The final part of a Resolve_Request city that consists of a comma, optional whitespace, and a two-letter state code, matched case-insensitively with an optional period after each letter (for example `, NY`, `, ny`, `, N.Y.`, `, MA`), and that ends the city after trimming. A two-letter code without a preceding comma, and a comma-separated code that is not the last part of the city, are not a Trailing_State.
- **Runtime_Resolver**: The TypeScript module and Next.js route handler that resolves an address to ED candidates.
- **Resolve_Request**: The input to the Runtime_Resolver: an address string, an optional city, an optional ZIP, and an optional Place_ID (**[Amended 25 Nov 2026 (zero-choice lookup)]**, set only when the visitor picked a suggestion). At least one of the city or the ZIP must be given.
- **Resolve_Response**: The output of the Runtime_Resolver: a `status`, a list of `candidates`, `candidate_total`, an optional list of `places` (**[Amended 25 Nov 2026 (zero-choice lookup)]**, replaces `matches`), the `side_point`, the `tie_break` value, `address_exists_today`, and a `message`.
- **Status**: The Resolve_Response `status`, one of:
  - `confident`: exactly one ED, supported by the evidence.
  - `candidates`: 2 to 4 EDs (or 1 when the city has no other Outline). This is an expected, successful result. The page finder scans the pages of every candidate ED and the handwritten house number decides the district.
  - `multi_place`: **[Amended 25 Nov 2026 (zero-choice lookup)]** the address exists in 2 or 3 Places; the response holds the Places in Scan_Order, each with its candidate EDs, and the page finder scans them in turn with no visitor choice. Replaces `needs_disambiguation`, which is retired from every Resolve_Response (Requirement 23).
  - `not_placed`: no ED could be proposed; the UI says "we couldn't place this address".
  - `not_covered`: the address is outside Manhattan and Boston.
  - `invalid_request`: the Resolve_Request failed validation.
  - `geocoder_unavailable`: the Census_Geocoder could not be reached.
- **Candidate**: One ED proposed by the Runtime_Resolver, with ED ID, Quality_Flag, distance to the Outline in metres, confidence, and basis.
- **Confidence**: The value `high`, `medium` or `low` attached to a Candidate.
- **Basis**: The reason a Candidate was proposed: `contains`, `within_tolerance`, `nearby`, `block_rule`, `street_name`, or `street_position` (**[Amended 25 Nov 2026 (zero-choice lookup)]**, Requirement 25).
- **Block_Rule**: The standard Manhattan rule that maps a house number on a numbered street to a block between two avenues, stored as committed data.
- **House_Number_Range**: A numeric range of dwellings on a street derived from the Split_Points of an ED.
- **Vanished_Address**: An address in Manhattan on a numbered street that has no Geocode_Match today (after Direction_Flip rejection) because its block was cleared.
- **Map_Picker_Fallback**: The backup path used only when the page finder's scan of the candidate districts' pages finds the address on none of them. The Resolve_Response content (2 to 4 candidate districts with outlines) lets the UI offer those districts on a 1950 map. **[Amended 25 Nov 2026 (zero-choice lookup)]** No Resolve_Response requires it: the resolver never waits for a visitor choice. Whether the UI still shows the map after an unsuccessful scan is owned by the experience spec.
- **Search_Flow**: **[Added 25 Nov 2026 (zero-choice lookup)]** The lookup started when a visitor submits an address (typed, or picked from a suggestion). It consumes the Resolve_Response and passes the candidate EDs to the page finder with no visitor choice in between.
- **Street_Cluster**: **[Added 25 Nov 2026]** One cluster of the TIGER_Network edges of a Street_Key in a city, computed with the 1,000 m single-linkage rule of Requirement 6.1. A Street_Key with one cluster has one Street_Cluster.
- **Place_Table**: **[Added 25 Nov 2026]** The committed data file mapping each 5-digit ZIP of a Covered_City to one Place_Label. Boston labels are the neighbourhood names of the Coverage_Table aliases (for example `02124` → `Dorchester`, `02135` → `Brighton`); Manhattan labels are neighbourhood names (for example `10023` → `Upper West Side`).
- **Place_Label**: **[Added 25 Nov 2026]** The neighbourhood name shown next to a street to tell same-named streets apart, for example `Washington St · Dorchester`.
- **Place**: **[Added 25 Nov 2026]** One Street_Cluster of the requested Street_Key, with a Place_ID and a Place_Label. A Geocode_Match belongs to the Place whose Street_Cluster edges are nearest to its point, within 150 m.
- **Place_ID**: **[Added 25 Nov 2026]** A stable identifier of a Place, of the form `<city>:<street key>:<n>`, where `n` is the cluster's rank (from 1) when the clusters of the Street_Key are sorted by the longitude, then the latitude, of their west-most vertex. The same build gives the same Place_ID.
- **Street_Place_Index**: **[Added 25 Nov 2026]** The committed file listing, per Covered_City and per street display name, every Place of that street with its Place_ID, Place_Label and ZIPs. It holds no geometry and is the data the suggestion list reads.
- **House_Number_Anchor**: **[Added 25 Nov 2026]** A pair (house number, point) on a Street_Cluster, taken from data already in the pipeline: a Split_Point corner in the Corner_Cache, a Block_Rule avenue intersection paired with the first house number of the block that starts there, or an end of a TIGER_Network edge address range (`LFROMADD`, `LTOADD`, `RFROMADD`, `RTOADD`).
- **Street_Line_Index**: **[Added 25 Nov 2026]** The committed, server-only file holding, per Street_Cluster, its simplified edge geometry and its House_Number_Anchors sorted by house number.
- **Position_Estimate**: **[Added 25 Nov 2026]** The point where a house number is estimated to lie on a Street_Cluster, computed from House_Number_Anchors per Requirement 24.
- **Erased_Address**: **[Added 25 Nov 2026]** An in-scope address, in either Covered_City, for which the Census_Geocoder responds successfully with no Geocode_Match after Direction_Flip rejection. A Vanished_Address is an Erased_Address.
- **Scan_Order**: **[Added 25 Nov 2026]** The order in which the page finder scans Places and their candidate EDs: Places in the order of Requirement 23.4, and within a Place its Candidates in the order of Requirement 18.5.
- **Fixture_Set**: The 64 addresses with known true EDs in `tests/fixtures/resolver_addresses_nyc_boston.json` (17 Manhattan, 18 Boston) and `tests/fixtures/resolver_addresses_round1.json` (29 addresses in cities outside the launch scope).
- **Evaluation_Harness**: The offline test program that runs the Fixture_Set against the Runtime_Resolver and the Outline_Dataset.
- **Geocode_Refresh_Command**: The separate, explicitly run command that fetches Geographies_Responses for the 64 Fixture_Set addresses from the Census_Geocoder and writes them to the Geocode_Cache. It is the only fixture command allowed network access.
- **Baseline**: The committed measured results in `tests/baselines/` that new versions must match or beat.
- **Geocode_Cache**: The committed fixture file `tests/fixtures/geocode_cache.json` holding the Census_Geocoder Geographies_Responses used by the Evaluation_Harness.

## Requirements

### Requirement 1: Parse boundary text into sides

**User Story:** As a pipeline developer, I want Boundary_Text parsed into structured Sides, so that outlines can be built from the description of every ED.

#### Acceptance Criteria

1. WHEN a Boundary_Text containing `Bounded by` (matched case-insensitively) is provided, THE Boundary_Parser SHALL return an ordered list of at least one Side and no Reason_Code. Each Side SHALL have a street name, an optional `from` Split_Point and an optional `to` Split_Point. The Sides SHALL follow the order in which their streets are written, and the parser SHALL ignore any text from `This Enumeration` onward.
2. WHEN a Boundary_Text contains `to and including dwelling at house number N`, `to and excluding dwelling at house number N`, `from and including dwelling at house number N` or `from and excluding dwelling at house number N` (matched case-insensitively), THE Boundary_Parser SHALL record N, exactly as written, together with the keyword pair (`from` or `to`, `including` or `excluding`) on the Side whose street name the phrase follows. N is one or more digits optionally followed by one letter, for example `120` or `45A`. The street name recorded on that Side SHALL NOT contain the phrase or any trailing compass word (`north`, `south`, `east`, `west`) that introduced it.
3. WHEN a side of the Boundary_Text lists several streets separated by commas, THE Boundary_Parser SHALL return one Side per street, in the order written. The parser SHALL discard empty segments and segments that consist only of a compass direction (`north`, `south`, `east`, `west`, `n w`, `n e`, `s w`, `s e`), and SHALL NOT return a Side for them.
4. WHEN two consecutive Sides carry the same Street_Key and neither has a Split_Point, THE Boundary_Parser SHALL merge them into one Side that keeps the street name of the first.
5. WHEN a Boundary_Text yields more than 2 Sides, and the first and last Sides carry the same Street_Key, and the first Side has no `from` Split_Point, and the last Side has no `to` Split_Point, THE Boundary_Parser SHALL drop the last Side.
6. IF a Boundary_Text is `N/A` (case-insensitive), empty, whitespace-only, not text, or lacks `Bounded by`, and does not meet the condition in criterion 7, THEN THE Boundary_Parser SHALL return zero Sides and a Reason_Code of `no_boundary_text`, and SHALL NOT raise an exception.
7. IF a Boundary_Text lacks `Bounded by` and names an institution instead of bounding streets (for example `comprising Ritz-Carlton Hotel in Block 27`), THEN THE Boundary_Parser SHALL return zero Sides and a Reason_Code of `institution_only`. This criterion takes precedence over criterion 6.
8. IF a Boundary_Text contains `Bounded by` but no street name remains after the discards in criterion 3, THEN THE Boundary_Parser SHALL return zero Sides and a Reason_Code of `no_streets_parsed`.
9. WHEN the parser is run over all 2,445 Manhattan districts and all 1,307 distinct Boston districts in the local NARA metadata (the 1,308 Boston metadata records list ED 15-346 twice, in rolls 3489 and 3490), THE Boundary_Parser SHALL complete without raising an exception, SHALL return at least one Side for every district whose Boundary_Text contains `Bounded by` (compared case-insensitively) and is not covered by criterion 8 (expected on the current metadata: at least 2,297 of 2,445 Manhattan districts and at least 1,215 of the 1,308 Boston metadata records yielding Sides, minus any district covered by criterion 8), and SHALL return a Reason_Code for every district that has zero Sides.

### Requirement 2: Normalize street names consistently

**User Story:** As a pipeline developer, I want one direction-aware street-name normalization, so that `E 7th` never matches `W 7th` and `Huntington Ave` never matches `S Huntington Ave`.

#### Acceptance Criteria

1. WHEN a street name of 1 to 200 characters containing at least one letter or digit is provided, THE Street_Normalizer SHALL return a Street_Key consisting of a direction (one of `n`, `s`, `e`, `w`, `ne`, `nw`, `se`, `sw`, or empty), a non-empty lowercase core name, and a street type (a canonical abbreviation, or empty).
2. THE Street_Normalizer SHALL map each of `n`, `s`, `e`, `w`, `ne`, `nw`, `se`, `sw` and its spelled-out form (`north`, `south`, `east`, `west`, `northeast`, `northwest`, `southeast`, `southwest`), with or without periods or spaces between letters (for example `N.E.` and `N E`), to the same direction value. THE Street_Normalizer SHALL read the direction from either the leading or the trailing position (`S Huntington Ave` and `Huntington Ave S` produce the same direction). THE Street_Normalizer SHALL return different Street_Keys for names that differ in direction, including a name with a direction and the same name without one. IF a direction word is the only word left after removing the street type (for example `West St`), THEN THE Street_Normalizer SHALL treat that word as the core name with an empty direction.
3. THE Street_Normalizer SHALL return the same Street_Key for names that differ only in letter case, punctuation, or the form of a street-type word. Street-type forms covered are at least `street`/`st`, `avenue`/`ave`/`av`, `boulevard`/`blvd`, `place`/`pl`, `road`/`rd`, `drive`/`dr`, `court`/`ct`, `terrace`/`ter`, `parkway`/`pkwy`, `square`/`sq` and `lane`/`ln`. THE Street_Normalizer SHALL also treat a leading `St`, `St.` or `Saint` as the same core-name word (`Saint Nicholas Ave` and `St. Nicholas Ave` produce the same Street_Key), and SHALL treat a trailing `St` as the street type `street`. THE Street_Normalizer SHALL also treat `Mt` and `Mt.` as the core-name word `Mount` (`Mt. Morris Park West` and `Mount Morris Park W` produce the same Street_Key).
4. THE Street_Normalizer SHALL return, in both the Python Outline_Builder and the TypeScript Runtime_Resolver, the expected Street_Key for 100% of the entries in a shared golden file committed under `tests/fixtures/`. The golden file SHALL hold at least 40 entries, each an input street name with its expected Street_Key (or the expected invalid result). It SHALL include at least 8 entries whose names differ only in direction and at least 8 entries using `St`/`Saint` or a street-type abbreviation. A mismatch in either language SHALL fail the build.
5. THE Street_Normalizer SHALL return a Street_Key identical to the original when the Street_Key is written as its direction, core name and street type joined by single spaces (omitting empty parts) and that string is normalized again. This SHALL hold for every golden-file entry in both implementations.
6. IF a provided street name is empty, is longer than 200 characters, or contains no letter or digit after punctuation is removed, THEN THE Street_Normalizer SHALL return an explicit invalid result with no Street_Key, without raising an exception and without returning a Street_Key whose core name is empty. This SHALL hold in both the Python Outline_Builder and the TypeScript Runtime_Resolver.

### Requirement 3: Index the TIGER street network

**User Story:** As a pipeline developer, I want a street index built from TIGER files, so that corner coordinates can be found without OpenStreetMap.

#### Acceptance Criteria

1. WHEN the Outline_Builder runs, THE Outline_Builder SHALL build a street index from the Manhattan (FIPS 36061) and Suffolk County (FIPS 25025) TIGER_Network edges and featnames files, indexing each street edge (feature class beginning with S) under its primary name and under every alternate name that the featnames file lists for the same edge.
2. WHEN the Outline_Builder indexes a street name, THE Outline_Builder SHALL compare names case-insensitively with punctuation ignored, and SHALL keep the pre-direction (N, S, E, W, NE, NW, SE, SW), core name and street type as separate parts, so that "E 7th St" and "W 7th St" resolve to different edge sets.
3. WHEN the Outline_Builder indexes edges, THE Outline_Builder SHALL index railroad edges (feature class beginning with R) and water edges (feature class beginning with H) in two separate collections, and SHALL NOT return a railroad or water edge as a match for a named-street lookup, with one exception. A railroad or water edge whose primary or alternate name normalizes to a Street_Key with a non-empty street type (for example the uptown Park Ave viaduct, which TIGER/Line 2024 codes as railroad `R1011` with the name `Park Ave`) SHALL also be indexed as a street edge under that Street_Key, and a street lookup under that Street_Key SHALL return the union of the nodes of its S-class edges and of those edges, a node counted once. A railroad or water edge whose name has no street type (for example `New York Central R.R.` or `East River`) is returned only by the railroad or water lookups of Requirement 7.
4. IF any of the four required TIGER files (edges and featnames for each of FIPS 36061 and 25025) is missing from `data/tiger/` or cannot be read as a valid archive, THEN THE Outline_Builder SHALL exit with a non-zero code before writing any outline output, and SHALL print a message that names each missing or unreadable file and refers to `data/fetch_data.sh`.
5. THE Outline_Builder SHALL use only local TIGER files, local NARA metadata, the Corner_Cache and the Census_Geocoder, and SHALL make zero OpenStreetMap or Overpass requests.

### Requirement 4: Resolve corners and Split_Points

**User Story:** As a pipeline developer, I want corners computed from street intersections and geocoded Split_Points, so that mid-block NYC districts get exact outlines.

#### Acceptance Criteria

1. WHEN two consecutive Sides have no Split_Point at their shared end, THE Outline_Builder SHALL take the corner from the intersection of the two Street_Key node sets in the TIGER_Network, meaning a node that belongs to both sets.
2. WHEN a Side has a Split_Point at a shared end, THE Outline_Builder SHALL take the corner from the geocoded location of that house number on that street, as returned by the Census_Geocoder.
3. WHEN the Outline_Builder geocodes the Split_Point corners of a city, THE Outline_Builder SHALL submit them to the Census_Geocoder batch endpoint in requests of 1 to 10,000 addresses each.
4. WHEN a Split_Point geocode lookup completes, THE Outline_Builder SHALL store the result in the Corner_Cache keyed by the normalized address. Every outcome is stored: matched, no match, and discarded Direction_Flip. A normalized address is the house number, street name with pre-direction, city and state, in uppercase with surrounding whitespace removed.
5. WHEN a Geocode_Match for a Split_Point has a pre-direction that differs from the pre-direction of the input address (a Direction_Flip), THE Outline_Builder SHALL discard that Geocode_Match, store the lookup in the Corner_Cache as failed, and mark the affected corner unresolved with the Reason_Code `direction_flip`.
6. WHEN the Corner_Cache holds an entry for a Split_Point, THE Outline_Builder SHALL use that entry, whether matched or failed, and SHALL make 0 network requests for it.
7. IF the Corner_Cache lacks an entry for a Split_Point and network geocoding is disabled, THEN THE Outline_Builder SHALL make 0 network requests and SHALL mark the affected corner unresolved with the Reason_Code `corner_not_cached`.
8. WHEN several street intersection nodes exist for one corner, THE Outline_Builder SHALL choose the node with the smallest great-circle distance to the centroid of the unambiguous corners of the same ED, and SHALL break an exact distance tie by choosing the node with the lowest TIGER node identifier. An unambiguous corner is a corner that has exactly one intersection node or a matched geocoded location. A `corner_near_miss` corner (criterion 12) is not an unambiguous corner.
9. IF the two Street_Key node sets of a corner share no node and criterion 12 does not apply, THEN THE Outline_Builder SHALL mark that corner unresolved with the Reason_Code `corner_no_intersection` and SHALL continue with the remaining corners of the ED.
10. IF the Census_Geocoder returns no match for a Split_Point address, or a batch request still fails after 3 retries (each with a 300-second timeout), THEN THE Outline_Builder SHALL mark the affected corners unresolved with the Reason_Code `corner_geocode_failed`, record the failed lookup in the Corner_Cache, and continue with the remaining batches.
11. IF an ED has several intersection nodes for a corner and no unambiguous corners to compute a centroid from, THEN THE Outline_Builder SHALL mark that corner unresolved with the Reason_Code `corner_ambiguous` and SHALL NOT choose a node.
12. IF the two Street_Key node sets of a corner share no node, and the closest pair of nodes, one from each set, is at most 150 m apart (great-circle distance; a tie goes to the lowest node identifiers), THEN THE Outline_Builder SHALL use the midpoint of that pair as the corner, SHALL record the Reason_Code `corner_near_miss` for the corner with the distance in metres, to one decimal, in the ED build notes, and SHALL continue with the remaining corners. Streets are often cut or end short in TIGER/Line today, so two Sides that met in 1950 can miss by a short distance. An ED with a `corner_near_miss` corner SHALL NOT be `exact` (Requirement 8.3). If the closest pair is more than 150 m apart, criterion 9 applies.

### Requirement 5: Apply the rename and alias table

**User Story:** As a pipeline developer, I want a committed alias table, so that streets renamed since 1950 are found.

#### Acceptance Criteria

1. WHEN the Outline_Builder starts a build, THE Outline_Builder SHALL read the Alias_Table from a committed JSON file that groups entries by city, where each entry holds a non-empty 1950 Street_Key, a modern Street_Key or a vanished marker, and a non-empty free-text source note of at most 500 characters.
2. THE Alias_Table SHALL contain at least the Manhattan entries `4th Ave` to `Park Ave S` and `6th Ave` to `Avenue of the Americas`.
3. WHEN a Side name matches the 1950 Street_Key or the modern Street_Key of an Alias_Table entry for the same city, THE Outline_Builder SHALL look up the street under both Street_Keys and SHALL use the union of the matching TIGER edges, with an edge found under both keys counted once.
4. WHEN a Side name matches an Alias_Table entry marked as vanished, THE Outline_Builder SHALL skip the TIGER lookup for that street, SHALL record the Reason_Code `street_vanished` once on every ED that names it, and SHALL continue building each of those EDs from its remaining Sides.
5. THE Outline_Builder SHALL list in the build report every Side street name that matched no TIGER edge and no Alias_Table entry, or that matched an entry whose Street_Keys yielded no TIGER edge. THE Outline_Builder SHALL list each name once per city with its count of distinct affected EDs. THE Outline_Builder SHALL sort each city's list by that count in descending order, with ties broken alphabetically by street name. Names marked vanished SHALL be excluded from this list.
6. IF the Alias_Table file is missing, is not valid JSON, or contains an entry with a missing or empty required field, THEN THE Outline_Builder SHALL abort the build before writing any outline, SHALL exit with a non-zero status, and SHALL print an error that names the file and, where applicable, the city and the 1950 Street_Key of the invalid entry.

### Requirement 6: Handle duplicate street names

**User Story:** As a pipeline developer, I want duplicate street names resolved to the right neighbourhood, so that Boston's several Green Streets do not produce a wrong outline.

#### Acceptance Criteria

1. WHEN a Street_Key matches TIGER_Network edges that form more than one separate cluster in the city, THE Outline_Builder SHALL select the cluster whose nearest edge point is closest, in metres, to the reference points of the same ED (the distance of a cluster is the minimum, over the reference points, of the distance from the point to the nearest edge point of the cluster). A cluster is a set of edges with that Street_Key in which every edge lies within 1,000 m of at least one other edge of the set (single linkage). The distance is 1,000 m because TIGER streets routinely have gaps of a few hundred metres, while real duplicate street names are kilometres apart. A Street_Key is a duplicate only when it has 2 or more clusters. The reference points are the ED's unambiguous corners. An unambiguous corner is a Split_Point corner in the Corner_Cache, or the one node shared by two consecutive Sides in the TIGER_Network (whether or not either Side matches more than one cluster). Two consecutive Sides that share zero nodes, or two or more nodes, give no unambiguous corner.
2. IF the two nearest candidate clusters for a Side are at distances that differ by less than 200 m from the reference points, THEN THE Outline_Builder SHALL mark the ED `unresolved`, set the Outline to null, and set the Reason_Code to `ambiguous_street`. If the ED has no unambiguous corner, the reference points are the nodes of the matched edges of the ED's other Sides that each match exactly one cluster. If neither exists, THE Outline_Builder SHALL mark the ED `unresolved` with the Reason_Code `ambiguous_street` without computing distances.
3. WHEN the Outline_Builder selects a cluster for a duplicated street name, THE Outline_Builder SHALL record in the ED build notes the Street_Key, the number of clusters considered (an integer of 2 or more), and the selected cluster distance in whole metres.
4. WHEN the Outline_Builder marks an ED `unresolved` with the Reason_Code `ambiguous_street`, THE Outline_Builder SHALL record in the ED build notes the Street_Key, the number of clusters considered, and the distances in whole metres of the two nearest clusters. WHERE no distances were computed, THE Outline_Builder SHALL record that no reference point was available.

### Requirement 7: Handle non-street boundaries

**User Story:** As a pipeline developer, I want city limits, parks, railroads and water used as boundaries, so that more Boston districts resolve.

#### Acceptance Criteria

1. WHEN a Side names `City limits` or a town name (for example `Brookline line`), THE Outline_Builder SHALL use the matching county or place boundary line from the TIGER_Landmarks. A name matches when it equals the TIGER name after ignoring case and punctuation and after removing a trailing `line`, and exactly one county or place boundary line matches.
2. WHEN a Side names a park or other landmark, THE Outline_Builder SHALL use the boundary of the TIGER_Landmarks entry whose name equals the Side name after ignoring case and punctuation, provided exactly one entry matches.
3. WHEN a Side names a railroad, THE Outline_Builder SHALL use the TIGER_Network railroad edges whose name equals the Side name after ignoring case and punctuation.
4. WHEN a Side names a river, creek or channel, THE Outline_Builder SHALL use the TIGER_Network water edges whose name equals the Side name after ignoring case and punctuation.
5. IF a Side names a non-street boundary such as `north boundary line`, a landmark, a railroad or a water feature, and zero entries or more than one entry with different geometry match it in the TIGER_Landmarks or TIGER_Network, THEN THE Outline_Builder SHALL omit that Side and build the outline from the remaining Sides. If at least 3 distinct corners remain, the ED SHALL be marked `approximate` with the Reason_Code `non_street_boundary_unresolved`. If fewer than 3 remain, the ED SHALL be emitted with a null geometry, Quality_Flag `unresolved` and the same Reason_Code.
6. IF a `City limits` Side or a town-name Side matches no TIGER boundary line, THEN THE Outline_Builder SHALL omit that Side and build the outline from the remaining Sides. If at least 3 distinct corners remain, the ED SHALL be marked `approximate` with the Reason_Code `city_limits_unresolved`. If fewer than 3 remain, the ED SHALL be emitted with a null geometry, Quality_Flag `unresolved` and the same Reason_Code.
7. THE Outline_Builder SHALL read the extra TIGER_Landmarks files from `data/tiger/`.
8. WHEN `data/fetch_data.sh` is run, THE `data/fetch_data.sh` script SHALL download into `data/tiger/` every extra TIGER_Landmarks file that the Outline_Builder reads for Manhattan and Boston.
9. IF a download of a TIGER_Landmarks file fails, or a required TIGER_Landmarks file is missing from `data/tiger/` when the Outline_Builder starts, THEN THE `data/fetch_data.sh` script or THE Outline_Builder SHALL exit with a non-zero status and print an error that names the failed or missing file. The Outline_Builder SHALL leave the existing Outline_Dataset unchanged.

### Requirement 8: Build outlines with quality flags

**User Story:** As a pipeline developer, I want every ED built with an honest quality flag, so that the runtime can weigh each outline correctly.

#### Acceptance Criteria

1. THE Outline_Builder SHALL produce exactly one Outline record for each ED in the NARA metadata for Manhattan (2,445 EDs) and Boston (1,307 distinct EDs; the NARA metadata has 1,308 Boston records but lists ED 15-346 twice, in rolls 3489 and 3490, so one Outline is written for it and a note records the repeat), including EDs it cannot resolve, with no ED omitted and no ED duplicated.
2. WHEN an ED has no Boundary_Text Reason_Code from Requirement 1.6 or 1.7 and all of its Sides resolve to at least 3 distinct corners, none of them a `corner_near_miss` corner, THE Outline_Builder SHALL emit an Outline with Quality_Flag `exact`. Two corners are distinct when they are more than 1 meter apart.
3. WHEN an ED has no Boundary_Text Reason_Code from Requirement 1.6 or 1.7, at least one of its Sides cannot be resolved or at least one of its corners is a `corner_near_miss` corner (Requirement 4.12), and at least 3 distinct corners exist, THE Outline_Builder SHALL emit the convex hull of the resolved corners with Quality_Flag `approximate`. The Reason_Code SHALL be the first code recorded for an unresolved Side or a corner in Boundary_Text order, so `corner_near_miss` is the Reason_Code only when no earlier code exists.
4. IF an ED has no Boundary_Text Reason_Code from Requirement 1.6 or 1.7 and fewer than 3 distinct corners exist, THEN THE Outline_Builder SHALL emit the ED with a null geometry and Quality_Flag `unresolved`. The Reason_Code SHALL be the first code from Requirements 1, 4, 5, 6 or 7 recorded for that ED in Boundary_Text order, or `too_few_corners` if no such code was recorded.
5. IF an ED has Boundary_Text with a Reason_Code from Requirement 1.6 or 1.7, THEN THE Outline_Builder SHALL emit the ED with a null geometry, Quality_Flag `unresolved` and that Reason_Code, regardless of how many corners were found for it.
6. IF a polygon built for an `exact` or `approximate` Outline has a first position different from its last position, fewer than 4 positions, a non-finite coordinate, an area under 1 square meter, or a vertex outside the bounding box of its city, THEN THE Outline_Builder SHALL emit the ED with a null geometry, Quality_Flag `unresolved` and the Reason_Code `invalid_geometry`.
7. THE Outline_Builder SHALL attach exactly one Reason_Code to every Outline whose Quality_Flag is `approximate` or `unresolved`, and SHALL attach no Reason_Code to an `exact` Outline.
8. WHEN the Outline_Builder finishes, THE Outline_Builder SHALL count how many of the 18 Boston Fixture_Set addresses have a geocoded location inside an `exact` or `approximate` Outline of their true ED. It SHALL print the count in the build report as "N of 18" together with the identifiers of the addresses not counted, including addresses that failed to geocode.
9. IF the number of EDs in the NARA metadata for Manhattan differs from 2,445 or for Boston differs from 1,307 distinct EDs, THEN THE Outline_Builder SHALL still emit one Outline record per metadata ED, SHALL print the expected and actual counts for that city in the build report, and SHALL finish with a non-zero exit status.

### Requirement 9: Publish the Outline_Dataset

**User Story:** As a runtime developer, I want committed, deterministic, validated GeoJSON, so that the Vercel function ships static data and builds are reproducible.

#### Acceptance Criteria

1. THE Outline_Builder SHALL write `data/outlines/manhattan.geojson` and `data/outlines/boston.geojson`, each a GeoJSON FeatureCollection holding exactly one Feature per ED of its city (2,445 for Manhattan, 1,307 for Boston), with every position written as [longitude, latitude] in decimal degrees (WGS84).
2. THE Outline_Builder SHALL give every Feature these properties:
   - `ed`: the ED ID string.
   - `city`: the city of its file (`manhattan` or `boston`).
   - `quality`: a Quality_Flag.
   - `reason`: a Reason_Code, or null when `quality` is `exact`.
   - `sides`: the ordered street-name strings from the Boundary_Text, or an empty list when the ED has no Sides.
   - `house_number_ranges`: a list of entries, each naming a street and its lowest and highest house number, or an empty list when none.
   - `notes`: a list of text strings, or an empty list when none.

   THE Outline_Builder SHALL give a Feature a Polygon geometry when its `quality` is `exact` or `approximate`, and a null geometry when its `quality` is `unresolved`.
3. THE Outline_Builder SHALL write these top-level metadata members in each city file:
   - the dataset schema version, as a positive integer;
   - the TIGER vintage, as a year (2024 for the current TIGER/Line files);
   - the builder version, as a non-empty string;
   - the ED count for each of the three Quality_Flag values, each equal to the number of Features in that file with that flag (0 when none).
4. THE Outline_Builder SHALL write `data/outlines/build_report.json` containing:
   - the ED count per city and Quality_Flag;
   - the ED count for each Reason_Code listed in the Glossary (0 when none);
   - the street-name misses of Requirement 5.5;
   - the Boston Fixture_Set count of Requirement 8.8, as a number from 0 to 18.

   THE `build_report.json` file SHALL contain no timestamp, absolute path or other run-dependent value.
5. WHEN the Outline_Builder runs twice with identical inputs (the NARA metadata, the TIGER files, the Alias_Table, the Corner_Cache and the builder version) and with network geocoding disabled, THE Outline_Builder SHALL produce byte-identical `manhattan.geojson`, `boston.geojson` and `build_report.json`, each encoded as UTF-8 with LF line endings (idempotence property).
6. THE Outline_Builder SHALL round every coordinate to 6 decimal places before applying the geometry checks of Requirement 8.6, and SHALL order Features ascending by ED ID, comparing the integer before the hyphen first, then the integer after the hyphen, then any remaining characters by code point.
7. THE Outline_Builder SHALL keep each city file at or below 5,000,000 bytes uncompressed.
8. WHEN the Runtime_Resolver starts, THE Runtime_Resolver SHALL read `manhattan.geojson` and `boston.geojson` before it answers its first Resolve_Request, and SHALL use only Features from files whose schema version it supports.
9. IF any output of the Outline_Builder violates Criteria 1 to 4, 6 or 7, THEN THE Outline_Builder SHALL exit with a non-zero code and a message naming the file and the violated criterion, and SHALL leave the previously committed files in `data/outlines/` unchanged.
10. IF a file of the Outline_Dataset is missing, is not valid JSON, or has a schema version that the Runtime_Resolver does not support (including a missing schema version), THEN THE Runtime_Resolver SHALL raise an error naming the file and, when present, the version found, and SHALL use no Feature from that file.

### Requirement 10: Validate requests and decide coverage

**User Story:** As a user, I want to type the city the way I normally write it (or give only a ZIP), and to get a clear answer for addresses outside Manhattan and Boston, so that I am not shown a wrong family or a silent failure.

#### Acceptance Criteria

1. WHEN a Resolve_Request is received, THE Runtime_Resolver SHALL validate that:
   - the address is a string of 1 to 200 characters after trimming leading and trailing whitespace;
   - the address starts with a house number of 1 to 6 digits optionally followed by one letter, and the house number is followed by a street name of at least 2 characters containing at least one letter;
   - the city, when present, is a string of 1 to 100 characters after trimming;
   - the ZIP, when present, is 5 digits, optionally followed by a hyphen and 4 digits;
   - at least one of a non-empty city or a ZIP is present.
2. IF the Resolve_Request fails validation, THEN THE Runtime_Resolver SHALL return Status `invalid_request` with a message naming each failing field, an empty `candidates` list, and no Census_Geocoder request.
3. THE Runtime_Resolver SHALL read the Coverage_Table from a committed JSON file that lists, for each Covered_City, its place-name aliases, the state code sent to the Census_Geocoder, and its ZIP codes as inclusive ranges or single values. The Coverage_Table SHALL contain at least:
   - `manhattan`: state `NY`; aliases `Manhattan`, `New York`, `New York City`, `NYC`, `NY`; ZIPs 10001 to 10282.
   - `boston`: state `MA`; aliases `Boston`, `Allston`, `Brighton`, `Charlestown`, `Dorchester`, `East Boston`, `Hyde Park`, `Jamaica Plain`, `Mattapan`, `Roslindale`, `Roxbury`, `South Boston`, `West Roxbury`, `Back Bay`, `Beacon Hill`, `South End`, `North End`, `West End`, `Mission Hill`, `Fenway`; ZIPs 02108 to 02137, 02163, 02199, 02203, 02210 and 02215.
4. WHEN the Runtime_Resolver compares a city with the Coverage_Table aliases, THE Runtime_Resolver SHALL compare case-insensitively after trimming, removing punctuation and collapsing each run of whitespace to one space, so that `N.Y.C.`, `nyc` and ` NYC ` all match the alias `NYC`. Criteria 15 to 17 add the removal of a Trailing_State before this comparison.
5. WHEN the city of a valid Resolve_Request matches an alias of a Covered_City, THE Runtime_Resolver SHALL take that Covered_City as the coverage decision.
6. WHEN the city of a valid Resolve_Request is absent or matches no alias, and the first 5 digits of its ZIP fall within a ZIP entry of a Covered_City, THE Runtime_Resolver SHALL take that Covered_City as the coverage decision.
7. IF the city matches an alias of one Covered_City and the first 5 digits of the ZIP fall within a ZIP entry of the other Covered_City, THEN THE Runtime_Resolver SHALL return Status `invalid_request` with a message that names both the `city` and `zip` fields and states that they point to different cities, an empty `candidates` list, and no Census_Geocoder request.
8. WHEN the city matches an alias of a Covered_City and the ZIP falls within no ZIP entry of the Coverage_Table, THE Runtime_Resolver SHALL take the Covered_City of the city as the coverage decision and SHALL still pass the ZIP to the Census_Geocoder, so that Requirements 12.6 and 12.8 handle the ZIP.
9. IF neither the city nor the ZIP of a valid Resolve_Request yields a Covered_City (for example `Chicago`, `Detroit`, `Washington`, `Minneapolis` or `Hutchinson` without a covered ZIP), THEN THE Runtime_Resolver SHALL return Status `not_covered` with a message stating that the address is not covered yet and an empty `candidates` list, and SHALL make no Census_Geocoder request.
10. WHEN a valid Resolve_Request yields a Covered_City, THE Runtime_Resolver SHALL make exactly one initial Census_Geocoder request for the address, with the parameters of Requirement 11.1.
11. WHEN a Geocode_Match lies outside the bounding box of every Outline (a point exactly on a bounding-box edge counts as inside), THE Runtime_Resolver SHALL return Status `not_covered` with a message stating that the address is not covered yet and an empty `candidates` list.
12. THE Runtime_Resolver SHALL percent-encode every Resolve_Request value placed in a Census_Geocoder URL, so that a value containing reserved characters (space, `&`, `#`, `?`, `%`, `=`, `/`) or non-ASCII characters is sent as part of a single query parameter value and cannot add, remove or change any other query parameter.
13. THE Runtime_Resolver SHALL return a Resolve_Response whose `status` is exactly one of `confident`, `candidates`, `multi_place`, `not_placed`, `not_covered`, `invalid_request` or `geocoder_unavailable`, and whose `candidates` list is present on every response (an empty list when there are no candidates). **[Amended 25 Nov 2026 (zero-choice lookup)]** `multi_place` replaces `needs_disambiguation` (Requirement 23.6).
14. IF the Coverage_Table file is missing, is not valid JSON, or lacks an entry for either Covered_City, THEN THE Runtime_Resolver SHALL signal a failure to the route handler, SHALL return no Candidates, SHALL NOT return Status `not_covered`, and SHALL make no Census_Geocoder request.
15. WHEN the city of a valid Resolve_Request ends with a Trailing_State, THE Runtime_Resolver SHALL remove the Trailing_State, apply the normalization of criterion 4 to the remaining name, and compare the result with the Coverage_Table aliases, only IF the remaining name matches an alias of a Covered_City and the state code equals the Coverage_Table state of that Covered_City (`NY` for `manhattan`, `MA` for `boston`, compared case-insensitively and ignoring periods). The Runtime_Resolver SHALL then take that Covered_City as the coverage decision of criterion 5. The following cities SHALL yield Covered_City `manhattan`: `New York, NY`, `New York City, NY`, `Manhattan, NY`, `NYC, NY`, `NY, NY`, `N.Y.C., N.Y.`, `new york, ny`; and the following SHALL yield Covered_City `boston`: `Boston, MA`, `Dorchester, ma`, `Jamaica Plain, MA`. A city that matches an alias without a Trailing_State (for example `NYC` or `NY`) SHALL yield the same Covered_City as under criterion 4.
16. IF the city of a valid Resolve_Request ends with a Trailing_State that does not satisfy criterion 15 (the remaining name matches no alias, the remaining name is empty, or the state code differs from the Coverage_Table state of the Covered_City whose alias the remaining name matches), THEN THE Runtime_Resolver SHALL treat the city as matching no alias, so that the Resolve_Request follows criterion 6 (ZIP) and criterion 9. The following cities SHALL NOT yield a Covered_City by themselves: `New York, CA`, `Boston, NY`, `Manhattan, MA`, `Chicago, IL`, `Springfield, MA`, `, NY`.
17. THE Runtime_Resolver SHALL remove only one Trailing_State, only from the end of the city, and only for the alias comparison and the Census_Geocoder city (the city text sent to the Census_Geocoder is the city without an accepted Trailing_State, and the city as typed otherwise). Specifically, THE Runtime_Resolver SHALL NOT remove a state code that is in the middle of the city or that has no preceding comma (`New York NY` matches no alias), and SHALL send the Census_Geocoder the state from the Coverage_Table of the Covered_City of the coverage decision, never a state taken from the Resolve_Request city. WHEN criterion 15 yields a Covered_City and the ZIP falls within a ZIP entry of the other Covered_City, THE Runtime_Resolver SHALL return Status `invalid_request` under criterion 7 (for example `New York, NY` with a Boston ZIP). WHEN criterion 15 yields a Covered_City and the ZIP falls within no ZIP entry, criterion 8 SHALL apply.
18. THE city check (criteria 4 to 5 and 15 to 17, implemented by `normalizeCity` and `coverageDecision` in `app/src/lib/resolver/coverage.ts`) SHALL be covered by automated offline tests, in the resolver unit tests and, where the fixture format allows a city value, in the offline resolver evaluation fixtures, with at least these cases:
    - accepted, expecting `manhattan`: `New York, NY`, `New York City, NY`, `Manhattan, NY`, `NYC`, `NYC, NY`, `NY`, `NY, NY`;
    - accepted, expecting `boston`: `Boston, MA`, `Dorchester, ma`;
    - still not covered (no Covered_City from the city alone): `New York, CA`, `Boston, NY`, `Manhattan, MA`, `Chicago, IL`, `Springfield, MA`, `, NY`, `New York NY`;
    - conflict: `New York, NY` with a Boston ZIP yields Status `invalid_request` and makes no Census_Geocoder request.

    FOR ALL Covered_Cities and all aliases of that Covered_City, appending a Trailing_State equal to the Covered_City state (in any letter case, with or without periods) SHALL yield the same coverage decision as the alias alone, and appending a Trailing_State equal to the state of the other Covered_City SHALL yield no coverage decision from the city.

19. WHEN the city text that criterion 17 sends to the Census_Geocoder equals, after the normalization of criterion 4, a key of the optional `geocoder_names` object of its Covered_City in the Coverage_Table, THE Runtime_Resolver SHALL send the Census place name given there instead, and the geocode cache key SHALL carry that name. Each key of `geocoder_names` SHALL be an alias of the same Covered_City and each value a non-empty string; otherwise the Coverage_Table is invalid (criterion 14). The committed Coverage_Table maps `Manhattan` to `New York`, because the Census_Geocoder finds no match for `74 E 7th St, Manhattan, NY` and finds `74 E 7TH ST, NEW YORK, NY, 10003` for `74 E 7th St, New York, NY` (checked live on 29 Nov 2026, when the first deployment showed every Manhattan search falling to the street-name fallback). `New York City`, `NYC`, `NY` and the Boston aliases (for example `Dorchester`, `Jamaica Plain`) match as written and are not listed. No test or Fixture_Mode wrapper SHALL rewrite geocode cache keys, so that offline runs ask for the key production sends.

### Requirement 11: Geocode with the Census Geocoder

**User Story:** As a user, I want the address geocoded for free, with the side of the street, and checked for wrong-direction matches, so that a nonexistent West-side address is not placed on the East side.

#### Acceptance Criteria

1. WHEN a valid in-scope Resolve_Request is received and its normalized address has no entry in the geocode cache, THE Runtime_Resolver SHALL call the Census_Geocoder geographies address endpoint (`geographies/address` with return type `geographies` and layers including 2020 Census Blocks) from server-side code only, so that one call returns both the Geocode_Matches and the side data of each match. The call SHALL send:
   - the house number and street name of the address;
   - the city as typed (trimmed) when the coverage decision came from a city alias, and no city when the coverage decision came from the ZIP;
   - the Coverage_Table state code of the Covered_City (`NY` or `MA`);
   - the ZIP, when the Resolve_Request gives one.

   THE Runtime_Resolver SHALL use a timeout of 10 s per call and at most 2 attempts, so that the total geocoding time is at most 20 s.
2. WHEN the Census_Geocoder returns Geocode_Matches and the requested address has a pre-direction of E or W, THE Runtime_Resolver SHALL discard every Direction_Flip and SHALL keep every Geocode_Match whose pre-direction equals the requested pre-direction, in the order the Census_Geocoder returned them.
3. WHEN the requested address has no pre-direction, THE Runtime_Resolver SHALL keep Geocode_Matches of every pre-direction.
4. IF the Census_Geocoder times out, returns a non-success HTTP response, or returns an unparseable response on every allowed attempt, THEN THE Runtime_Resolver SHALL return Status `geocoder_unavailable` with an empty candidate list and a message indicating that the geocoder could not be reached, SHALL NOT return Status `not_placed`, and SHALL NOT write the failed response to the geocode cache.
5. WHEN a geocode response for a normalized address is already in the geocode cache, THE Runtime_Resolver SHALL use the cached response and SHALL make 0 Census_Geocoder requests.
6. WHEN the Census_Geocoder returns a parseable response for a normalized address that is not in the geocode cache, THE Runtime_Resolver SHALL write that response, including its side data, to the geocode cache before returning, including a response with 0 Geocode_Matches, so that a repeat lookup makes 0 Census_Geocoder requests.
7. THE Runtime_Resolver SHALL access the geocode cache through an interface that the route handler binds to a free-tier store and that the Evaluation_Harness binds to the Geocode_Cache.
8. FOR ALL addresses, filtering Direction_Flips from a Geocode_Match list and filtering again SHALL return the same list (idempotence property).

### Requirement 12: Disambiguate multiple geocode matches

**User Story:** As a user, I want to be asked which place I mean when an address exists in several places, so that the resolver does not guess between Boston's several Green Streets.

**[Amended 25 Nov 2026 (zero-choice lookup)]** The owner's rule is that the visitor is never asked to choose. Criteria 1, 5 and 8 no longer return `needs_disambiguation`: wherever they did, the Runtime_Resolver applies Requirement 23 instead, which picks one Place from the evidence or returns `multi_place`. Criteria 2 to 4 now describe the internal match list that Requirement 23 groups into Places; the `matches` field is no longer returned. Criteria 6 and 7 are unchanged. The candidate selection of criterion 5 is kept for the single-Place case where one Place holds several Geocode_Matches.

#### Acceptance Criteria

1. WHEN more than one Geocode_Match remains after Requirement 11.2 and Requirement 12.6, and the Geocode_Matches differ in their ED set, THE Runtime_Resolver SHALL return Status `needs_disambiguation` with a `matches` list. The ED set of a Geocode_Match is the set of ED IDs of the Candidates that Requirement 13 finds for its point, before the top-4 cut of Requirement 13.6. Two Geocode_Matches share an ED set only when the two sets hold exactly the same ED IDs.
2. THE Runtime_Resolver SHALL give each entry of the `matches` list a match ID that is unique within the response and the same for the same Geocode_Match on every call, the matched address, the 5-digit ZIP, the latitude and the longitude in decimal degrees to 6 decimal places.
3. THE Runtime_Resolver SHALL order the `matches` list by ascending ZIP, then ascending matched address, then ascending latitude, and SHALL hold at most 10 entries.
4. IF more than 10 Geocode_Matches qualify for the `matches` list, THEN THE Runtime_Resolver SHALL return the first 10 in the order of Requirement 12.3 and SHALL return the total number of qualifying Geocode_Matches in `match_total`.
5. WHEN the Status is `needs_disambiguation`, THE Runtime_Resolver SHALL also return 2 to 4 Candidates computed across all Geocode_Matches, ranked per Requirement 13.5, with Confidence `medium` or `low` per Requirements 15.3 and 15.4, so that the candidate districts remain available to the page finder and the Map_Picker_Fallback. WHEN more than 4 Candidates are found across all Geocode_Matches, THE Runtime_Resolver SHALL return the total count of the whole union in `candidate_total`, and SHALL choose the 4 to return in two steps. First, it SHALL take the best-ranked Candidate (per Requirement 13.5) of each Geocode_Match, counting an ED once when several Geocode_Matches share it, and, if that gives more than 4, keep the 4 best by Requirement 13.5. Second, it SHALL fill any free slots with the remaining Candidates of the union in the order of Requirement 13.5. The returned Candidates SHALL be in the order of Requirement 13.5. This way a Geocode_Match in one neighbourhood with several `exact` districts cannot push every district of another Geocode_Match out of the returned Candidates.
6. WHEN a Resolve_Request supplies a ZIP and at least one Geocode_Match has that ZIP (compared on its first 5 digits), THE Runtime_Resolver SHALL discard every Geocode_Match with a different ZIP before the ED sets of Requirement 12.1 are compared.
7. WHEN more than one Geocode_Match remains and all remaining Geocode_Matches have the same ED set, THE Runtime_Resolver SHALL treat the address as unambiguous, SHALL not return Status `needs_disambiguation`, and SHALL resolve the address using the Geocode_Match whose point has the smallest distance to an Outline of that ED set, with ties broken by the order of Requirement 12.3.
8. IF a ZIP supplied in the Resolve_Request matches no Geocode_Match, THEN THE Runtime_Resolver SHALL return Status `needs_disambiguation` with the unfiltered `matches` list, Candidates per Requirement 12.5, and a message stating that the ZIP matched no result.

### Requirement 13: Point-in-polygon candidate search

**User Story:** As a user, I want the districts that contain my address located quickly, so that I can move to the next step.

#### Acceptance Criteria

1. WHEN a Geocode_Match in scope (inside Manhattan or Boston) is received, THE Runtime_Resolver SHALL find every Outline that contains the point, using a spatial index over the Outline bounding boxes, and SHALL give each such Outline Basis `contains`. A point on an Outline boundary counts as contained.
2. WHERE an Outline has Quality_Flag `exact`, THE Runtime_Resolver SHALL also accept the Outline when the point is outside it and within 20 m (inclusive) of its boundary, with Basis `within_tolerance`.
3. WHERE an Outline has Quality_Flag `approximate`, THE Runtime_Resolver SHALL also accept the Outline when the point is outside it and within 60 m (inclusive) of its boundary, with Basis `within_tolerance`.
4. THE Runtime_Resolver SHALL skip Outlines with Quality_Flag `unresolved` in both point-in-polygon search and `nearby` search, so an `unresolved` Outline never appears as a Candidate.
5. WHEN several Candidates are found, THE Runtime_Resolver SHALL order them by these keys, applied in this sequence:
   1. Quality_Flag `exact` before `approximate`.
   2. Basis `contains` before `within_tolerance`.
   3. Ascending distance in metres to the Outline.
   4. Ascending ED ID, compared as a string.
6. WHEN one or more Candidates are found, THE Runtime_Resolver SHALL return at most 4 Candidates, taken from the top of the order in criterion 5. It SHALL return `candidate_total` equal to the number of Candidates found before truncation (for example 7 when 7 are found and 4 are returned, 2 when 2 are found).
7. IF no Outline contains the point or is within the tolerance of criterion 2 or 3, and at least one non-`unresolved` Outline lies within 400 m (inclusive) of the point, THEN THE Runtime_Resolver SHALL return up to 4 Candidates with Basis `nearby` and Confidence `low`, in ascending distance with ties broken by ascending ED ID, and SHALL set `candidate_total` to the number of Outlines within 400 m.
8. FOR ALL Resolve_Requests, THE Runtime_Resolver SHALL return a byte-identical Resolve_Response when given the same inputs, geocode responses and Outline_Dataset (determinism property).
9. WHEN the point is inside or on the boundary of an Outline, THE Runtime_Resolver SHALL report a distance of exactly 0 m to that Outline (zero-distance property).
10. WHEN a Geocode_Match in scope is received, THE Runtime_Resolver SHALL finish the candidate search within 200 ms for the shipped Outline_Dataset, excluding geocoding time.
11. IF no non-`unresolved` Outline contains the point, is within tolerance of it, or lies within 400 m of it, THEN THE Runtime_Resolver SHALL return zero Candidates with `candidate_total` equal to 0, so the caller can show the "couldn't place this address" message instead of a district.

### Requirement 14: Break boundary-street ties with the side of the street

**User Story:** As a user whose address is on a street that is itself a district boundary, I want the resolver to use the side of the street the house is on, so that I get the one district on that side instead of the districts on both sides.

#### Acceptance Criteria

1. WHEN a Geographies_Response gives, for a Geocode_Match, a 2020 census block whose `INTPTLAT` parses as a decimal number from -90 to 90 inclusive and whose `INTPTLON` parses as a decimal number from -180 to 180 inclusive (a leading `+` sign is allowed), THE Runtime_Resolver SHALL take that interior point as the Side_Point of that Geocode_Match. THE Runtime_Resolver SHALL record with it the `tigerLine` `side` (`L` or `R`) and `tigerLineId`, and SHALL record each of these two values as null when the Geographies_Response omits it.
2. WHEN the point of the Geocode_Match that the Runtime_Resolver resolves (the single remaining Geocode_Match, or the one chosen per Requirement 12.7) yields 2 or more Candidates with Basis `contains` or `within_tolerance` under Requirements 13.1 to 13.3, and its Side_Point lies inside or on the boundary of the Outline of exactly one of those Candidates, THE Runtime_Resolver SHALL do all of the following:
   - rank that Candidate first;
   - keep the other Candidates in the order of Requirement 13.5;
   - apply this ranking before the top-4 cut of Requirement 13.6;
   - set `tie_break` to `side_point`.
3. WHEN criterion 2 ranks a Candidate first, the Quality_Flag of that Candidate is `exact`, and the great-circle distance between the Side_Point and the Geocode_Match point is at most 150 m (inclusive), THE Runtime_Resolver SHALL mark that Candidate as the side-point choice, which Requirement 15.1 treats as the single containing `exact` Outline.
4. IF all of the following hold for the resolved Geocode_Match:
   - its point lies inside or on the boundary of a non-`unresolved` Outline A;
   - its point is farther than the tolerance of Requirements 13.2 and 13.3 from the boundary of every other non-`unresolved` Outline;
   - its Side_Point lies outside A and inside or on the boundary of exactly one other non-`unresolved` Outline B,

   THEN THE Runtime_Resolver SHALL do all of the following:
   - keep A as the first Candidate;
   - add B as the second Candidate with Basis `nearby` and Confidence `low`, which fills the second Candidate of Requirement 15.6 so no further Outline is added;
   - count B in `candidate_total`;
   - set `tie_break` to `side_point_conflict`;
   - return Status `candidates`, never `confident`.
5. IF the resolved Geocode_Match has no Side_Point under criterion 1, or its point yields fewer than 2 Candidates with Basis `contains` or `within_tolerance` and criterion 4 does not apply, or its Side_Point lies inside none or more than one of the Outlines of the Candidates of criterion 2, THEN THE Runtime_Resolver SHALL do all of the following:
   - apply no side-point tie-break;
   - rank Candidates per Requirement 13.5;
   - mark no side-point choice;
   - set `tie_break` to `none`.
6. FOR ALL Resolve_Requests, THE Runtime_Resolver SHALL find the same set of Candidate ED IDs (before the top-4 cut of Requirement 13.6) with and without the side-point tie-break, except for the Candidate that criterion 4 adds (permutation property). WHEN `tie_break` is `none`, THE Runtime_Resolver SHALL return the same `status`, `candidates` and `candidate_total` that it returns when the Geographies_Response holds no census block (no-op property).
7. THE Runtime_Resolver SHALL return the following in every Resolve_Response:
   - `side_point`: **[Amended 25 Nov 2026 (zero-choice lookup)]** when the Status is not `multi_place` and the resolved Geocode_Match has a Side_Point, its latitude and longitude in decimal degrees rounded to 6 decimal places, together with the `tigerLine` `side` and `tigerLineId` recorded under criterion 1. Otherwise null.
   - `tie_break`: the value set by criterion 2, 4 or 5. When the Status is `multi_place` (each Place carries its own `tie_break`, Requirement 23.5), or the response is not based on a Geocode_Match, the value is `none`.
8. IF criterion 2 ranks a Candidate first and that Candidate has Quality_Flag `approximate`, or the great-circle distance between the Side_Point and the Geocode_Match point exceeds 150 m, THEN THE Runtime_Resolver SHALL keep that Candidate first with `tie_break` set to `side_point`, SHALL mark no side-point choice, and SHALL assign Status and Confidence per Requirements 15.3 to 15.5.

### Requirement 15: Confidence and the confident-answer rule

**User Story:** As a user, I want a single answer only when the evidence supports it, so that I am never shown a wrong family with confidence.

#### Acceptance Criteria

1. IF the Geocode_Matches are unambiguous per Requirement 12.7, Requirement 14.4 does not apply, and either of the following holds:
   - exactly one Candidate exists, its Quality_Flag is `exact`, its Basis is `contains`, and no other Outline of any Quality_Flag is within the tolerance of Requirements 13.2 and 13.3 of the geocoded point; or
   - Requirement 14.3 marks a Candidate as the side-point choice,

   THEN THE Runtime_Resolver SHALL return Status `confident` with that Candidate as the single Candidate. IF none of these conditions holds, THEN THE Runtime_Resolver SHALL NOT return Status `confident`.
2. THE Runtime_Resolver SHALL give a Candidate Confidence `high` only in a response with Status `confident`, and SHALL give no Candidate Confidence `high` in a response with any other Status.
3. IF a Candidate has Quality_Flag `exact` and Basis `contains` or `within_tolerance`, and the response Status is not `confident`, THEN THE Runtime_Resolver SHALL give that Candidate Confidence `medium`.
4. IF a Candidate has Quality_Flag `approximate`, or Basis `nearby`, or Basis `street_name`, THEN THE Runtime_Resolver SHALL give that Candidate Confidence `low`.
5. WHEN at least 1 Candidate exists, Status is not `confident`, and Requirement 23 does not call for Status `multi_place`, THE Runtime_Resolver SHALL return Status `candidates` with 2 to 4 Candidates. IF more than 4 Candidates exist, THEN THE Runtime_Resolver SHALL return the 4 with the highest Confidence. WHEN Requirement 23 calls for Status `multi_place`, THE Runtime_Resolver SHALL return that Status instead of `candidates`. **[Amended 25 Nov 2026 (zero-choice lookup)]**
6. WHEN exactly one Candidate exists and Status is not `confident`, and at least one other Outline exists in the same city, THE Runtime_Resolver SHALL add the other Outline with the smallest distance from the geocoded point to its boundary as a second Candidate with Basis `nearby` and Confidence `low`, so that the page finder and the Map_Picker_Fallback have at least 2 districts.
7. IF no Candidate can be produced, THEN THE Runtime_Resolver SHALL return Status `not_placed`, an empty `candidates` list, and a message stating that the address could not be placed. THE Runtime_Resolver SHALL NOT name any district in this response. **[Amended 25 Nov 2026 (zero-choice lookup)]** Requirement 26 lists the only cases that still reach this criterion and their messages.
8. THE Runtime_Resolver SHALL ensure that every Resolve_Response with Status `confident` holds exactly one Candidate in its `candidates` list (invariant property).
9. IF exactly one Candidate exists, Status is not `confident`, and no other Outline exists in the same city, THEN THE Runtime_Resolver SHALL return Status `candidates` with that single Candidate and SHALL NOT invent a second Candidate.

### Requirement 16: Resolve addresses that no longer exist

**User Story:** As a user searching for a demolished address, I want the 1950 district still found, so that erased blocks can be explored.

#### Acceptance Criteria

1. WHEN the address is on a Manhattan numbered street and the Census_Geocoder responds successfully with no Geocode_Match after Direction_Flip rejection, THE Runtime_Resolver SHALL treat the address as a Vanished_Address and SHALL apply the Block_Rule.
2. THE Runtime_Resolver SHALL read the Block_Rule from a committed data file that maps, per street side (E or W) and street-number range, an inclusive house-number range to the pair of bounding avenues.
3. WHEN the Block_Rule yields a block, THE Runtime_Resolver SHALL select every Outline that intersects the street segment between the two bounding avenues and SHALL set Basis `block_rule` on each resulting Candidate. **[Amended in task 13.2]** THE Runtime_Resolver SHALL also select every district with the Quality_Flag `unresolved` (it has no Outline, so it cannot intersect the segment) whose Sides name the requested street and which carries a House_Number_Range on that street that admits the house number, and SHALL set Basis `block_rule` on it. THE Runtime_Resolver SHALL NOT select an `unresolved` district that has no House_Number_Range on the street, whose range excludes the house number, or that names the street only in a different direction.
4. WHEN the Block_Rule yields a block and a selected Outline carries a House_Number_Range on the same street, THE Runtime_Resolver SHALL order Candidates as follows: first those whose House_Number_Range admits the house number, then those with no House_Number_Range, then those whose House_Number_Range excludes the house number. THE Runtime_Resolver SHALL mark each Candidate whose House_Number_Range excludes the house number with the note `range_conflict`. **[Amended in task 13.2]** An `unresolved` district selected under criterion 3 always has a range that admits the house number, so it belongs to the first group.
5. WHEN a Vanished_Address resolves to exactly one `exact` Outline that intersects the block segment, no `unresolved` district was selected under criterion 3, and no Candidate has a `range_conflict`, THE Runtime_Resolver SHALL return Status `confident` with that Outline as the single Candidate. **[Amended in task 13.2]** An `unresolved` district is never the single Candidate of a `confident` answer, and one selected next to an `exact` Outline keeps the answer at `candidates` (a confident wrong answer is worse than an honest miss).
6. WHEN a Vanished_Address resolves to at least one Candidate and criterion 5 does not apply, THE Runtime_Resolver SHALL return Status `candidates` containing the first 4 Candidates in the order of criterion 4. Each Candidate SHALL have Confidence `low` if it has a `range_conflict` and Confidence `medium` otherwise.
7. WHEN the address is a Vanished_Address, THE Runtime_Resolver SHALL set `address_exists_today` to false, regardless of the returned Status. THE Runtime_Resolver SHALL return a message that states both that the address no longer exists and that the district is inferred from the block position.
8. IF the Block_Rule data file is missing or cannot be parsed, or has no entry covering the street and house number, or the block it yields intersects no Outline, THEN THE Runtime_Resolver SHALL continue with the street-position search of Requirement 25 (and, when that yields nothing, the street-name fallback of Requirement 17), SHALL keep `address_exists_today` false, and SHALL keep the message of criterion 7. **[Amended 25 Nov 2026 (zero-choice lookup)]**
9. WHEN the Evaluation_Harness runs, THE Evaluation_Harness SHALL report, for every Manhattan Fixture_Set address that geocodes today on a numbered street and has a Block_Rule entry, whether the Block_Rule block contains the geocoded point. The report SHALL include the count of agreeing addresses, the count of evaluated addresses, the agreement rate as a percentage, the id of each disagreeing address, and the count of addresses excluded for having no Block_Rule entry.

### Requirement 17: Street-name fallback for unplaced addresses

**User Story:** As a user searching for an address on a vanished street, I want the districts that name that street, so that the page finder can scan them instead of my search ending at a dead end.

#### Acceptance Criteria

1. **[Amended 25 Nov 2026 (zero-choice lookup)]** The street-name fallback now runs only when Requirement 25 produced no Candidates. WHEN an in-scope address has no Geocode_Match and Requirement 16 produced no Candidates, THE Runtime_Resolver SHALL select every Outline whose `sides` property contains a street Side with a Street_Key equal to the Street_Key of the requested street in direction, core name and street type, and SHALL set Basis `street_name` on each resulting Candidate. **[Amended in task 13.4]** Direction and core name must be equal. Street type must be equal, except that a Side with no street type, or a request with no street type, matches any type: the 1950 Side names mostly carry none (`W. 103rd`, `Cambridge`), so equal types alone would never match `W 103rd St` or `Cambridge St`. The nearest other district added by criterion 5 is not selected by name, so its Basis is `nearby`.
2. WHEN the street-name fallback selects 0 districts, THE Runtime_Resolver SHALL return Status `not_placed`, no Candidates, and the message of Requirement 26.2 or 26.3. **[Amended 25 Nov 2026 (zero-choice lookup)]**
3. **[Amended 25 Nov 2026 (zero-choice lookup)]** (replaces the earlier `not_placed` "matches too many districts" outcome, which is retired) WHEN the street-name fallback selects more than 4 districts, THE Runtime_Resolver SHALL return Status `candidates` with 4 of them, each with Confidence `low` and Basis `street_name`, chosen in this order: districts with a House_Number_Range on the street that admits the house number, then districts with no House_Number_Range on the street, each group in ascending ED ID order. THE Runtime_Resolver SHALL leave out districts whose House_Number_Range on the street excludes the house number, SHALL set `candidate_total` to the number of selected districts, and SHALL set `address_exists_today` to false. IF every selected district has a House_Number_Range that excludes the house number, THEN THE Runtime_Resolver SHALL return Status `not_placed` with the message of Requirement 26.3.
4. WHEN the street-name fallback selects 2 to 4 districts, THE Runtime_Resolver SHALL return Status `candidates` with every selected district as a Candidate in ascending ED ID order, each with Confidence `low`, and SHALL set `address_exists_today` to false.
5. WHEN the street-name fallback selects exactly one district, THE Runtime_Resolver SHALL return Status `candidates` with two Candidates, each with Confidence `low`: the selected district and the nearest other district chosen per Requirement 15.6, and SHALL set `address_exists_today` to false.
6. WHEN the street-name fallback selects Outlines, THE Runtime_Resolver SHALL include Outlines with Quality_Flag `unresolved` in the selection, SHALL count them toward the thresholds in criteria 2 to 5, and SHALL return their Candidates without a distance value.

### Requirement 18: Candidate content for page scan and map-picker backup

**User Story:** As a user, I want 2 to 4 candidate districts returned with enough detail for the page finder to scan their pages, and for me to choose on the 1950 map if that scan finds nothing, so that an uncertain district still leads to the right census page.

#### Acceptance Criteria

1. WHEN the Status is `candidates` or `multi_place` **[Amended 25 Nov 2026 (zero-choice lookup)]**, THE Runtime_Resolver SHALL return for each Candidate the ED ID, the Quality_Flag, the Reason_Code (null when the Quality_Flag is `exact`), the Basis, the Confidence, the distance to the Outline in metres rounded to the nearest whole metre (0 when the Basis is `contains`, null when the Quality_Flag is `unresolved`), and the `sides` street names of the ED as an ordered list that follows the order of the street names in the NARA boundary description (empty list when that description names no street).
2. WHEN the Status is `candidates`, THE Runtime_Resolver SHALL return the geocoded latitude and longitude of the query. For a Vanished_Address it SHALL instead return the latitude and longitude of both end points of the inferred block segment. IF neither a geocoded point nor an inferred block segment exists, THEN THE Runtime_Resolver SHALL return a null map position and still return the Candidates.
3. WHEN a Candidate has an Outline, THE Runtime_Resolver SHALL return the Outline geometry in the Resolve_Response, simplified so that it remains a valid, non-self-intersecting polygon. The serialized Resolve_Response for 4 Candidates, each with an Outline, SHALL be at most 50 KB (51,200 bytes) before transport compression.
4. THE Runtime_Resolver SHALL return no person names, ages, occupations or race values in any field of any Resolve_Response, including `message` and `matches`.
5. WHEN the Status is `candidates`, THE Runtime_Resolver SHALL return between 2 and 4 Candidates. **[Amended 25 Nov 2026 (zero-choice lookup)]** For `multi_place`, the per-Place and total bounds of Requirement 23.5 apply instead, and the top-level `candidates` list is in Scan_Order. Candidates with Basis `street_position` are ordered per Requirement 25.4. They SHALL be ordered by Confidence (`high`, then `medium`, then `low`) and, within the same Confidence, by ascending distance to the Outline, with null distances last, except where Requirement 14.2, 14.4 or 16.4 fixes the Candidate order, in which case THE Runtime_Resolver SHALL keep the order fixed by that criterion.
6. WHEN a Candidate has the Quality_Flag `unresolved`, THE Runtime_Resolver SHALL return a null Outline geometry for that Candidate and SHALL still return its ED ID and `sides`.

### Requirement 19: Runtime constraints

**User Story:** As the solo builder, I want the runtime to stay on free services and within the 60-second limit, so that the hackathon entry costs nothing and does not time out.

#### Acceptance Criteria

1. THE Runtime_Resolver SHALL make zero Anthropic API calls and zero OpenStreetMap Overpass requests during any resolve call.
2. THE Runtime_Resolver SHALL read at runtime only the Outline_Dataset, the committed Block_Rule data file, the committed Coverage_Table, **[Amended 25 Nov 2026 (zero-choice lookup)]** the committed Place_Table, Street_Place_Index and Street_Line_Index, the geocode cache of Requirement 11.7 and responses from the Census_Geocoder, and SHALL read or call no other data source.
3. WHEN the Outline_Dataset is first requested in a function instance, THE Runtime_Resolver SHALL load and index it exactly once, and SHALL serve all later requests in the same instance from the already-indexed copy with zero further reads of the dataset file.
4. IF the geocode response for the normalized address is in the geocode cache, THEN THE Runtime_Resolver SHALL return the Resolve_Response within 2 s of receiving the Resolve_Request, including the Outline_Dataset load when the instance is cold.
5. WHILE the Outline_Dataset is loaded and indexed, THE Runtime_Resolver SHALL complete point-in-polygon search and Candidate ranking for a single point within 100 ms.
6. THE Runtime_Resolver SHALL return a Resolve_Response within 30 s of receiving the Resolve_Request in every case, including the case where both Census_Geocoder attempts of Requirement 11.1 time out at 10 s each.
7. THE Runtime_Resolver SHALL run on the Node runtime on Vercel Hobby.
8. THE Runtime_Resolver SHALL fit the Outline_Dataset, the Block_Rule data file and the Coverage_Table inside the deployment bundle of one route handler, within the Vercel Hobby function size limit of 250 MB uncompressed.
9. THE Runtime_Resolver SHALL read no secret or environment variable, and SHALL include no secret in any Resolve_Response or client-visible output, with any credential for the free-tier store held only by the route handler binding of Requirement 11.7.
10. IF the Outline_Dataset cannot be loaded or parsed, THEN THE Runtime_Resolver SHALL signal a failure to the route handler, SHALL return no Candidates, SHALL NOT return Status `not_placed` or `not_covered`, and SHALL retry the load on the next request instead of retaining the failed state.

### Requirement 20: Evaluation harness

**User Story:** As the solo builder, I want a free offline regression run over all 64 fixture addresses, so that a hook can run it after every change.

#### Acceptance Criteria

1. WHEN the harness command is run, THE Evaluation_Harness SHALL run all 64 Fixture_Set addresses (29 from `resolver_addresses_round1.json` and 35 from `resolver_addresses_nyc_boston.json`) through the Runtime_Resolver using the committed Outline_Dataset and the Geocode_Cache. IF any outbound network connection is attempted during the run, THEN THE Evaluation_Harness SHALL fail the run with a non-zero exit code and name the address that triggered it.
2. IF an address of the Fixture_Set is missing from the Geocode_Cache, or its cached entry is not a Geographies_Response, THEN THE Evaluation_Harness SHALL report the address as `not_cached`, count it as a miss (for the 35 in-scope addresses) or as an out-of-scope verification failure (for the 29 out-of-scope addresses), continue with the remaining addresses, and exit with a non-zero code.
3. WHEN the true ED of an in-scope address is present in the `candidates` list returned by the Runtime_Resolver, THE Evaluation_Harness SHALL count that address as a hit. Otherwise it SHALL count the address as a miss.
4. THE Evaluation_Harness SHALL report, separately for Manhattan (17 addresses) and Boston (18 addresses):
   - hits and total;
   - the number of addresses with Status `confident`, and how many of those are hits;
   - `confident` answers that name a wrong ED;
   - the number of addresses whose `tie_break` is `side_point`, the number whose `tie_break` is `side_point_conflict`, and how many `side_point` addresses reached Status `confident`;
   - hits whose `candidates` list has 4 or fewer Candidates;
   - for each miss, the Reason_Code of the true ED Outline (or `no_outline` if the Outline_Dataset has no outline for the true ED).
5. THE Evaluation_Harness SHALL treat the 29 addresses of `resolver_addresses_round1.json` as out-of-scope. For each of them it SHALL verify that the Runtime_Resolver returns Status `not_covered` and no `confident` result. It SHALL count each address that does not meet both conditions as an out-of-scope failure and exit with a non-zero code.
6. WHEN a run finishes, THE Evaluation_Harness SHALL write the per-address and per-city results to `tests/results/`, replacing the results of the previous run, and SHALL print a summary table with one row per city and one row for the out-of-scope group to standard output. IF the results cannot be written, THEN THE Evaluation_Harness SHALL still print the summary table and exit with a non-zero code.
7. THE Evaluation_Harness SHALL complete a full run of all 64 addresses within 60 s on the developer machine, with a populated Geocode_Cache.
8. WHEN the harness command is run, THE Evaluation_Harness SHALL exit with code 0 if and only if all of the following hold:
   - all floors of Requirement 21 pass;
   - no address is `not_cached`;
   - there are no out-of-scope failures;
   - the Fixture_Set hash check passes.

   Otherwise it SHALL exit with a non-zero code and print the name of each failed check, so that a Kiro hook can run it.
9. THE Evaluation_Harness SHALL read the Fixture_Set files without modifying them. IF the content hash of a Fixture_Set file differs from the hash committed with the Baseline, THEN THE Evaluation_Harness SHALL stop before running any address, print the file name, and exit with a non-zero code. The committed hash SHALL change only through an explicit update action by the user.
10. IF the Runtime_Resolver raises an error or exceeds 10 s for one address, THEN THE Evaluation_Harness SHALL record that address as `error` (counted as a miss for in-scope addresses, or as an out-of-scope failure for out-of-scope addresses), continue with the remaining addresses, and exit with a non-zero code.
11. IF the Outline_Dataset cannot be loaded or contains no outlines, THEN THE Evaluation_Harness SHALL run no addresses, print an error naming the dataset problem, and exit with a non-zero code.
12. WHEN the Geocode_Refresh_Command is run explicitly, THE Geocode_Refresh_Command SHALL send one Census_Geocoder geographies request per Fixture_Set address (64 in total), using the request parameters of Requirement 11.1 with the city and state written in the fixture, and SHALL write each parseable Geographies_Response to the Geocode_Cache, replacing the previous entry for that address.
13. IF a Geocode_Refresh_Command request fails after 2 attempts of 10 s each or returns an unparseable response, THEN THE Geocode_Refresh_Command SHALL keep the existing Geocode_Cache entry for that address, continue with the remaining addresses, list each failed address, and exit with a non-zero code.
14. THE Geocode_Refresh_Command SHALL be the only Evaluation_Harness command that makes network requests, SHALL run only when invoked explicitly by the user, and SHALL be invoked by neither the harness command nor the offline test suite.

### Requirement 21: Accuracy floors and baselines

**User Story:** As the solo builder, I want accuracy floors that fail the build on regression, so that the resolver never silently gets worse.

#### Acceptance Criteria

1. IF the Evaluation_Harness counts fewer than 15 Manhattan hits among the 17 Manhattan addresses in the Fixture_Set, where a hit is an address whose true ED appears among the ED candidates the resolver returned, THEN THE Evaluation_Harness SHALL fail the run.
2. IF the Evaluation_Harness counts fewer than 7 Boston hits among the 18 Boston addresses in the Fixture_Set, THEN THE Evaluation_Harness SHALL fail the run.
3. WHEN the Evaluation_Harness finishes a run, THE Evaluation_Harness SHALL report the Boston target as met if it counted at least 13 Boston hits of 18, and SHALL report the Boston target as not met if it counted fewer than 13. A "not met" report SHALL NOT by itself fail the run.
4. IF any answer marked `confident` in the Fixture_Set names an ED other than the true ED, THEN THE Evaluation_Harness SHALL fail the run, regardless of the Manhattan and Boston hit counts.
5. IF an address that was a hit in the committed Baseline is a miss in the current run, THEN THE Evaluation_Harness SHALL fail the run, even when the Manhattan and Boston hit counts meet their floors.
6. IF the committed Baseline is missing or cannot be parsed, THEN THE Evaluation_Harness SHALL fail the run, SHALL NOT create or overwrite a Baseline, and SHALL report that the Baseline is unavailable.
7. WHEN the Evaluation_Harness is invoked with the explicit update option, THE Evaluation_Harness SHALL overwrite the committed Baseline with the results of that run. In every other invocation THE Evaluation_Harness SHALL leave the Baseline file unchanged.
8. WHEN the Evaluation_Harness finishes a run, THE Evaluation_Harness SHALL report the Vanished_Address fixtures `man10` (118 W 103rd St) and `man19` (233 E 100th St) in a section separate from the Manhattan and Boston hit counts. For each of the two, THE Evaluation_Harness SHALL state "yes" or "no" for whether the true ED appears among its candidates. These two addresses SHALL be counted among the 17 Manhattan addresses, and a miss on either SHALL NOT by itself fail the run.
9. WHEN a run fails, THE Evaluation_Harness SHALL exit with a non-zero status and SHALL list each failed check (floor, wrong `confident` answer, or Baseline regression) together with the fixture ids that caused it.
10. THE Evaluation_Harness SHALL produce identical per-address hit/miss results and identical hit counts across repeated runs that use the same Fixture_Set, the same district outlines, and the same cached geocoder responses.

### Requirement 22: Place labels for same-named streets

**[Added 25 Nov 2026 (zero-choice lookup)]**

**User Story:** As a visitor typing `Washington St, Boston`, I want each same-named street labelled with its neighbourhood, so that the suggestions can show `Washington St · Dorchester` and `Washington St · Brighton` and the resolver can tell them apart.

#### Acceptance Criteria

1. THE Outline_Builder SHALL compute the Street_Clusters of every Street_Key of the TIGER_Network street edges of each Covered_City with the 1,000 m single-linkage rule of Requirement 6.1, and SHALL give each Street_Cluster its Place_ID.
2. THE Outline_Builder SHALL give each Street_Cluster the Place_Label that the Place_Table assigns to its dominant ZIP. The dominant ZIP is the ZIP with the greatest total edge length in the cluster, where each edge adds half its length to its `ZIPL` value and half to its `ZIPR` value, ties broken by ascending ZIP.
3. IF two Street_Clusters of the same Street_Key in the same city receive the same Place_Label, THEN THE Outline_Builder SHALL append ` (<dominant ZIP>)` to each of those labels, and IF the labels are still equal, THEN THE Outline_Builder SHALL append ` (<n>)` with the cluster rank of the Place_ID instead, so that every Place_Label is unique within its Street_Key.
4. IF no edge of a Street_Cluster has a ZIP listed in the Place_Table, THEN THE Outline_Builder SHALL use the city display name (`Manhattan` or `Boston`) as the Place_Label, apply criterion 3, and list the Street_Key and the unlisted ZIPs in the build report.
5. THE Outline_Builder SHALL write the Street_Place_Index with one entry per Covered_City and street display name, holding every Place of that street sorted by Place_ID, each with its Place_ID, Place_Label and its ZIPs in ascending order. A street with one Place SHALL still have its entry and label.
6. THE Outline_Builder SHALL write the Street_Line_Index with, for each Street_Cluster, its edge geometry simplified with a 5 m tolerance and its House_Number_Anchors per Requirement 24.1.
7. WHEN the Outline_Builder is run twice on the same inputs, THE Outline_Builder SHALL write byte-identical Street_Place_Index and Street_Line_Index files (determinism property).
8. THE Outline_Builder SHALL keep each city's Street_Place_Index at or below 1 MB and each city's Street_Line_Index at or below 10 MB, and SHALL fail the output check of Requirement 9.9 when a file exceeds its limit.
9. FOR ALL Street_Place_Index files written by the Outline_Builder, parsing the file, printing it with the builder's serializer, and parsing it again SHALL give an equal value (round-trip property).
10. WHEN the Runtime_Resolver returns Status `confident` or `candidates` from a Geocode_Match or a Position_Estimate, THE Runtime_Resolver SHALL return the Place_ID and Place_Label of the Place used in a `place` field, and SHALL return a null `place` when no Place applies.

### Requirement 23: Choose the place without asking the visitor

**[Added 25 Nov 2026 (zero-choice lookup)]** Replaces the `needs_disambiguation` outcome of Requirement 12.

**User Story:** As a visitor, I want to type an address and get one lookup, even when the street name exists in several neighbourhoods, so that I am never asked to pick a place or a district.

#### Acceptance Criteria

1. WHEN a Resolve_Request has a Place_ID that the Street_Place_Index lists for the requested street in the decided Covered_City, THE Runtime_Resolver SHALL keep only the Geocode_Matches that belong to that Place and SHALL resolve the address as a single Place. IF no Geocode_Match belongs to that Place, THEN THE Runtime_Resolver SHALL treat the address as an Erased_Address on that Place's Street_Cluster only (Requirement 25).
2. IF a Resolve_Request has a Place_ID that is a string of 1 to 120 printable ASCII characters and is not listed for the requested street in the decided Covered_City, THEN THE Runtime_Resolver SHALL ignore the Place_ID and resolve the address as typed. IF the Place_ID is not such a string, THEN THE Runtime_Resolver SHALL return Status `invalid_request` naming the field `place`.
3. WHEN a Resolve_Request has no usable Place_ID and more than one Geocode_Match remains after Requirements 11.2 and 12.6, THE Runtime_Resolver SHALL group the Geocode_Matches by Place and SHALL then narrow the Places in this order, stopping as soon as one Place remains:
   1. keep the Places whose Place_Label equals the city of the request after the normalization of Requirement 10.4 and the Trailing_State removal of Requirement 10.15 (for example `Dorchester`), when at least one Place does;
   2. treat the Places as one when all their Geocode_Matches have the same ED set, per Requirement 12.7.

   A Geocode_Match farther than 150 m from every Street_Cluster of the requested Street_Key forms its own Place, with Place_ID `<city>:zip:<ZIP>` and the Place_Table label of its ZIP.
4. WHEN 2 or more Places remain after criterion 3, THE Runtime_Resolver SHALL order them in Scan_Order by the position of each Place's first Geocode_Match in the Census_Geocoder's returned order after Requirement 11.2, ascending, with ties broken by ascending Place_ID.
5. WHEN 2 or more Places remain after criterion 3, THE Runtime_Resolver SHALL return Status `multi_place` with:
   - a `places` list of the first 3 Places in Scan_Order, and `place_total` equal to the number of remaining Places;
   - for each Place, its Place_ID, Place_Label, ZIP, matched address, point, `side_point`, `tie_break`, and a `place_status` of `confident` or `candidates` computed by Requirements 13 to 15 from that Place's Geocode_Matches alone;
   - a top-level `candidates` list of at most 6 distinct EDs, chosen by first taking, for each listed Place in Scan_Order, its first Candidate that is not already in the list, then filling the free slots Place by Place in Scan_Order with each Place's remaining Candidates in its own order, counting an ED once at its first occurrence; the list SHALL be in Scan_Order;
   - for each Place, the subset of the top-level `candidates` that came from that Place, in its own order. A listed Place whose Candidates are all already in the list from earlier Places SHALL be dropped from `places` and still counted in `place_total`, so that every Place in `places` has at least 1 Candidate;
   - Confidence `medium` or `low` on every Candidate, with `medium` only where Requirement 15.3 gives it.
6. THE Runtime_Resolver SHALL return no Status `needs_disambiguation` and no `matches` field in any Resolve_Response, whether the caller is the Search_Flow, the showcases, the Evaluation_Harness or any other caller.
7. WHEN the Status is `multi_place`, THE Runtime_Resolver SHALL return the message "This street name exists in more than one neighbourhood. We'll check the census pages of each in turn." and, when the request ZIP matched no Geocode_Match (Requirement 12.8), SHALL append " The ZIP you gave matched none of them."
8. IF a ZIP supplied in the Resolve_Request matches no Geocode_Match, THEN THE Runtime_Resolver SHALL keep all Geocode_Matches and SHALL continue with criterion 3.
9. THE Runtime_Resolver SHALL form Places only from Geocode_Matches that survive the Direction_Flip rejection of Requirement 11.2, so that a Direction_Flip never appears as a Place or contributes a Candidate.
10. WHEN an Erased_Address is on a Street_Key with 2 or more Street_Clusters and the request has no usable Place_ID, THE Runtime_Resolver SHALL apply Requirement 25 to each Street_Cluster, SHALL narrow the resulting Places with criterion 3.1, and SHALL order the Places that have at least 1 Candidate in Scan_Order by: a bracketed Position_Estimate before a clamped one, then ascending Place_ID. WHEN 2 or more such Places remain, THE Runtime_Resolver SHALL return Status `multi_place` per criterion 5; WHEN 1 remains, THE Runtime_Resolver SHALL return that Place's result.

### Requirement 24: Estimate a house number's position on its street

**[Added 25 Nov 2026 (zero-choice lookup)]**

**User Story:** As a visitor searching for an address that was demolished, I want the resolver to estimate where that house number stood on the street, so that the districts nearest it are scanned first.

#### Acceptance Criteria

1. THE Outline_Builder SHALL record the House_Number_Anchors of each Street_Cluster from these sources:
   - each TIGER_Network edge of the cluster with a numeric address range: its `LFROMADD` and `RFROMADD` at the edge's start node and its `LTOADD` and `RTOADD` at its end node, using only values made of 1 to 6 digits;
   - for a Manhattan numbered street, each Block_Rule block whose intersection of the street and the block's first avenue is in the Block_Rule `intersections`, as the block's first house number at that intersection point;
   - each Split_Point corner in the Corner_Cache whose street has the cluster's Street_Key and whose point lies within 150 m of the cluster, as the Split_Point's house number at that point.
2. WHEN two House_Number_Anchors of a Street_Cluster have the same house number, THE Outline_Builder SHALL keep one, preferring a Split_Point corner, then a Block_Rule intersection, then a TIGER_Network address range, and then the smaller longitude.
3. WHEN the Street_Cluster has an anchor with a house number at or below the requested house number and an anchor with a house number at or above the requested house number, THE Runtime_Resolver SHALL take the nearest such anchors `a` (greatest number not above) and `b` (smallest number not below) and SHALL set the Position_Estimate to the point at fraction (h − a.n) / (b.n − a.n) along the straight segment from `a` to `b` (the point of `a` when `a.n` equals `b.n`), marked `bracketed`.
4. WHEN all anchors of the Street_Cluster are below, or all are above, the requested house number, THE Runtime_Resolver SHALL set the Position_Estimate to the point of the anchor whose house number is nearest, marked `clamped`.
5. IF the Street_Cluster has no House_Number_Anchor, THEN THE Runtime_Resolver SHALL produce no Position_Estimate for it.
6. THE Runtime_Resolver SHALL use the digits of the house number as written (`118A` → 118) and SHALL ignore odd and even parity when estimating a position.
7. FOR ALL Street_Clusters and house numbers equal to the house number of an anchor, THE Runtime_Resolver SHALL return that anchor's point as the Position_Estimate (anchor property).
8. FOR ALL house numbers `h1 ≤ h2` bracketed by the same anchors `a` and `b`, THE Runtime_Resolver SHALL place the Position_Estimate of `h2` at a distance from `a` greater than or equal to that of `h1` (monotonicity property).

### Requirement 25: Erased addresses never dead-end

**[Added 25 Nov 2026 (zero-choice lookup)]**

**User Story:** As a visitor searching for an address on a block cleared for Lincoln Center or the West End project, I want the districts that street ran through near my house number, so that the page finder can scan them instead of my search ending at "we couldn't place this address".

#### Acceptance Criteria

1. WHEN an address is an Erased_Address, Requirement 16 produced no Candidates, and a Street_Cluster of the requested Street_Key (after the Alias_Table) has a Position_Estimate, THE Runtime_Resolver SHALL select, with Basis `street_position`, every non-`unresolved` Outline whose boundary or interior lies within 300 m of the Position_Estimate and that either meets the Street_Cluster geometry within 300 m of the Position_Estimate (crossing it, or within the tolerance of Requirements 13.2 and 13.3) or has a `sides` Street_Key equal to the requested street per Requirement 17.1.
2. WHEN criterion 1 selects an Outline set, THE Runtime_Resolver SHALL also select, with Basis `street_position`, every `unresolved` district whose `sides` name the requested street and whose House_Number_Range on that street admits the house number.
3. IF criteria 1 and 2 select nothing within 300 m, THEN THE Runtime_Resolver SHALL repeat them once with 600 m in place of 300 m.
4. THE Runtime_Resolver SHALL give each `street_position` Candidate a distance of 0 m when the Position_Estimate is inside or on its Outline, the distance in whole metres from the Position_Estimate to its Outline boundary otherwise, and null for an `unresolved` district, and SHALL order the Candidates by ascending distance with null last and ties broken by ascending ED ID.
5. THE Runtime_Resolver SHALL return at most 4 `street_position` Candidates, the first 4 in the order of criterion 4, and SHALL set `candidate_total` to the number selected.
6. THE Runtime_Resolver SHALL give a `street_position` Candidate Confidence `medium` when its Quality_Flag is `exact`, its distance is 0 m and the Position_Estimate is `bracketed`, and Confidence `low` otherwise, and SHALL mark a Candidate whose House_Number_Range on the street excludes the house number with the note `range_conflict`.
7. WHEN Requirement 25 selects at least 1 Candidate, THE Runtime_Resolver SHALL return Status `candidates` (never `confident`), SHALL pad a single Candidate with the nearest other Outline from the Position_Estimate per Requirement 15.6, SHALL set `address_exists_today` to false, and SHALL set `map_position` to the Position_Estimate.
8. WHEN Requirement 25 selects at least 1 Candidate, THE Runtime_Resolver SHALL return the message "This address no longer exists. These are the 1950 districts its street ran through near this house number. We'll check the census pages of each."
9. IF no Street_Cluster of the requested Street_Key has a Position_Estimate, or criteria 1 to 3 select nothing within 600 m, THEN THE Runtime_Resolver SHALL continue with the street-name fallback of Requirement 17.
10. FOR ALL Erased_Addresses on a street that has a Position_Estimate and at least one Outline within 600 m that meets the street, THE Runtime_Resolver SHALL return at least 1 and at most 4 `street_position` Candidates, ordered by non-decreasing distance with null last (bounded-order property).
11. FOR ALL `street_position` Candidates with an Outline, THE Runtime_Resolver SHALL return only Outlines that lie within the distance window used (300 m or 600 m) of the Position_Estimate and that meet the Street_Cluster within that window or name the street in their `sides` (window property).

### Requirement 26: The remaining "couldn't place" cases

**[Added 25 Nov 2026 (zero-choice lookup)]**

**User Story:** As a visitor, I want an honest, specific message in the few cases where no district can be proposed, so that I know why and am never shown a wrong family.

#### Acceptance Criteria

1. THE Runtime_Resolver SHALL return Status `not_placed` only in the cases of criteria 2 to 4. Addresses outside Manhattan and Boston SHALL get Status `not_covered` (Requirements 10.9 and 10.11), and requests whose address cannot be parsed into a house number and street SHALL get Status `invalid_request` (Requirement 10.2).
2. IF an Erased_Address's Street_Key, after the Alias_Table, matches no Street_Cluster and no district `sides` entry in the Covered_City, THEN THE Runtime_Resolver SHALL return Status `not_placed` with the message "We couldn't place this address. We found no street with this name in 1950 <City>.", where `<City>` is `Manhattan` or `Boston`.
3. IF an Erased_Address's street matches a Street_Cluster or a district `sides` entry, and Requirements 16, 25 and 17 produce no Candidate, THEN THE Runtime_Resolver SHALL return Status `not_placed` with the message "We couldn't place this address. We found this street in 1950 <City>, but not this house number on it."
4. IF a Geocode_Match lies inside the city bounding box and no non-`unresolved` Outline lies within 400 m of its point (Requirement 13.11), THEN THE Runtime_Resolver SHALL return Status `not_placed` with the message "We couldn't place this address on the 1950 district map."
5. THE Runtime_Resolver SHALL return no `not_placed` message that names a district, says that a street matches too many districts, or asks the visitor to pick or choose.

### Requirement 27: Zero-choice lookup and regression

**[Added 25 Nov 2026 (zero-choice lookup)]**

**User Story:** As the owner, I want a check that no resolver outcome asks the visitor to choose, and that the accuracy floors still hold, so that the zero-choice rule does not cost accuracy.

#### Acceptance Criteria

1. THE Runtime_Resolver SHALL return every Resolve_Response with a Status from the set of Requirement 10.13, with no field that waits for a visitor's choice, and with a message that contains neither "pick" nor "choose" (zero-choice property).
2. WHEN the Status is `confident`, `candidates` or `multi_place`, THE Runtime_Resolver SHALL return at least 1 and at most 6 top-level Candidates in Scan_Order, and at most 4 unless the Status is `multi_place` (bounded-scan property).
3. WHEN the Evaluation_Harness scores a `multi_place` response, THE Evaluation_Harness SHALL count a hit when the true ED is among the top-level `candidates`, as in Requirement 20.3.
4. WHEN the Evaluation_Harness finishes a run, THE Evaluation_Harness SHALL report per city the number of `multi_place` responses, the number of responses with at least one `street_position` Candidate, and the number of `not_placed` responses with their Requirement 26 case.
5. WHEN this change is complete, THE Evaluation_Harness SHALL pass all checks of Requirement 21 (Manhattan at least 15 of 17, Boston at least 7 of 18, no confident-wrong answer, no Baseline hit turned into a miss) with the Baseline unchanged, and `RUN_SLOW=1 .venv/bin/pytest -q tests/test_resolver_regression.py` and `.venv/bin/pytest -q` SHALL pass.
6. WHEN the offline unit tests run the Runtime_Resolver on `200 W 63rd St, Manhattan` with a cached Geographies_Response holding 0 Geocode_Matches, the committed Outline_Dataset, Block_Rule and Street_Line_Index, THE Runtime_Resolver SHALL return Status `candidates` with 1 to 4 Candidates with Basis `street_position` or `street_name`, and SHALL make 0 Census_Geocoder requests.
