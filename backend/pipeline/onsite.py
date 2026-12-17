"""Consumers with a non-residential PV installation (≥ [onsite].min_kwp) on their own building (« consommateurs-
producteurs » candidates: a large consumer and a producer on one building are likely behind the same delivery point),
and what self-consuming that production would look like. → work/onsite.json, {consumer id: {
  kwc, n   capacity and number of detections on the building
  year     first_seen of the oldest dated detection (None if none is dated)
  prod     MWh/yr produced by these detections (same PV model as the loops)
  self     MWh/yr of it the consumer could use on site: Σ min(P, C), half-hourly
  shared   number of other consumers matched to the same building(s) }}.

Buildings come from the RNB (Référentiel national des bâtiments): the PV release gives the rnb_id(s) under each
detection, the RNB API gives each building's footprint and addresses (cached in [inputs].rnb_buildings, only the
buildings near a consumer are fetched). A consumer is on a building when its point is within [onsite].max_distance_m
of the footprint, or when its geocoded house number is one of the building's BAN addresses. Consumers located only at
street or locality level are never matched on distance.
"""
import collections
import csv
import json
import math
import sys
import threading
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor

import duckdb
import numpy as np
from pyproj import Transformer
from scipy.spatial import cKDTree
from shapely import make_valid
from shapely.geometry import Point, shape
from shapely.ops import transform

import potentials
import pvmodel
import settings
import shapes

API = 'https://rnb-api.beta.gouv.fr/api/alpha/buildings/{}/'
to93 = Transformer.from_crs(4326, 2154, always_xy=True).transform


def fetch(ids, path, per_second=15):
    """{rnb_id: {shape, addresses}} for ids, from the cache at path, completed from the API (appended as it goes)."""
    known = {}
    if path.exists():
        with open(path) as f:
            for line in f:
                try: b = json.loads(line)
                except ValueError: continue   # line cut by an interrupted run
                known[b['id']] = b
    todo = sorted(set(ids) - known.keys())
    print(f'  RNB buildings: {len(ids):,} needed, {len(todo):,} to download', file=sys.stderr)
    if not todo: return known
    path.parent.mkdir(parents=True, exist_ok=True)
    lock, nxt = threading.Lock(), [time.monotonic()]

    def one(i):
        for k in range(5):
            with lock:                        # the API allows 20 requests/s
                t = max(time.monotonic(), nxt[0]); nxt[0] = t + 1 / per_second
            time.sleep(max(0, t - time.monotonic()))
            try:
                req = urllib.request.Request(API.format(i), headers={'User-Agent': 'acc-simulator-pipeline/1.0'})
                with urllib.request.urlopen(req, timeout=30) as r:
                    d = json.load(r)
                return {'id': i, 'shape': d.get('shape') or d.get('point'),
                        'addresses': [a['id'] for a in d.get('addresses') or []]}
            except urllib.error.HTTPError as e:
                if e.code in (404, 410): return {'id': i, 'shape': None, 'addresses': []}
                time.sleep(2 * (k + 1))
            except (urllib.error.URLError, TimeoutError, ConnectionError, ValueError):
                time.sleep(2 * (k + 1))
        return None

    failed = 0
    with open(path, 'a') as f, ThreadPoolExecutor(12) as ex:
        f.write('\n')
        for n, b in enumerate(ex.map(one, todo), 1):
            if b is None: failed += 1; continue
            known[b['id']] = b
            f.write(json.dumps(b, separators=(',', ':')) + '\n'); f.flush()
            if n % 1000 == 0: print(f'  {n:,}/{len(todo):,}', file=sys.stderr, flush=True)
    if failed: sys.exit(f'  {failed} buildings could not be downloaded; run the step again (the others are cached)')
    return known


