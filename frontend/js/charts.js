/* Canvas charts on white. Series colours are fixed across the app: production = amber, energy shared in the loop =
   blue, consumption = ink line. Coverage heat map on one blue scale (white = none, dark = fully covered). */
import {niceScale, nfT, MONTHS_1} from './util.js';

export const C = {
  ink: '#1f2933', ink2: '#52606d', ink3: '#7b8794', grid: '#e4e7eb', base: '#9aa5b1',
  prod: '#f7b44c', prodEdge: '#d98a0b', use: '#2563eb', need: '#1f2933', accent: '#2563eb',
};
/* Sequential blue (light → dark), used for coverage and for potential classes on the map. */
export const BLUES = ['#f5f8ff', '#dbe7fe', '#b5cefc', '#7ea9f7', '#4a7fee', '#2563eb', '#1a46b8', '#13338a'];

function setup(cv, pad){
  const dpr = window.devicePixelRatio || 1, W = cv.clientWidth, H = cv.clientHeight;
  if (!W || !H) return null;
  cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
  const g = cv.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, W, H);
  g.font = '11px system-ui, -apple-system, "Segoe UI", sans-serif';
  return {g, W, H, L: pad.L, R: pad.R ?? 8, T: pad.T ?? 10, B: pad.B ?? 20};
}
function yAxis(c, yMax, div, fmt){
  const {g, W, L, R, T, H, B} = c, ph = H - T - B;
  const Y = y => T + ph * (1 - y / yMax);
  g.textBaseline = 'middle'; g.textAlign = 'right';
  for (let i = 0; i <= div; i++){
    const y = yMax * i / div, py = Math.round(Y(y)) + .5;
    g.strokeStyle = i === 0 ? C.base : C.grid; g.lineWidth = 1;
    g.beginPath(); g.moveTo(L, py); g.lineTo(W - R, py); g.stroke();
    if (i % (div === 5 ? 1 : 2) === 0 || i === div){ g.fillStyle = C.ink2; g.fillText(fmt(y, yMax), L - 6, py); }
  }
  return Y;
}
const fmtE = (y, mx) => mx >= 1e6 ? `${nfT.format(y / 1e6)} GWh` : mx >= 1000 ? `${nfT.format(y / 1000)} MWh` : `${nfT.format(y)} kWh`;
const fmtP = (y, mx) => mx >= 1000 ? `${nfT.format(y / 1000)} MW` : `${nfT.format(y)} kW`;

/* Monthly bars: production behind, the shared part in front, consumption as a step line. */
export function drawMonthly(cv, m){
  const c = setup(cv, {L: 58, T: 12}); if (!c) return;
  const {g, W, H, L, R, B} = c, pw = W - L - R;
  const {max, div} = niceScale(Math.max(1e-6, ...m.need, ...m.prod) * 1.08);
  const Y = yAxis(c, max, div, fmtE), X = i => L + pw * i / 12, bw = pw / 12 * 0.64;
  g.textBaseline = 'top'; g.textAlign = 'center';
  m.prod.forEach((e, i) => {
    const x = X(i + .5);
    g.fillStyle = C.prod; g.fillRect(x - bw / 2, Y(e), bw, Y(0) - Y(e));
    g.fillStyle = C.use; g.fillRect(x - bw / 2 + 3, Y(m.use[i]), bw - 6, Y(0) - Y(m.use[i]));
    g.fillStyle = C.ink2; g.fillText(MONTHS_1[i], x, H - B + 6);
  });
  g.strokeStyle = C.need; g.lineWidth = 1.75; g.lineJoin = 'round'; g.beginPath();
  m.need.forEach((e, i) => { const y = Math.round(Y(e)) + .5; if (i) g.lineTo(X(i), y); else g.moveTo(X(0), y); g.lineTo(X(i + 1), y); });
  g.stroke();
}

