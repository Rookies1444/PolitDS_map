"""Every district for the first fill of the database from the admin panel (instead of pasting seed.sql).

Writes web/public/data/seed_sectors.json: [[sid, rid or null, name, orig_owner, owner, controller], ...]
Owners and controllers include the starting changes from state.json (occupied areas, Transnistria, breakaway states).
Run after prepare.py and breakaway.py: python3 pipeline/seed_json.py [OUT_DIR]
"""
import json
import pathlib
import sys

here = pathlib.Path(__file__).resolve().parent
root = here.parent
out = pathlib.Path(sys.argv[1]) if len(sys.argv) > 1 else here / "out"
data = root / "web" / "public" / "data"
state = json.loads((data / "state.json").read_text(encoding="utf-8"))
over = {o["sid"]: o for o in state["overrides"]}

rows = []
for line in (out / "sectors.geojson").open(encoding="utf-8"):
    line = line.strip().strip(",")
    if not line.startswith('{"type":"Feature"'):
        continue
    p = json.loads(line)["properties"]
    o = over.get(p["sid"], {})
    rows.append([p["sid"], p.get("rid") or None, p.get("name") or p["sid"], p["iso"],
                 o.get("owner", p["iso"]), o.get("controller", o.get("owner", p["iso"]))])
(data / "seed_sectors.json").write_text(json.dumps(rows, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
meta = {"countries": len(state["countries"]), "regions": len(state.get("regions", {})), "sectors": len(rows),
        "alliances": len(state.get("alliances", [])), "custom": len(state.get("custom", [])), "shapes": len(state.get("shapes", {}))}
(data / "seed_meta.json").write_text(json.dumps(meta), encoding="utf-8")  # what a full database holds
print("seed_sectors.json:", len(rows), "districts;", meta)
