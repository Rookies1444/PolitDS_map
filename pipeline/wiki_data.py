"""Starting population, GDP and average salary from English Wikipedia lists.

Data is kept in pipeline/wiki/*.txt (name;value), copied from:
  - List of countries and dependencies by population
  - List of countries by GDP (nominal)  (IMF estimate, millions of US$)
  - List of countries by average wage, List of Asian countries by average wage (gross, US$/month),
    List of American countries by monthly average wage (net, US$/month)
Run: python3 pipeline/wiki_data.py  ->  pipeline/economy.json, and patches web/public/data/state.json.
"""
import json
import pathlib

here = pathlib.Path(__file__).resolve().parent
root = here.parent
state_path = root / "web" / "public" / "data" / "state.json"
state = json.loads(state_path.read_text(encoding="utf-8"))

ALIASES = {
    "China": "CHN", "DR Congo": "COD", "Democratic Republic of the Congo": "COD", "Congo": "COG", "Republic of the Congo": "COG",
    "Ivory Coast": "CIV", "Czech Republic": "CZE", "South Korea": "KOR", "North Korea": "PRK", "Russia": "RUS",
    "Iran": "IRN", "Syria": "SYR", "Laos": "LAO", "Vietnam": "VNM", "Taiwan": "TWN", "Moldova": "MDA",
    "Tanzania": "TZA", "Bolivia": "BOL", "Venezuela": "VEN", "Brunei": "BRN", "Cape Verde": "CPV",
    "Timor-Leste": "TLS", "Eswatini": "SWZ", "Palestine": "PSE", "Kosovo": "XKX", "Hong Kong": "HKG",
    "Macau": "MAC", "Micronesia": "FSM", "Federated States of Micronesia": "FSM", "Vatican City": "VAT",
    "São Tomé and Príncipe": "STP", "Gambia": "GMB", "Bahamas": "BHS", "North Macedonia": "MKD",
    "United States": "USA", "United Kingdom": "GBR", "Turkey": "TUR", "Western Sahara": "ESH",
    "Northern Cyprus": "CYN", "Transnistria": "PMR", "Abkhazia": "ABK", "South Ossetia": "SOS",
    "Saint Martin": "MAF", "Sint Maarten": "SXM", "Curaçao": "CUW", "Saint Barthélemy": "BLM",
    "U.S. Virgin Islands": "VIR", "British Virgin Islands": "VGB", "Falkland Islands": "FLK",
    "Saint Helena, Ascension and Tristan da Cunha": "SHN", "Pitcairn Islands": "PCN",
    "Wallis and Futuna": "WLF", "Saint Pierre and Miquelon": "SPM", "Jersey": "JEY", "Guernsey": "GGY",
    "Isle of Man": "IMN", "Faroe Islands": "FRO", "Cook Islands": "COK", "Niue": "NIU",
}

by_name = {}
for c in state["countries"]:
    for n in (c["name_en"], c["name_uk"]):
        if n:
            by_name[n.lower()] = c["code"]
known = {c["code"] for c in state["countries"]}


def code_of(name):
    return ALIASES.get(name) or by_name.get(name.lower())


def read(fname):
    out, missing = {}, []
    for line in (here / "wiki" / fname).read_text(encoding="utf-8").splitlines():
        if not line.strip() or line.startswith("#"):
            continue
        name, value = line.rsplit(";", 1)
        code = code_of(name.strip())
        if not code or code not in known:
            missing.append(name)
            continue
        out.setdefault(code, int(value))  # first value wins (lists are in priority order)
    return out, missing


eco = {}
for field, fname in (("population", "population.txt"), ("gdp_musd", "gdp.txt"), ("avg_salary", "salary.txt")):
    values, missing = read(fname)
    for code, v in values.items():
        eco.setdefault(code, {})[field] = v
    print(f"{field}: {len(values)} countries; not on the map: {', '.join(missing) or '-'}")

(here / "economy.json").write_text(json.dumps(eco, ensure_ascii=False, indent=0, sort_keys=True), encoding="utf-8")
for c in state["countries"]:
    c.update(eco.get(c["code"], {}))
state_path.write_text(json.dumps(state, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
print("countries with salary:", sum(1 for c in state["countries"] if c.get("avg_salary")), "/", len(state["countries"]))
