# Colour photo and Map view: design references (26 Nov 2026)

**Owner direction:** "we're gonna colorise it, and digitize it in a modern premium way!" Of the options offered, the owner chose **"Colour photo + map view"**, like a map app's Satellite and Map buttons.

The coordinator made these mock-ups to set the look. They are references, not product code. The scripts ran in the coordinator's scratch environment, which had numpy, scipy, Pillow, pyshp and TIGER 2024 AREAWATER for six counties.

## Files
| File | What it shows |
|---|---|
| `colour_z16_midtown_west.webp` | Left: the raw 1951 aerial at z16 (the Hudson piers, Columbus Circle, the corner of Central Park, San Juan Hill). Right: the colour mock. |
| `colour_z14_manhattan.webp` | The same pair at z14, for all of Manhattan. |
| `map_z16_light.webp`, `map_z14_light.webp` | The drawn Map view in the chosen light "paper" palette. |
| `map_z14_dark.webp` | The rejected dark variant. Streets vanish at city zoom. |
| `colour_mock.py`, `mapview_mock.py` | How the mocks were made. |

## Colour photo method (what the mock does)
1. **Luminance:** the photo's grey value, stretched to 0–1.
   - The mock stretches per image.
   - The product must use **fixed constants per layer**, measured once from the Fixture_Tile_Set. Stretching per tile would make seams between tiles.
2. **Class masks,** rasterised in world coordinates so that neighbouring tiles agree, then feathered by about 3 m:
   - **Water:**
     - Start from TIGER AREAWATER for 36061, 36047, 36081, 36005, 34017 and 34003, drawn with holes, so islands stay land.
     - Add photo water: smooth texture at about 120 m scale, within 300 m of TIGER water. The 1951 shoreline differs from today's; Battery Park City did not exist yet.
     - Subtract bright structures within 350 m of land: piers and ships.
   - **Parks:** TIGER AREALM, MTFCC K2180–K2189.
   - **Streets:** TIGER edges, MTFCC S1xxx, drawn at about 16 m width, or 26–30 m for avenues and boulevards. Shown at z15 and above only, at about 55% strength.
   - **No data:** a blank survey area, meaning bright (mean > 0.80) and flat (std < 0.035) at about 120 m scale. It is dilated by about 25 m and drawn as `--ink` with grain.
   - **Built:** everything else. It blends the stone and brick ramps by local block brightness.
3. **Colour:** each class has a luminance ramp (`.kiro/steering/design-system.md`, "Map palettes"). Water luminance is smoothed toward the local mean, which gives a calm surface.

**Known mock defects:**
- a few brown patches on the Hudson, where bright ripple bands near the piers were read as structures;
- a faint light line along the New Jersey edge.

## Map view method (what the mock does)
Drawn bottom to top:
1. Land: Manhattan from TIGER cousub, other land in the darker tone.
2. Water: TIGER AREAWATER.
3. Parks, with a 1-pixel edge.
4. Streets: casing, then fill, with avenues wider.
5. Rail.
6. The El, as a solid dark line.

**Shoreline:** today's TIGER water is wrong for 1950 in places. Battery Park City is landfill from the 1970s and 1980s, and the 1950 piers were different. The product needs a 1950 shoreline: digitise it from the 1951 aerial, using the same photo-water mask.
