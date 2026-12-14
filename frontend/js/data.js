/* Data access: local files written by the pipeline (data/), and the public APIs. */
import {CONFIG} from './config.js';
import {getJSON, getRes, pool, round, haversine, titleCase, norm, D2R, ApiError} from './util.js';
import {YEAR_GRID} from './pv.js';

const SB_HEADERS = {apikey: CONFIG.SB_KEY, Authorization: `Bearer ${CONFIG.SB_KEY}`};
const local = (path, kind = 'data') => getJSON(`data/${path}`, {}, kind);

/* ---------- local data ---------- */
let paramsP, consP, plantsP, profP;
export const loadParams = () => paramsP ??= local('params.json');

export const CAT_LABEL = {hospital: 'Hôpital', clinic: 'Santé', care: 'Médico-social', higher: 'Enseignement supérieur', school: 'Établissement scolaire',
  pool: 'Piscine', sport: 'Équipement sportif', wastewater: 'Station d’épuration', water: 'Eau potable', culture: 'Culture', townhall: 'Mairie',
  public: 'Bâtiment public', retail: 'Commerce', hotel: 'Hôtel', industrial: 'Site industriel', tertiary: 'Tertiaire', industry: 'Industrie', agriculture: 'Agriculture'};
export const SECTOR_LABEL = {T: 'Tertiaire', I: 'Industrie', G: 'Agriculture', '?': 'Inconnu'};

export function loadConsumers(){
  return consP ??= local('consumers.json').then(d => {
    const list = d.rows.map(r => {
      const s = Object.fromEntries(d.cols.map((c, i) => [c, r[i]]));
      s.catKey = d.cats[s.cat]; s.profKey = d.profs[s.prof]; s.commune = d.communes[s.insee] || s.insee; s.nafLabel = d.naf[s.naf] || `NAF ${s.naf}`;
      s.label = s.name || `${s.pub || s.named ? CAT_LABEL[s.catKey] : s.nafLabel} · ${titleCase(s.addr)}`;
      s.search = norm(`${s.label} ${s.addr} ${s.commune} ${s.nafLabel} ${CAT_LABEL[s.catKey] || ''} ${s.insee}`);
      return s;
    });
    return {meta: d, list, byId: new Map(list.map(s => [s.id, s]))};
  }).catch(e => { consP = null; throw e; });
}
export function loadPlants(){
  return plantsP ??= local('plants.json').then(d => {
    const list = d.rows.map(r => Object.fromEntries(d.cols.map((c, i) => [c, r[i]])));
    return {meta: d, list, byId: new Map(list.map(p => [p.id, p]))};
  }).catch(e => { plantsP = null; throw e; });
}
/* Load shapes, and the slot (month × day type × half-hour) of every half-hour of the year. */
export function loadProfiles(){
  return profP ??= local('profiles.json').then(P => {
    const n = 2 * 24 * (P.year % 4 === 0 && (P.year % 100 || P.year % 400 === 0) ? 366 : 365);
    const idx = new Uint16Array(n), hol = new Set(P.hol), p2 = k => String(k).padStart(2, '0');
    const month = new Uint8Array(n);
    for (let i = 0; i < n; i++){
      const u = P.t0 + i * 1800, d = new Date((u + (u >= P.dst[0] && u < P.dst[1] ? 7200 : 3600)) * 1000), wd = d.getUTCDay();
      const dt = hol.has(`${p2(d.getUTCMonth() + 1)}-${p2(d.getUTCDate())}`) || wd === 0 ? 2 : wd === 6 ? 1 : 0;
      idx[i] = d.getUTCMonth() * 144 + dt * 48 + d.getUTCHours() * 2 + (d.getUTCMinutes() >= 30 ? 1 : 0);
      month[i] = d.getUTCMonth();
    }
    // unit-energy curve per profile (sums to 1 over the year)
    const unit = {};
    for (const k of P.keys){
      const sh = P.shapes[k], u = new Float64Array(n); let s = 0;
      for (let i = 0; i < n; i++){ u[i] = sh[idx[i]]; s += u[i]; }
      for (let i = 0; i < n; i++) u[i] /= s;
      unit[k] = u;
    }
    return {...P, n, idx, month, unit};
  }).catch(e => { profP = null; throw e; });
}

