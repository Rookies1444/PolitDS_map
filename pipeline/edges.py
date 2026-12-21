"""Turns the shared borders between districts into lines, so the map can draw country borders that follow ownership.

Input: a TopoJSON of the sectors (mapshaper keeps each shared border as one arc).
Output: edges.geojson, one LineString per border piece with the districts on both sides:
  a, b   - sector ids on each side (b is empty on a coast)
  ia, ib - their owners at the start of the wipe
The site shows an edge as a country border when the current owners of a and b differ.

Usage: python3 edges.py <sectors.topojson> <edges.geojson>
"""
import json
import sys
from collections import defaultdict

src, dst = sys.argv[1], sys.argv[2]
topo = json.load(open(src, encoding="utf-8"))
obj = next(iter(topo["objects"].values()))
arcs = topo["arcs"]
transform = topo.get("transform")


def decode(arc):
    if not transform:
        return arc
    (sx, sy), (tx, ty) = transform["scale"], transform["translate"]
    out, x, y = [], 0, 0
    for dx, dy in arc:
        x += dx
        y += dy
        out.append([x * sx + tx, y * sy + ty])
    return out


users = defaultdict(list)  # arc index -> [(sid, iso)]


def walk(rings, props):
    for ring in rings:
        for a in ring:
            users[a if a >= 0 else ~a].append((props["sid"], props["iso"]))


for g in obj["geometries"]:
    props = g.get("properties") or {}
    if g["type"] == "Polygon":
        walk(g["arcs"], props)
    elif g["type"] == "MultiPolygon":
        for poly in g["arcs"]:
            walk(poly, props)

n = 0
with open(dst, "w", encoding="utf-8") as fh:
    fh.write('{"type":"FeatureCollection","features":[\n')
    for i, us in users.items():
        (a, ia) = us[0]
        (b, ib) = us[1] if len(us) > 1 and us[1][0] != a else ("", "")
        if a == b:
            continue
        coords = [[round(x, 5), round(y, 5)] for x, y in decode(arcs[i])]
        if len(coords) < 2:
            continue
        f = {"type": "Feature", "properties": {"a": a, "b": b, "ia": ia, "ib": ib},
             "geometry": {"type": "LineString", "coordinates": coords}}
        fh.write(("," if n else "") + json.dumps(f, separators=(",", ":")) + "\n")
        n += 1
    fh.write("]}\n")
print("edges:", n)
