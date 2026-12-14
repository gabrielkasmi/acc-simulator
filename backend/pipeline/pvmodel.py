"""PV model, vectorised over a year of hourly weather. Port of frontend/js/pv.js: keep both in step.

Per orientation class (8 azimuth sectors × tilt classes, + one class for roofs without orientation), per hour:
  sun position (NOAA / Meeus) at `substeps` instants in the hour, isotropic transposition
  G_poa = B·Rb + D·(1+cosβ)/2 + G·ρ·(1−cosβ)/2,  Rb = Σcosθ⁺ / Σcos z (sunlit sub-steps, capped at rb_max),
  Faiman cell temperature T_c = T_a + G_poa / (U0 + U1·ws), pvwatts power
  P = kWp · G_poa/1000 · (1 + γ (T_c − 25)) · PR.
Hours are ERA5 means over the hour ENDING at the stamp; each hour is split into its two half-hours by the share of
the sun's height (Σcos z) falling in each half.
"""
import json
import math

import numpy as np

D2R = math.pi / 180


def sun(sec, lat, lon):
    """cos z, sin z, solar azimuth (rad, from north, clockwise) at unix seconds `sec` (any shape)."""
    T = (sec / 86400 + 2440587.5 - 2451545) / 36525
    L0 = (280.46646 + T * (36000.76983 + 0.0003032 * T)) % 360
    M = 357.52911 + T * (35999.05029 - 0.0001537 * T); Mr = M * D2R
    e = 0.016708634 - T * (0.000042037 + 0.0000001267 * T)
    C = np.sin(Mr) * (1.914602 - T * (0.004817 + 0.000014 * T)) + np.sin(2 * Mr) * (0.019993 - 0.000101 * T) + np.sin(3 * Mr) * 0.000289
    om = (125.04 - 1934.136 * T) * D2R
    lam = (L0 + C - 0.00569 - 0.00478 * np.sin(om)) * D2R
    eps0 = 23 + (26 + (21.448 - T * (46.815 + T * (0.00059 - T * 0.001813))) / 60) / 60
    eps = (eps0 + 0.00256 * np.cos(om)) * D2R
    decl = np.arcsin(np.sin(eps) * np.sin(lam))
    y = np.tan(eps / 2) ** 2; L0r = L0 * D2R
    eot = 4 / D2R * (y * np.sin(2 * L0r) - 2 * e * np.sin(Mr) + 4 * e * y * np.sin(Mr) * np.cos(2 * L0r)
                     - 0.5 * y * y * np.sin(4 * L0r) - 1.25 * e * e * np.sin(2 * Mr))
    utc_min = np.mod(sec, 86400) / 60
    ha = ((utc_min + eot + 4 * lon) / 4 - 180) * D2R
    la = lat * D2R
    cz = np.sin(la) * np.sin(decl) + np.cos(la) * np.cos(decl) * np.cos(ha)
    az = np.arctan2(np.sin(ha), np.cos(ha) * np.sin(la) - np.tan(decl) * np.cos(la)) + np.pi
    return cz, np.sqrt(np.maximum(0, 1 - cz * cz)), az


class Params:
    """The [pv] and [envelope] sections as attributes."""

    def __init__(self, cfg):
        p = cfg['pv']
        self.pr, self.tcorr, self.gamma = p['pr'], p['temperature_correction'], p['gamma']
        self.u0, self.u1, self.albedo, self.rb_max, self.sub = p['faiman_u0'], p['faiman_u1'], p['albedo'], p['rb_max'], p['substeps']
        self.ratio, self.def_tilt, self.def_az = p['area_per_kwp'], p['default_tilt'], p['default_azimuth']
        self.tilt_edges = list(p['tilt_edges'])
        self.fixed = p['orientation'] == 'fixed'
        self.fixed_tilt, self.fixed_az = p['fixed_tilt'], p['fixed_azimuth']
        self.n_tilt = len(self.tilt_edges) + 1
        self.n_classes = 8 * self.n_tilt + 1          # last class: no orientation known