/* ---------- weather, year (ERA5) ---------- */
const yearWx = new Map();
export async function loadYearWeather(pt, params){
  if (yearWx.has(pt.key)) return yearWx.get(pt.key);
  // Past weather only: the ERA5 year of the cell, downloaded once (sources/download.py weather) and exported here.
  if (!params.weather_cells?.includes(pt.file)) throw new ApiError('nowx');
  const w = await local(`weather/${pt.file}.json`);
  yearWx.set(pt.key, w);
  return w;
}

/* ---------- roofs ---------- */
/* Local tiles (pipeline export_roofs): Float32 records, fields named in params.roof_fields (since release 2027.01:
   [lat, lon, kWc, tilt, azimuth from north, year first seen]; older exports have no year). NaN = unknown. */
const tiles = new Map();
async function tile(name){
  if (!tiles.has(name)) tiles.set(name, getRes(`data/roofs/${name}.bin`, {}, 'data').then(r => r.arrayBuffer()).then(b => new Float32Array(b)));
  return tiles.get(name);
}
const cellName = (a, b) => `${a.toFixed(1)}_${b.toFixed(1)}`;
/* Roofs within r metres of center: [{lat, lon, kwp, tilt, az, d}]. Local tiles when available, else the API. */
export async function roofsInCircle(center, r, params, onProgress){
  if (!params.roof_cells?.length) return apiRoofsInCircle(center, r, onProgress);
  const dLat = r / 110574, dLon = r / (111320 * Math.cos(center[0] * D2R));
  const g = v => Math.floor(v / YEAR_GRID + .5) * YEAR_GRID;
  const names = [];
  for (let a = g(center[0] - dLat); a <= g(center[0] + dLat) + 1e-9; a += YEAR_GRID)
    for (let b = g(center[1] - dLon); b <= g(center[1] + dLon) + 1e-9; b += YEAR_GRID){
      const n = cellName(a, b); if (params.roof_cells.includes(n)) names.push(n);
    }
  const F = params.roof_fields || ['lat', 'lon', 'kwp', 'tilt', 'az'], n = F.length, iy = F.indexOf('year'), ic = F.indexOf('canopy'), out = [];
  for (const arr of await Promise.all(names.map(tile))){
    for (let i = 0; i < arr.length; i += n){
      const la = arr[i], lo = arr[i + 1];
      if (Math.abs(la - center[0]) > dLat || Math.abs(lo - center[1]) > dLon) continue;
      const d = haversine(center, [la, lo]);
      if (d > r) continue;
      out.push({lat: la, lon: lo, kwp: arr[i + 2], tilt: isNaN(arr[i + 3]) ? null : arr[i + 3], az: isNaN(arr[i + 4]) ? null : arr[i + 4],
        year: iy >= 0 && !isNaN(arr[i + iy]) ? arr[i + iy] : null, canopy: ic >= 0 && arr[i + ic] === 1, d});
    }
  }
  return out;
}