/* Typical day of a month (or the year, mo = -1), half-hourly mean power. */
export function drawTypicalDay(cv, day, mo){
  const c = setup(cv, {L: 58, T: 12}); if (!c) return;
  const {g, W, H, L, R, B} = c, pw = W - L - R;
  const ms = mo < 0 ? [...Array(12).keys()] : [mo], nd = ms.reduce((s, k) => s + day.days[k], 0) || 1;
  const avg = key => Array.from({length: 48}, (_, s) => 2 * ms.reduce((a, k) => a + day[key][k][s], 0) / nd);   // kW
  const P = avg('prod'), U = avg('use'), N = avg('need');
  const {max, div} = niceScale(Math.max(1e-6, ...P, ...N) * 1.08);
  const Y = yAxis(c, max, div, fmtP), X = s => L + pw * s / 48;
  const area = (arr, fill) => { g.beginPath(); g.moveTo(X(0), Y(0)); arr.forEach((v, s) => { g.lineTo(X(s), Y(v)); g.lineTo(X(s + 1), Y(v)); }); g.lineTo(X(48), Y(0)); g.closePath(); g.fillStyle = fill; g.fill(); };
  area(P, C.prod); area(U, C.use);
  g.strokeStyle = C.need; g.lineWidth = 1.75; g.lineJoin = 'round'; g.beginPath();
  N.forEach((v, s) => { const y = Y(v); if (s) g.lineTo(X(s), y); else g.moveTo(X(0), y); g.lineTo(X(s + 1), y); });
  g.stroke();
  g.textBaseline = 'top'; g.fillStyle = C.ink2;
  for (let h = 0; h <= 24; h += 3){ g.textAlign = h === 0 ? 'left' : h === 24 ? 'right' : 'center'; g.fillText(`${h} h`, X(2 * h), H - B + 6); }
}

/* Coverage by month × half-hour: shared / consumption. */
export function drawHeat(cv, day){
  const c = setup(cv, {L: 28, T: 4, B: 18, R: 4}); if (!c) return;
  const {g, W, H, L, R, T, B} = c, cw = (W - L - R) / 48, ch = (H - T - B) / 12;
  for (let mo = 0; mo < 12; mo++){
    for (let s = 0; s < 48; s++){
      const need = day.need[mo][s], v = need > 0 ? day.use[mo][s] / need : 0;
      g.fillStyle = BLUES[v <= 0.005 ? 0 : Math.min(7, 1 + Math.round(6 * v))];
      g.fillRect(L + s * cw, T + mo * ch, Math.ceil(cw), Math.ceil(ch));
    }
    g.fillStyle = C.ink2; g.textAlign = 'right'; g.textBaseline = 'middle'; g.fillText(MONTHS_1[mo], L - 6, T + (mo + .5) * ch);
  }
  g.textBaseline = 'top';
  for (let h = 0; h <= 24; h += 6){ g.textAlign = h === 0 ? 'left' : h === 24 ? 'right' : 'center'; g.fillText(`${h} h`, L + 2 * h * cw, H - B + 4); }
}

/* Power of the circle by year first seen (b = {y0, y1, kw: Map year → kWc, und}), bars kept by the rule r = {lo, hi, u}
   in production amber, the others grey; undated power as a last bar, apart, labelled « ? ». */
export function drawYears(cv, b, r){
  const c = setup(cv, {L: 4, R: 4, T: 4, B: 16}); if (!c) return;
  const {g, W, H, L, R, T, B} = c;
  if (b.y0 == null && !b.und) return;
  const y0 = b.y0 ?? 2010, y1 = b.y1 ?? y0, n = y1 - y0 + 1, slots = n + (b.und ? 1.6 : 0);
  const max = Math.max(1e-6, b.und, ...b.kw.values()), sw = (W - L - R) / slots, bw = Math.max(1, sw * 0.72), ph = H - T - B;
  const bar = (x, v, on) => { const h = Math.max(v > 0 ? 1 : 0, ph * v / max); g.fillStyle = on ? C.prod : C.grid; g.fillRect(x + (sw - bw) / 2, T + ph - h, bw, h); };
  for (let y = y0; y <= y1; y++) bar(L + (y - y0) * sw, b.kw.get(y) || 0, y >= r.lo && y <= r.hi);
  if (b.und) bar(L + (n + .6) * sw, b.und, r.u);
  g.strokeStyle = C.base; g.lineWidth = 1; g.beginPath(); g.moveTo(L, T + ph + .5); g.lineTo(L + n * sw, T + ph + .5); g.stroke();
  g.fillStyle = C.ink2; g.textBaseline = 'top'; g.font = '10.5px system-ui, -apple-system, "Segoe UI", sans-serif';
  // labels: first and last year, and round years in between, each at least 30 px from its neighbours
  const xs = y => L + (y - y0 + .5) * sw, marks = [y0];
  const step = n > 14 ? 5 : n > 6 ? 2 : 1;
  for (let y = y0 + 1; y < y1; y++) if (y % step === 0) marks.push(y);
  if (y1 > y0) marks.push(y1);
  let last = -1e9;
  marks.forEach((y, k) => {
    const x = xs(y), end = k === marks.length - 1 && y !== y0;
    if (!end && x - last < 30) return;
    if (end && x - last < 30 && marks.length > 1) return;
    g.textAlign = 'center'; g.fillText(String(y), x, T + ph + 4); last = x;
  });
  if (b.und){ g.textAlign = 'center'; g.fillText('?', L + (n + 1.1) * sw, T + ph + 4); }
}
