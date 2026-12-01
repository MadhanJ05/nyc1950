#!/usr/bin/env bash
# Download the public data the pipeline needs. All sources are public domain / open, no account needed.
#   - NARA 1950 census metadata (district descriptions + image lists), AWS Open Data bucket nara-1950-census
#   - US Census Bureau TIGER/Line 2024 edges + feature names (streets, railroads, water), for district outlines
#   - US Census Bureau TIGER/Line 2024 county subdivisions + area landmarks (city and town limits, parks), for the
#     non-street boundaries of the outlines (design 1.6; Requirements 7.7-7.9)
#   - NYC PLUTO 26v3 (NYC Open Data 64uk-42ks), Manhattan lots only, for the year-built Lot_Index (nyc-map Req 19.1)
# Every download goes through fetch(): a file that is already there is skipped, a download that fails is removed,
# named on stderr, and makes the script exit 1 after it has tried all the others.
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p nara tiger cache/pages pluto

failed=()

# fetch URL DEST: skip a non-empty DEST; else download to DEST.part and move it into place (never a half file).
fetch() {
  local url="$1" dest="$2"
  [ -s "$dest" ] && return 0
  if curl -fsS -o "$dest.part" "$url" && [ -s "$dest.part" ]; then
    mv "$dest.part" "$dest"
  else
    rm -f "$dest.part"
    echo "download failed: $dest ($url)" >&2
    failed+=("$dest")
  fi
}

NARA="https://nara-1950-census.s3.us-east-2.amazonaws.com/metadata/json"
for st in ny ma il mi dc mn; do          # ny, ma = launch cities; il, mi, dc, mn = evaluation fixtures
  fetch "$NARA/$st.json" "nara/$st.json"
done

TIGER="https://www2.census.gov/geo/tiger/TIGER2024"
for county in 36061 25025; do            # 36061 = New York County (Manhattan), 25025 = Suffolk County (Boston)
  for kind in EDGES:edges FEATNAMES:featnames; do
    dir=${kind%%:*}; name=${kind##*:}
    fetch "$TIGER/$dir/tl_2024_${county}_${name}.zip" "tiger/tl_2024_${county}_${name}.zip"
  done
done

# Landmark layers, one zip per state: 25 = Massachusetts (Boston), 36 = New York (Manhattan).
# The Outline_Builder refuses to run without all four (pipeline/landmarks.py, preflight).
LANDMARKS=(
  COUSUB:tl_2024_25_cousub.zip   # county subdivisions: Boston city and its neighbouring towns
  COUSUB:tl_2024_36_cousub.zip   # county subdivisions: the Manhattan borough and its neighbours
  AREALM:tl_2024_25_arealm.zip   # area landmarks: parks, cemeteries
  AREALM:tl_2024_36_arealm.zip   # area landmarks: parks, cemeteries
)
for item in "${LANDMARKS[@]}"; do
  dir=${item%%:*}; file=${item##*:}
  fetch "$TIGER/$dir/$file" "tiger/$file"
done

# Water areas for the Colour_Mask_Data and the Shoreline_Builder (nyc-map task 6A.1): every county the Manhattan_Tile_Bounds
# reach. 36061 Manhattan, 36047 Brooklyn, 36081 Queens, 36005 the Bronx, 34017 Hudson NJ, 34003 Bergen NJ.
for county in 36061 36047 36081 36005 34017 34003; do
  fetch "$TIGER/AREAWATER/tl_2024_${county}_areawater.zip" "tiger/tl_2024_${county}_areawater.zip"
done
# The whole city (nyc-map task 25, 1 Dec 2026): 36085 Staten Island, the fifth borough, for the citywide 1951 aerial's
# Colour_Mask_Data, the Drawn_Map's water and the ocean edge of the City_Coverage (pipeline/build_city_coverage.py).
fetch "$TIGER/AREAWATER/tl_2024_36085_areawater.zip" "tiger/tl_2024_36085_areawater.zip"

# PLUTO_Extract (gitignored): the twelve fields the Lot_Index_Builder reads, Manhattan only. The `\$` keeps the
# Socrata `$select`/`$where`/`$limit` parameters literal; 50000 is above Manhattan's ~42,550 lots.
PLUTO='https://data.cityofnewyork.us/resource/64uk-42ks.json'
PLUTO_QUERY="\$select=bbl,address,zipcode,yearbuilt,yearalter1,yearalter2,numfloors,unitsres,bldgclass,landuse,latitude,longitude&\$where=borough='MN'&\$limit=50000"
fetch "$PLUTO?$PLUTO_QUERY" "pluto/pluto_manhattan.json"

if [ "${#failed[@]}" -gt 0 ]; then
  echo "${#failed[@]} download(s) failed: ${failed[*]}" >&2
  exit 1
fi
echo "data ready: $(du -sh nara tiger pluto | tr '\n' ' ')"
