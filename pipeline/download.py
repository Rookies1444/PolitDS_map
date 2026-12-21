"""Downloads the source boundaries into <raw_dir> (skips files that are already there).

- Natural Earth 10m countries, Ukraine point of view (Crimea belongs to Ukraine).
- Natural Earth 10m land and minor islands (to trim districts that reach far into the sea).
- geoBoundaries gbOpen ADM1 and ADM2, full resolution, for every country (into gbfull/; build.sh simplifies them).
"""
import concurrent.futures as cf
import json
import sys
import urllib.request
from pathlib import Path

raw = Path(sys.argv[1])
(raw / "gbfull").mkdir(parents=True, exist_ok=True)

NE_URL = "https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_10m_admin_0_countries_ukr.geojson"
NE_BASE = "https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/"
GB_URL = "https://media.githubusercontent.com/media/wmgeolab/geoBoundaries/main/releaseData/gbOpen/{c}/{l}/geoBoundaries-{c}-{l}.geojson"


def fetch(url, path):
    if path.exists():
        return "cached"
    try:
        data = urllib.request.urlopen(url, timeout=900).read()
    except Exception:
        return "missing"
    if not data.startswith(b"{"):
        return "missing"
    path.write_bytes(data)
    return "ok"


ne_path = raw / "ne_countries.geojson"
print("Natural Earth:", fetch(NE_URL, ne_path))
print("land:", fetch(NE_BASE + "ne_10m_land.geojson", raw / "ne_land.geojson"),
      fetch(NE_BASE + "ne_10m_minor_islands.geojson", raw / "ne_islands.geojson"))

codes = set()
for f in json.loads(ne_path.read_text(encoding="utf-8"))["features"]:
    p = f["properties"]
    for key in ("ISO_A3_EH", "ISO_A3", "ADM0_A3"):
        c = p.get(key)
        if c and c != "-99":
            codes.add({"KOS": "XKX", "PSX": "PSE"}.get(c, c))
            break

jobs = [(c, lvl) for c in sorted(codes) for lvl in ("ADM1", "ADM2")]
with cf.ThreadPoolExecutor(8) as pool:
    results = list(pool.map(lambda j: fetch(GB_URL.format(c=j[0], l=j[1]), raw / "gbfull" / f"{j[0]}_{j[1]}.geojson"), jobs))
print("geoBoundaries:", {r: results.count(r) for r in set(results)})
