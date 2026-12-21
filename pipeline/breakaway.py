"""De facto independent states that the base data (Natural Earth, Ukraine's point of view) puts inside other
countries: Kosovo, Northern Cyprus, Abkhazia, South Ossetia, Somaliland.

Runs after prepare.py and patches its output (supabase/seed.sql, web/public/data/state.json):
  - mode "assign": whole districts that lie mostly (>50%) inside the polygon go to the new country;
  - mode "cut": districts are cut along the polygon. The part inside becomes a hand-drawn region of the new
    country (custom_sectors), the rest stays with the old owner as a reshaped district (sector_shapes).
    For Kosovo the inside parts are regrouped by Kosovo's own districts (feature property "piece").
Polygons: pipeline/breakaway.geojson (geoBoundaries XKX ADM1, Natural Earth 10m countries / disputed areas).

Usage: python3 pipeline/breakaway.py [OUT_DIR]   (OUT_DIR defaults to pipeline/out)
"""
import json
import math
import pathlib
import re
import sys

from shapely.geometry import mapping, shape
from shapely.ops import unary_union
from shapely import set_precision

here = pathlib.Path(__file__).resolve().parent
root = here.parent
out = pathlib.Path(sys.argv[1]) if len(sys.argv) > 1 else here / "out"

COUNTRIES = {
    # code: (old owner, name_uk, name_en, iso2 for the flag or None, colour, population, GDP in M$)
    "XKX": ("SRB", "Косово", "Kosovo", "XK", "#7f9bd6", 1582322, 14053),
    "CYN": ("CYP", "Північний Кіпр", "Northern Cyprus", None, "#d8352a", 476214, 3600),
    "ABK": ("GEO", "Абхазія", "Abkhazia", None, "#4fb3c4", 244236, None),
    "SOS": ("GEO", "Південна Осетія", "South Ossetia", None, "#e0a030", 56520, None),
    "SOL": ("SOM", "Сомаліленд", "Somaliland", None, "#c0399b", 5096159, None),
}
LABELS = {"XKX": [20.86, 42.59], "CYN": [33.55, 35.27], "ABK": [41.28, 43.06], "SOS": [44.13, 42.39], "SOL": [46.73, 9.44]}

WHOLE = 0.97      # cut: a district this much inside goes over whole
MIN_SHARE = 0.03  # cut: smaller overlaps are ignored (border noise) ...
MIN_KM2 = 15      # ... unless they are bigger than this


def km2(g):
    if g.is_empty:
        return 0.0
    lat = g.centroid.y
    return g.area * 111.32 * 111.32 * math.cos(math.radians(lat))


def clean(g):
    g = set_precision(g.buffer(0), 1e-6)
    polys = [p for p in getattr(g, "geoms", [g]) if p.geom_type == "Polygon" and km2(p) > 0.05]
    return unary_union(polys) if polys else None


def fill_small_holes(p, max_km2=3):
    from shapely.geometry import Polygon
    return Polygon(p.exterior, [r for r in p.interiors if km2(Polygon(r)) > max_km2])


def fill_small_holes_all(g):
    return unary_union([fill_small_holes(p, 0.5) for p in getattr(g, "geoms", [g]) if p.geom_type == "Polygon"])


zones = json.loads((here / "breakaway.geojson").read_text(encoding="utf-8"))["features"]
old_owners = {v[0] for v in COUNTRIES.values()}

sectors = {}
for line in (out / "sectors.geojson").open(encoding="utf-8"):
    line = line.strip().rstrip(",")
    if not line.startswith('{"type":"Feature"'):
        continue
    f = json.loads(line)
    if f["properties"]["iso"] in old_owners:
        sectors[f["properties"]["sid"]] = {**f["properties"], "geom": shape(f["geometry"]).buffer(0)}

overrides = []   # (sid, new owner, old owner)
shapes = {}      # sid -> new geometry or None (district fully taken)
pieces = []      # (code, name, geometry)

by_code = {}
for z in zones:
    by_code.setdefault(z["properties"]["code"], []).append(z)

for code, zs in by_code.items():
    old = COUNTRIES[code][0]
    mode = zs[0]["properties"]["mode"]
    poly = unary_union([shape(z["geometry"]).buffer(0) for z in zs])
    mine = [s for s in sectors.values() if s["iso"] == old and s["geom"].intersects(poly)]
    if mode == "assign":
        for s in mine:
            if s["geom"].intersection(poly).area > 0.5 * s["geom"].area:
                overrides.append((s["sid"], code, old))
        continue
    # the inside area as one shape, with pin-holes and specks removed so no crumbs of the old owner stay inside
    inside = unary_union([s["geom"].intersection(poly) for s in mine])
    inside = unary_union([fill_small_holes(p) for p in getattr(inside, "geoms", [inside])
                          if p.geom_type == "Polygon" and km2(p) > 0.5])
    inside_parts = []
    for s in mine:
        inter = clean(s["geom"].intersection(inside))
        if inter is None:
            continue
        share = inter.area / s["geom"].area
        if share >= WHOLE:
            # the whole district goes over, but still as a drawn region: then the country's outline
            # (drawn around all its drawn regions together) runs only along its real border
            shapes[s["sid"]] = None
            inside_parts.append((s, s["geom"]))
            continue
        if share < MIN_SHARE and km2(inter) < MIN_KM2:
            continue
        rest = clean(s["geom"].difference(inter))
        shapes[s["sid"]] = rest
        inside_parts.append((s, inter))
    if "piece" in zs[0]["properties"]:
        # regroup the inside parts by the new country's own districts
        union = unary_union([g for _, g in inside_parts])
        groups = []
        for z in zs:
            g = clean(union.intersection(shape(z["geometry"]).buffer(0)))
            if g is not None:
                groups.append([z["properties"]["piece"], g])
        # bits that fall between the district polygons join the district they touch most (none is dropped,
        # so no gaps open up inside the country)
        leftover = union.difference(unary_union([g for _, g in groups])).buffer(0)
        for bit in getattr(leftover, "geoms", [leftover]):
            if bit.is_empty or bit.geom_type != "Polygon":
                continue
            best = max(groups, key=lambda gr: gr[1].boundary.intersection(bit.buffer(1e-4)).length)
            best[1] = unary_union([best[1], bit])
        for name, g in groups:
            pieces.append((code, name, fill_small_holes_all(g)))
    else:
        for s, g in inside_parts:
            pieces.append((code, s["name"], g))

