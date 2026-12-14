/* PV model. Port of backend/pipeline/pvmodel.py: keep both in step (README "Modèle").
   Every constant comes from the parameter object P (params.json, editable in the app):
   {orientation, fixed_tilt, fixed_azimuth, pr, temperature_correction, gamma, faiman_u0, faiman_u1, albedo, rb_max,
    substeps, area_per_kwp, default_tilt, default_azimuth, tilt_edges, dtilt, dazimuth, dpr} */
import {D2R, round} from './util.js';

/* Solar position (NOAA / Meeus, ±0.01°): cos z, sin z, azimuth (rad, from north, clockwise). */
export function sunPos(sec, lat, lon){
  const T = (sec / 86400 + 2440587.5 - 2451545) / 36525;
  const L0 = (280.46646 + T * (36000.76983 + 0.0003032 * T)) % 360;
  const M = 357.52911 + T * (35999.05029 - 0.0001537 * T), Mr = M * D2R;
  const e = 0.016708634 - T * (0.000042037 + 0.0000001267 * T);
  const C = Math.sin(Mr) * (1.914602 - T * (0.004817 + 0.000014 * T)) + Math.sin(2 * Mr) * (0.019993 - 0.000101 * T) + Math.sin(3 * Mr) * 0.000289;
  const om = (125.04 - 1934.136 * T) * D2R;
  const lam = (L0 + C - 0.00569 - 0.00478 * Math.sin(om)) * D2R;
  const eps0 = 23 + (26 + (21.448 - T * (46.815 + T * (0.00059 - T * 0.001813))) / 60) / 60;
  const eps = (eps0 + 0.00256 * Math.cos(om)) * D2R;
  const decl = Math.asin(Math.sin(eps) * Math.sin(lam));
  const y = Math.tan(eps / 2) ** 2, L0r = L0 * D2R;
  const eot = 4 / D2R * (y * Math.sin(2 * L0r) - 2 * e * Math.sin(Mr) + 4 * e * y * Math.sin(Mr) * Math.cos(2 * L0r) - 0.5 * y * y * Math.sin(4 * L0r) - 1.25 * e * e * Math.sin(2 * Mr));
  const utcMin = ((sec % 86400) + 86400) % 86400 / 60;
  const ha = ((utcMin + eot + 4 * lon) / 4 - 180) * D2R;
  const la = lat * D2R;
  const cz = Math.sin(la) * Math.sin(decl) + Math.cos(la) * Math.cos(decl) * Math.cos(ha);
  const az = Math.atan2(Math.sin(ha), Math.cos(ha) * Math.sin(la) - Math.tan(decl) * Math.cos(la)) + Math.PI;
  return {cz, sz: Math.sqrt(Math.max(0, 1 - cz * cz)), az};
}

/* The year's weather point: centre of the 0.5° cell holding a point (= settings.cell_key in the pipeline). */
export const YEAR_GRID = 0.5;
export const yearPt = ([lat, lon]) => {
  const f = v => +(Math.floor(round(v, 3) / YEAR_GRID + .5) * YEAR_GRID).toFixed(2);
  const a = f(lat), b = f(lon);
  return {key: `${a}:${b}`, file: `${a.toFixed(1)}_${b.toFixed(1)}`, lat: a, lon: b};
};

export const kwOf = (x, P) => x.kwp != null && isFinite(x.kwp) ? x.kwp : (x.surface || 0) / P.area_per_kwp;

/* Orientation classes: 8 azimuth sectors (45°, centred on N, NE, E…) × tilt classes (split at P.tilt_edges), plus one
   class for roofs without orientation (default tilt / azimuth). Per class: Σ kWc, kWc-weighted tilt, circular mean
   azimuth. Each roof remembers its class (x.cell). */
export function buildCells(rows, P, pt){
  const m = new Map();
  for (const x of rows){
    const known = x.tilt != null && x.az != null && isFinite(x.tilt) && isFinite(x.az);
    const t = known ? x.tilt : P.default_tilt, az = known ? x.az : P.default_azimuth;
    const key = known ? `${Math.round((((az % 360) + 360) % 360) / 45) % 8}:${P.tilt_edges.filter(e => t >= e).length}` : '?';
    x.cell = key;
    let c = m.get(key);
    if (!c){ c = {key, kwp: 0, n: 0, w: 0, st: 0, ax: 0, ay: 0}; m.set(key, c); }
    const kwp = kwOf(x, P), w = Math.max(kwp, 1e-6);
    c.kwp += kwp; c.n++; c.w += w; c.st += w * t; c.ax += w * Math.cos(az * D2R); c.ay += w * Math.sin(az * D2R);
  }
  return [...m.values()].map(c => ({key: c.key, pt, wkey: pt?.key, kwp: c.kwp, n: c.n, tilt: c.st / c.w, az: ((Math.atan2(c.ay, c.ax) / D2R) + 360) % 360}));
}