def balances(cfg, consumers, on):
    """{consumer index: (MWh produced on its building, MWh of it usable on site)}; None without weather."""
    prm = pvmodel.Params(cfg)
    df, R = potentials.load_roofs(cfg, prm, loops=False)
    row = {a: k for k, a in enumerate(df.array_id)}
    shp = shapes.build(cfg)
    keys = sorted(shp)
    idx = shapes.calendar(cfg['scope']['year'])[2]
    U = np.stack([shp[k].ravel()[idx] for k in keys]); U = U / U.sum(1, keepdims=True)
    cells = collections.defaultdict(list)
    for j in on: cells[settings.cell_key(consumers[j]['lat'], consumers[j]['lon'], 0.5)].append(j)
    out = {}
    for (la, lo), js in cells.items():
        f = settings.cell_file(cfg, la, lo)
        if not f.exists(): continue
        wx, cache = pvmodel.Weather(str(f), la, lo, prm), {}
        for j in js:
            c, ii = consumers[j], np.array([row[a] for a, _ in on[j]])
            P = wx.half_hours(pvmodel.production(wx, R['ck'][ii], R['W'][ii], prm, cache)[0])
            key = shapes.profile_key(cfg, c['naf'], c['sector'], c['cat'], c['mwh'], c['n'], keys)
            C = c['mwh'] * 1000 * U[keys.index(key)]
            out[j] = (round(float(P.sum()) / 1000, 1), round(float(np.minimum(P, C).sum()) / 1000, 1))
    return out


def build(cfg, consumers):
    oc, p = cfg['onsite'], cfg['pv']
    where = ['validated is distinct from false', 'rnb_id is not null', 'not coalesce(is_canopy, false)',
             f"kWp >= {float(oc['min_kwp'])}"]
    if p['min_confidence'] > 0: where.append(f"confidence >= {float(p['min_confidence'])}")
    roofs = duckdb.sql(f"select rnb_id, kWp, centroid_lat, centroid_lon, array_id, first_seen from read_parquet('{cfg.input('pv_release')}') "
                       f"where {' and '.join(where)}").fetchall()
    cxy = np.array([to93(c['lon'], c['lat']) for c in consumers])
    ctree = cKDTree(cxy)
    rxy = np.array([to93(lo, la) for _, _, la, lo, *_ in roofs])
    near = ctree.query(rxy, distance_upper_bound=oc['search_radius_m'])[0] < math.inf
    cand = [r for r, ok in zip(roofs, near) if ok]
    ids = {i for r in cand for i in r[0].split('/')}
    B = fetch(ids, cfg.input('rnb_buildings', must_exist=False))

    geo = {int(r['id']): r for r in csv.DictReader(open(cfg.input('geocode_address')))}
    by_addr = collections.defaultdict(list)
    for j, c in enumerate(consumers):
        g = geo.get(c['id'])
        if g and g.get('result_status') == 'ok' and g.get('result_type') == 'housenumber': by_addr[g['result_id']].append(j)
    precise = [c['named'] == 2 or c['geo'] not in ('street', 'locality', 'municipality') for c in consumers]

    tol, on = oc['max_distance_m'], collections.defaultdict(list)   # consumer index → [(array_id, roof)]
    matched = {}                                  # rnb id → consumer indexes on that building
    for i in ids:
        b, js = B[i], set()
        for a in b['addresses']: js.update(by_addr.get(a, ()))
        if b['shape']:
            g = transform(lambda x, y, z=None: to93(x, y), shape(b['shape']))
            if not g.is_valid: g = make_valid(g)
            x0, y0, x1, y1 = g.bounds
            r = math.hypot(x1 - x0, y1 - y0) / 2 + tol
            for j in ctree.query_ball_point(((x0 + x1) / 2, (y0 + y1) / 2), r):
                if precise[j] and g.distance(Point(cxy[j])) <= tol: js.add(j)
        matched[i] = js
    others = collections.defaultdict(set)         # consumer index → the other consumers on its building(s)
    for r in cand:                                # a detection over several buildings counts once per consumer
        js = set().union(*(matched[i] for i in r[0].split('/')))
        for j in js: on[j].append((r[4], r)); others[j] |= js - {j}
    bal = balances(cfg, consumers, on)
    out = {}
    for j, rs in on.items():
        years = [r[5] for _, r in rs if r[5] is not None]
        prod, own = bal.get(j, (None, None))
        out[str(consumers[j]['id'])] = {'kwc': round(sum(r[1] for _, r in rs), 1), 'n': len(rs), 'year': min(years) if years else None,
                                        'prod': prod, 'self': own, 'shared': len(others[j])}
    pub = sum(consumers[j]['pub'] for j in on)
    print(f'  consumers with ≥ {oc["min_kwp"]} kWc on their building: {len(out):,} of {len(consumers):,} '
          f'({100 * len(out) / len(consumers):.1f} %), {pub:,} public-leaning', file=sys.stderr)
    return out
