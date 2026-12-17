#!/usr/bin/env python3
"""Simulateur d’ACC (acc-simulator) pipeline: from the raw inputs in sources/ to the files the app serves (frontend/data/).

    python3 backend/pipeline/run.py                     # every step
    python3 backend/pipeline/run.py potentials export   # only these steps (the others' outputs are reused from work/)
    python3 backend/pipeline/run.py --config my.toml --procs 4

Steps:
  consumers   Enedis addresses → geocoded, named consumers                       → work/consumers.json
  potentials  load shapes + PV model → ACC indicators per consumer and per plant → work/potentials.json
  onsite      consumers with a large installation on their building (RNB)        → work/onsite.json
  export      → frontend/data/{consumers,plants,profiles,params}.json (+ weather/ if [paths].export_weather)

On demand only (not part of the default run):
  bundle          frontend/data/ → dist/acc-simulator-data-<date>.zip: what the viewer needs, unzipped into frontend/data/
  bundle-sources  sources/ → dist/acc-simulator-sources-<date>.zip: the pipeline inputs (without the 4.5 GB OSM extract),
                  unzipped into sources/
  publish         bundle, then attach the zip to the GitHub release data-<date> (gh CLI, logged in) and redeploy the
                  site (.github/workflows/pages.yml takes the data of the latest release)

Assumes the inputs are present (sources/download.py, or the unzipped archive); every parameter is in config.toml.
Needs: numpy, scipy, duckdb, shapely, pyproj (pip install -r backend/requirements.txt).
"""
import datetime as dt
import json
import shutil
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import consumers as consumers_mod  # noqa: E402
import naf  # noqa: E402
import onsite  # noqa: E402
import potentials  # noqa: E402
import settings  # noqa: E402
import shapes  # noqa: E402

STEPS = ['consumers', 'potentials', 'onsite', 'export']
EXTRA = ['bundle', 'bundle-sources', 'publish']
SECTOR = {'TERTIAIRE': 'T', 'INDUSTRIE': 'I', 'AGRICULTURE': 'G'}


def log(*a):
    print(*a, file=sys.stderr, flush=True)


def dump(obj, path, **kw):
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, 'w') as f:
        json.dump(obj, f, ensure_ascii=False, separators=(',', ':'), **kw)
    log(f'  → {path} ({path.stat().st_size / 1e6:.1f} MB)')


def r1(x):
    return None if x is None else round(float(x), 1)


def step_consumers(cfg):
    out = consumers_mod.build(cfg)
    dump(out, cfg.work / 'consumers.json')


def step_potentials(cfg, procs):
    cons = json.load(open(cfg.work / 'consumers.json'))
    shp = shapes.build(cfg)
    keys = sorted(shp)
    for c in cons:
        c['prof'] = shapes.profile_key(cfg, c['naf'], c['sector'], c['cat'], c['mwh'], c['n'], keys)
    t0, dst, idx = shapes.calendar(cfg['scope']['year'])
    t = time.time()
    cres, pdf, pres = potentials.compute(cfg, cons, shp, keys, idx, procs)
    log(f'  computed in {time.time() - t:.0f} s')
    plants = []
    for j, row in pdf.iterrows():
        known = row.t == row.t
        plants.append({'id': row.array_id, 'lat': round(row.la, 5), 'lon': round(row.lo, 5), 'kwp': round(row.kw, 1),
                       'tilt': round(row.t, 1) if known else None, 'az': (round(row.a % 360, 1) if row.a == row.a else 180.0) if known else None,
                       'insee': row.insee, 'osm': int(bool(row.has_osm)), 'canopy': int(bool(row.c)), 'year': int(row.y) if row.y == row.y else None,
                       **(pres.get(j) or {})})
    for i, c in enumerate(cons): c.update(cres.get(i) or {})
    dump({'consumers': cons, 'plants': plants, 'keys': keys, 'shapes': {k: [round(float(x), 4) for x in shp[k].ravel()] for k in keys},
          't0': t0, 'dst': dst}, cfg.work / 'potentials.json')


def step_onsite(cfg):
    dump(onsite.build(cfg, json.load(open(cfg.work / 'consumers.json'))), cfg.work / 'onsite.json')


