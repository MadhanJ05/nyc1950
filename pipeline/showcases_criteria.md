# Showcase selection criteria

Used by `pipeline/select_showcases.py` (page-reader requirement 17). The script prints this file and the street lists every time it runs. It reads only `data/nara/ma.json`, `data/nara/ny.json`, `data/ref/west_end_streets.json` and `data/ref/page_index.json`. It makes no network request and no model call. The coordinator reviews the output `data/ref/showcases.json` before any paid pre-read.

## Sources for the two neighborhoods

The extent of each neighborhood comes from `docs/content/erased-neighborhoods.md` (draft of 24 Nov 2026):

- **West End, Boston.** The history page cites Global Boston (Boston College, "The West End") and The West End Museum ("History"). Neither source lists enumeration districts or streets. The rule therefore uses ward 3 (requirement 17.4) plus a hand-reviewed street list taken from the boundary text of the ward 3 districts in the NARA metadata. The list is a judgment, and the coordinator reviews the result.
- **San Juan Hill, Manhattan.** Coordinator decision: West 59th Street to West 65th Street, between Amsterdam Avenue (Tenth Avenue) and West End Avenue (Eleventh Avenue). The history page takes these boundaries from Wikipedia, "San Juan Hill, Manhattan", and checks them against the Amsterdam Houses location (West 61st to 64th Street) given by Landmark West. Requirement 17.5 also allows Twelfth Avenue and the Hudson River, which bound the river side of some districts.

## How a boundary is compared

- The boundaries of a district are the street names of its NARA "Bounded by" clause, parsed by `tiger2.parse_sides()`. House-number split points ("to and including dwelling at house number 19") are dropped: only the street name is compared.
- Street names are compared as `street_key.normalize(canonical_street(name))`. `canonical_street` removes an ordinal suffix after a number first, so `W. 61st` and `W 61 St` are the same street. Two names match when direction and core name are equal and the street type is equal or missing on either side. `W. 59th` has no type, so it matches `West 59th Street`.
- Names listed as `other` (the Charles River, the Hudson River) are compared as lowercase text with whitespace collapsed.
- A name that is not on the list does not match, even when it looks like a typo. `Noman` is not `Norman`.

## West End (Boston), expected count 21

An ED is a West End ED when all of these hold:

1. Its ward is 3. The ward is read from a metadata field `ward` if the record has one. Otherwise it is the whole number after the first word "Ward" (case-insensitive, optionally followed by "No." or "#") in the district name, or else in the NARA description. `Ward 3` matches. `Ward 13` and `Ward 30` do not, because the whole number is read.
2. Its "Bounded by" clause names at least one boundary.
3. Every boundary it names is on the West_End_Streets list (`data/ref/west_end_streets.json`, printed on every run, with a source for each entry).

An ED that has one boundary outside the list is not selected. Names such as `City limits`, `Charlestown Bridge`, `Warren Bridge`, `Washington N`, `Haymarket Sq`, `Canal`, `Traverse` and `Portland` are deliberately not on the list. They are left out of the neighborhood's street list. To widen the selection, add the name to `west_end_streets.json` with its source and run the selector again.

## San Juan Hill (Manhattan), expected count 20

An ED is a San Juan Hill ED when both hold:

1. Its "Bounded by" clause names at least one boundary.
2. Every boundary it names is one of the names below (or matches one after normalization).

**West 59th Street to West 65th Street** (numeric, ordinal and spelled-out forms, as NARA writes them):

