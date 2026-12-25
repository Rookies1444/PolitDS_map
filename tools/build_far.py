"""Makes web/public/data/far/<country>.json: rough shapes of the districts that the map tiles leave out when zoomed out.

    python3 tools/build_far.py pipeline/out/sectors.geojson        (after pipeline/lod.py; needs mapshaper)

The site loads the file of a country only when a part of it has changed hands (web/src/far.js).
Run it by hand after the borders change. Format: { district id: [polygon: [ring: [x, y, dx, dy, ...]]] } in 0.002 degree.
"""
import collections
import json
import pathlib
import subprocess
import sys
import tempfile

data_dir = pathlib.Path(__file__).resolve().parent.parent / 'web/public/data'
out = data_dir / 'far'
points = {d[0]: d[2:] for regions in json.loads((data_dir / 'districts.json').read_text()).values() for ds in regions.values() for d in ds}


def simplified(interval):
    """{ (country, district): [polygon: [ring: [[x, y], ...]]] }"""
    with tempfile.TemporaryDirectory() as tmp:
        path = f'{tmp}/x.geojson'
        subprocess.run(['mapshaper-xl', '6gb', sys.argv[1], '-filter', 'mz > 0', '-filter-fields', 'sid,iso',
                        '-simplify', f'interval={interval}', 'keep-shapes', '-o', path, 'format=geojson', 'precision=0.002'], check=True)
        features = json.loads(pathlib.Path(path).read_text())['features']
    result = {}
    for f in features:
        g = f['geometry'] or {'type': 'MultiPolygon', 'coordinates': []}
        result[f['properties']['iso'], f['properties']['sid']] = g['coordinates'] if g['type'] == 'MultiPolygon' else [g['coordinates']]
    return result


def in_place(polygons, sid):
    """Rough shapes of tiny districts can vanish or slide away: is the point of the district still (almost) in one of them?"""
    x, y = points[sid]
    for ring in (p[0] for p in polygons if p and len(p[0]) >= 4):
        xs, ys = [c[0] for c in ring], [c[1] for c in ring]
        if min(xs) - 0.03 < x < max(xs) + 0.03 and min(ys) - 0.03 < y < max(ys) + 0.03:
            return True
    return False


def pack(ring):
    px = py = 0
    flat = []
    for x, y in ring:
        x, y = round(x * 500), round(y * 500)
        flat += [x - px, y - py]
        px, py = x, y
    return flat


rough = simplified(3000)  # 3 km is about a pixel on the zooms where these districts are missing
fine = simplified(300)
files = collections.defaultdict(dict)
for (iso, sid), polygons in rough.items():
    if not in_place(polygons, sid):
        polygons = fine[iso, sid]
    if not in_place(polygons, sid):  # an island of a few hundred metres: a small square
        x, y = points[sid]
        polygons = [[[[x - .004, y - .004], [x + .004, y - .004], [x + .004, y + .004], [x - .004, y + .004], [x - .004, y - .004]]]]
    files[iso][sid] = [[pack(r) for r in p] for p in polygons]

out.mkdir(parents=True, exist_ok=True)
for old in out.glob('*.json'):
    old.unlink()
for iso, districts in files.items():
    (out / f'{iso}.json').write_text(json.dumps(districts, separators=(',', ':')))
print(len(files), 'countries,', sum(p.stat().st_size for p in out.glob('*.json')) // 1024, 'KB')