const scenarios = P => { const s = []; for (const dt of [0, -P.dtilt, P.dtilt]) for (const da of [0, -P.dazimuth, P.dazimuth]) s.push([dt, da]); return s; };
const orient = (c, P) => P.orientation === 'fixed' ? [P.fixed_tilt, P.fixed_azimuth] : [c.tilt, c.az];

/* Per kWp, one interval with sun geometry g = {cz[], sz[], az[], scz}: isotropic transposition, Faiman, pvwatts (no PR). */
export function perKwp(g, beta, azP, ghi, dir, ta, ws, P){
  const dif = Math.max(0, ghi - Math.max(0, dir));
  const cb = Math.cos(beta * D2R), sb = Math.sin(beta * D2R), ap = azP * D2R;
  let sct = 0;
  for (let s = 0; s < g.cz.length; s++) sct += Math.max(0, g.cz[s] * cb + g.sz[s] * sb * Math.cos(g.az[s] - ap));
  const rb = g.scz > 0 ? Math.min(P.rb_max, sct / g.scz) : 0;
  const poa = Math.max(0, dir) * rb + dif * (1 + cb) / 2 + ghi * P.albedo * (1 - cb) / 2;
  let f = poa / 1000;
  if (P.temperature_correction && ta != null){
    const tc = ta + poa / (P.faiman_u0 + P.faiman_u1 * Math.max(0, ws ?? 1));
    f *= 1 + P.gamma * (tc - 25);
  }
  return f;
}

/* ---------- Year (ERA5 hourly) ---------- */
const ygeoCache = new Map();
export function yearGeometry(pt, times, P){
  const k = `${pt.key}|${P.substeps}|${times.length}`;
  if (ygeoCache.has(k)) return ygeoCache.get(k);
  const S = P.substeps;
  const g = times.map(t => {
    const cz = [], sz = [], az = []; let cza = 0;
    for (let s = 0; s < S; s++){
      const p = sunPos(t - 3600 + (s + 0.5) * 3600 / S, pt.lat, pt.lon);
      if (p.cz > 0){ cz.push(p.cz); sz.push(p.sz); az.push(p.az); if (s < S / 2) cza += p.cz; }
    }
    return {cz, sz, az, scz: cz.reduce((a, b) => a + b, 0), cza};
  });
  ygeoCache.set(k, g);
  return g;
}
/* Hourly kW of the classes over the year (PR applied), its envelope totals, monthly sums, per-class yield. */
export function simulateYear(cells, w, G, P){
  const scen = scenarios(P);
  const tot = new Array(scen.length).fill(0), perCell = new Map(cells.map(c => [c.key, 0])), hour = new Float64Array(w.t.length);
  for (let h = 0; h < w.t.length; h++){
    const g = G[h], ghi = w.ghi[h], dir = w.dir[h];
    if (!g.cz.length || ghi == null || dir == null || ghi <= 0) continue;
    for (const c of cells){
      const [b0, a0] = orient(c, P);
      scen.forEach(([dt, da], s) => {
        const f = perKwp(g, Math.min(90, Math.max(0, b0 + dt)), a0 + da, ghi, dir, w.ta[h], w.ws[h], P);
        tot[s] += c.kwp * f;
        if (s === 0){ hour[h] += c.kwp * f * P.pr; perCell.set(c.key, perCell.get(c.key) + f * P.pr); }
      });
    }
  }
  return {mid: tot[0] * P.pr, lo: Math.min(...tot) * Math.max(0, P.pr - P.dpr), hi: Math.max(...tot) * (P.pr + P.dpr), perCell, hour};
}
/* Hourly kW → kWh per half-hour, each hour split by the sun's height in its two halves. */
export function halfHours(hour, G){
  const out = new Float64Array(2 * hour.length);
  for (let h = 0; h < hour.length; h++){
    const g = G[h], fr = g.scz > 0 ? g.cza / g.scz : .5, p = hour[h] || 0;
    out[2 * h] = p * fr; out[2 * h + 1] = p * (1 - fr);
  }
  return out;
}