def step_export(cfg):
    P = json.load(open(cfg.work / 'potentials.json'))
    f = cfg.work / 'onsite.json'
    on = json.load(open(f)) if f.exists() else {}
    cons, plants, keys = P['consumers'], P['plants'], P['keys']
    y, loops = cfg['scope']['year'], cfg['acc']['loops_km']
    out = cfg.frontend_data
    cats = sorted({c['cat'] for c in cons})
    communes = {c['insee']: c['commune'] for c in cons}
    cols = ['id', 'name', 'cat', 'naf', 'sec', 'pub', 'named', 'addr', 'insee', 'mwh', 'n', 'addrs', 'lat', 'lon', 'prof', 'pv', 'pv_n', 'pv_y', 'pv_prod', 'pv_self', 'pv_sh']
    for L in loops: cols += [f'rf{L}', f'kw{L}', f'ap{L}', f'lp{L}', f'ln{L}']
    rows = []
    for c in cons:
        r = [c['id'], c['name'], cats.index(c['cat']), c['naf'], SECTOR.get(c['sector'], '?'), c['pub'], c['named'], c['addr'],
             c['insee'], c['mwh'], c['n'], c['addrs'], c['lat'], c['lon'], keys.index(c['prof'])]
        o = on.get(str(c['id'])) or {}
        r += [o.get(k) for k in ('kwc', 'n', 'year', 'prod', 'self', 'shared')]
        for L in loops: r += [c.get(f'rf{L}'), r1(c.get(f'kw{L}')), c.get(f'ap{L}'), c.get(f'lp{L}'), c.get(f'ln{L}')]
        rows.append(r)
    dump({'year': y, 'generated': dt.date.today().isoformat(), 'loops': loops, 'cats': cats, 'profs': keys,
          'communes': communes, 'naf': {k: naf.label(k) for k in sorted({c['naf'] for c in cons})},
          'source': 'Enedis — consommation annuelle des entreprises par adresse; IGN Géoplateforme; © contributeurs OpenStreetMap',
          'cols': cols, 'rows': rows}, out / 'consumers.json')
    pcols = ['id', 'lat', 'lon', 'kwp', 'tilt', 'az', 'insee', 'osm', 'canopy', 'year', 'mwh_prod']
    for L in loops: pcols += [f'n{L}', f'mwh{L}', f'ac{L}', f'cov{L}']
    dump({'year': y, 'min_kwp': cfg['plants']['min_kwp'], 'cols': pcols,
          'rows': [[None if (v := p.get(k)) != v else v for k in pcols] for p in sorted(plants, key=lambda p: -p['kwp'])]}, out / 'plants.json')
    dump({'year': y, 't0': P['t0'], 'dst': P['dst'], 'hol': shapes.holidays(y), 'keys': keys,
          'labels': {k: shapes.label(k, y) for k in keys}, 'shapes': P['shapes'],
          'source': 'Enedis — agrégats segmentés de consommation au pas 1/2 h > 36 kVA; courbes de charge fictives expérimentales ENT NAF 8411 et 3600'},
         out / 'profiles.json')
    cells = []
    if cfg['paths'].get('export_weather'):
        wd = out / 'weather'; wd.mkdir(parents=True, exist_ok=True)
        need = {settings.cell_key(c['lat'], c['lon'], 0.5) for c in cons} | {settings.cell_key(p['lat'], p['lon'], 0.5) for p in plants}
        for la, lo in sorted(need):
            src = settings.cell_file(cfg, la, lo)
            if not src.exists(): continue
            shutil.copyfile(src, wd / src.name); cells.append(f'{la}_{lo}')
        log(f'  → {wd} ({len(cells)} cells)')
    roof_cells = export_roofs(cfg, out) if cfg['paths'].get('export_roofs') else []
    params = {k: cfg[k] for k in ('pv', 'envelope', 'acc', 'plants', 'economics', 'oa', 'load')}
    params.update({'year': y, 'min_mwh': cfg['scope']['min_mwh'], 'naf_filter': cfg['scope']['naf'], 'departments': cfg['scope']['departments'],
                   'public_naf': cfg['consumers']['public_naf'], 'generated': dt.date.today().isoformat(), 'weather_cells': cells, 'roof_cells': roof_cells, 'roof_fields': ROOF_FIELDS,
                   'counts': {'consumers': len(cons), 'public': sum(c['pub'] for c in cons), 'plants': len(plants)}})
    dump(params, out / 'params.json')


ROOF_FIELDS = ['lat', 'lon', 'kwp', 'tilt', 'az', 'year', 'canopy']


