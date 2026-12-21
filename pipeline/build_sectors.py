"""Builds gap-free sectors with accurate borders.

Districts and country outlines come from geoBoundaries gbOpen (national sources).
Natural Earth 10m (Ukraine point of view, so Crimea is Ukraine) is only the referee: where two countries'
data overlap it decides who owns the overlap, and land that no geoBoundaries data covers goes to the
Natural Earth owner. Land that no district covers is merged into the neighbouring district.

Usage: python3 build_sectors.py <raw_dir> <out_dir>
Writes: sectors.geojson, regions.geojson, countries.geojson in <out_dir>.
"""
import json
import sys
from collections import defaultdict
from pathlib import Path

import shapely
from shapely.geometry import mapping, shape
from shapely.strtree import STRtree

raw, out = Path(sys.argv[1]), Path(sys.argv[2])
out.mkdir(parents=True, exist_ok=True)
MIN_AREA = 1e-7  # square degrees; anything smaller is a sliver


def code_of(p):
    for key in ("ISO_A3_EH", "ISO_A3", "ADM0_A3"):
        c = p.get(key)
        if c and c != "-99":
            return {"KOS": "XKX", "PSX": "PSE"}.get(c, c)
    return None


def polys(g):
    """Polygon parts of any geometry, slivers dropped."""
    g = shapely.make_valid(g)
    parts = [x for x in getattr(g, "geoms", [g]) if x.geom_type in ("Polygon", "MultiPolygon")]
    out_parts = []
    for x in parts:
        out_parts.extend(getattr(x, "geoms", [x]))
    return [x for x in out_parts if x.area > MIN_AREA]


GRID = 0.05  # degrees (~5 km)


def split_gaps(gaps):
    """Long gaps (a strip along a whole border) are cut into ~5 km cells, so each cell
    joins the district next to it instead of the whole strip joining one district."""
    for gap in gaps:
        x0, y0, x1, y1 = gap.bounds
        if max(x1 - x0, y1 - y0) <= GRID:
            yield gap
            continue
        xs = [x0 + i * GRID for i in range(int((x1 - x0) / GRID) + 1)]
        ys = [y0 + j * GRID for j in range(int((y1 - y0) / GRID) + 1)]
        cells = shapely.box([x for x in xs for _ in ys], [y for _ in xs for y in ys],
                            [x + GRID for x in xs for _ in ys], [y + GRID for _ in xs for y in ys])
        prepared = shapely.prepare(gap) or gap
        hit = cells[shapely.intersects(gap, cells)]
        for part in shapely.intersection(gap, hit):
            yield from polys(part)


def load(path):
    return json.loads(path.read_text(encoding="utf-8"))["features"]


# ---- Countries
units = []
for f in load(raw / "ne_countries.geojson"):
    p = f["properties"]
    code = code_of(p)
    if not code:
        continue
    units.append({"code": code, "name": p.get("NAME_EN") or code, "geom": shapely.make_valid(shape(f["geometry"]))})
# one unit per code (a country and its small territories with the same code)
merged = {}
for u in units:
    if u["code"] in merged:
        merged[u["code"]]["geom"] = shapely.union_all([merged[u["code"]]["geom"], u["geom"]])
    else:
        merged[u["code"]] = dict(u)
units = list(merged.values())
print("countries:", len(units))

# ---- Districts and regions from geoBoundaries
gb = raw / "gb"
districts = []  # dict(code, sid, name, geom, rid)
regions_src = {}  # rid -> (code, name)
for code in sorted({u["code"] for u in units}):
    adm1_path, adm2_path = gb / f"{code}_ADM1.geojson", gb / f"{code}_ADM2.geojson"
    adm1 = load(adm1_path) if adm1_path.exists() else []
    adm2 = load(adm2_path) if adm2_path.exists() else []
    a1 = [(f["properties"]["shapeID"], f["properties"].get("shapeName") or "-", shapely.make_valid(shape(f["geometry"]))) for f in adm1]
    for rid, name, _ in a1:
        regions_src[rid] = (code, name)
    a1_tree = STRtree([g for _, _, g in a1]) if a1 else None
    level = adm2 or adm1
    for f in level:
        p = f["properties"]
        g = shapely.make_valid(shape(f["geometry"]))
        rid = None
        if level is adm2 and a1_tree is not None:
            pt = g.representative_point()
            hits = [i for i in a1_tree.query(pt) if a1[i][2].contains(pt)]
            if not hits:
                hits = [int(a1_tree.nearest(pt))]
            rid = a1[hits[0]][0]
        elif level is adm1:
            rid = p["shapeID"]
        districts.append({"code": code, "sid": p["shapeID"], "name": p.get("shapeName") or "-", "geom": g, "rid": rid})
