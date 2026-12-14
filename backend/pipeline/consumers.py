"""Consumers: Enedis yearly consumption by address (businesses > 36 kVA), geocoded (IGN, address then POI index) and,
where possible, named from OpenStreetMap. → work/consumers.json (one dict per consumer).

Geocoding: candidate point = address geocode (housenumber / street / locality, score ≥ geocode_min_score), replaced by
the POI geocode when that one is better. OSM naming: nearest named OSM feature of a category compatible with the NAF
division within match_radius_m (× big_site_radius_factor above big_site_mwh), ranked by distance, category likelihood,
name overlap with the address and size. Addresses resolving to the same OSM feature are merged (consumption summed).
"""
import collections
import csv
import json
import math
import re
import sys
import unicodedata

from pyproj import Transformer
from shapely.geometry import Point, shape
from shapely.ops import transform
from shapely.strtree import STRtree

to93 = Transformer.from_crs(4326, 2154, always_xy=True).transform
to84 = Transformer.from_crs(2154, 4326, always_xy=True).transform


def osm_cat(t):
    a, h, l, m, o, b, tr, sh = (t.get(k) for k in ('amenity', 'healthcare', 'leisure', 'man_made', 'office', 'building', 'tourism', 'shop'))
    if a == 'hospital' or h == 'hospital' or b == 'hospital': return 'hospital'
    if a == 'clinic' or h in ('clinic', 'centre'): return 'clinic'
    if a in ('nursing_home', 'social_facility'): return 'care'
    if a in ('university', 'college') or b in ('university', 'college'): return 'higher'
    if a == 'school' or b == 'school': return 'school'
    if a == 'swimming_pool' or l in ('swimming_pool', 'water_park'): return 'pool'
    if l in ('sports_centre', 'ice_rink', 'stadium', 'sports_hall') or b in ('sports_hall', 'stadium'): return 'sport'
    if m == 'wastewater_plant': return 'wastewater'
    if m in ('water_works', 'pumping_station', 'water_tower', 'reservoir_covered'): return 'water'
    if a in ('library', 'theatre', 'arts_centre', 'events_venue', 'conference_centre', 'exhibition_centre', 'cinema') or tr == 'museum': return 'culture'
    if a == 'townhall': return 'townhall'
    if a in ('prison', 'police', 'fire_station', 'courthouse') or o in ('government', 'administrative') \
            or b in ('civic', 'government', 'public') or a in ('public_building', 'community_centre'): return 'public'
    if sh in ('supermarket', 'mall', 'department_store', 'doityourself', 'wholesale') or b in ('supermarket', 'retail') or a == 'marketplace': return 'retail'
    if tr == 'hotel': return 'hotel'
    if b in ('industrial', 'warehouse') or m == 'works': return 'industrial'
    return None


# NAF division → OSM categories that can explain it (first = most likely). Divisions not listed are not matched.
NAF_OK = {
    '86': ['hospital', 'clinic', 'care'], '87': ['care', 'hospital', 'clinic'], '88': ['care', 'public'],
    '85': ['higher', 'school'], '93': ['pool', 'sport'], '91': ['culture'], '90': ['culture'],
    '36': ['water'], '37': ['wastewater', 'water'], '38': ['industrial', 'wastewater'],
    '84': ['townhall', 'public', 'pool', 'sport', 'school', 'hospital', 'culture', 'wastewater', 'water', 'higher', 'care', 'clinic'],
    '47': ['retail'], '46': ['retail', 'industrial'], '45': ['retail'], '55': ['hotel'], '52': ['industrial', 'retail'],
    **{f'{d:02d}': ['industrial'] for d in range(10, 34)},
}
# Category when nothing is matched
NAF_CAT = {'86': 'hospital', '87': 'care', '88': 'care', '85': 'school', '93': 'sport', '91': 'culture', '90': 'culture',
           '36': 'water', '37': 'wastewater', '84': 'public', '47': 'retail', '55': 'hotel'}
SECTOR_CAT = {'TERTIAIRE': 'tertiary', 'INDUSTRIE': 'industry', 'AGRICULTURE': 'agriculture'}


def norm(s):
    s = unicodedata.normalize('NFKD', s or '').encode('ascii', 'ignore').decode().lower()
    return set(w for w in re.findall(r'[a-z0-9]+', s) if len(w) > 2)


def load_osm(path):
    geoms, props = [], []
    with open(path) as f:
        for line in f:
            line = line.lstrip('\x1e').strip()
            if not line: continue
            ft = json.loads(line); t = ft.get('properties') or {}
            name = t.get('name')
            if not name: continue
            c = osm_cat(t)
            if not c: continue
            g = shape(ft['geometry'])
            if g.is_empty: continue
            g = transform(lambda x, y, z=None: to93(x, y), g)
            geoms.append(g); props.append((name, c, g.area))
    print(f'  OSM named facilities: {len(geoms):,}', file=sys.stderr)
    return STRtree(geoms), geoms, props


