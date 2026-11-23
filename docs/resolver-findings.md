# Address → 1950 district: what we measured (21 Nov 2026)

The input to Spec 1. All numbers come from real 1950 addresses copied off random census pages, so each one's true district is known (`tests/fixtures/resolver_addresses_*.json`).

## Approaches tried

| Approach | Result | Verdict |
|---|---|---|
| A. Text match: geocode, find the two cross streets, match the street plus both cross streets against "Bounded by" text | Exactly one correct candidate for 3/27; correct in a small top set for 11/27 | Too weak alone; only works when the block sits on a district boundary |
| B. Claude picks from about 80 text candidates (Sonnet 5.5, ~$0.02/address) | Correct in top 3 for 16/30 | Weak; useful only as a tiebreaker |
| C. Rebuild district outlines from boundary text plus street intersections, then point-in-polygon (OSM version) | Chicago 4/7, Detroit 6/8, DC 1/4, Minneapolis 1/5, small town 0/3; when right, always ≤3 candidates | Best core technique |
| C2. Same, offline Census TIGER plus fixes (`pipeline/tiger2.py`) | **Manhattan 15/17** (all 15 that still exist), **Boston 7/18** | The approach to build on |

## Fixes in `tiger2.py` that mattered
1. **Direction-aware street names:** E 7th ≠ W 7th; Huntington Ave ≠ S Huntington Ave.
2. **Reject geocoder E/W flips.** The Census geocoder returned "118 E 103rd St" for "118 W 103rd St" because the real address no longer exists.
3. **Try every geocoder match.** Boston has several Green Streets; the geocoder returns one per ZIP. Product behaviour: ask for the ZIP or neighborhood.
4. **NYC house-number split points** ("to and including dwelling at house number 160"): geocode them as corners. Mid-block districts can have only 2 named sides.
5. **Rename table:** 4th Ave → Park Ave S (Manhattan).
6. **Approximate outline:** convex hull of the resolvable corners when one side can't be found. Flagged approximate; wider tolerance.

## Remaining failure causes (Boston, 11 misses)
- "City limits" sides; park or "north boundary line" sides.
- Renamed or vanished streets (Corning, Colon, S. Crescent Circle, Zeller Rd/Walter).
- Duplicate street names across neighborhoods.
- Irregular non-grid outlines; adjacent-district boundary cases (side of street).

## Addresses that no longer exist
- 2 of 17 random 1950 Manhattan addresses don't geocode at all, and neither the Census nor the NYC geocoder knows them. Their blocks were cleared for 1950s public housing:
  - 118 W 103rd St (Frederick Douglass Houses area);
  - 233 E 100th St.
- Detroit's Hastings Street behaves the same way.
- Manhattan fix (free, deterministic): the standard house-number → avenue-block rule for numbered streets, plus NARA's house-number ranges in descriptions.

## Performance and infrastructure
- **Building outlines at request time is slow** (2–37 s per Manhattan address, mostly corner geocoding). **Precompute all outlines offline** and ship them as data. Runtime then needs only geocode + point-in-polygon (milliseconds).
- **Corner geocoding:** the Census geocoder handles about 0.2–0.5 s per call; its batch endpoint takes up to 10k addresses per request. Cache everything (`tests/fixtures/geocode_cache.json` holds the test run's lookups).
- **OSM Overpass:** too unreliable (15–30 s queries, 502s, outages). TIGER files are offline and complete.

## District description coverage
| City | Districts | With boundary text |
|---|---|---|
| Manhattan | 2,445 | 94% |
| Boston | 1,308 | 93% |

Districts without boundary text ("N/A" or institution-only) need a fallback: the block list or neighbours.

## Side-of-street check (23 Nov 2026, verified live, free)
- **Census API:** `geographies/onelineaddress` with `vintage=Current_Current` and `layers=2020 Census Blocks` (the layer name, not a number; `layers=10` returns block groups) returns, under `geographies["2020 Census Blocks"][0]`:
  - `GEOID`, a 15-digit block ID;
  - `INTPTLAT` / `INTPTLON`, the block's interior point.
  - `tigerLine.side` (L/R) is also present on the match.
- **Result:** the block interior point fixed every Manhattan fixture where the address point sat between two districts. 74 E 7th, 612 W 178th, 421 W 18th and 106 E 85th each resolved to the single correct district (4 of 4).
- **Still needs a look:** 800 8th Ave, an avenue address, produced no outline hit from either point.
