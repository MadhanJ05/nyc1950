---
inclusion: always
---
# Product: The Previous Occupants

**One line:** Type a Boston or Manhattan address and meet the people who lived there in 1950, read from the original handwritten census page, with every name linked to the line it came from.

Kiroween 2026 hackathon entry, Frankenstein category. Deadline: 4 Dec 2026, 2 pm PT. Solo builder, $0 budget except Claude API usage (about $0.10 per new lookup).

## Launch scope
- **Cities:** Manhattan (main city) and Boston. Any other address gets an honest "not covered yet" message.
- **Flow:**
  1. Address search.
  2. Find the 1950 enumeration district (ED).
  3. Find the page(s) where that address appears, including callback sheets.
  4. Read the household.
  5. Result page with the handwritten evidence.
- **Erased-neighborhood showcases:** Boston's West End (21 districts) and Manhattan's San Juan Hill (19 districts). Pre-read once, browsable by street.
- **Addresses that no longer exist** (demolished blocks) must still work. That is a feature, not an error.
- **No picker, ever (owner rule, 25 Nov 2026):** the person types an address and gets one answer. Uncertain addresses are resolved by reading every candidate district automatically; a miss is one honest not-found answer with the pages read and the nearest numbers found. The 1950 map is for browsing, not a fallback choice.

## Out of scope
1940 census, newspapers, fire-insurance maps, redlining overlays, other cities, pre-reading whole cities, user accounts, family trees, mobile apps, non-US addresses.

## Stretch (only if ahead of schedule)
- Publish the rebuilt 1950 district outlines as open GeoJSON.
- NYC 1939–41 building photos.
- Hastings Street (Detroit) as a third showcase.