def build(cfg):
    cc = cfg['consumers']
    rows = json.load(open(cfg.input('enedis_consumption')))
    geo = {int(r['id']): r for r in csv.DictReader(open(cfg.input('geocode_address')))}
    poi = {int(r['id']): r for r in csv.DictReader(open(cfg.input('geocode_poi')))}
    tree, geoms, props = load_osm(cfg.input('osm_features'))
    radius = cc['match_radius_m']
    public = set(cc['public_naf'])
    stats = collections.Counter()
    sites = []
    for i, r in enumerate(rows):
        dep = r.get('code_departement') or r['code_commune'][:2]
        if not cfg.in_scope(dep): continue
        if not r.get('adresse'): stats['no address'] += 1; continue
        g, p = geo.get(i), poi.get(i)
        cand = None   # (lon, lat, kind, poi_name)
        if g and g.get('result_status') == 'ok' and g.get('result_type') != 'municipality' and float(g.get('result_score') or 0) >= cc['geocode_min_score']:
            cand = (float(g['longitude']), float(g['latitude']), g['result_type'], None)
        if p and p.get('result_status') == 'ok' and float(p.get('result_score') or 0) >= cc['poi_min_score'] \
                and (cand is None or cand[2] in ('street', 'locality')):
            if cand is None or float(p['result_score']) >= cc['poi_prefer_score']:
                cand = (float(p['longitude']), float(p['latitude']), 'poi', p.get('result_name'))
        if cand is None: stats['not geocoded'] += 1; continue
        lon, lat, kind, poi_name = cand
        x, y = to93(lon, lat); pt = Point(x, y)
        naf = r.get('code_secteur_naf2') or ''
        ok = NAF_OK.get(naf, [])
        mwh = r['consommation_annuelle_totale_de_ladresse_mwh']
        rad = radius.get(kind, 250)
        big = mwh > cc['big_site_mwh']
        if big:
            rad *= cc['big_site_radius_factor']
            if naf in ('86', '87'): ok = ['hospital']
        best = None
        if ok:
            words = norm(r['adresse'] + ' ' + (poi_name or ''))
            for j in tree.query(pt.buffer(rad)):
                name, c, area = props[j]
                if c not in ok: continue
                d = geoms[j].distance(pt)
                if d > rad: continue
                s = d + 60 * ok.index(c) - 120 * len(words & norm(name)) - (40 if big else 15) * math.log10(1 + area)
                if best is None or s < best[0]: best = (s, j, d)
        if best:
            name, c, area = props[best[1]]
            rp = geoms[best[1]].representative_point() if area > 0 else geoms[best[1]]
            lon, lat = to84(rp.x, rp.y)
            named = 2; stats['osm'] += 1
        elif poi_name:
            name, c, named = poi_name, NAF_CAT.get(naf, SECTOR_CAT.get(r.get('code_grand_secteur'), 'tertiary')), 1; stats['poi name'] += 1
        else:
            name, c, named = None, NAF_CAT.get(naf, SECTOR_CAT.get(r.get('code_grand_secteur'), 'tertiary')), 0; stats['unnamed'] += 1
        # NAF 93 also covers amusement parks and private leisure: public-leaning only when OSM confirms a sports facility or pool.
        pub = naf in public and not (naf == '93' and (named != 2 or re.search(r'disney|h[oô]tel', (name or '') + ' ' + r['adresse'], re.I)))
        sites.append({
            'id': i, 'name': name, 'cat': c, 'naf': naf, 'sector': r.get('code_grand_secteur') or 'INCONNU', 'pub': int(pub), 'named': named,
            'addr': r['adresse'], 'insee': r['code_commune'], 'commune': r['nom_commune'], 'dep': dep,
            'mwh': round(mwh, 1), 'n': r.get('nombre_de_sites') or 1, 'lat': round(lat, 5), 'lon': round(lon, 5), 'geo': kind,
        })
    print(f'  {dict(stats)}', file=sys.stderr)
    merged = {}
    for s in sites:
        k = (s['name'], s['lat'], s['lon']) if s['named'] == 2 else ('#', s['id'])
        if k in merged:
            m = merged[k]; m['mwh'] = round(m['mwh'] + s['mwh'], 1); m['n'] += s['n']; m['addrs'] += 1
        else:
            merged[k] = {**s, 'addrs': 1}
    out = sorted(merged.values(), key=lambda s: -s['mwh'])
    print(f'  consumers after merge: {len(out):,} ({sum(s["pub"] for s in out):,} public-leaning)', file=sys.stderr)
    return out
