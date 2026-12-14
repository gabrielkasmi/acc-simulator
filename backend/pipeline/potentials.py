"""Precomputed collective self-consumption (ACC) indicators, for the map. The app recomputes all of them live, with the
same model, when a consumer or a plant is opened, and with whatever parameters the user sets.

For every consumer and every loop size L ([acc].loops_km; a circle of diameter L centred on the consumer), half-hourly
over [scope].year:
  rf, kw   detected roofs in the circle and their capacity (kWc, before the [acc].max_power_kwc cap)
  ap       self-sufficiency of the consumer alone: Σ min(P, C_site) / Σ C_site
  lp       self-sufficiency of the whole loop: every consumer in the circle, Σ min(P, ΣC) / ΣC
  ln       number of consumers in the circle
P = output of every detected roof in the circle (PV model, ERA5 at the centre's 0.5° cell), scaled down to the cap
when [acc].cap_production; C = yearly Enedis total spread along the consumer's load shape.

For every plant (detection ≥ [plants].min_kwp) and loop size L (circle of diameter L centred on the plant):
  n, mwh   consumers in the circle and their yearly consumption
  ac       share of the plant's output consumed in the loop: Σ min(P_plant, ΣC) / Σ P_plant
  cov      share of the loop's consumption it covers: Σ min(P_plant, ΣC) / ΣC
"""
import collections
import math
import os
import sys
from multiprocessing import Pool

import duckdb
import numpy as np
from scipy.spatial import cKDTree

import pvmodel
import settings
import shapes

D2R = math.pi / 180
R_EARTH = 6371008


def xyz(la, lo):
    la, lo = np.asarray(la) * D2R, np.asarray(lo) * D2R
    return np.c_[np.cos(la) * np.cos(lo), np.cos(la) * np.sin(lo), np.sin(la)]


def chord(m):
    return 2 * math.sin(m / R_EARTH / 2)


def dist(la0, lo0, la, lo):
    return R_EARTH * 2 * np.arcsin(np.sqrt(np.sin((la - la0) * D2R / 2) ** 2 + math.cos(la0 * D2R) * np.cos(la * D2R) * np.sin((lo - lo0) * D2R / 2) ** 2))


def load_roofs(cfg, prm, loops=True):
    """Detections of the OpenPVMapper release (2027.01 format). Default view: rows not removed (validated is not false),
    optionally above a confidence threshold. first_seen: year the installation is first seen on imagery (an upper bound
    of its commissioning date), null when undated. loops=True: only the roofs counted in the precomputed loops
    ([pv].min_roof_kwp, [pv].include_canopies); loops=False: every row (roof tiles, plants), the app filters."""
    p = cfg['pv']
    where = ['centroid_lat is not null']
    if p['exclude_removed']: where.append('validated is distinct from false')
    if p['min_confidence'] > 0: where.append(f"confidence >= {float(p['min_confidence'])}")
    q = (f"select array_id, centroid_lat la, centroid_lon lo, kWp k, surface s, tilt t, azimuth a, dpt, insee, "
         f"list_contains(sources_list, 'osm') has_osm, first_seen::double y, coalesce(is_canopy, false) c "
         f"from read_parquet('{cfg.input('pv_release')}') where {' and '.join(where)}")
    df = duckdb.sql(q).df()
    kw, ck, W = pvmodel.roof_arrays(df.k.to_numpy(float), df.s.to_numpy(float), df.t.to_numpy(float), df.a.to_numpy(float), prm)
    keep = (kw >= p['min_roof_kwp']) & (p['include_canopies'] | ~df.c.to_numpy(bool)) if loops else np.ones(len(kw), bool)
    df, kw, ck, W = df[keep].reset_index(drop=True), kw[keep], ck[keep], W[keep]
    la, lo = df.la.to_numpy(), df.lo.to_numpy()
    print(f'  roofs{" in loops" if loops else ""}: {len(la):,}, {kw.sum() / 1000:,.0f} MWc', file=sys.stderr)
    return df, dict(la=la, lo=lo, kw=kw, ck=ck, W=W, tree=cKDTree(xyz(la, lo)))


G = {}   # worker globals


def init(g):
    G.update(g)


def balance(P, C):
    u = np.minimum(P, C).sum()
    return u, P.sum(), C.sum()