def export_roofs(cfg, out):
    """Every detection of the default view as little-endian Float32 records ROOF_FIELDS [lat, lon, kWc, tilt, azimuth
    from north, first_seen year, canopy 0/1] (NaN = unknown), one file per 0.5° cell (the weather grid). The app applies
    the size and canopy filters itself, so a loop can bring the small roofs back."""
    import numpy as np
    import pvmodel
    df, R = potentials.load_roofs(cfg, pvmodel.Params(cfg), loops=False)
    t, a = df.t.to_numpy(float), df.a.to_numpy(float)
    known = ~np.isnan(t)
    y = df.y.astype('float64').to_numpy()
    rec = np.c_[R['la'], R['lo'], R['kw'], np.where(known, t, np.nan), np.where(known, np.where(np.isnan(a), 180.0, np.mod(a, 360)), np.nan), y, df.c.to_numpy(float)].astype('<f4')
    keys = np.c_[np.floor(np.round(R['la'], 3) / 0.5 + 0.5) * 0.5, np.floor(np.round(R['lo'], 3) / 0.5 + 0.5) * 0.5]
    wd = out / 'roofs'
    if wd.exists(): shutil.rmtree(wd)
    wd.mkdir(parents=True)
    order = np.lexsort((keys[:, 1], keys[:, 0]))
    keys, rec = keys[order], rec[order]
    cuts = np.flatnonzero(np.any(np.diff(keys, axis=0) != 0, axis=1)) + 1
    names = []
    for a0, b0 in zip(np.r_[0, cuts], np.r_[cuts, len(keys)]):
        name = f'{round(float(keys[a0, 0]), 2)}_{round(float(keys[a0, 1]), 2)}'
        rec[a0:b0].tofile(wd / f'{name}.bin'); names.append(name)
    log(f'  → {wd} ({len(names)} cells, {len(rec):,} roofs)')
    return names


def zip_dir(src, dest, skip=()):
    """Every file under src (links followed), paths relative to src, into dest."""
    import os
    import zipfile
    dest.parent.mkdir(parents=True, exist_ok=True)
    n = 0
    with zipfile.ZipFile(dest, 'w', zipfile.ZIP_DEFLATED, compresslevel=6) as z:
        for root, dirs, files in os.walk(src, followlinks=True):
            dirs[:] = sorted(d for d in dirs if d != '__pycache__')
            for f in sorted(files):
                path = Path(root) / f
                rel = path.relative_to(src).as_posix()
                if f.startswith('.') or f.endswith('.py') or rel in skip: continue
                z.write(path, rel); n += 1
    log(f'  → {dest} ({n} files, {dest.stat().st_size / 1e6:.0f} MB)')


def step_bundle(cfg):
    p = json.load(open(cfg.frontend_data / 'params.json'))
    dest = cfg.path.parent / 'dist' / f'acc-simulator-data-{p["generated"]}.zip'
    zip_dir(cfg.frontend_data, dest, skip=('README.md',))
    return dest, p


def step_publish(cfg):
    import subprocess
    run = lambda *a, **k: subprocess.run(['gh', *a], cwd=cfg.path.parent, check=True, **k)
    dest, p = step_bundle(cfg)
    tag = f'data-{p["generated"]}'
    c, n = p['counts'], lambda v: f'{v:,}'.replace(',', ' ')
    notes = (f'Données calculées pour l’application ({p["generated"]}) : météo et consommation {p["year"]}, '
             f'{n(c["consumers"])} consommateurs, {n(c["plants"])} installations de {p["plants"]["min_kwp"]} kWc et plus.\n\n'
             f'Décompresser dans frontend/data/ (README, cas 1). Le site en ligne utilise la dernière release.')
    exists = subprocess.run(['gh', 'release', 'view', tag], cwd=cfg.path.parent, capture_output=True).returncode == 0
    if exists: run('release', 'upload', tag, str(dest), '--clobber')
    else: run('release', 'create', tag, str(dest), '--title', f'Données du {p["generated"]}', '--notes', notes, '--latest')
    log(f'  → release {tag}')
    run('workflow', 'run', 'pages.yml', '--ref', 'main')
    log('  → site redeploy started (gh run watch)')


def step_bundle_sources(cfg):
    zip_dir(cfg.sources, cfg.path.parent / 'dist' / f'acc-simulator-sources-{dt.date.today().isoformat()}.zip',
            skip=('README.md', 'osm/france-latest.osm.pbf'))


def main():
    args = sys.argv[1:]
    procs = None
    if '--procs' in args:
        i = args.index('--procs'); procs = int(args[i + 1]); del args[i:i + 2]
    if '--config' in args:
        i = args.index('--config'); del args[i:i + 2]
    steps = [a for a in args if not a.startswith('--')] or STEPS
    if bad := [s for s in steps if s not in STEPS + EXTRA]: sys.exit(f'unknown step(s) {bad}; steps: {STEPS + EXTRA}')
    cfg = settings.load()
    log(f'config {cfg.path}\n  sources {cfg.sources}\n  work {cfg.work}\n  out {cfg.frontend_data}')
    for s in STEPS + EXTRA:
        if s not in steps: continue
        log(f'── {s}')
        if s == 'potentials': step_potentials(cfg, procs)
        else: globals()['step_' + s.replace('-', '_')](cfg)


if __name__ == '__main__':
    main()
