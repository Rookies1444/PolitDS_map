"""Makes web/public/data/districts.json: every district with a point inside it, for selecting in the admin panel.

    python3 tools/build_districts.py pipeline/out/sectors.geojson

Run it by hand after the borders change (pipeline/). It is kept outside pipeline/, so changing it does not rebuild
the map on GitHub. Format: { country at the start: { region id or "": [[sid, name, lng, lat], ...] } }
"""
import json
import pathlib
import sys

from shapely.geometry import shape

src = pathlib.Path(sys.argv[1])
out = pathlib.Path(__file__).resolve().parent.parent / 'web/public/data/districts.json'
seed = {row[0] for row in json.loads((out.parent / 'seed_sectors.json').read_text())}

data, seen = {}, set()
for f in json.loads(src.read_text())['features']:
    p, g = f['properties'], shape(f['geometry'])
    if p['sid'] not in seed:
        continue
    biggest = max(getattr(g, 'geoms', [g]), key=lambda x: x.area)
    at = biggest.representative_point()
    data.setdefault(p['iso'], {}).setdefault(p['rid'] or '', []).append([p['sid'], p['name'], round(at.x, 3), round(at.y, 3)])
    seen.add(p['sid'])

missing = seed - seen
if missing:
    sys.exit(f'{len(missing)} districts of the database have no shape, for example {sorted(missing)[:3]}')
out.write_text(json.dumps(data, ensure_ascii=False, separators=(',', ':')))
print(len(seen), 'districts,', out.stat().st_size // 1024, 'KB')
