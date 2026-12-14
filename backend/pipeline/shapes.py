"""Load shapes: a typical day per month × day type (weekday, Saturday, Sunday or public holiday) × half-hour,
normalised to mean 1, built from the Enedis curves in [inputs].curves_dir (see sources/download.py, step curves).

Keys:  T:P1…T:P6  tertiary aggregate of delivery points > 36 kVA in power range P (measured, [scope].year)
       I:P1…I:P6  industry   G:P1…G:P6  agriculture
       NAF8411    synthetic curves ENT NAF 84.11 (town halls, public administration), mean of the N largest
       NAF3600    synthetic curves ENT NAF 36.00 (water supply)
"""
import collections
import datetime as dt
import json

import numpy as np

RANGES = ['P1', 'P2', 'P4', 'P5', 'P6']
LABELS = {
    'T': 'courbe moyenne {y} des sites tertiaires > 36 kVA de la même plage de puissance (Enedis, agrégats nationaux)',
    'I': 'courbe moyenne {y} des sites industriels > 36 kVA de la même plage de puissance (Enedis, agrégats nationaux)',
    'G': 'courbe moyenne {y} des sites agricoles > 36 kVA de la même plage de puissance (Enedis, agrégats nationaux)',
    'NAF8411': 'courbe type des administrations publiques (Enedis, NAF 84.11, courbes fictives expérimentales)',
    'NAF3600': 'courbe type de l’eau potable (Enedis, NAF 36.00, courbes fictives expérimentales)',
}
RANGE_TXT = {'P1': ']36–120] kVA', 'P2': ']120–250] kVA', 'P4': ']250–1000] kVA', 'P5': ']1000–2000] kVA', 'P6': '> 2000 kVA'}


def easter(y):
    a, b, c = y % 19, y // 100, y % 100
    d, e = b // 4, b % 4
    f = (b + 8) // 25; g = (b - f + 1) // 3
    h = (19 * a + b - d - g + 15) % 30
    i, k = c // 4, c % 4
    l = (32 + 2 * e + 2 * i - h - k) % 7
    m = (a + 11 * h + 22 * l) // 451
    mo = (h + l - 7 * m + 114) // 31; da = (h + l - 7 * m + 114) % 31 + 1
    return dt.date(y, mo, da)


def holidays(y):
    """French public holidays of year y (metropolitan), as 'MM-DD'."""
    e = easter(y)
    fixed = ['01-01', '05-01', '05-08', '07-14', '08-15', '11-01', '11-11', '12-25']
    mobile = [e + dt.timedelta(days=1), e + dt.timedelta(days=39), e + dt.timedelta(days=50)]
    return sorted(fixed + [d.strftime('%m-%d') for d in mobile])


_HOL = {}


def daytype(d):
    if d.year not in _HOL: _HOL[d.year] = set(holidays(d.year))
    if d.strftime('%m-%d') in _HOL[d.year] or d.weekday() == 6: return 2
    return 1 if d.weekday() == 5 else 0


def shape(series):
    """[(local horodate, value)] → 12×3×48 mean, normalised to mean 1."""
    s, n = np.zeros((12, 3, 48)), np.zeros((12, 3, 48))
    for h, v in series:
        d = dt.datetime.fromisoformat(h[:19])
        m, t, k = d.month - 1, daytype(d.date()), d.hour * 2 + d.minute // 30
        s[m, t, k] += v or 0; n[m, t, k] += 1
    a = s / np.maximum(n, 1)
    for m in range(12):   # a day type missing in a month (e.g. no holiday): borrow Sunday ↔ holiday, else weekday
        for t in range(3):
            if not n[m, t].any(): a[m, t] = a[m, 2] if n[m, 2].any() else a[m, 0]
    return a / a.mean()


def build(cfg):
    d, y = cfg.input('curves_dir'), cfg['scope']['year']
    out = {}
    for sec in 'TIG':
        for P in RANGES:
            f = d / f'agg_{y}_{sec}_{P}.json'
            if f.exists(): out[f'{sec}:{P}'] = shape(json.load(open(f)))
    for code in ('8411', '3600'):
        f = d / f'synthetic_{code}.json'
        if not f.exists(): continue
        acc = collections.defaultdict(float)
        for rows in json.load(open(f)).values():
            v = np.array([r[1] or 0 for r in rows], float); m = v.mean()
            if m <= 0: continue
            for (h, _), x in zip(rows, v / m): acc[h] += x
        out['NAF' + code] = shape(sorted(acc.items()))
    if not any(k.startswith('T:') for k in out):
        raise SystemExit(f'No tertiary load curve in {d}: run `python3 sources/download.py curves`.')
    return out


def calendar(year):
    """Half-hours of the year in Paris time: T0 (unix s of Jan 1 00:00 Paris), DST bounds, slot index per half-hour."""
    t0 = int(dt.datetime(year - 1, 12, 31, 23, tzinfo=dt.timezone.utc).timestamp())
    last_sun = lambda m: max(dt.date(year, m, d) for d in range(25, 32) if dt.date(year, m, d).weekday() == 6)
    dst = [int(dt.datetime.combine(last_sun(m), dt.time(1), dt.timezone.utc).timestamp()) for m in (3, 10)]
    n = 2 * 24 * (366 if year % 4 == 0 and (year % 100 or year % 400 == 0) else 365)
    idx = np.empty(n, int)
    for i in range(n):
        u = t0 + i * 1800
        loc = dt.datetime.fromtimestamp(u + (7200 if dst[0] <= u < dst[1] else 3600), dt.timezone.utc)
        idx[i] = (loc.month - 1) * 144 + daytype(loc.date()) * 48 + loc.hour * 2 + loc.minute // 30
    return t0, dst, idx


def profile_key(cfg, naf, sector, cat, mwh, n, keys):
    ld = cfg['load']
    if naf == '36' and ld['synthetic_for_water'] and 'NAF3600' in keys: return 'NAF3600'
    if naf == '84' and cat in ('townhall', 'public') and ld['synthetic_for_townhalls'] and 'NAF8411' in keys: return 'NAF8411'
    kva = mwh / max(1, n) * 1000 / 8760 / ld['load_factor']
    e = ld['power_ranges_kva']
    P = 'P1' if kva <= e[0] else 'P2' if kva <= e[1] else 'P4' if kva <= e[2] else 'P5' if kva <= e[3] else 'P6'
    sec = 'I' if naf == '37' else {'INDUSTRIE': 'I', 'AGRICULTURE': 'G'}.get(sector, 'T')
    k = f'{sec}:{P}'
    return k if k in keys else f'T:{P}'


def label(key, year):
    if key.startswith('NAF'): return LABELS[key]
    s, P = key.split(':')
    return LABELS[s].format(y=year) + f', {RANGE_TXT[P]}'
