#!/usr/bin/env bash
# Download the public data the pipeline needs. All sources are public domain / open, no account needed.
#   - NARA 1950 census metadata (district descriptions + image lists), AWS Open Data bucket nara-1950-census
#   - US Census Bureau TIGER/Line 2024 edges + feature names (streets, railroads, water), for district outlines
#   - US Census Bureau TIGER/Line 2024 county subdivisions + area landmarks (city and town limits, parks), for the
#     non-street boundaries of the outlines (design 1.6; Requirements 7.7-7.9)
# Every download goes through fetch(): a file that is already there is skipped, a download that fails is removed,
# named on stderr, and makes the script exit 1 after it has tried all the others.
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p nara tiger cache/pages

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

if [ "${#failed[@]}" -gt 0 ]; then
  echo "${#failed[@]} download(s) failed: ${failed[*]}" >&2
  exit 1
fi
echo "data ready: $(du -sh nara tiger | tr '\n' ' ')"
