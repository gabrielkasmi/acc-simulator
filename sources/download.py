#!/usr/bin/env python3
"""Download every raw input of the acc-simulator pipeline into sources/ (paths from config.toml).

    python3 sources/download.py                 # every step, skipping files that already exist
    python3 sources/download.py enedis geocode  # only these steps
    python3 sources/download.py --force curves  # re-download even if present
    python3 sources/download.py --config my.toml

Steps, in dependency order (each writes the [inputs] path named in brackets):
  enedis   Enedis annual consumption by address, [scope].year, above [scope].min_mwh           [enedis_consumption]
  geocode  IGN Géoplateforme batch geocoding of those addresses (address index, then POI)     [geocode_address, geocode_poi]
  curves   Enedis half-hourly load curves: national aggregates by sector × power range,
           and the experimental synthetic curves NAF 84.11 / 36.00                             [curves_dir]
  pv       OpenPVMapper release (HuggingFace, ~520 MB)                                          [pv_release]
  osm      Geofabrik France extract (~4.5 GB), filtered with osmium to named facilities        [osm_pbf, osm_features]
  weather  Open-Meteo ERA5 hourly year for every 0.5° cell holding a consumer or a plant
           (throttled for the free tier: allow ~2 h for all of France; resumable)              [weather_dir]

Only the standard library is needed, except `weather` (duckdb, to list the plants of the PV release) and `osm`
(the osmium command-line tool). Everything is resumable: re-run after an interruption.
"""
import csv
import io
import json
import math
import os
import shutil
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'backend' / 'pipeline'))
import settings  # noqa: E402

UA = {'User-Agent': 'acc-simulator-pipeline/1.0'}
STEPS = ['enedis', 'geocode', 'curves', 'pv', 'osm', 'weather']


def log(*a):
    print(*a, file=sys.stderr, flush=True)


def get_json(url, timeout=120, tries=5):
    for k in range(tries):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=timeout) as r:
                return json.load(r)
        except urllib.error.HTTPError as e:
            if e.code == 429 or e.code >= 500:
                wait = 60 * (k + 1)
                log(f'  HTTP {e.code}, retry in {wait} s'); time.sleep(wait); continue
            raise
        except (urllib.error.URLError, TimeoutError) as e:
            log(f'  {e}, retry in 20 s'); time.sleep(20)
    raise RuntimeError(f'giving up on {url}')


def data_fair_lines(dataset, params, page=10000):
    """Every row of an Enedis data-fair query, following the `next` links."""
    url = dataset + '/lines?' + urllib.parse.urlencode({**params, 'size': page})
    out = []
    while url:
        d = get_json(url)
        out += d['results']
        url = d.get('next') if d['results'] else None
        if len(out) % (5 * page) < page: log(f'  {len(out):,} rows')
    return out


def download_file(url, dest):
    tmp = dest.with_suffix(dest.suffix + '.part')
    dest.parent.mkdir(parents=True, exist_ok=True)
    req = urllib.request.Request(url, headers=UA)
    with urllib.request.urlopen(req, timeout=120) as r, open(tmp, 'wb') as f:
        total = int(r.headers.get('Content-Length') or 0); done = 0; last = 0
        while chunk := r.read(1 << 20):
            f.write(chunk); done += len(chunk)
            if done - last > 200 << 20 or (total and done == total):
                log(f'  {done >> 20:,} / {total >> 20:,} MB'); last = done
    tmp.replace(dest)


# ───────────────────────────── steps ─────────────────────────────
def step_enedis(cfg, force):
    dest = cfg.input('enedis_consumption', must_exist=False)
    if dest.exists() and not force: return log(f'enedis: present ({dest})')
    sc, dl = cfg['scope'], cfg['download']
    q = f'annee:{sc["year"]} AND consommation_annuelle_totale_de_ladresse_mwh:>{sc["min_mwh"]}'
    if sc.get('naf'):
        q += ' AND (' + ' OR '.join(f'code_secteur_naf2:"{n}"' for n in sc['naf']) + ')'
    fields = ('annee,adresse,code_commune,nom_commune,code_departement,code_iris,nombre_de_sites,'
              'consommation_annuelle_totale_de_ladresse_mwh,code_grand_secteur,code_secteur_naf2')
    log(f'enedis: {q}')
    rows = data_fair_lines(dl['enedis_dataset'], {'qs': q, 'select': fields, 'sort': '_i'})
    dest.parent.mkdir(parents=True, exist_ok=True)
    json.dump(rows, open(dest, 'w'), ensure_ascii=False)
    log(f'enedis: {len(rows):,} addresses → {dest}')


