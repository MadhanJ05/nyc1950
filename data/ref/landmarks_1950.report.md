# 1950 New York: landmarks and neighbourhoods report

Data file: `data/ref/landmarks_1950.json`, compiled 25 Nov 2026.

## How it was made
- **Compilation:** a Claude Code research agent compiled the list, acting as coordinator for the owner.
- **Sources:** mainly Wikipedia through the MediaWiki API (`prop=extracts|coordinates`). Where Wikipedia was thin, also 6sqft, Forgotten New York, Daytonian in Manhattan, Turnstile Tours, Tribeca Trust, Washington Market Park and the Stuyvesant Town tenants' association.
- **Quotes:**
  - Each entry carries its sources and a short `evidence` quote per key date.
  - A script confirmed that every Wikipedia quote appears word for word in the fetched article text.
  - Quotes from other sites come from the fetch tool's text extraction and were not checked by script.
- **Coordinates:**
  - A script confirmed every coordinate against the fetched Wikipedia coordinate.
  - Rockefeller Center is the one exception: its coordinate comes from the infobox in the page source.
  - No coordinate was estimated from memory.
- **Notes:** written in our own words, 160 characters or fewer.

## Checked by eye on the NYC 1951 aerial
The coordinator rendered every Point landmark on the NYC 1951 aerial at zoom 17, or 15 for islands and large sites, and checked it by eye.
- **On target:** 42 of 44. These include the Penn Station roof, the Polo Grounds horseshoe, the Roxy's fan-shaped auditorium, the UN construction site, Triborough Stadium and Fort Jay on Governors Island.
- **Moved by eye (2), each noted in `coord_source`:**
  - **hudson-liner-piers:** the Manhattan Cruise Terminal coordinate fell in the water slip between two piers. Moved about 175 m west onto a pier shed.
  - **lewisohn-stadium:** the Wikipedia coordinate fell about 120 m south-west, on a neighbouring block. Moved onto the stadium bowl, which is plainly visible.

## Counts
- **Landmarks: 44**
  - In April 1950: 29 operating, 12 standing, 3 under construction (UN Headquarters, Port Authority Bus Terminal, Brooklyn–Battery Tunnel).
  - Fate: 25 demolished, 8 standing, 5 closed, 5 renamed, 1 moved.
  - Confidence: 35 high, 9 medium.
  - 9 have null geometry and need placing from street data:
    - 5 lines with `route_text`: Third Avenue El, Polo Grounds Shuttle, West Side Elevated Highway, the West Side Line viaduct (now the High Line), and the Brooklyn–Battery Tunnel;
    - 4 with an address only: Washington Market, Fulton Fish Market, Hotel Brevoort, Port Authority Bus Terminal.
- **Neighbourhoods: 35**
  - Confidence: 30 high, 5 medium.
  - 6 have a null point and give their bounds in the note: San Juan Hill, Italian Harlem, Spanish Harlem, the Bowery, Fur District, Flower District.

## The aerial postdates April 1950
The photos were taken in 1951, so they show some things the map's date (April 1950) should not:
- the UN Secretariat finished;
- the Port Authority Bus Terminal open (it opened 15 Dec 1950);
- the Brooklyn–Battery Tunnel open (25 May 1950);
- the El south of Chatham Square closed (22 Dec 1950);
- the Ritz-Carlton possibly being demolished (1951).

The cards state the April 1950 status. The photograph is labelled 1951.

## Dropped, and why
### Landmarks
- **Hippodrome:** demolished in 1939.
- **Idlewild:** in Queens, so out of scope.
- **Lever House:** not yet under construction in April 1950.
- **Second, Sixth and Ninth Avenue Els:** closed 1942, 1938 and 1940. Only the Polo Grounds Shuttle stub of the Ninth Avenue El is kept.
- **Wanamaker's New York store:** no location in the fetched source.
- **Chelsea Piers 54–62:** cargo piers by 1950. They could be added.
- **FDR Drive:** its 1950 extent is not researched well enough.
- **Liberty Island and Ellis Island:** not researched.