print("source districts:", len(districts))

tree = STRtree([d["geom"] for d in districts])
by_code = defaultdict(list)
for i, d in enumerate(districts):
    by_code[d["code"]].append(i)

# ---- Country territory: geoBoundaries outline, Natural Earth only where data overlaps or is missing
G = {}
for code, idx in by_code.items():
    G[code] = shapely.make_valid(shapely.union_all([districts[i]["geom"] for i in idx]))
NE = {u["code"]: u["geom"] for u in units}
for code, g in NE.items():
    G.setdefault(code, g)
g_codes = list(G)
g_tree = STRtree([G[c] for c in g_codes])
for n_unit, u in enumerate(units):
    c = u["code"]
    own, ne = G[c], NE[c]
    if n_unit % 25 == 0:
        print(f"  territory {n_unit}/{len(units)}", flush=True)
    near = [g_codes[j] for j in g_tree.query(shapely.union_all([own.envelope, ne.envelope])) if g_codes[j] != c]
    shapely.prepare(own)
    shapely.prepare(ne)
    lost, ne_covered = [], [ne.intersection(own)] if own is not ne else [ne]
    for d in near:
        gd = G[d]
        if own.intersects(gd):
            # where another country's data overlaps ours, Natural Earth decides
            ov = own.intersection(gd)
            gone = ov.difference(ne)
            if not gone.is_empty:
                lost.append(gone)
        if ne.intersects(gd):
            ne_covered.append(ne.intersection(gd))
    keep = own.difference(shapely.union_all(lost)) if lost else own
    # plus Natural Earth land that nobody's data covers
    extra = ne.difference(shapely.union_all(ne_covered))
    u["geom"] = shapely.make_valid(shapely.union_all(polys(keep) + polys(extra)))
del G, g_tree, NE  # free memory before clipping
import gc
gc.collect()
print("territories done")

# ---- Trim the sea: some district data includes coastal waters (e.g. around Sevastopol).
# Keep land plus a 5 km margin, so detailed coastlines from geoBoundaries survive.
land_parts = []
for name in ("ne_land.geojson", "ne_islands.geojson"):
    path = raw / name
    if path.exists():
        for f in load(path):
            land_parts.extend(polys(shape(f["geometry"])))
if land_parts:
    land_tree = STRtree(land_parts)
    for u in units:
        near = land_tree.query(u["geom"])
        if not len(near):
            continue
        mask = shapely.union_all([land_parts[i] for i in near]).buffer(0.05, quad_segs=2)
        u["geom"] = shapely.make_valid(shapely.union_all(polys(u["geom"].intersection(mask))) )
    print("sea trimmed")