def multipart(fields, files):
    b = uuid.uuid4().hex
    out = io.BytesIO()
    for k, v in fields:
        out.write(f'--{b}\r\nContent-Disposition: form-data; name="{k}"\r\n\r\n{v}\r\n'.encode())
    for k, name, data in files:
        out.write(f'--{b}\r\nContent-Disposition: form-data; name="{k}"; filename="{name}"\r\nContent-Type: text/csv\r\n\r\n'.encode())
        out.write(data); out.write(b'\r\n')
    out.write(f'--{b}--\r\n'.encode())
    return out.getvalue(), f'multipart/form-data; boundary={b}'


def geocode_batch(cfg, rows, index):
    """rows: [(id, address, citycode)] → list of result dicts (IGN batch CSV), chunked."""
    url, n = cfg['download']['geocoder_csv'], cfg['download']['geocode_chunk']
    out, header = [], None
    for k in range(0, len(rows), n):
        buf = io.StringIO(); w = csv.writer(buf); w.writerow(['id', 'adresse', 'citycode']); w.writerows(rows[k:k + n])
        fields = [('columns', 'adresse'), ('citycode', 'citycode'), ('indexes', index)]
        body, ctype = multipart(fields, [('data', 'addr.csv', buf.getvalue().encode())])
        for t in range(5):
            try:
                req = urllib.request.Request(url, data=body, headers={**UA, 'Content-Type': ctype}, method='POST')
                with urllib.request.urlopen(req, timeout=600) as r:
                    text = r.read().decode('utf-8')
                break
            except (urllib.error.URLError, TimeoutError) as e:
                log(f'  geocoder: {e}, retry in 30 s'); time.sleep(30)
        else:
            raise RuntimeError('geocoder unavailable')
        part = list(csv.DictReader(io.StringIO(text)))
        out += part
        log(f'  {index}: {min(k + n, len(rows)):,} / {len(rows):,}')
    return out


def write_csv(dest, rows):
    dest.parent.mkdir(parents=True, exist_ok=True)
    keys = list(rows[0].keys()) if rows else ['id']
    with open(dest, 'w', newline='') as f:
        w = csv.DictWriter(f, fieldnames=keys); w.writeheader(); w.writerows(rows)


def step_geocode(cfg, force):
    a, p = cfg.input('geocode_address', must_exist=False), cfg.input('geocode_poi', must_exist=False)
    if a.exists() and p.exists() and not force: return log(f'geocode: present ({a.parent})')
    rows = json.load(open(cfg.input('enedis_consumption')))
    todo = [(i, r['adresse'], r['code_commune']) for i, r in enumerate(rows) if r.get('adresse')]
    log(f'geocode: {len(todo):,} addresses, address index')
    res = geocode_batch(cfg, todo, 'address')
    write_csv(a, res)
    thr = cfg['consumers']['geocode_min_score']
    weak = [(x['id'], x['adresse'], x['citycode']) for x in res
            if x.get('result_status') != 'ok' or (x.get('result_score') and float(x['result_score']) < thr)]
    log(f'geocode: {len(weak):,} weak or not found, POI index')
    write_csv(p, geocode_batch(cfg, weak, 'poi') if weak else [])
    log(f'geocode: → {a}, {p}')


SECTORS = {'T': 'S3: Tertiaire', 'I': 'S2: Industrie', 'G': 'S1: Agriculture'}
RANGES = {'P1': 'P1: ]36-120] kVA', 'P2': 'P2: ]120-250] kVA', 'P4': 'P4: ]250-1000] kVA', 'P5': 'P5: ]1000-2000] kVA', 'P6': 'P6: > 2000 kVA'}


