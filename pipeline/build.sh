#!/usr/bin/env bash
# Builds web/public/data/sectors.pmtiles, web/public/data/state.json and supabase/seed.sql.
# Needs: python3 with shapely 2 (pip install shapely), tippecanoe >= 2.17, mapshaper (npm i -g mapshaper).
# Run from the repository root:  bash pipeline/build.sh
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
RAW="$ROOT/pipeline/raw"
OUT="$ROOT/pipeline/out"
mkdir -p "$RAW/gb" "$OUT" "$ROOT/web/public/data"

echo "1/5 Download boundaries"
python3 "$ROOT/pipeline/download.py" "$RAW"

echo "2/5 Simplify to ~40 m (keeps shared borders between districts intact)"
mkdir -p "$RAW/gb"
ls "$RAW/gbfull" | xargs -P 2 -I{} sh -c '[ -s "$1/gb/$2" ] || mapshaper "$1/gbfull/$2" -simplify interval=40 keep-shapes -o "$1/gb/$2" precision=0.00001 >/dev/null' _ "$RAW" {}

echo "3/5 Build sectors (clip districts to countries, fill gaps)"
python3 "$ROOT/pipeline/build_sectors.py" "$RAW" "$OUT"
NODE_OPTIONS=--max-old-space-size=6000 mapshaper "$OUT/sectors.geojson" -dissolve iso -o "$OUT/countries.geojson" precision=0.00001
# Borders between districts as lines with both owners, for borders that follow ownership changes
NODE_OPTIONS=--max-old-space-size=6000 mapshaper "$OUT/sectors.geojson" -filter-fields sid,iso -o "$OUT/sectors.topojson" format=topojson no-quantization
python3 "$ROOT/pipeline/edges.py" "$OUT/sectors.topojson" "$OUT/edges.geojson"
python3 "$ROOT/pipeline/edges_fix.py" "$OUT/sectors.geojson" "$OUT/edges.geojson"   # hairline gaps are not coasts

echo "4/5 Seed + offline state"
python3 "$ROOT/pipeline/prepare.py" "$OUT" "$RAW" "$ROOT"
python3 "$ROOT/pipeline/breakaway.py" "$OUT"   # Kosovo, Northern Cyprus, Abkhazia, South Ossetia, Somaliland
python3 "$ROOT/pipeline/seed_json.py" "$OUT"  # districts for filling the database from the admin panel

echo "5/5 Tiles"
python3 "$ROOT/pipeline/lod.py" "$OUT"   # leave tiny districts and border bits out of far zooms
tippecanoe -q -o "$ROOT/web/public/data/sectors.pmtiles" --force \
  -Z0 -z10 --low-detail=10 --no-tile-size-limit --no-feature-limit --no-tiny-polygon-reduction \
  --detect-shared-borders --simplification=6 --simplification-at-maximum-zoom=1.5 -x ctrl \
  -J "$OUT/lod_filter.json" \
  -L'{"file":"'"$OUT"'/countries.geojson","layer":"countries"}' \
  -L'{"file":"'"$OUT"'/sectors.geojson","layer":"sectors"}' \
  -L'{"file":"'"$OUT"'/regions.geojson","layer":"regions"}' \
  -L'{"file":"'"$OUT"'/edges.geojson","layer":"edges"}'

ls -lh "$ROOT/web/public/data/sectors.pmtiles"
echo "Done"