/* API: OpenPVMapper zone RPC + orientations (only when the local tiles are absent), and whole communes. */
const centroid = g => {
  const rg = g.type === 'MultiPolygon' ? g.coordinates[0][0] : g.coordinates[0];
  let x = 0, y = 0; for (const [a, b] of rg){ x += a; y += b; }
  return [y / rg.length, x / rg.length];
};
function circlePolygon([lat, lon], r, n = 48){
  const dLat = r / 110574, dLon = r / (111320 * Math.cos(lat * D2R)), ring = [];
  for (let i = 0; i < n; i++){ const t = 2 * Math.PI * i / n; ring.push([round(lon + dLon * Math.cos(t), 5), round(lat + dLat * Math.sin(t), 5)]); }
  ring.push(ring[0]);
  return {type: 'Polygon', coordinates: [ring]};
}
const azFromData = a => a == null ? null : ((a + 180) % 360 + 360) % 360;   // release: 0 = south, east negative
async function apiRoofsInCircle(center, r, onProgress){
  const c = [round(center[0]), round(center[1])];
  const feats = await getJSON(`${CONFIG.SB}/rpc/get_detections_in_zone`, {method: 'POST', headers: {...SB_HEADERS, 'Content-Type': 'application/json'},
    body: JSON.stringify({zone_geometry: circlePolygon(c, r)})}, 'sb');
  const rows = feats.map(f => { const [lat, lon] = centroid(f.geometry); return {id: f.id, lat, lon, d: haversine(c, [lat, lon]), kwp: f.properties.kwp ?? null, surface: f.properties.surface ?? null}; });
  const chunks = []; for (let i = 0; i < rows.length; i += 600) chunks.push(rows.slice(i, i + 600));
  let done = 0;
  await pool(chunks.map(ch => async () => {
    const got = await getJSON(`${CONFIG.SB}/detections?select=id,tilt,azimuth&id=in.(${ch.map(x => x.id).join(',')})`, {headers: SB_HEADERS}, 'sb');
    const m = new Map(got.map(g => [g.id, g]));
    for (const x of ch){ const o = m.get(x.id); x.tilt = o?.tilt ?? null; x.az = azFromData(o?.azimuth ?? null); }
    done += ch.length; onProgress?.(done, rows.length);
  }));
  return rows;
}
/* ---------- communes and addresses ---------- */
export const communeFeature = code => getJSON(`${CONFIG.GEO_API}/${encodeURIComponent(code)}?fields=nom,code,codeDepartement,contour&format=geojson&geometry=contour`, {}, 'geo');
export async function searchCommunes(text, signal){
  const qs = /^\d{5}$/.test(text) ? `codePostal=${text}` : `nom=${encodeURIComponent(text)}&boost=population`;
  const res = await fetch(`${CONFIG.GEO_API}?${qs}&fields=nom,code,codeDepartement,centre&limit=4`, {signal});
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()).map(c => ({label: `${c.nom} (${c.codeDepartement})`, name: c.nom, code: c.code, center: c.centre ? [c.centre.coordinates[1], c.centre.coordinates[0]] : null, tag: 'Commune'}));
}
export async function searchAddress(text, signal){
  const res = await fetch(`${CONFIG.GEOCODER}?q=${encodeURIComponent(text)}&limit=4`, {signal});
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return ((await res.json()).features || []).filter(f => f.properties.type !== 'municipality')
    .map(f => ({label: f.properties.label, center: [f.geometry.coordinates[1], f.geometry.coordinates[0]], tag: 'Adresse'}));
}

export async function reverseAddress([lat, lon]){
  const res = await fetch(`${CONFIG.GEOCODER.replace(/search$/, 'reverse')}?lat=${lat}&lon=${lon}&limit=1`);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const f = (await res.json()).features?.[0];
  return f ? {label: f.properties.label, d: f.properties.distance} : null;
}

/* ---------- existing ACC operations, reported by visitors (Supabase pv2_acc_reports, docs/technique.md §7) ---------- */
export const siteRef = s => `${s.insee}|${s.addr}`;
export const ACC = {ok: false, map: new Map()};
let accP = null, sbc = null;
export function loadAcc(force){
  if (!CONFIG.ACC_REPORTS) return Promise.resolve(false);
  if (force) accP = null;
  const {url, key} = CONFIG.ACC_REPORTS;
  return accP ??= getJSON(`${url}/rest/v1/pv2_acc_sites?select=site_key,active,project`, {headers: {apikey: key, Authorization: `Bearer ${key}`}}, 'sb')
    .then(rows => { ACC.map.clear(); for (const r of rows) ACC.map.set(r.site_key, r); return ACC.ok = true; })
    .catch(e => { console.warn('ACC reports unavailable', e); accP = null; return false; });
}
export const accOf = s => { const r = ACC.map.get(siteRef(s)); return r && r.active + r.project > 0 ? (r.active >= r.project ? 'active' : 'project') : null; };
const mine = (() => { try { return JSON.parse(localStorage.getItem('pv2mix.acc') || '{}'); } catch { return {}; } })();
export const accMine = s => mine[siteRef(s)];
/* Supabase client with an anonymous session (created on first write, kept in localStorage). */
async function sb(create = true){
  const {url, key} = CONFIG.ACC_REPORTS;
  if (!sbc){ const {createClient} = await import(CONFIG.SB_SDK); sbc = createClient(url, key, {auth: {storageKey: 'pv2mix.auth', persistSession: true, autoRefreshToken: true}}); }
  let {data: {session}} = await sbc.auth.getSession();
  if (!session && create){ const {data, error} = await sbc.auth.signInAnonymously({options: {data: {app: 'pv2mix'}}}); if (error) throw error; session = data.session; }
  return session;
}
export async function accWrite(s, status, note, del){
  const session = await sb();
  const t = sbc.from('pv2_acc_reports'), k = siteRef(s);
  const {error} = del ? await t.delete().eq('site_key', k).eq('user_id', session.user.id)
    : await t.upsert({site_key: k, user_id: session.user.id, site_id: s.id, label: s.label, status, note: note || null}, {onConflict: 'site_key,user_id'});
  if (error) throw error;
  if (del) delete mine[k]; else mine[k] = {status, note};
  try { localStorage.setItem('pv2mix.acc', JSON.stringify(mine)); } catch {}
  await loadAcc(true);
}