def step_curves(cfg, force):
    d = cfg.input('curves_dir', must_exist=False); d.mkdir(parents=True, exist_ok=True)
    dl, y = cfg['download'], cfg['scope']['year']
    for sk, sect in SECTORS.items():
        for pk, prange in RANGES.items():
            f = d / f'agg_{y}_{sk}_{pk}.json'
            if f.exists() and not force: continue
            rows = data_fair_lines(dl['enedis_aggregates'], {
                'secteur_activite_eq': sect, 'plage_de_puissance_souscrite_eq': prange,
                'horodate_gte': f'{y}-01-01T00:00:00+01:00', 'horodate_lte': f'{y}-12-31T23:30:00+01:00',
                'select': 'horodate,profil,total_energie_soutiree_wh,nb_points_soutirage', 'sort': 'horodate'})
            s = {}
            for r in rows: s[r['horodate']] = s.get(r['horodate'], 0) + (r.get('total_energie_soutiree_wh') or 0)
            json.dump(sorted(s.items()), open(f, 'w'))
            log(f'curves: {sect} {prange}: {len(s):,} half-hours → {f.name}')
    for code, ds in dl['enedis_synthetic'].items():
        f = d / f'synthetic_{code}.json'
        if f.exists() and not force: continue
        car = get_json(dl['enedis_synthetic_catalogue'] + '/lines?' + urllib.parse.urlencode(
            {'profil_eq': 'ent', 'code_naf_eq': f']naf-{code} kVA]', 'sort': '-consommation_annuelle_en_kwh',
             'size': dl['synthetic_top_n'], 'select': 'id,consommation_annuelle_en_kwh'}))['results']
        ids = [c['id'] for c in car]
        cur = {}
        for k in range(0, len(ids), 20):
            for r in data_fair_lines(ds, {'id_in': ','.join(ids[k:k + 20]), 'select': 'id,horodate,valeur', 'sort': 'horodate'}):
                cur.setdefault(r['id'], []).append((r['horodate'], r['valeur']))
        json.dump(cur, open(f, 'w'))
        log(f'curves: synthetic NAF {code}: {len(cur)} curves → {f.name}')


def step_pv(cfg, force):
    dest = cfg.input('pv_release', must_exist=False)
    if dest.exists() and not force: return log(f'pv: present ({dest})')
    log(f'pv: {cfg["download"]["pv_release_url"]}')
    download_file(cfg['download']['pv_release_url'], dest)


# OSM facilities used to name the consumers (see backend/pipeline/consumers.py: osm_cat).
OSM_TAGS = [
    'nwr/amenity=hospital,clinic,school,college,university,townhall,library,theatre,arts_centre,prison,police,fire_station,'
    'social_facility,nursing_home,courthouse,community_centre,public_building,swimming_pool,events_venue,conference_centre,'
    'exhibition_centre,cinema,marketplace',
    'nwr/healthcare=hospital,clinic,centre',
    'nwr/leisure=sports_centre,ice_rink,stadium,water_park,sports_hall,swimming_pool',
    'nwr/man_made=wastewater_plant,water_works,pumping_station,water_tower,reservoir_covered,works',
    'nwr/office=government,administrative',
    'nwr/tourism=museum,hotel',
    'nwr/shop=supermarket,mall,department_store,doityourself,wholesale',
    'nwr/building=hospital,school,university,college,civic,government,public,sports_hall,stadium,supermarket,retail,warehouse,industrial',
]


def step_osm(cfg, force):
    pbf, out = cfg.input('osm_pbf', must_exist=False), cfg.input('osm_features', must_exist=False)
    if out.exists() and not force: return log(f'osm: present ({out})')
    if not shutil.which('osmium'):
        sys.exit('osm: needs the osmium command-line tool (brew install osmium-tool / apt install osmium-tool)')
    if not pbf.exists() or force:
        log(f'osm: {cfg["download"]["osm_pbf_url"]} (~4.5 GB)')
        download_file(cfg['download']['osm_pbf_url'], pbf)
    filt = out.with_suffix('.osm.pbf')
    subprocess.run(['osmium', 'tags-filter', '-O', '-o', str(filt), str(pbf), *OSM_TAGS], check=True)
    subprocess.run(['osmium', 'export', '-O', '-f', 'geojsonseq', '-o', str(out), str(filt)], check=True)
    log(f'osm: → {out}')