# ---- Clip districts to countries and fill the gaps
sectors = []
stats = defaultdict(int)
for n_unit, u in enumerate(units):
    U = u["geom"]
    if n_unit % 25 == 0:
        print(f"  {n_unit}/{len(units)} {u['code']}", flush=True)
    pieces = []  # dict(sid, name, rid, geom)

    def take(idx_list, area, foreign):
        taken = []
        for i in idx_list:
            d = districts[i]
            if not d["geom"].intersects(area):
                continue
            g = shapely.union_all(polys(d["geom"].intersection(area)))
            if g.is_empty or g.area <= MIN_AREA:
                continue
            # A neighbour's district only counts if most of it lies here (a disputed area such as
            # Western Sahara). Thin strips along a border are just data mismatch: they become gaps.
            if foreign and g.area < 0.5 * d["geom"].area:
                continue
            sid = d["sid"] if not foreign else f"{d['sid']}@{u['code']}"
            rid = d["rid"]
            if rid and foreign:
                rid = f"{rid}@{u['code']}"
            taken.append({"sid": sid, "name": d["name"], "rid": rid, "src": d["code"], "geom": g})
        return taken

    own = take(by_code.get(u["code"], []), U, False)
    pieces.extend(own)
    covered = shapely.union_all([p["geom"] for p in pieces]) if pieces else shapely.Polygon()
    rest = U.difference(covered) if pieces else U
    # Land of this country covered by another country's districts (disputed areas, de facto borders)
    if rest.area > MIN_AREA:
        cand = [i for i in tree.query(rest) if districts[i]["code"] != u["code"]]
        foreign = take(cand, rest, True)
        # one foreign district per spot: drop overlaps by order
        acc = shapely.Polygon()
        for p in foreign:
            g = p["geom"].difference(acc) if not acc.is_empty else p["geom"]
            parts = polys(g)
            if not parts:
                continue
            p["geom"] = shapely.union_all(parts)
            acc = shapely.union_all([acc, p["geom"]])
            pieces.append(p)
            stats["foreign"] += 1
        rest = rest.difference(acc) if not acc.is_empty else rest

    if not pieces:
        pieces.append({"sid": f"{u['code']}-0", "name": u["name"], "rid": f"{u['code']}-R", "src": u["code"], "geom": U})
        regions_src.setdefault(f"{u['code']}-R", (u["code"], u["name"]))
        stats["whole_country"] += 1
        rest = shapely.Polygon()

    # Merge leftover slivers and gaps into the neighbour with the longest shared edge
    ptree = STRtree([p["geom"] for p in pieces])
    extra = defaultdict(list)
    island = 0
    for gap in split_gaps(polys(rest)):
        zone = gap.buffer(1e-5)  # the gap is small, so buffering it is cheap
        near = ptree.query(zone)
        best, best_len = None, 0.0
        for j in near:
            length = pieces[j]["geom"].boundary.intersection(zone).length
            if length > best_len:
                best, best_len = j, length
        if best is None:
            if gap.area > 0.02:  # a sizeable island on its own
                island += 1
                pieces.append({"sid": f"{u['code']}-isl{island}", "name": u["name"], "rid": None, "src": u["code"], "geom": gap})
                stats["islands"] += 1
                continue
            best = int(ptree.nearest(gap))
        extra[best].append(gap)
        stats["gaps_merged"] += 1
    for j, gaps in extra.items():
        pieces[j]["geom"] = shapely.union_all([pieces[j]["geom"], *gaps])

    for p in pieces:
        p["iso"] = u["code"]
        sectors.append(p)

# Unique ids (a district split by a border keeps one id per country)
seen = defaultdict(int)
for s in sectors:
    seen[s["sid"]] += 1
    if seen[s["sid"]] > 1:
        s["sid"] = f"{s['sid']}#{seen[s['sid']]}"

print("sectors:", len(sectors), dict(stats))

# ---- Game adjustments (pipeline/adjustments.json)
import math
import numpy as np

adj = json.loads((Path(__file__).parent / "adjustments.json").read_text(encoding="utf-8"))
for ch in adj.get("owner_changes", []):
    names = set(ch["sectors"])
    for sct in sectors:
        if sct["iso"] == ch["iso"] and sct["name"] in names:
            sct["iso"] = ch["to"]

# Exact occupation polygons, if provided: districts crossed by the line are cut in two.
occ_path = Path(__file__).parent / "occupation.geojson"
if occ_path.exists():
    occ_feats = load(occ_path)
    for of in occ_feats:
        op = of["properties"]
        occ = shapely.make_valid(shape(of["geometry"]))
        new = []
        for sct in sectors:
            if sct["iso"] != op["owner"] or not sct["geom"].intersects(occ):
                continue
            inside = shapely.union_all(polys(sct["geom"].intersection(occ)) or [shapely.Polygon()])
            share = inside.area / sct["geom"].area
            if share > 0.95:
                sct["ctrl"] = op["controller"]
            elif share > 0.05:
                outside = shapely.union_all(polys(sct["geom"].difference(occ)) or [shapely.Polygon()])
                sct["geom"] = outside
                new.append({**sct, "sid": sct["sid"] + "-occ", "geom": inside, "ctrl": op["controller"]})
        sectors.extend(new)
        print("occupation polygon: cut", len(new), "districts")


