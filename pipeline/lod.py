"""Level of detail: things too small to see when the map is zoomed out still cost download and drawing time.
Give each feature its first zoom («mz») so the world view loads only what is big enough to see:

- edges (border lines): by the length of the whole border they are part of;
- sectors (districts): by their size; a district left out of a far zoom is under a pixel there, and the
  `countries` layer under the districts fills the gap in the country's colour;
- regions: only from zoom 3, where their outlines are first drawn.

Usage: python3 lod.py OUT_DIR   (rewrites edges/sectors/regions.geojson in place, writes lod_filter.json)
tippecanoe then keeps a feature in a tile only from its first zoom: -J OUT_DIR/lod_filter.json
(the feature-level «tippecanoe.minzoom» does not work with these options in tippecanoe 2.49: it empties the tiles).
"""
import json
import math
import os
import sys

EDGE_PX = 2         # a border piece shorter than this on screen is left out of that zoom
SECTOR_PX = 4       # a district smaller than this (square root of its area) too: the country layer shows under it
TILE_PX = 512       # MapLibre draws vector tiles at 512 px
MAX_Z = 10
REGIONS_FROM = 3


def stretch(lat):
    """Web Mercator draws everything 1/cos(lat) times bigger away from the equator."""
    return 1 / max(math.cos(math.radians(lat)), 0.1)


def zoom_for(size_deg, min_px):
    """First zoom where something `size_deg` degrees (at the equator) big is `min_px` pixels on screen."""
    if size_deg <= 0:
        return MAX_Z
    z = math.ceil(math.log2(min_px * 360 / (TILE_PX * size_deg)))
    return max(0, min(MAX_Z, z))


def line_length(coords):
    total = 0.0
    for (x1, y1), (x2, y2) in zip(coords, coords[1:]):
        total += math.hypot(x2 - x1, y2 - y1) * stretch((y1 + y2) / 2)
    return total


def ring_area(ring):
    a = 0.0
    for (x1, y1), (x2, y2) in zip(ring, ring[1:]):
        a += (x2 - x1) * (y2 + y1)
    return abs(a) / 2


def polygon_size(geom):
    """Square root of the on-screen area, in degrees at the equator."""
    polys = geom['coordinates'] if geom['type'] == 'MultiPolygon' else [geom['coordinates']]
    area = 0.0
    for poly in polys:
        if not poly or not poly[0]:
            continue
        lat = sum(p[1] for p in poly[0]) / len(poly[0])
        area += max(ring_area(poly[0]) - sum(ring_area(h) for h in poly[1:]), 0) * stretch(lat) ** 2
    return math.sqrt(area)


def rewrite(path, fn, prepare=None):
    with open(path) as f:
        data = json.load(f)
    if prepare:
        fn = prepare(data['features'])
    hist = {}
    for feat in data['features']:
        z = fn(feat)
        feat.pop('tippecanoe', None)
        feat['properties']['mz'] = z
        hist[z] = hist.get(z, 0) + 1
    with open(path, 'w') as f:
        json.dump(data, f, separators=(',', ':'))
    print(os.path.basename(path), 'by first zoom:', dict(sorted(hist.items())))


def edge_lengths(features):
    """A border between two districts (or a district's coast) is often cut into many short pieces.
    Judge every piece by the whole border it belongs to, so a long coast never turns into a dashed line."""
    total = {}
    for feat in features:
        p = feat['properties']
        g = feat['geometry']
        lines = g['coordinates'] if g['type'] == 'MultiLineString' else [g['coordinates']]
        key = tuple(sorted((p.get('a') or '', p.get('b') or '')))
        total[key] = total.get(key, 0.0) + sum(line_length(c) for c in lines)
    return total


def edge_zoom_by_border(total):
    def fn(feat):
        p = feat['properties']
        return zoom_for(total[tuple(sorted((p.get('a') or '', p.get('b') or '')))], EDGE_PX)
    return fn


def sector_zoom(feat):
    g = feat['geometry']
    if not g or g['type'] not in ('Polygon', 'MultiPolygon'):
        return 0
    return zoom_for(polygon_size(g), SECTOR_PX)


def write_filter(out):
    # keep a feature at zoom z when its first zoom mz <= z; at the last zoom keep everything
    rule = ['any', ['>=', '$zoom', MAX_Z]] + [['all', ['==', '$zoom', z], ['<=', 'mz', z]] for z in range(MAX_Z)]
    with open(os.path.join(out, 'lod_filter.json'), 'w') as f:
        json.dump({layer: rule for layer in ('edges', 'sectors', 'regions')}, f)


def main(out):
    write_filter(out)
    rewrite(os.path.join(out, 'edges.geojson'), None, lambda feats: edge_zoom_by_border(edge_lengths(feats)))
    rewrite(os.path.join(out, 'sectors.geojson'), sector_zoom)
    rewrite(os.path.join(out, 'regions.geojson'), lambda f: REGIONS_FROM)


if __name__ == '__main__':
    main(sys.argv[1])
