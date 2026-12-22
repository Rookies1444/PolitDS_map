#!/usr/bin/env bash
# Railways layer for the «Залізниці» switch: Natural Earth 1:10m railroads (public domain) -> web/public/data/rails.pmtiles.
# Kept outside pipeline/ on purpose: changing pipeline/ rebuilds all map tiles in CI (~40 min); this file is small and stored in git.
# Needs: curl, python3, tippecanoe.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TMP="$(mktemp -d)"
curl -sSfL -o "$TMP/ne_rail.geojson" \
  https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_10m_railroads.geojson
python3 - "$TMP" <<'PY'
import json, sys
tmp = sys.argv[1]
d = json.load(open(f'{tmp}/ne_rail.geojson'))
out = []
for f in d['features']:
    p = f['properties']
    # t: importance from Natural Earth's scalerank (1 = main lines seen from far away, 3 = local lines);
    # category means different things in different countries, scalerank is the same everywhere
    rank = int(p.get('scalerank') or 10)
    out.append({'type': 'Feature', 'geometry': f['geometry'],
                'properties': {'t': 1 if rank <= 6 else 2 if rank <= 8 else 3}})
json.dump({'type': 'FeatureCollection', 'features': out}, open(f'{tmp}/rails.geojson', 'w'))
PY
tippecanoe -q -o "$ROOT/web/public/data/rails.pmtiles" --force -Z2 -z8 -l rails \
  --drop-densest-as-needed --simplification=4 "$TMP/rails.geojson"
rm -rf "$TMP"
echo "rails.pmtiles: $(du -h "$ROOT/web/public/data/rails.pmtiles" | cut -f1)"