class Weather:
    """One weather cell: hourly ERA5 year + sun geometry at the cell's point."""

    def __init__(self, path, lat, lon, prm):
        w = json.load(open(path))
        f = lambda a, d=np.nan: np.array([d if v is None else v for v in a], float)
        self.t = np.array(w['t'], float)
        self.ghi, self.dir, self.ta, self.ws = f(w['ghi']), f(w['dir']), f(w['ta']), f(w['ws'], 1.0)
        S = prm.sub
        sec = self.t[:, None] - 3600 + (np.arange(S) + 0.5) * 3600 / S
        self.cz, self.sz, self.az = sun(sec, lat, lon)
        self.M = self.cz > 0
        czm = np.where(self.M, self.cz, 0)
        self.scz = czm.sum(1)
        self.frac = np.where(self.scz > 0, czm[:, :S // 2].sum(1) / np.where(self.scz > 0, self.scz, 1), 0.5)
        self.ok = self.M.any(1) & ~np.isnan(self.ghi) & ~np.isnan(self.dir) & (self.ghi > 0)
        self.g0, self.d0 = np.nan_to_num(self.ghi), np.nan_to_num(self.dir)
        self.dif = np.maximum(0, self.g0 - np.maximum(0, self.d0))
        self.prm = prm

    def per_kwp(self, beta_deg, az_deg):
        """Hourly output per kWp (kW, before PR) of a plane (tilt, azimuth from north)."""
        p = self.prm
        cb, sb, ap = math.cos(beta_deg * D2R), math.sin(beta_deg * D2R), az_deg * D2R
        sct = np.where(self.M, np.maximum(0, self.cz * cb + self.sz * sb * np.cos(self.az - ap)), 0).sum(1)
        rb = np.where(self.scz > 0, np.minimum(p.rb_max, sct / np.where(self.scz > 0, self.scz, 1)), 0)
        poa = np.maximum(0, self.d0) * rb + self.dif * (1 + cb) / 2 + self.g0 * p.albedo * (1 - cb) / 2
        fk = poa / 1000
        if p.tcorr:
            tc = self.ta + poa / (p.u0 + p.u1 * np.maximum(0, self.ws))
            fk = np.where(np.isnan(self.ta), fk, fk * (1 + p.gamma * (tc - 25)))
        return np.where(self.ok, fk, 0)

    def half_hours(self, P):
        """Hourly kW (mean over the hour) → kWh per half-hour, split by the sun's height."""
        H = np.empty(2 * len(P))
        H[0::2] = P * self.frac; H[1::2] = P * (1 - self.frac)
        return H


def roof_arrays(kwp, surface, tilt, azimuth, prm):
    """Per detection: capacity, orientation class and the class-aggregation weights.
    azimuth: degrees from north, clockwise (release 2027.01). A flat roof has a tilt and no azimuth: it faces south."""
    kw = np.where(np.isnan(kwp), surface / prm.ratio, kwp)
    kw = np.nan_to_num(kw)
    known = ~np.isnan(tilt)
    t = np.where(known, np.nan_to_num(tilt), prm.def_tilt)
    az = np.where(known, np.where(np.isnan(azimuth), 180.0, np.mod(np.nan_to_num(azimuth), 360)), prm.def_az)
    tcls = np.zeros(len(t), int)
    for e in prm.tilt_edges: tcls += (t >= e)
    ck = np.where(known, (np.floor(np.mod(az, 360) / 45 + 0.5).astype(int) % 8) * prm.n_tilt + tcls, 8 * prm.n_tilt)
    w = np.maximum(kw, 1e-6)
    W = np.c_[kw, w, w * t, w * np.cos(az * D2R), w * np.sin(az * D2R)]
    return kw, ck, W


def production(wx, ck, W, prm, cache=None, digits=3):
    """Hourly kW of a set of roofs (their class indices ck and weights W), PR applied.
    cache: optional dict (beta, az) → per-kWp series, shared across calls on the same weather cell. digits: rounding of
    the orientation, in degrees, for the cache and the computation (0: to the degree, for single installations)."""
    agg = np.zeros((prm.n_classes, 5))
    if len(ck): np.add.at(agg, ck, W)
    P = np.zeros(len(wx.t))
    for kw, ww, st, ax, ay in agg[agg[:, 1] > 0]:
        if prm.fixed:
            beta, azd = prm.fixed_tilt, prm.fixed_az
        else:
            beta, azd = min(90, max(0, st / ww)), math.degrees(math.atan2(ay, ax)) % 360
        key = (round(beta, digits), round(azd, digits) % 360)
        if cache is not None and key in cache:
            f = cache[key]
        else:
            f = wx.per_kwp(*key)
            if cache is not None and len(cache) < 4000: cache[key] = f
        P += kw * f
    return P * prm.pr, float(agg[:, 0].sum())