def work(job):
    (cla, clo), cons, plants = job
    cfg_acc, prm, RF, CO, U, loops = G['acc'], G['prm'], G['roofs'], G['cons'], G['U'], G['loops']
    f = G['weather_dir'] + f'/{cla}_{clo}.json'
    if not os.path.exists(f):
        return [('c', i, None) for i in cons] + [('p', i, None) for i in plants]
    wx = pvmodel.Weather(f, cla, clo, prm)
    if len(wx.t) * 2 != U.shape[1]:
        raise SystemExit(f'{f}: {len(wx.t)} hours, expected {U.shape[1] // 2} (weather year ≠ [scope].year?)')
    cache, out = {}, []
    rmax = max(loops.values())
    cap = cfg_acc['max_power_kwc'] if cfg_acc.get('cap_production', True) else None

    def loop_cons(la, lo, R):
        jj = np.array(CO['tree'].query_ball_point(xyz([la], [lo])[0], chord(R * 1.001)), int)
        if len(jj): jj = jj[dist(la, lo, CO['la'][jj], CO['lo'][jj]) <= R]
        E = np.zeros(U.shape[0])
        if len(jj): np.add.at(E, CO['prof'][jj], CO['mwh'][jj] * 1000)
        return E @ U, len(jj), float(CO['mwh'][jj].sum()) if len(jj) else 0.0

    for i in cons:
        la, lo = round(CO['la'][i], 3), round(CO['lo'][i], 3)
        ii0 = np.array(RF['tree'].query_ball_point(xyz([la], [lo])[0], chord(rmax * 1.01)), int)
        d0 = dist(la, lo, RF['la'][ii0], RF['lo'][ii0]) if len(ii0) else np.zeros(0)
        Cs = CO['mwh'][i] * 1000 * U[CO['prof'][i]]
        res = {}
        for L, R in loops.items():
            ii = ii0[d0 <= R]
            P, kwc = pvmodel.production(wx, RF['ck'][ii], RF['W'][ii], prm, cache)
            if cap and kwc > cap: P = P * cap / kwc
            Ph = wx.half_hours(P)
            u, _, c = balance(Ph, Cs)
            CL, n, _ = loop_cons(la, lo, R)
            ul, _, cl = balance(Ph, CL)
            res.update({f'rf{L}': int(len(ii)), f'kw{L}': round(kwc, 1), f'ap{L}': round(100 * u / c, 1) if c else None,
                        f'lp{L}': round(100 * ul / cl, 1) if cl else None, f'ln{L}': n})
        out.append(('c', i, res))

    PL = G['plants']
    pcache = {}   # single installations: orientation to the degree, shared within the weather cell
    for j in plants:
        la, lo = PL['la'][j], PL['lo'][j]
        P, _ = pvmodel.production(wx, PL['ck'][j:j + 1], PL['W'][j:j + 1], prm, pcache, digits=0)
        Ph = wx.half_hours(P)
        res = {}
        for L, R in loops.items():
            CL, n, mwh = loop_cons(la, lo, R)
            u, sp, sc = balance(Ph, CL)
            res.update({f'n{L}': n, f'mwh{L}': round(mwh), f'ac{L}': round(100 * u / sp, 1) + 0.0 if sp and n else None,
                        f'cov{L}': round(100 * u / sc, 1) if sc else None})
        res['mwh_prod'] = round(float(Ph.sum()) / 1000, 1)
        out.append(('p', j, res))
    return out


def compute(cfg, consumers, shp, keys, idx, procs=None):
    prm = pvmodel.Params(cfg)
    grid = 0.5
    loops = {L: L * 1000 / 2 for L in cfg['acc']['loops_km']}
    _, roofs = load_roofs(cfg, prm)
    df, every = load_roofs(cfg, prm, loops=False)   # plants: any detection above the size, canopies included (flagged)
    # unit-energy load curves per profile (sum 1 over the year), shape (K, half-hours)
    U = np.stack([shp[k].ravel()[idx] for k in keys]); U = U / U.sum(1, keepdims=True)
    kidx = {k: n for n, k in enumerate(keys)}
    co = dict(la=np.array([c['lat'] for c in consumers]), lo=np.array([c['lon'] for c in consumers]),
              mwh=np.array([c['mwh'] for c in consumers], float), prof=np.array([kidx[c['prof']] for c in consumers], int))
    co['tree'] = cKDTree(xyz(co['la'], co['lo']))
    # plants: large detections in scope
    pm = (every['kw'] >= cfg['plants']['min_kwp']) & df.dpt.map(lambda d: cfg.in_scope(str(d))).to_numpy()
    pi = np.flatnonzero(pm)
    plants = dict(la=every['la'][pi], lo=every['lo'][pi], ck=every['ck'][pi], W=every['W'][pi])
    pdf = df.iloc[pi].reset_index(drop=True)
    pdf['kw'] = every['kw'][pi]
    print(f'  plants ≥ {cfg["plants"]["min_kwp"]} kWc: {len(pi):,}', file=sys.stderr)

    groups = collections.defaultdict(lambda: ([], []))
    for i, c in enumerate(consumers): groups[settings.cell_key(c['lat'], c['lon'], grid)][0].append(i)
    for j in range(len(pi)): groups[settings.cell_key(plants['la'][j], plants['lo'][j], grid)][1].append(j)
    jobs = [(g, a, b) for g, (a, b) in groups.items()]
    missing = [g for g in groups if not settings.cell_file(cfg, *g).exists()]
    if missing:
        print(f'  WARNING: {len(missing)} weather cells missing (e.g. {missing[:3]}); their consumers/plants get no potential.\n'
              f'  → python3 sources/download.py weather', file=sys.stderr)
    g = dict(acc=cfg['acc'], prm=prm, roofs=roofs, cons=co, U=U, loops=loops, plants=plants, weather_dir=str(cfg.inputs['weather_dir']))
    cres, pres = {}, {}
    procs = procs or min(8, os.cpu_count() or 2)
    jobs.sort(key=lambda j: -len(j[1]) - len(j[2]))
    with Pool(procs, initializer=init, initargs=(g,)) as pool:
        for k, part in enumerate(pool.imap_unordered(work, jobs)):
            for kind, i, r in part: (cres if kind == 'c' else pres)[i] = r
            if k % 25 == 0 or k == len(jobs) - 1: print(f'  cells {k + 1}/{len(jobs)}', file=sys.stderr, flush=True)
    return cres, pdf, pres