for code in COUNTRIES:
    n_over = sum(1 for o in overrides if o[1] == code)
    n_piece = sum(1 for p in pieces if p[0] == code)
    area = sum(km2(sectors[o[0]]["geom"]) for o in overrides if o[1] == code) + sum(km2(p[2]) for p in pieces if p[0] == code)
    print(f"{code}: {n_over} districts, {n_piece} cut regions, {area:,.0f} km2")
print("reshaped districts:", len(shapes))


def gj(g):
    return None if g is None else json.loads(json.dumps(mapping(set_precision(g, 1e-5))))


# ---- state.json (offline / demo mode)
state_path = root / "web" / "public" / "data" / "state.json"
state = json.loads(state_path.read_text(encoding="utf-8"))
codes = set(COUNTRIES)
touched = {o[0] for o in overrides} | set(shapes)
state["countries"] = [c for c in state["countries"] if c["code"] not in codes]
for code, (old, uk, en, iso2, colour, pop, gdp) in COUNTRIES.items():
    state["countries"].append({
        "code": code, "name_uk": uk, "name_en": en, "color": colour, "population": pop, "gdp_musd": gdp,
        "avg_salary": None, "label": LABELS[code], "iso2": iso2, "overlord": None, "is_npc": True, "avg_tax": None,
        "flag_url": None, "player": None,
    })
state["overrides"] = [o for o in state["overrides"] if o["sid"] not in touched]
state["overrides"] += [{"sid": sid, "owner": new, "controller": new, "orig": old} for sid, new, old in overrides]
state["custom"] = [{"id": f"b{i + 1}", "name": name, "owner": code, "controller": code, "geometry": gj(g)}
                   for i, (code, name, g) in enumerate(pieces)]
state["shapes"] = {sid: {"geometry": gj(g), "name": sectors[sid]["name"], "rid": sectors[sid]["rid"], "iso": sectors[sid]["iso"]}
                   for sid, g in shapes.items()}
state_path.write_text(json.dumps(state, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")

# ---- seed.sql
def sql(v):
    if v is None:
        return "null"
    if isinstance(v, (int, float)):
        return str(v)
    if not isinstance(v, str):
        v = json.dumps(v, ensure_ascii=False, separators=(",", ":"))
    return "'" + v.replace("'", "''") + "'"


seed_path = root / "supabase" / "seed.sql"
seed = seed_path.read_text(encoding="utf-8")
seed = re.sub(r"-- breakaway start.*?-- breakaway end\n", "", seed, flags=re.S)
lines = ["-- breakaway start (pipeline/breakaway.py)"]
lines.append("insert into countries (code, iso2, name_uk, name_en, color, population, gdp_musd, label_lng, label_lat) values")
lines.append(",\n".join("(" + ", ".join(sql(x) for x in (code, iso2, uk, en, colour, pop, gdp, *LABELS[code])) + ")"
                        for code, (old, uk, en, iso2, colour, pop, gdp) in COUNTRIES.items()) + "\non conflict (code) do nothing;")
for sid, new, old in overrides:
    lines.append(f"update sectors set owner = {sql(new)}, controller = {sql(new)} where sid = {sql(sid)};")
for code, name, g in pieces:
    lines.append("insert into custom_sectors (name, owner, controller, geometry, note) select "
                 f"{sql(name)}, {sql(code)}, {sql(code)}, {sql(gj(g))}::jsonb, 'start' where not exists "
                 f"(select 1 from custom_sectors where note = 'start' and owner = {sql(code)} and name = {sql(name)});")
for sid, g in shapes.items():
    lines.append(f"insert into sector_shapes (sid, geometry) values ({sql(sid)}, {sql(gj(g)) if g is not None else 'null'}"
                 + ("::jsonb" if g is not None else "") + ") on conflict (sid) do nothing;")
lines.append("-- breakaway end\n")
i = seed.rindex("commit;")
seed = seed[:i] + "\n".join(lines) + seed[i:]
seed_path.write_text(seed, encoding="utf-8")
print("patched", state_path.name, "and", seed_path.name)
