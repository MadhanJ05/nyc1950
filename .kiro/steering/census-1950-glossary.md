---
inclusion: auto
name: census-1950-glossary
description: Domain facts about the 1950 US census forms, NARA enumeration-district descriptions and image layout. Use when working on resolving addresses, reading pages, or parsing district descriptions.
---
# 1950 census domain glossary

## Enumeration districts (EDs)
- An **enumeration district** is the area one enumerator covered. IDs look like `31-1450` (Manhattan), `15-1029` (Boston), `103-4373` (Chicago).
- NARA metadata per state: `metadata/json/<st>.json` → `county/city[] → enumeration[]`, each with:
  - `ed`;
  - `description`;
  - `schedule_image.folder` and `.files[]`;
  - `map_image[]`.
- Manhattan's place name is "New York"; Boston's is "Boston, Suffolk".

## District descriptions
- Format: `"... Bounded by <N side>; <E side>; <S side>; <W side>. This Enumeration District consists of the following blocks: ..."`.
  - Sides are usually listed clockwise from the north.
  - A side can list several streets separated by commas.
- **New York extra:** split points such as `"E. 103rd to and including dwelling at house number 160"` or `"from and excluding dwelling at house number 62"`. These give exact corners: geocode the house number on that street.
- **Other description patterns:**
  - Some descriptions name an institution instead ("comprising Ritz-Carlton Hotel in Block 27").
  - Some are `"N/A"`.
  - Some use non-street boundaries ("City limits", "Ronan Park north boundary line", railroads, rivers).

## Page images
- `files[0]` is the district cover sheet; census sheets start at `files[1]`.
- About 4,300 × 4,900 px, about 6 MB JPEG.
- 30 numbered lines per sheet.
- Address-column crop box (percent of page): `(5, 17, 13, 52)` (`pipeline/lib.py BOX_STRIP`). Never send a downscaled whole page: Haiku drops to 81% on whole pages.

## Columns
| Column | Content |
|---|---|
| 1 | Street name. Usually written vertically, spanning many lines; applies until a new street is written |
| 2 | House (and apartment) number. Written on the first line of each dwelling. Later lines may show only an apartment ("3 Fl", "B12", "2"). A lone 1–2 digit number is an apartment, not a house number |
| 3 | Dwelling serial number |
| 7 | Name, last name first. A dash or ditto under a surname means the same surname |
| 8 | Relationship to the head |
| 11 | Age |
| 13 | Birthplace |
| 20a / 20b | Occupation / industry |

Race is column 9: never extract it as text (see `evidence-and-privacy.md`).

## Callbacks
"No one home: see sheet 71, lines 1–4" means the household was enumerated later on a callback sheet numbered 71+, filed at the end of the same district's images.
