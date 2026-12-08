import json, os, re, sys, time, urllib.request, urllib.error
from concurrent.futures import ThreadPoolExecutor

HOST = "https://play.pokemonshowdown.com"
toid = lambda t: re.sub(r"[^a-z0-9]", "", str(t).lower())

def get(url):
    for attempt in range(3):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
            with urllib.request.urlopen(req, timeout=30) as r:
                return r.read()
        except urllib.error.HTTPError as e:
            if e.code == 404: return None
            time.sleep(1 + attempt)
        except Exception:
            time.sleep(1 + attempt)
    return None

def save(path, data):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "wb") as f: f.write(data)

for f in ["pokedex", "moves", "learnsets"]:
    d = get(f"{HOST}/data/{f}.json")
    if not d: sys.exit(f"could not download {f}.json")
    save(f"datamon/{f}.json", d); print("saved datamon/%s.json" % f)

dex = json.load(open("datamon/pokedex.json", encoding="utf-8"))
names = {"necrozma-ultra"}
for p in dex.values():
    if 0 < p.get("num", 0) <= 809:
        names.add(toid(p.get("baseSpecies") or p["name"]) + ("-" + toid(p["forme"]) if p.get("forme") else ""))

CHAIN = [("gen5ani", "gif"), ("gen5", "png"), ("ani", "gif"), ("dex", "png")]
STATIC = [CHAIN[1], CHAIN[3]]
def fetch_one(job):
    name, back, chain = job
    for st, ext in chain:
        path = f"sprites/{st}{back}/{name}.{ext}"
        if os.path.exists(path): return 1
        d = get(f"{HOST}/{path}")
        if d: save(path, d); return 1
    return 0
jobs = [(n, b, c) for n in sorted(names) for b, c in [("", CHAIN), ("-back", CHAIN), ("", STATIC)]]
with ThreadPoolExecutor(8) as ex:
    ok = sum(ex.map(fetch_one, jobs))
print(f"done: {ok}/{len(jobs)} sprite lookups found a file")