def km2(g):
    lat = g.centroid.y
    return g.area * 111.32 ** 2 * math.cos(math.radians(lat))


def split_big(sct, n, rng):
    g = sct["geom"]
    x0, y0, x1, y1 = g.bounds
    pts = []
    tries = 0
    shapely.prepare(g)
    while len(pts) < n * 40 and tries < n * 4000:
        tries += 1
        xs = rng.uniform(x0, x1, 2000)
        ys = rng.uniform(y0, y1, 2000)
        ok = shapely.contains_xy(g, xs, ys)
        pts.extend(zip(xs[ok], ys[ok]))
    pts = np.array(pts[: n * 40])
    if len(pts) < n:
        return [sct]
    # k-means, with x scaled by cos(lat) so cells are roughly round on the ground
    k = math.cos(math.radians(g.centroid.y))
    xy = pts * [k, 1]
    centres = xy[rng.choice(len(xy), n, replace=False)]
    for _ in range(25):
        lab = np.argmin(((xy[:, None, :] - centres[None]) ** 2).sum(2), 1)
        for i in range(n):
            if (lab == i).any():
                centres[i] = xy[lab == i].mean(0)
    centres = centres / [k, 1]
    cells = shapely.voronoi_polygons(shapely.MultiPoint(centres), extend_to=shapely.box(x0 - 1, y0 - 1, x1 + 1, y1 + 1))
    out_parts = []
    for i, cell in enumerate(cells.geoms):
        part = polys(g.intersection(cell))
        if part:
            out_parts.append({**sct, "sid": f"{sct['sid']}.{i + 1}", "name": f"{sct['name']} {i + 1}",
                              "geom": shapely.union_all(part)})
    return out_parts or [sct]


cfg = adj.get("split", {})
rng = np.random.default_rng(7)
result = []
n_split = 0
for sct in sectors:
    a = km2(sct["geom"])
    if a > cfg.get("max_km2", 1e12):
        n = min(cfg.get("max_parts", 50), math.ceil(a / cfg.get("target_km2", a)))
        parts = split_big(sct, n, rng)
        n_split += len(parts) > 1
        result.extend(parts)
    else:
        result.append(sct)
sectors = result
print("split", n_split, "big sectors; sectors now", len(sectors))


def write(path, feats):
    """Streams features to disk one by one (the whole collection would not fit in memory)."""
    with open(path, "w", encoding="utf-8") as fh:
        fh.write('{"type":"FeatureCollection","features":[\n')
        for i, f in enumerate(feats):
            if i:
                fh.write(",\n")
            fh.write(json.dumps(f, ensure_ascii=False, separators=(",", ":")))
        fh.write("\n]}\n")


def geo(g):
    return mapping(shapely.set_precision(g, 1e-5))


del districts, tree
gc.collect()
write(out / "sectors.geojson", (
    {"type": "Feature", "properties": {"sid": s["sid"], "iso": s["iso"], "name": s["name"], "rid": s["rid"], "ctrl": s.get("ctrl")},
     "geometry": geo(s["geom"])}
    for s in sectors
))

# Regions: dissolved from their sectors so the lines match exactly
by_rid = defaultdict(list)
for s in sectors:
    if s["rid"]:
        by_rid[s["rid"]].append(s)
def region_feats():
    for rid, ss in by_rid.items():
        base = rid.split("@")[0]
        name = regions_src.get(base, (None, "-"))[1]
        yield {"type": "Feature", "properties": {"rid": rid, "iso": ss[0]["iso"], "name": name},
               "geometry": geo(shapely.union_all([s["geom"] for s in ss]))}


write(out / "regions.geojson", region_feats())
print("regions:", len(by_rid))

# Country shapes (countries.geojson) are dissolved from sectors.geojson by mapshaper in build.sh.
