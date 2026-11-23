#!/usr/bin/env bash
# Download the public data the pipeline needs. All sources are public domain / open, no account needed.
#   - NARA 1950 census metadata (district descriptions + image lists), AWS Open Data bucket nara-1950-census
#   - US Census Bureau TIGER/Line 2024 edges + feature names (streets, railroads, water), for district outlines
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p nara tiger cache/pages

NARA="https://nara-1950-census.s3.us-east-2.amazonaws.com/metadata/json"
for st in ny ma il mi dc mn; do          # ny, ma = launch cities; il, mi, dc, mn = evaluation fixtures
  [ -s "nara/$st.json" ] || curl -fsS -o "nara/$st.json" "$NARA/$st.json"
done

TIGER="https://www2.census.gov/geo/tiger/TIGER2024"
for county in 36061 25025; do            # 36061 = New York County (Manhattan), 25025 = Suffolk County (Boston)
  for kind in EDGES:edges FEATNAMES:featnames; do
    dir=${kind%%:*}; name=${kind##*:}
    f="tiger/tl_2024_${county}_${name}.zip"
    [ -s "$f" ] || curl -fsS -o "$f" "$TIGER/$dir/tl_2024_${county}_${name}.zip"
  done
done
echo "data ready: $(du -sh nara tiger | tr '\n' ' ')"
