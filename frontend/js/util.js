/* Formatting, fetch helpers, geometry, dates (Europe/Paris). */
export const $ = id => document.getElementById(id);
export const LOC = 'fr-FR';
export const TZ = 'Europe/Paris';
export const D2R = Math.PI / 180;
export const nf0 = new Intl.NumberFormat(LOC, {maximumFractionDigits: 0});
export const nf1 = new Intl.NumberFormat(LOC, {maximumFractionDigits: 1, minimumFractionDigits: 1});
export const nf2 = new Intl.NumberFormat(LOC, {maximumFractionDigits: 2, minimumFractionDigits: 2});
export const nfT = new Intl.NumberFormat(LOC, {maximumFractionDigits: 1});
export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
export const round = (x, d = 3) => +x.toFixed(d);

const parts = (k, small, big, huge) => huge && k >= 1e6 ? [nf1.format(k / 1e6), huge] : k >= 1000 ? [nf1.format(k / 1000), big] : [k >= 100 ? nf0.format(k) : nf1.format(k), small];
export const powParts = k => parts(k, 'kW', 'MW');
export const fmtKw = k => parts(k, 'kW', 'MW').join(' ');
export const fmtKwp = k => parts(k, 'kWc', 'MWc').join(' ');
export const fmtKwh = k => parts(k, 'kWh', 'MWh', 'GWh').join(' ');
export const fmtMwh = m => fmtKwh(m * 1000);
export const fmtPct = p => p == null || !isFinite(p) ? '–' : p < 10 ? nf1.format(p) : nf0.format(p);
export const fmtEur = e => Math.abs(e) >= 1e6 ? `${nf1.format(e / 1e6)} M€` : Math.abs(e) >= 1e4 ? `${nf0.format(e / 1000)} k€` : `${nf0.format(e)} €`;
export const fmtDist = m => m >= 1000 ? `${nfT.format(m / 1000)} km` : `${nf0.format(m)} m`;

export const norm = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
export const words = q => norm(q).split(/[^a-z0-9]+/).filter(w => w.length > 1);
export const titleCase = s => String(s || '').toLowerCase().replace(/(^|[\s'’-])(\p{L})/gu, (m, a, b) => a + b.toUpperCase())
  .replace(/\b(De|Du|Des|La|Le|Les|Et|Sur|En|Aux|Au|D|L)\b/g, w => w.toLowerCase()).replace(/^./, c => c.toUpperCase());

export const haversine = ([a, b], [c, d]) => {
  const p = Math.sin((c - a) * D2R / 2) ** 2 + Math.cos(a * D2R) * Math.cos(c * D2R) * Math.sin((d - b) * D2R / 2) ** 2;
  return 2 * 6371008 * Math.asin(Math.sqrt(p));
};
export const inFrance = ([la, lo]) => la > 41.2 && la < 51.2 && lo > -5.3 && lo < 9.7;

export const azLabel = a => {
  const n = ((Math.round(a) % 360) + 360) % 360;
  const card = n >= 158 && n <= 202 ? 'S' : n > 112 && n < 158 ? 'SE' : n > 202 && n < 248 ? 'SO' : n >= 45 && n <= 112 ? 'E' : n >= 248 && n <= 315 ? 'O' : 'N';
  return `${n}° (${card})`;
};

/* Dates, Europe/Paris */
const hourFmt = new Intl.DateTimeFormat(LOC, {timeZone: TZ, hour: '2-digit', minute: '2-digit'});
const fmtHour = sec => hourFmt.format(new Date(sec * 1000));
export const fmtH = sec => fmtHour(sec).replace(/^0?(\d+):00$/, '$1 h').replace(':', ' h ').replace(/^0(\d)/, '$1');
export const MONTHS = ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.'];
export const MONTHS_1 = ['J', 'F', 'M', 'A', 'M', 'J', 'J', 'A', 'S', 'O', 'N', 'D'];

/* Fetch */
export class ApiError extends Error { constructor(kind, msg){ super(msg || kind); this.kind = kind; } }
export async function getRes(url, opts = {}, kind = 'net'){
  let res;
  try { res = await fetch(url, {...opts, signal: opts.signal || AbortSignal.timeout(60000)}); }
  catch (e){ if (e.name === 'AbortError' && opts.signal?.aborted) throw e; throw new ApiError(kind, e.message); }
  if (!res.ok){
    let reason = ''; try { reason = (await res.clone().json()).reason || ''; } catch {}
    throw new ApiError(kind, `HTTP ${res.status} ${reason}`);
  }
  return res;
}
export const getJSON = async (url, opts, kind) => (await getRes(url, opts, kind)).json();
export async function pool(tasks, n = 3){
  const queue = tasks.slice(), out = [];
  await Promise.all(Array.from({length: Math.min(n, queue.length)}, async () => { while (queue.length){ const t = queue.shift(); out.push(await t()); } }));
  return out;
}
export const ERR = {
  sb: 'L’API des détections ne répond pas. Réessayez dans un instant.',
  geo: 'Le service des communes ne répond pas. Réessayez dans un instant.',
  nowx: 'Pas de météo pour cette zone : ajoutez-la (sources/download.py weather) et relancez le pipeline.',
  net: 'Un service en ligne ne répond pas. Réessayez dans un instant.',
  data: 'Données locales introuvables : lancez le pipeline (backend/pipeline/run.py).',
};
export const errMsg = e => ERR[e?.kind] || ERR.net;

/* "Nice" axis maximum and number of divisions. */
export function niceScale(v){
  if (!(v > 0)) return {max: 1, div: 4};
  const p = 10 ** Math.floor(Math.log10(v)), m = v / p;
  const top = m <= 1 ? 1 : m <= 2 ? 2 : m <= 2.5 ? 2.5 : m <= 5 ? 5 : 10;
  return {max: top * p, div: top === 2 || top === 1 ? 4 : 5};
}