/* ---------- the visitor's own corrections of installations (Supabase pv2_roof_edits, docs/technique.md §7) ----------
   Kept in localStorage (applied at once, even offline) and mirrored to Supabase under the visitor's anonymous id.
   key: '<lat>,<lon>' of a detected roof, or 'new:<uuid>' for an added one. */
export const roofKey = x => `${x.lat.toFixed(6)},${x.lon.toFixed(6)}`;
const EKEY = 'pv2mix.roofedits';
export const EDITS = new Map(Object.entries((() => { try { return JSON.parse(localStorage.getItem(EKEY) || '{}'); } catch { return {}; } })()));
const saveEdits = () => { try { localStorage.setItem(EKEY, JSON.stringify(Object.fromEntries(EDITS))); } catch {} };
export const editsOn = () => !!CONFIG.ACC_REPORTS;
const row = (k, e) => ({roof_key: k, action: e.action, lat: e.lat, lon: e.lon, kwp: e.kwp ?? null, tilt: e.tilt ?? null, az: e.az ?? null, detected: e.detected ?? null, note: e.note || null});
/* Write one correction (e = null removes it). Local first; returns true once stored in the database. */
export async function editWrite(k, e){
  if (e) EDITS.set(k, {...e, pending: true}); else EDITS.delete(k);
  saveEdits();
  if (!editsOn()) return false;
  const session = await sb(), t = sbc.from('pv2_roof_edits');
  const {error} = e ? await t.upsert({...row(k, e), user_id: session.user.id}, {onConflict: 'roof_key,user_id'})
    : await t.delete().eq('roof_key', k).eq('user_id', session.user.id);
  if (error) throw error;
  if (e){ EDITS.get(k) && delete EDITS.get(k).pending; saveEdits(); }
  return true;
}
/* At boot: push what was saved offline, then take the database as the reference for this visitor. */
export async function editsSync(){
  if (!editsOn()) return false;
  const session = await sb(false);
  if (!session) return EDITS.size ? editsPush() : false;
  await editsPush();
  const {data, error} = await sbc.from('pv2_roof_edits').select('roof_key,action,lat,lon,kwp,tilt,az,detected,note').eq('user_id', session.user.id);
  if (error) throw error;
  EDITS.clear();
  for (const r of data) EDITS.set(r.roof_key, {action: r.action, lat: r.lat, lon: r.lon, kwp: r.kwp, tilt: r.tilt, az: r.az, detected: r.detected, note: r.note});
  saveEdits();
  return true;
}
async function editsPush(){
  const todo = [...EDITS].filter(([, e]) => e.pending);
  if (!todo.length) return true;
  const session = await sb();
  const {error} = await sbc.from('pv2_roof_edits').upsert(todo.map(([k, e]) => ({...row(k, e), user_id: session.user.id})), {onConflict: 'roof_key,user_id'});
  if (error) throw error;
  for (const [, e] of todo) delete e.pending;
  saveEdits();
  return true;
}
/* Detected roofs of a circle with the visitor's corrections applied: deletions dropped, edits overriding the
   detected values, additions inside the circle appended. Each roof gets .key and, if corrected, .edit. */
export function applyEdits(rows, center, r){
  const out = [];
  for (const x of rows){
    const key = x.key ??= roofKey(x), e = EDITS.get(key);
    if (!e){ out.push(x); continue; }
    if (e.action === 'delete'){ out.push({...x, gone: true, edit: e}); continue; }
    out.push({...x, kwp: e.kwp ?? x.kwp, tilt: e.tilt ?? x.tilt, az: e.az ?? x.az, edit: e});
  }
  for (const [key, e] of EDITS){
    if (e.action !== 'add') continue;
    const d = haversine(center, [e.lat, e.lon]);
    if (d <= r) out.push({key, lat: e.lat, lon: e.lon, kwp: e.kwp, tilt: e.tilt ?? null, az: e.az ?? null, d, edit: e, added: true});
  }
  return out;
}