### Neighbourhoods
- **Gas House District:** cleared by 1946. It is noted under Stuyvesant Town.
- **Little Syria:** largely razed in the late 1940s for the tunnel ramps.
- **South Village:** no source shows the name in use around 1950.
- **Two Bridges:** the term was first used in 1955.
- **Later names:** East Village, Alphabet City, SoHo, Tribeca and Nolita appear only as `name_today`.
- **No proof of use around 1950:** Hudson Square, Lincoln Square, Hamilton Heights, Lenox Hill, Carnegie Hill, Manhattan Valley.
- **Diamond District:** no fetched date for its move to W 47th St.
- **Fort George:** the fetched article was about the colonial fort at the Battery, not the neighbourhood.
- **Little Germany and Tenderloin:** both had faded long before 1950.

## Medium confidence and why
### Landmarks
- **washington-market:** the sources give conflicting dates (closed 1956, or moved to Hunts Point by 1967).
- **polo-grounds-shuttle:** the route past the Harlem River is only loosely described.
- **west-side-elevated-highway:** its southern end in April 1950 is ambiguous.
- **ruppert-brewery:** sources disagree on its extent, and there is no demolition year.
- **hudson-liner-piers:** the label is our own description, not an official name.
- **stuyvesant-town:** full completion is unconfirmed. The first tenants arrived in Aug 1947.
- **ritz-carlton-hotel:** only "until its demolition in 1951" is sourced.
- **hotel-brevoort:** closed to residents in 1948 with its restaurant still open. It was "to be torn down" in 1952.
- **grand-central-palace:** checked on the aerial. It sits on the west side of Lexington at 46th–47th.

### Neighbourhoods
- **chinatown:** the point is the modern neighbourhood's.
- **fur-district:** the boundaries are dated to the late 1930s.
- **flower-district:** Forgotten New York is the only source.
- **hells-hundred-acres:** dated only "by the 1950s".
- **gansevoort-market:** the 1950 name for the whole area is uncertain.

## Dates where sources disagree
- **Washington Market:** founded 1812 or 1813; ended 1956 or 1967.
- **Singer Building:** demolished 1967–69, or 1969.
- **Savoy-Plaza:** demolished 1965, or 1965–66.
- **Hotel Brevoort:** built 1845, 1851 or 1854.
- **Liner piers:** W 44th–54th St, or W 46th–54th St.
- **Ruppert Brewery:** 90th–94th St, 91st–92nd St, or 90th–92nd St.
- **Stuyvesant Town:** completed 1945–47, or "late 1940s".
- **Flower District:** began in the 1870s, or moved there in the 1890s.

Where sources disagree, each card states the range or names the source, never a single invented date.

## Routes and corners (added 25 Nov 2026)
A second research agent added structured `route` legs and corner `location_text` values, plus a `built_year` for every entry. Every TIGER name was checked against the 2024 Manhattan edges, and every leg was checked as a connected walk on TIGER.
- **Third Avenue El:** the route was corrected from the sources. It ran from the South Ferry terminal up Water St to Coenties Slip, then Pearl St, the New Bowery (today's St James Pl) to Chatham Sq, the Park Row spur to City Hall, the Bowery and 3rd Ave to E 128th St. The coordinator checked the El structure on the 1951 aerial at Pearl St & St James Pl, Chatham Sq, Bowery & Delancey St and 3rd Ave & E 42nd St; it is plainly visible at each. The stretch south of Fulton St is not clearly visible at zoom 17 and rests on the sources (Forgotten New York; Wikipedia, IRT Third Avenue Line).
- **West Side Elevated Highway:** Barclay St to 72nd St. Its concrete deck is visible above West St at Chambers St on the 1951 aerial.
- **Re-kinded, because no TIGER street follows them:**
  - the Polo Grounds Shuttle, as a station at Frederick Douglass Blvd & W 155th St;
  - the West Side Line viaduct, at the point where it crossed 10th Ave at W 17th St;
  - the Brooklyn–Battery Tunnel, at its Manhattan site at Battery Pl & Greenwich St.
- **Corners for the address-only entries:** Washington Market (West St & Vesey St), Fulton Fish Market (South St & Fulton St), Hotel Brevoort (5th Ave & E 8th St) and the Port Authority Bus Terminal (8th Ave & W 40th St).