| | | | | | | |
|---|---|---|---|---|---|---|
| `W. 59th` | `W. 59th St` | `West 59th Street` | `W 59 St` | `West Fifty-ninth` | `W. Fifty-ninth St` | `West Fifty-ninth Street` |
| `W. 60th` | `W. 60th St` | `West 60th Street` | `W 60 St` | `West Sixtieth` | `W. Sixtieth St` | `West Sixtieth Street` |
| `W. 61st` | `W. 61st St` | `West 61st Street` | `W 61 St` | `West Sixty-first` | `W. Sixty-first St` | `West Sixty-first Street` |
| `W. 62nd` | `W. 62nd St` | `West 62nd Street` | `W 62 St` | `West Sixty-second` | `W. Sixty-second St` | `West Sixty-second Street` |
| `W. 63rd` | `W. 63rd St` | `West 63rd Street` | `W 63 St` | `West Sixty-third` | `W. Sixty-third St` | `West Sixty-third Street` |
| `W. 64th` | `W. 64th St` | `West 64th Street` | `W 64 St` | `West Sixty-fourth` | `W. Sixty-fourth St` | `West Sixty-fourth Street` |
| `W. 65th` | `W. 65th St` | `West 65th Street` | `W 65 St` | `West Sixty-fifth` | `W. Sixty-fifth St` | `West Sixty-fifth Street` |

**Avenues and river:**

| Boundary | Spellings |
|---|---|
| Amsterdam Avenue, which is Tenth Avenue | `Amsterdam Ave`, `Amsterdam Avenue`, `10th Ave`, `10th Avenue`, `Tenth Ave`, `Tenth Avenue` |
| West End Avenue, which is Eleventh Avenue | `West End Ave`, `West End Avenue`, `11th Ave`, `11th Avenue`, `Eleventh Ave`, `Eleventh Avenue` |
| Twelfth Avenue | `12th Ave`, `12th Avenue`, `Twelfth Ave`, `Twelfth Avenue` |
| Hudson River (compared as text) | `Hudson River` |

A direction is part of the name: `W. 59th` is West 59th Street, and a bare `59th` is not on the list. Streets that border the neighborhood but are not in the set (West 58th Street, West 66th Street, Columbus Avenue, Broadway) block selection, as do descriptions such as `West boundary of play ground`.

## Hand-reviewed include list (coordinator decision, 24 Nov 2026)

The rule above selected only 5 San Juan Hill EDs, all on blocks touching Amsterdam Avenue. It cannot place:
- **The Amsterdam Houses EDs 31-331 to 31-336.** Their descriptions say only "comprising part of Amsterdam Housing Project", with no Bounded-by clause. These blocks were the densest part of San Juan Hill.
- **The blocks east of Amsterdam Avenue** cleared for Lincoln Center (W. 62nd to 66th) and Fordham (W. 60th to 62nd), which name Columbus Avenue or Broadway.
- **Edge EDs** that name W. 58th, W. 66th or "West boundary of play ground".

`data/ref/showcase_includes.json` lists these 15 EDs, each with a written reason. The selector adds them and prints each reason, for 20 in all, about 606 pages.

So the showcase covers San Juan Hill plus the adjoining blocks cleared by the same renewal: Columbus Avenue to West End Avenue, West 59th to West 66th Street. These are left out on purpose:
- 31-341, the convent only;
- 31-342, east of Columbus Avenue;
- 31-346, south of West 60th Street between Columbus and Amsterdam, which was not cleared.

The owner reviews this list before any paid pre-read.

## Reported, not selected

The selector prints these EDs and never selects them, so the coordinator can review them:

- Boston EDs whose ward could not be determined.
- Boston and Manhattan EDs whose description has no "Bounded by" clause, including `N/A` descriptions and descriptions of institutions or housing projects ("comprising ..."). The reason code is printed next to each ED ID.
- As a review aid, EDs that pass every other test and are blocked by exactly one boundary, with that boundary named.

## Output

`data/ref/showcases.json`: `{"schema_version": 1, "eds": [{ed, city, showcase, district_name, description}]}`. `showcase` is `West End` or `San Juan Hill`. `district_name` is the `name` field of the NARA record when it has one, otherwise an empty string. `description` is the NARA text unchanged. Entries are sorted by city and then ED ID, with no ED ID twice. The file is written through a temporary file and a rename, so two runs on the same inputs give byte-identical files and a failed run leaves the old file alone.

The selector prints the number of selected EDs next to the expected counts (21 and 20) and warns when one differs. A count mismatch does not change the exit status. It exits 1 when an input file is missing or unreadable, or when a selected ED has no Page_Index entry.
