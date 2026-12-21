"""Finds the "coast" edges that are really inside the land and gives them their real neighbour.

edges.py marks a border piece with no district on the other side as a coast (b = ""). Where two
districts do not quite touch (a hairline gap in the source data), that piece also has no neighbour, and
the site drew it as a country border in the middle of the land. Here each such piece is tested: a point
a little to each side of it; if the far side is another district, that district becomes its neighbour.

Usage: python3 edges_fix.py <sectors.geojson> <edges.geojson>   (rewrites edges.geojson in place)
"""
import json
import math
import os
import sys

import numpy as np
import shapely
from shapely.geometry import shape

sectors_path, edges_path = sys.argv[1], sys.argv[2]


def features(path):
    with open(path, encoding="utf-8") as fh:
        for line in fh:
            line = line.strip().strip(",")
            if line.startswith('{"type":"Feature"'):
                yield json.loads(line)


sids, isos, geoms = [], [], []
for f in features(sectors_path):
    sids.append(f["properties"]["sid"])
    isos.append(f["properties"]["iso"])
    geoms.append(shape(f["geometry"]))
tree = shapely.STRtree(geoms)
print("sectors:", len(geoms), flush=True)

edges = list(features(edges_path))
coast = [i for i, e in enumerate(edges) if not e["properties"]["b"]]
print("edges:", len(edges), "without neighbour:", len(coast), flush=True)

# test points: from the middle of each piece, a step to each side, at a few distances (degrees)
STEPS = (0.0004, 0.0012, 0.0025)
pts, owner, side, step = [], [], [], []
for k, i in enumerate(coast):
    c = edges[i]["geometry"]["coordinates"]
    j = max(0, len(c) // 2 - 1)
    (x1, y1), (x2, y2) = c[j], c[j + 1]
    mx, my = (x1 + x2) / 2, (y1 + y2) / 2
    dx, dy = x2 - x1, y2 - y1
    n = math.hypot(dx, dy) or 1.0
    nx, ny = -dy / n, dx / n
    for si, s in enumerate(STEPS):
        for sign in (1, -1):
            pts.append((mx + sign * s * nx, my + sign * s * ny))
            owner.append(k)
            side.append(sign)
            step.append(si)
pts = shapely.points(np.array(pts))
hit_pt, hit_geom = tree.query(pts, predicate="intersects")

# hits[k][sign] = [(step, sector index), ...]
hits = {}
for p, g in zip(hit_pt, hit_geom):
    hits.setdefault(owner[p], {1: [], -1: []})[side[p]].append((step[p], g))

found = {}
for k, h in hits.items():
    a = edges[coast[k]]["properties"]["a"]
    own = [sg for sg in (1, -1) if h[sg] and sids[min(h[sg])[1]] == a]
    if len(own) != 1:
        continue  # cannot tell which side is the district itself
    far = sorted(x for x in h[-own[0]] if sids[x[1]] != a)
    if far:
        found[k] = far[0][1]

for k, g in found.items():
    p = edges[coast[k]]["properties"]
    p["b"], p["ib"] = sids[g], isos[g]
print("inland edges fixed:", len(found), flush=True)

tmp = edges_path + ".tmp"
with open(tmp, "w", encoding="utf-8") as fh:
    fh.write('{"type":"FeatureCollection","features":[\n')
    for n, e in enumerate(edges):
        fh.write(("," if n else "") + json.dumps(e, ensure_ascii=False, separators=(",", ":")) + "\n")
    fh.write("]}\n")
os.replace(tmp, edges_path)