def weather_cells(cfg):
    """Cells holding a consumer (geocoded) or a plant (PV release), within [scope].departments."""
    grid = 0.5
    cells = set()
    rows = json.load(open(cfg.input('enedis_consumption')))
    for path in (cfg.input('geocode_address'), cfg.input('geocode_poi')):
        for g in csv.DictReader(open(path)):
            if g.get('result_status') != 'ok' or not g.get('latitude'): continue
            r = rows[int(g['id'])]
            if cfg.in_scope(r.get('code_departement') or r['code_commune'][:2]):
                cells.add(settings.cell_key(float(g['latitude']), float(g['longitude']), grid))
    try:
        import duckdb
        q = (f"select centroid_lat, centroid_lon, dpt from read_parquet('{cfg.input('pv_release')}') "
             f"where kWp >= {cfg['plants']['min_kwp']} and validated is distinct from false")
        for la, lo, dep in duckdb.sql(q).fetchall():
            if la is not None and cfg.in_scope(dep): cells.add(settings.cell_key(la, lo, grid))
    except ImportError:
        log('weather: duckdb not installed, plants not included (pip install duckdb)')
    return sorted(cells)


def step_weather(cfg, force):
    d = cfg.input('weather_dir', must_exist=False); d.mkdir(parents=True, exist_ok=True)
    dl, y = cfg['download'], cfg['scope']['year']
    cells = weather_cells(cfg)
    todo = [c for c in cells if force or not settings.cell_file(cfg, *c).exists()]
    log(f'weather: {len(cells)} cells, {len(todo)} to fetch (≈ {math.ceil(len(todo) / dl["weather_per_request"]) * dl["weather_pause_s"] / 60:.0f} min)')
    n = dl['weather_per_request']
    for k in range(0, len(todo), n):
        batch = todo[k:k + n]
        url = (dl['weather_api'] + '?latitude=' + ','.join(str(c[0]) for c in batch) + '&longitude=' + ','.join(str(c[1]) for c in batch) +
               f'&start_date={y}-01-01&end_date={y}-12-31&hourly=shortwave_radiation,direct_radiation,temperature_2m,wind_speed_10m'
               '&wind_speed_unit=ms&timezone=GMT&timeformat=unixtime')
        while True:
            try:
                res = get_json(url, tries=1); break
            except urllib.error.HTTPError as e:
                log(f'  HTTP {e.code} {e.read()[:200]!r}: waiting 10 min'); time.sleep(600)
            except Exception as e:  # noqa: BLE001
                log(f'  {e}: retry in 60 s'); time.sleep(60)
        for c, r in zip(batch, res if isinstance(res, list) else [res]):
            h = r['hourly']
            json.dump({'t': h['time'], 'ghi': h['shortwave_radiation'], 'dir': h['direct_radiation'],
                       'ta': h['temperature_2m'], 'ws': h['wind_speed_10m']}, open(settings.cell_file(cfg, *c), 'w'))
        log(f'  {min(k + n, len(todo))}/{len(todo)} {time.strftime("%H:%M")}')
        if k + n < len(todo): time.sleep(dl['weather_pause_s'])


def main():
    args = [a for a in sys.argv[1:]]
    force = '--force' in args
    if '--config' in args:
        i = args.index('--config'); del args[i:i + 2]
    steps = [a for a in args if not a.startswith('--')] or STEPS
    bad = [s for s in steps if s not in STEPS]
    if bad: sys.exit(f'unknown step(s) {bad}; steps: {STEPS}')
    cfg = settings.load()
    log(f'config {cfg.path} → sources {cfg.sources}')
    for s in STEPS:
        if s in steps: globals()['step_' + s](cfg, force)


if __name__ == '__main__':
    main()
