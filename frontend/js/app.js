/* PV2Mix desktop app: explore consumers (Enedis) and producers (OpenPVMapper plants), build a collective
   self-consumption loop around either, and adjust every simulation parameter live. Production is estimated for a
   past year (ERA5 reanalysis of [scope].year), never forecast. Model: pv.js; loop balance and economics: loop.js; data: data.js. */
import {CONFIG} from './config.js';
import {$, esc, nf0, nf1, nf2, fmtKw, fmtKwp, fmtKwh, fmtMwh, fmtPct, fmtEur, fmtDist, powParts, words, haversine, inFrance, round,
  azLabel, MONTHS, errMsg, D2R, titleCase} from './util.js';
import * as D from './data.js';
import {buildCells, simulateYear, yearGeometry, halfHours, yearPt, kwOf} from './pv.js';
import {balance, economics, economicsAmortized} from './loop.js';
import {C as COL, BLUES, drawMonthly, drawTypicalDay, drawHeat, drawYears} from './charts.js';

const S = {
  base: null,        // params.json as written by the pipeline
  P: null,           // live parameters (base + user edits)
  cons: null, plants: null, prof: null,
  loopKm: 2, tab: 'cons',
  loop: null,        // open loop analysis
  kept: [],          // loops kept for comparison (localStorage)
  view: 'empty',
};
const ZONE_INK = '#2563eb';
const POT_INK = {hi: BLUES[6], mid: BLUES[4], lo: BLUES[2], na: '#cbd2d9'};
const ROOF_INK = ['#fdecc8', '#f9cf7f', '#f3ad3c', '#d98a0b'];          // roofs by yearly yield of their class, low → high
const POT_TXT = {hi: 'Fort', mid: 'Moyen', lo: 'Faible', na: 'Non calculé'};

/* ---------- parameters ---------- */
/* Every editable parameter: [section, key, label, kind, {min, max, step, help}]. Sections mirror config.toml. */
const SCHEMA = [
  ['Modèle photovoltaïque', [
    ['pv', 'orientation', 'Orientation des panneaux', 'enum', {opts: [['detected', 'Celle des détections (classes)'], ['fixed', 'La même pour tous']]}],
    ['pv', 'fixed_tilt', 'Inclinaison fixe (°)', 'num', {min: 0, max: 90, step: 1, help: 'Si orientation fixe.'}],
    ['pv', 'fixed_azimuth', 'Azimut fixe (° depuis le nord)', 'num', {min: 0, max: 360, step: 5, help: '180 = plein sud.'}],
    ['pv', 'pr', 'Rendement global (PR)', 'num', {min: 0.5, max: 1, step: 0.01, help: 'Toutes pertes hors température : onduleur, câbles, salissures, disponibilité.'}],
    ['pv', 'temperature_correction', 'Correction de température', 'bool', {}],
    ['pv', 'gamma', 'Coefficient de température (/°C)', 'num', {min: -0.006, max: 0, step: 0.0005}],
    ['pv', 'faiman_u0', 'Faiman U0 (W/m²/K)', 'num', {min: 10, max: 40, step: 0.5}],
    ['pv', 'faiman_u1', 'Faiman U1 (W·s/m³/K)', 'num', {min: 0, max: 15, step: 0.1}],
    ['pv', 'albedo', 'Albédo', 'num', {min: 0, max: 0.6, step: 0.05}],
    ['pv', 'rb_max', 'Plafond du facteur de transposition', 'num', {min: 2, max: 20, step: 1}],
    ['pv', 'substeps', 'Positions du soleil par heure', 'num', {min: 2, max: 60, step: 2}],
    ['pv', 'default_tilt', 'Inclinaison sans orientation détectée (°)', 'num', {min: 0, max: 90, step: 1}],
    ['pv', 'default_azimuth', 'Azimut sans orientation détectée (°)', 'num', {min: 0, max: 360, step: 5}],
    ['pv', 'area_per_kwp', 'Surface par kWc (m²)', 'num', {min: 3, max: 12, step: 0.5, help: 'Pour les détections sans puissance. Les tuiles locales sont déjà converties par le pipeline.'}],
    ['pv', 'min_roof_kwp', 'Taille minimale par défaut dans les boucles (kWc)', 'num', {min: 0, max: 500, step: 1, help: 'Les plus petites (surtout des particuliers) restent hors calcul, sauf si la boucle les réintègre (réglage Taille).'}],
    ['pv', 'include_canopies', 'Ombrières comptées par défaut dans les boucles', 'bool', {}],
  ]],
  ['Enveloppe d’incertitude', [
    ['envelope', 'dtilt', 'Inclinaison ± (°)', 'num', {min: 0, max: 30, step: 1}],
    ['envelope', 'dazimuth', 'Azimut ± (°)', 'num', {min: 0, max: 90, step: 5}],
    ['envelope', 'dpr', 'PR ±', 'num', {min: 0, max: 0.15, step: 0.01}],
  ]],
  ['Autoconsommation collective', [
    ['acc', 'max_power_kwc', 'Plafond de puissance d’une opération (kWc)', 'num', {min: 100, max: 50000, step: 100}],
    ['acc', 'cap_production', 'Ramener la production au plafond', 'bool', {help: 'Si le cercle contient plus de puissance, la production est réduite au prorata.'}],
    ['acc', 'allocation', 'Clé de répartition par défaut', 'enum', {opts: [['dynamic', 'Dynamique (au prorata de la consommation)'], ['static', 'Statique (parts fixes)']]}],
    ['acc', 'potential_high', 'Potentiel fort à partir de (%)', 'num', {min: 1, max: 100, step: 1}],
    ['acc', 'potential_medium', 'Potentiel moyen à partir de (%)', 'num', {min: 0, max: 100, step: 1}],
    ['plants', 'ac_high', 'Absorption forte à partir de (%)', 'num', {min: 1, max: 100, step: 1}],
    ['plants', 'ac_medium', 'Absorption moyenne à partir de (%)', 'num', {min: 0, max: 100, step: 1}],
  ]],
  ['Consommation', [
    ['load', 'load_factor', 'Facteur de charge', 'num', {min: 0.1, max: 0.9, step: 0.05, help: 'kVA souscrits ≈ kWh annuels par compteur / 8760 / facteur : fixe la plage de puissance, donc la courbe type.'}],
    ['load', 'synthetic_for_townhalls', 'Courbe NAF 84.11 pour mairies et bâtiments publics', 'bool', {}],
    ['load', 'synthetic_for_water', 'Courbe NAF 36 pour l’eau potable', 'bool', {}],
  ]],
  ['Économie (hypothèses)', [
    ['economics', 'supply_price_eur_mwh', 'Prix de fourniture évité (€/MWh)', 'num', {min: 0, max: 500, step: 5, help: 'Ce que le consommateur paie aujourd’hui pour l’énergie remplacée.'}],
    ['economics', 'acc_price_eur_mwh', 'Prix du kWh partagé (€/MWh)', 'num', {min: 0, max: 500, step: 5}],
    ['economics', 'surplus_price_eur_mwh', 'Valeur du surplus (€/MWh)', 'num', {min: 0, max: 300, step: 5}],
    ['economics', 'turpe_acc_eur_mwh', 'Tarif réseau sur l’énergie partagée (€/MWh)', 'num', {min: 0, max: 100, step: 1}],
    ['economics', 'capex_eur_kwc', 'Investissement installation neuve (€/kWc)', 'num', {min: 300, max: 3000, step: 50}],
    ['economics', 'opex_pct_capex', 'Exploitation (% de l’investissement par an)', 'num', {min: 0, max: 5, step: 0.1}],
    ['economics', 'pmo_cost_eur_year', 'Coût de la PMO (€/an)', 'num', {min: 0, max: 50000, step: 500}],
    ['economics', 'lifetime_years', 'Durée de vie (ans)', 'num', {min: 10, max: 40, step: 1}],
    ['economics', 'discount_rate_pct', 'Taux d’actualisation (%)', 'num', {min: 0, max: 12, step: 0.5}],
    ['economics', 'degradation_pct_year', 'Dégradation (%/an)', 'num', {min: 0, max: 2, step: 0.1}],
  ]],
  ['Sorties d’obligation d’achat', [
    ['oa', 'horizon_year', 'Année de l’étude', 'num', {min: 2024, max: 2045, step: 1}],
    ['oa', 'contract_years', 'Durée des contrats d’OA (ans)', 'num', {min: 10, max: 25, step: 1, help: 'Mode « Sorties d’OA » : toits vus pour la première fois au plus tard l’année de l’étude moins cette durée.'}],
    ['oa', 'refurb_eur_kwc', 'Remise en état à la sortie (€/kWc)', 'num', {min: 0, max: 600, step: 10, help: 'Onduleurs, contrôles : coût unique.'}],
    ['oa', 'opex_eur_kwc_year', 'Exploitation d’une installation amortie (€/kWc/an)', 'num', {min: 0, max: 60, step: 1}],
    ['oa', 'remaining_years', 'Durée de vie restante (ans)', 'num', {min: 1, max: 25, step: 1}],
  ]],
];
const OA_DEFAULT = {horizon_year: 2031, contract_years: 20, refurb_eur_kwc: 100, opex_eur_kwc_year: 15, remaining_years: 10};
const clone = o => JSON.parse(JSON.stringify(o));
const flatP = () => ({...S.P.pv, ...S.P.envelope});      // the PV model's parameter object
const potOf = v => v == null ? 'na' : v >= S.P.acc.potential_high ? 'hi' : v >= S.P.acc.potential_medium ? 'mid' : 'lo';
const absOf = v => v == null ? 'na' : v >= S.P.plants.ac_high ? 'hi' : v >= S.P.plants.ac_medium ? 'mid' : 'lo';

function buildParams(){
  const body = $('params-body');
  $('params-nav').innerHTML = SCHEMA.map(([title], i) => `<button type="button" data-g="${i}">${esc(title)}</button>`).join('');
  $('params-nav').addEventListener('click', e => { const b = e.target.closest('[data-g]'); if (b) $(`pg-${b.dataset.g}`).scrollIntoView({block: 'start', behavior: 'smooth'}); });
  body.innerHTML = SCHEMA.map(([title, rows], gi) => `<div class="pgroup" id="pg-${gi}"><h3>${esc(title)}</h3>` + rows.map(([sec, k, label, kind, o]) => {
    const id = `pp-${sec}-${k}`;
    const ctl = kind === 'bool' ? `<input type="checkbox" id="${id}">`
      : kind === 'enum' ? `<select id="${id}">${o.opts.map(([v, t]) => `<option value="${v}">${esc(t)}</option>`).join('')}</select>`
      : `<input type="number" id="${id}" min="${o.min}" max="${o.max}" step="${o.step}">`;
    return `<div class="prow" data-k="${sec}.${k}"><label for="${id}">${esc(label)}</label>${ctl}${o.help ? `<small>${esc(o.help)}</small>` : ''}</div>`;
  }).join('') + '</div>').join('');
  syncParams();
  body.addEventListener('input', e => {
    const row = e.target.closest('.prow'); if (!row) return;
    const [sec, k] = row.dataset.k.split('.'), t = e.target;
    const v = t.type === 'checkbox' ? t.checked : t.tagName === 'SELECT' ? t.value : +t.value;
    if (t.type === 'number' && !isFinite(v)) return;
    S.P[sec][k] = v;
    row.classList.toggle('changed', JSON.stringify(v) !== JSON.stringify(S.base[sec][k]));
    saveParams(); paramBadge(); paramsChanged(sec, k);
  });
}
function syncParams(){
  for (const [, rows] of SCHEMA) for (const [sec, k, , kind] of rows){
    const el = $(`pp-${sec}-${k}`), v = S.P[sec][k];
    if (kind === 'bool') el.checked = !!v; else el.value = v;
    el.closest('.prow').classList.toggle('changed', JSON.stringify(v) !== JSON.stringify(S.base[sec][k]));
  }
  paramBadge();
}
/* Parameters that differ from the file: [label, live, file]. */
function changedParams(P = S.P){
  const out = [];
  for (const [, rows] of SCHEMA) for (const [sec, k, label, kind, o] of rows){
    const v = P[sec]?.[k], b = S.base[sec][k];
    if (JSON.stringify(v) !== JSON.stringify(b)) out.push({sec, k, label, v: pfmt(v, kind, o), b: pfmt(b, kind, o)});
  }
  return out;
}
const pfmt = (v, kind, o) => kind === 'bool' ? (v ? 'oui' : 'non') : kind === 'enum' ? (o.opts.find(x => x[0] === v)?.[1] ?? v) : String(v).replace('.', ',');
function paramBadge(){
  const n = changedParams().length;
  $('p-badge').hidden = !n; $('p-badge').textContent = n;
}
const PKEY = 'pv2mix.params';
function saveParams(){ try { localStorage.setItem(PKEY, JSON.stringify({gen: S.base.generated, P: S.P})); } catch {} }
function restoreParams(){
  try { const v = JSON.parse(localStorage.getItem(PKEY) || 'null'); if (v && v.gen === S.base.generated) for (const sec in S.P) Object.assign(S.P[sec], v.P[sec] || {}); } catch {}
}
let pDeb = null;
function paramsChanged(sec, k){
  if (sec === 'acc' && k.startsWith('potential') || sec === 'plants' && k.startsWith('ac_')){ restyleCons(); restylePlants(); renderLists(); }
  clearTimeout(pDeb);
  pDeb = setTimeout(() => {
    if (S.view === 'loop' && S.loop){ if (sec === 'acc' && k === 'allocation') S.loop.alloc = S.P.acc.allocation; computeLoop(); }
  }, 120);
}
$('p-reset').addEventListener('click', () => { S.P = clone(S.base); syncParams(); saveParams(); restyleCons(); restylePlants(); renderLists(); paramsChanged('*', '*'); });

/* ---------- menus (top bar) ---------- */
const MENUS = {explore: 'btn-explore', params: 'btn-params', kept: 'btn-kept', export: 'btn-export'};
let openMenuId = null;
function openMenu(id){
  if (openMenuId === id) id = null;
  openMenuId = id;
  for (const [m, b] of Object.entries(MENUS)){ $(m).hidden = m !== id; $(b).setAttribute('aria-expanded', String(m === id)); }
  // the explorer drops over the left side: the welcome card and the loop panel step aside meanwhile
  $('r-loop').classList.toggle('under', id === 'explore');
  $('r-empty').classList.toggle('under', id === 'explore'); $('r-place').classList.toggle('under', id === 'explore');
  document.querySelector('.stage').classList.toggle('has-menu-right', !!id && id !== 'explore');
  if (id) lastMenu = id === 'explore' ? 'explore' : lastMenu;
  if (id === 'kept') renderKept();
  if (id === 'export') renderExport();
}
for (const [m, b] of Object.entries(MENUS)) $(b).addEventListener('click', () => openMenu(m));
document.querySelectorAll('[data-close]').forEach(b => b.addEventListener('click', () => openMenu(null)));
document.addEventListener('keydown', e => { if (e.key === 'Escape' && openMenuId && !$('about').open) openMenu(null); });
document.querySelectorAll('[data-open]').forEach(b => b.addEventListener('click', () => { setTab(b.dataset.open); if (openMenuId !== 'explore') openMenu('explore'); }));

/* ---------- status ---------- */
function setStatus(msg, kind = 'info', busy = false){
  const s = $('status');
  s.className = `status ${kind}`;
  s.innerHTML = msg ? `${busy ? '<i class="spin" aria-hidden="true"></i>' : ''}<span>${esc(msg)}</span>` : '';
  $('r-loop').classList.toggle('loading', busy);
}
function showView(v){
  S.view = v;
  $('r-empty').hidden = v !== 'empty'; $('r-loop').hidden = v !== 'loop'; $('r-place').hidden = v !== 'place';
  document.querySelector('.stage').classList.toggle('has-loop', v === 'loop');
  if (v !== 'loop'){ loopLayer.clearLayers(); }
  if (v !== 'loop'){ roofLayer.clearLayers(); }
  if (v === 'empty'){ zoneLayer.clearLayers(); setStatus(''); }
  if (S.base) setTab(S.tab);
  legend();
  setUrl();
}

/* ---------- map ---------- */
const FRANCE = [[42.2, -4.9], [51.1, 8.3]];
const map = L.map('map', {zoomControl: false, minZoom: 5, maxZoom: 19, zoomSnap: 0.25}).fitBounds(FRANCE);
L.control.zoom({position: 'bottomright'}).addTo(map);
L.control.scale({position: 'bottomleft', imperial: false}).addTo(map);
const ATTR = '© <a href="https://www.ign.fr/">IGN</a> · <a href="https://deeppvmapper.fr">OpenPVMapper</a> · Enedis · © OSM';
const BASE = {plan: L.tileLayer(CONFIG.TILES, {maxZoom: 19, attribution: ATTR}), photo: L.tileLayer(CONFIG.PHOTO, {maxZoom: 19, attribution: ATTR})};
let baseNow = 'plan', baseAuto = null;           // baseAuto: basemap to restore when leaving the Installations tab
BASE.plan.addTo(map);
function setBase(b, auto){
  if (b === baseNow) return;
  BASE[baseNow].remove(); BASE[b].addTo(map); BASE[b].bringToBack(); baseNow = b;
  document.querySelectorAll('#basemap [data-b]').forEach(x => x.setAttribute('aria-pressed', String(x.dataset.b === b)));
  if (!auto) baseAuto = null;
}
$('basemap').addEventListener('click', e => { const b = e.target.closest('[data-b]'); if (b) setBase(b.dataset.b); });
map.attributionControl.setPrefix(false);
for (const [p, z] of [['veil', 405], ['roofs', 420], ['cons', 450], ['plants', 455], ['loopmk', 470]]) map.createPane(p).style.zIndex = z;
const roofRenderer = L.canvas({pane: 'roofs', padding: 0.3}), consRenderer = L.canvas({pane: 'cons', padding: 0.3});
const plantRenderer = L.canvas({pane: 'plants', padding: 0.3}), loopRenderer = L.canvas({pane: 'loopmk', padding: 0.3});
const zoneLayer = L.layerGroup().addTo(map), roofLayer = L.layerGroup().addTo(map), loopLayer = L.layerGroup().addTo(map);
/* Square marks for plants (canvas). */
L.Canvas.include({_updateSquare(layer){
  if (!this._drawing || layer._empty()) return;
  const p = layer._point, ctx = this._ctx, r = Math.max(Math.round(layer._radius), 1);
  ctx.beginPath(); ctx.rect(p.x - r, p.y - r, 2 * r, 2 * r); this._fillStroke(ctx, layer);
}});
const SquareMarker = L.CircleMarker.extend({_updatePath(){ this._renderer._updateSquare(this); }});
const clusterIcon = (cls, ink) => c => {
  const n = c.getChildCount(), k = {};
  for (const m of c.getAllChildMarkers()) k[m.options.pot] = (k[m.options.pot] || 0) + 1;
  const pot = Object.keys(k).sort((a, b) => k[b] - k[a])[0], d = n < 10 ? 26 : n < 100 ? 32 : n < 1000 ? 38 : 46;
  const light = pot === 'lo' || pot === 'na' ? ' light' : '';
  return L.divIcon({className: 'scl-icon', iconSize: [d, d], html: `<span class="scl ${cls}${light}" style="background:${ink[pot]}">${nf0.format(n)}</span>`});
};
const clusterOpts = {maxClusterRadius: z => z < 8 ? 60 : 45, disableClusteringAtZoom: 13, spiderfyOnMaxZoom: false, chunkedLoading: true,
  showCoverageOnHover: false};
const consLayer = L.markerClusterGroup({...clusterOpts, clusterPane: 'cons', iconCreateFunction: clusterIcon('', POT_INK)});
const plantLayer = L.markerClusterGroup({...clusterOpts, clusterPane: 'plants', iconCreateFunction: clusterIcon('sq', POT_INK)});

/* The chosen area is lit, the rest veiled (DESIGN.md, Veil Rule). */
function drawVeil(rings, center){
  zoneLayer.clearLayers();
  const world = [[85, -180], [85, 180], [-85, 180], [-85, -180]];
  L.polygon([world, ...rings], {pane: 'veil', stroke: false, fillColor: '#1f2933', fillOpacity: 0.16, interactive: false}).addTo(zoneLayer);
  L.polygon(rings, {pane: 'veil', color: ZONE_INK, weight: 2, fill: false, interactive: false}).addTo(zoneLayer);
  if (center) L.circleMarker(center, {pane: 'loopmk', radius: 4, color: '#fff', weight: 2, fillColor: ZONE_INK, fillOpacity: 1, interactive: false}).addTo(zoneLayer);
}
const circleRing = (c, r) => { const dLat = r / 110574, dLon = r / (111320 * Math.cos(c[0] * D2R)), ring = []; for (let i = 0; i < 96; i++){ const t = 2 * Math.PI * i / 96; ring.push([c[0] + dLat * Math.sin(t), c[1] + dLon * Math.cos(t)]); } return [ring]; };
const fitCircle = (c, r) => map.fitBounds(L.latLng(c).toBounds(2 * r), {paddingTopLeft: [560, 30], paddingBottomRight: [40, 30], maxZoom: 16});
function legend(){
  const L_ = S.loopKm, ind = consF.ind === 'ap' ? 'site seul' : 'boucle';
  const pot = (ink, t) => Object.entries(ink).filter(([k]) => k !== 'na').map(([k, c]) => `<span><i class="pd${t ? ' sq' : ''}" style="background:${c}"></i>${POT_TXT[k]}</span>`).join('');
  if (S.view === 'loop') return;
  $('legend').innerHTML = S.tab === 'prod'
    ? `<b>Installations ≥ ${nf0.format(S.base.plants.min_kwp)} kWc</b><span>part de la production absorbée, boucle de ${L_} km</span>${pot(POT_INK, true)}`
    : `<b>Consommateurs</b><span>potentiel ${ind}, boucle de ${L_} km</span>${pot(POT_INK)}`;
}

/* ---------- consumers ---------- */
const SEC = {T: 'Tertiaire', I: 'Industrie', G: 'Agriculture'};
const consF = {scope: 'all', pv: 0, oa: 0, sec: ['T', 'I', 'G', '?'], min: 0, ind: 'ap', pot: ['hi', 'mid', 'lo', 'na'], q: '', sort: 'ind', n: 100};
const indOf = s => s[`${consF.ind}${S.loopKm}`];
const surplusOf = s => s.pv_prod == null ? -1 : s.pv_prod - s.pv_self;
const minFrom = v => Math.round(S.base.min_mwh * (50000 / S.base.min_mwh) ** (v / 1000) / 10) * 10;
const sliderMin = m => Math.round(1000 * Math.log(Math.max(1, m / S.base.min_mwh)) / Math.log(50000 / S.base.min_mwh));
const consTip = s => `<b>${esc(s.label)}</b><br>${esc(s.commune)} · ${esc(s.nafLabel)}<br>${esc(fmtMwh(s.mwh))} par an · potentiel ${consF.ind === 'ap' ? 'site seul' : 'boucle'} ${indOf(s) == null ? '–' : fmtPct(indOf(s)) + ' %'}${s.pv ? `<br>PV sur le bâtiment : ${esc(fmtKwp(s.pv))}` : ''}`;
function consPasses(s){
  if (consF.scope === 'pub' && !s.pub) return false;
  if (consF.pv && !((s.pv || 0) >= consF.pv)) return false;
  if (consF.oa && !(s.pv_y != null && exitOf(s.pv_y) <= consF.oa)) return false;
  if (!consF.sec.includes(s.sec)) return false;
  if (s.mwh < consF.min) return false;
  if (!consF.pot.includes(potOf(indOf(s)))) return false;
  return true;
}
function makeConsMarkers(){
  for (const s of S.cons.list){
    s.m = L.circleMarker([s.lat, s.lon], {renderer: consRenderer, bubblingMouseEvents: false, radius: 3.5 + 1.8 * Math.log10(Math.max(1, s.mwh / 200)),
      color: '#fff', weight: s.pub ? 2.2 : 1.2, fillOpacity: 1, pot: 'na'})
      .bindTooltip(() => consTip(s), {direction: 'top', offset: [0, -6]})
      .on('click', () => openConsumer(s));
  }
  restyleCons();
}
function restyleCons(){
  if (!S.cons) return;
  for (const s of S.cons.list){ const p = potOf(indOf(s)); s.m.options.pot = p; s.m.setStyle({fillColor: POT_INK[p]}); }
  if (consLayer._map) consLayer.refreshClusters(); legend();
}
/* Cluster layers are filled only while on the map: off the map, markercluster checks each added marker against the
   pending list (quadratic, seconds for 80 000 markers). Off the map, the fill waits for the layer to come back. */
const pendingFill = new Map();
function fillLayer(layer, markers){
  if (!layer._map){ pendingFill.set(layer, markers); return; }
  pendingFill.delete(layer); layer.clearLayers(); layer.addLayers(markers());
}
let consDeb = null;
function applyConsFilter(){
  clearTimeout(consDeb);
  consDeb = setTimeout(() => {
    if (!S.cons) return;
    fillLayer(consLayer, () => S.cons.list.filter(consPasses).sort((a, b) => a.mwh - b.mwh).map(s => s.m));
  }, 200);
  renderConsList();
}
function renderConsList(){
  if (!S.cons){ $('c-list').innerHTML = '<li class="empty">Chargement des consommateurs…</li>'; return; }
  const ws = words(consF.q);
  const list = S.cons.list.filter(s => consPasses(s) && ws.every(w => s.search.includes(w)));
  list.sort(consF.sort === 'mwh' ? (a, b) => b.mwh - a.mwh : consF.sort === 'sur' ? (a, b) => surplusOf(b) - surplusOf(a) || b.mwh - a.mwh : consF.sort === 'name' ? (a, b) => a.label.localeCompare(b.label, 'fr')
    : (a, b) => (indOf(b) ?? -1) - (indOf(a) ?? -1) || b.mwh - a.mwh);
  $('c-count').textContent = `${nf0.format(list.length)} consommateurs · ${fmtMwh(list.reduce((t, s) => t + s.mwh, 0))}/an`;
  $('tab-cons-n').textContent = nf0.format(list.length);
  const cur = S.loop?.site?.id;
  $('c-list').innerHTML = list.length ? list.slice(0, consF.n).map(s => {
    const v = indOf(s), p = potOf(v);
    return `<li><button type="button" data-id="${s.id}" class="${s.id === cur ? 'on' : ''}"><i class="pd" style="background:${POT_INK[p]}"></i>` +
      `<span class="n"><span>${esc(s.label)}${D.accOf(s) ? '<em class="accb">ACC</em>' : ''}${s.pv ? `<em class="pvb" title="Installation solaire détectée sur le même bâtiment">PV ${esc(fmtKwp(s.pv))}</em>` : ''}</span><small>${esc(s.commune)} · ${esc(s.pub ? (D.CAT_LABEL[s.catKey] || s.nafLabel) : s.nafLabel)} · ${esc(fmtMwh(s.mwh))}</small></span>` +
      `<b class="tnum">${v == null ? '–' : fmtPct(v) + ' %'}</b></button></li>`;
  }).join('') : '<li class="empty">Aucun consommateur ne correspond.</li>';
  const more = list.length - consF.n;
  $('c-more').hidden = more <= 0; if (more > 0) $('c-more').textContent = `Afficher plus (${nf0.format(more)} restants)`;
}
function buildConsFilters(){
  segInit('c-scope', consF.scope, v => { consF.scope = v; consF.n = 100; applyConsFilter(); });
  segInit('c-pv', consF.pv, v => {
    consF.pv = +v; consF.n = 100;
    $('c-oa-row').hidden = !consF.pv;
    if (!consF.pv){ consF.oa = 0; segSet('c-oa', '0'); }
    applyConsFilter();
  });
  segInit('c-oa', consF.oa, v => { consF.oa = +v; consF.n = 100; applyConsFilter(); });
  segInit('c-ind', consF.ind, v => { consF.ind = v; restyleCons(); applyConsFilter(); });
  $('c-sector').innerHTML = Object.entries(SEC).map(([k, t]) => `<button type="button" class="chip" data-v="${k}" aria-pressed="true">${t}</button>`).join('');
  chipsInit('c-sector', consF.sec, () => { consF.n = 100; applyConsFilter(); }, ['?']);
  $('c-pot').innerHTML = ['hi', 'mid', 'lo', 'na'].map(k => `<button type="button" class="chip" data-v="${k}" aria-pressed="true"><i class="pd" style="background:${POT_INK[k]}"></i>${POT_TXT[k]}</button>`).join('');
  chipsInit('c-pot', consF.pot, () => { consF.n = 100; applyConsFilter(); });
  const mi = $('c-min'); mi.value = 0; consF.min = S.base.min_mwh; $('c-min-v').textContent = fmtMwh(consF.min);
  mi.addEventListener('input', () => { consF.min = minFrom(+mi.value); $('c-min-v').textContent = fmtMwh(consF.min); });
  mi.addEventListener('change', () => { consF.n = 100; applyConsFilter(); });
  let qd; $('c-q').addEventListener('input', e => { clearTimeout(qd); qd = setTimeout(() => { consF.q = e.target.value; consF.n = 100; renderConsList(); }, 120); });
  $('c-sort').addEventListener('change', e => { consF.sort = e.target.value; renderConsList(); });
  $('c-more').addEventListener('click', () => { consF.n += 100; renderConsList(); });
  $('c-list').addEventListener('click', e => { const b = e.target.closest('button[data-id]'); const s = b && S.cons.byId.get(+b.dataset.id); if (s) openConsumer(s); });
}

/* ---------- plants ---------- */
const plantF = {min: 0, cap: true, canopy: false, pot: ['hi', 'mid', 'lo', 'na'], x0: null, x1: null, xu: true, q: '', sort: 'kwp', n: 100};
const acOf = p => p[`ac${S.loopKm}`];
const plantMinFrom = v => Math.round(S.base.plants.min_kwp * (20000 / S.base.plants.min_kwp) ** (v / 1000));
const plantName = p => `Installation de ${fmtKwp(p.kwp)}`;
const plantTip = p => `<b>${esc(plantName(p))}</b><br>${esc(S.cons?.meta.communes[p.insee] || p.insee || '')}${p.osm ? ' · OSM' : ''}${p.year ? ` · vue dès ${p.year}` : ''}<br>${fmtMwh(p.mwh_prod)} par an · ${acOf(p) == null ? '–' : fmtPct(acOf(p)) + ' %'} absorbés dans ${nf0.format(p[`n${S.loopKm}`] || 0)} consommateurs (boucle ${S.loopKm} km)`;
function plantPasses(p){
  if (p.kwp < plantF.min) return false;
  if (plantF.cap && p.kwp > S.P.acc.max_power_kwc) return false;
  if (p.canopy && !plantF.canopy) return false;
  if (p.year == null){ if (!plantF.xu) return false; }
  else { const ex = exitOf(p.year); if (plantF.x0 != null && ex < plantF.x0 || plantF.x1 != null && ex > plantF.x1) return false; }
  return plantF.pot.includes(absOf(acOf(p)));
}
function makePlantMarkers(){
  for (const p of S.plants.list){
    p.label = plantName(p);
    p.m = new SquareMarker([p.lat, p.lon], {renderer: plantRenderer, bubblingMouseEvents: false, radius: 3 + 1.6 * Math.log10(Math.max(1, p.kwp / 100)),
      color: '#fff', weight: 1.5, fillOpacity: 1, pot: 'na'}).bindTooltip(() => plantTip(p), {direction: 'top', offset: [0, -6]}).on('click', () => openPlant(p));
  }
  restylePlants();
}
function restylePlants(){
  if (!S.plants) return;
  for (const p of S.plants.list){ const k = absOf(acOf(p)); p.m.options.pot = k; p.m.setStyle({fillColor: POT_INK[k]}); }
  if (plantLayer._map) plantLayer.refreshClusters(); legend();
}
let plantDeb = null;
function applyPlantFilter(){
  clearTimeout(plantDeb);
  plantDeb = setTimeout(() => { if (S.plants) fillLayer(plantLayer, () => S.plants.list.filter(plantPasses).map(p => p.m)); }, 200);
  renderPlantList();
}
function renderPlantList(){
  if (!S.plants){ $('p-list').innerHTML = '<li class="empty">Chargement des installations…</li>'; return; }
  const ws = words(plantF.q), com = S.cons?.meta.communes || {};
  const list = S.plants.list.filter(p => plantPasses(p) && ws.every(w => `${p.insee} ${(com[p.insee] || '').toLowerCase()}`.includes(w)));
  const k = S.loopKm;
  list.sort(plantF.sort === 'kwp' ? (a, b) => b.kwp - a.kwp : plantF.sort === 'exit' ? (a, b) => (a.year ?? 1e4) - (b.year ?? 1e4) || b.kwp - a.kwp : plantF.sort === 'cov' ? (a, b) => (b[`cov${k}`] ?? -1) - (a[`cov${k}`] ?? -1) : (a, b) => (acOf(b) ?? -1) - (acOf(a) ?? -1) || b.kwp - a.kwp);
  $('p-count').textContent = `${nf0.format(list.length)} installations · ${fmtKwp(list.reduce((t, p) => t + p.kwp, 0))}`;
  const ys = S.plants.list.map(p => p.year).filter(y => y != null), oaOn = plantF.x1 === S.P.oa.horizon_year && plantF.x0 == null && !plantF.xu;
  $('p-x0').value = plantF.x0 ?? ''; $('p-x1').value = plantF.x1 ?? ''; $('p-xu').checked = plantF.xu;
  if (ys.length){ $('p-x0').placeholder = exitOf(ys.reduce((a, b) => Math.min(a, b))); $('p-x1').placeholder = exitOf(ys.reduce((a, b) => Math.max(a, b))); }
  $('p-xoa').textContent = oaOn ? 'toutes' : `sorties d’ici ${S.P.oa.horizon_year}`;
  $('p-xhint').textContent = `Fin du contrat de ${S.P.oa.contract_years} ans, au plus tard : année de première vue + ${S.P.oa.contract_years}. Cliquez une installation pour bâtir sa boucle.`;
  $('tab-prod-n').textContent = nf0.format(list.length);
  const cur = S.loop?.plant?.id;
  $('p-list').innerHTML = list.length ? list.slice(0, plantF.n).map(p => `<li><button type="button" data-id="${esc(p.id)}" class="${p.id === cur ? 'on' : ''}"><i class="pd sq" style="background:${POT_INK[absOf(acOf(p))]}"></i>` +
    `<span class="n"><span>${esc(p.label)}</span><small>${esc(com[p.insee] || p.insee || '')}${p.canopy ? ' · ombrière' : ''}${p.year ? ` · vue dès ${p.year}, fin d’OA ≤ ${exitOf(p.year)}` : ' · non datée'} · ${nf0.format(p[`n${k}`] || 0)} consommateurs · couvre ${fmtPct(p[`cov${k}`])} %</small></span>` +
    `<b class="tnum">${acOf(p) == null ? '–' : fmtPct(acOf(p)) + ' %'}</b></button></li>`).join('') : '<li class="empty">Aucune installation ne correspond.</li>';
  const more = list.length - plantF.n;
  $('p-more').hidden = more <= 0; if (more > 0) $('p-more').textContent = `Afficher plus (${nf0.format(more)} restantes)`;
}
function buildPlantFilters(){
  const mi = $('p-min'); mi.value = 0; plantF.min = S.base.plants.min_kwp; $('p-min-v').textContent = fmtKwp(plantF.min);
  mi.addEventListener('input', () => { plantF.min = plantMinFrom(+mi.value); $('p-min-v').textContent = fmtKwp(plantF.min); });
  mi.addEventListener('change', () => { plantF.n = 100; applyPlantFilter(); });
  $('p-cap').addEventListener('change', e => { plantF.cap = e.target.checked; applyPlantFilter(); });
  $('p-canopy').addEventListener('change', e => { plantF.canopy = e.target.checked; plantF.n = 100; applyPlantFilter(); });
  $('p-pot').innerHTML = ['hi', 'mid', 'lo', 'na'].map(k => `<button type="button" class="chip" data-v="${k}" aria-pressed="true"><i class="pd sq" style="background:${POT_INK[k]}"></i>${POT_TXT[k]}</button>`).join('');
  chipsInit('p-pot', plantF.pot, () => { plantF.n = 100; applyPlantFilter(); });
  const xin = (id, k) => $(id).addEventListener('change', e => { const v = e.target.value.trim(); plantF[k] = v === '' || !isFinite(+v) ? null : Math.round(+v);
    if (plantF.x0 != null && plantF.x1 != null && plantF.x0 > plantF.x1) [plantF.x0, plantF.x1] = [plantF.x1, plantF.x0];
    plantF.n = 100; applyPlantFilter(); });
  xin('p-x0', 'x0'); xin('p-x1', 'x1');
  $('p-xu').addEventListener('change', e => { plantF.xu = e.target.checked; plantF.n = 100; applyPlantFilter(); });
  $('p-xoa').addEventListener('click', () => { const on = plantF.x1 === S.P.oa.horizon_year && plantF.x0 == null && !plantF.xu;
    Object.assign(plantF, on ? {x0: null, x1: null, xu: true} : {x0: null, x1: S.P.oa.horizon_year, xu: false}); plantF.n = 100; applyPlantFilter(); });
  let qd; $('p-q').addEventListener('input', e => { clearTimeout(qd); qd = setTimeout(() => { plantF.q = e.target.value; plantF.n = 100; renderPlantList(); }, 120); });
  $('p-sort').addEventListener('change', e => { plantF.sort = e.target.value; renderPlantList(); });
  $('p-more').addEventListener('click', () => { plantF.n += 100; renderPlantList(); });
  $('p-list').addEventListener('click', e => { const b = e.target.closest('button[data-id]'); const p = b && S.plants.byId.get(b.dataset.id); if (p) openPlant(p); });
}
const renderLists = () => { renderConsList(); renderPlantList(); };

/* ---------- small UI helpers ---------- */
function segInit(id, value, on){
  const el = $(id);
  el.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.v === String(value))));
  el.addEventListener('click', e => {
    const b = e.target.closest('button[data-v]'); if (!b || b.disabled) return;
    el.querySelectorAll('button').forEach(x => x.setAttribute('aria-pressed', String(x === b)));
    on(b.dataset.v);
  });
}
const segSet = (id, v) => $(id).querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.v === String(v))));
function chipsInit(id, arr, on, linked = []){
  $(id).addEventListener('click', e => {
    const b = e.target.closest('button[data-v]'); if (!b) return;
    const v = b.dataset.v, i = arr.indexOf(v), onNow = i < 0;
    if (onNow) arr.push(v, ...linked.filter(x => !arr.includes(x))); else { arr.splice(i, 1); for (const x of linked){ const j = arr.indexOf(x); if (j >= 0 && !arr.some(y => y !== x && !linked.includes(y))) arr.splice(j, 1); } }
    b.setAttribute('aria-pressed', String(onNow)); on();
  });
}
/* Log slider for a distance in metres. */
const dFrom = (v, a, b) => Math.round(a * (b / a) ** (v / 1000) / 50) * 50;
const dTo = (m, a, b) => Math.round(1000 * Math.log(m / a) / Math.log(b / a));

/* ---------- tabs and loop size ---------- */
function setTab(t){
  S.tab = t;
  for (const k of ['cons', 'prod']){ $(`tab-${k}`).setAttribute('aria-selected', String(k === t)); $(`pane-${k}`).hidden = k !== t; }
  const show = (l, on) => { if (!on) return l.remove(); l.addTo(map); if (pendingFill.has(l)) fillLayer(l, pendingFill.get(l)); };
  const loopOpen = S.view === 'loop';
  show(consLayer, t === 'cons' && !loopOpen); show(plantLayer, t === 'prod' && !loopOpen);
  legend();
}
for (const k of ['cons', 'prod']) $(`tab-${k}`).addEventListener('click', () => setTab(k));
function buildLoopSeg(){
  $('loop-seg').innerHTML = S.base.acc.loops_km.map(k => `<button type="button" data-v="${k}">${k} km</button>`).join('');
  segInit('loop-seg', S.loopKm, v => {
    S.loopKm = +v; restyleCons(); restylePlants(); applyConsFilter(); applyPlantFilter(); legend();
    if (S.view === 'loop' && S.loop){ setDiam(S.loopKm * 1000); }
    if (S.view === 'place' && S.place){ const r = S.loopKm * 500; drawVeil(circleRing(S.place.center, r), S.place.center); fitCircle(S.place.center, r); renderPlace(); }
  });
}

/* =====================================================================================================
   Loop analysis
   ===================================================================================================== */
const DIAM_MIN = 500, DIAM_MAX = 40000;
/* Open a loop: around a consumer, a plant or a point. */
/* What exists on the site's own building: its installation, and how its output would split between self-consumption
   and a surplus to share (precomputed by the pipeline's onsite step, file parameters). */
function renderSite(s){
  const el = $('l-site'); el.hidden = !s?.pv;
  if (el.hidden) return;
  const row = (t, v, d) => `<div><dt>${t}</dt><dd class="tnum">${esc(v)}</dd><small>${d}</small></div>`;
  let html = `<h3>Sur le bâtiment de ce site</h3><dl>` +
    row('Installation solaire', fmtKwp(s.pv), `${s.pv_n > 1 ? `${nf0.format(s.pv_n)} installations · ` : ''}${s.pv_y ? `vue dès ${s.pv_y}, fin d’OA au plus tard en ${exitOf(s.pv_y)}` : 'non datée'}`);
  if (s.pv_prod > 0){
    html += row('Production', `${fmtMwh(s.pv_prod)}/an`, `pour ${esc(fmtMwh(s.mwh))} consommés par le site`) +
      row('Consommable sur place', `${fmtMwh(s.pv_self)}/an`, `${fmtPct(100 * s.pv_self / s.pv_prod)} % de la production, ${fmtPct(Math.min(100, 100 * s.pv_self / s.mwh))} % des besoins`) +
      row('Surplus partageable', `${fmtMwh(s.pv_prod - s.pv_self)}/an`, 'ce qui resterait pour une ACC avec les voisins');
  }
  html += `</dl><p class="note">Si le site autoconsommait cette production, demi-heure par demi-heure (météo ${S.base.year}, courbe de consommation type). On ne sait pas s’il le fait déjà. La boucle ci-dessus ne déduit pas cette part.` +
    (s.pv_sh ? ` <b>Bâtiment partagé avec ${s.pv_sh > 1 ? `${nf0.format(s.pv_sh)} autres consommateurs` : 'un autre consommateur'}</b> : l’installation n’est pas forcément la sienne.` : '') + `</p>`;
  el.innerHTML = html;
}
function openConsumer(s, restore){
  map.closePopup();
  openLoop({kind: 'consumer', site: s, center: [s.lat, s.lon], title: s.label, restore,
    where: `${s.name ? titleCase(s.addr) + ' · ' : ''}${s.commune} · ${s.nafLabel} (NAF ${s.naf})`});
}
function openPlant(p, restore){
  map.closePopup();
  openLoop({kind: 'plant', plant: p, center: [p.lat, p.lon], title: p.label, restore,
    where: `${S.cons?.meta.communes[p.insee] || p.insee || ''} · ${p.tilt == null ? 'orientation inconnue' : `inclinaison ${nf0.format(p.tilt)}°, azimut ${azLabel(p.az)}`}${p.year ? ` · vue dès ${p.year}, fin d’OA au plus tard en ${exitOf(p.year)}` : ' · non datée'}${p.osm ? ' · présente dans OSM' : ''}`});
}
function openPoint(center, label, restore){
  map.closePopup();
  openLoop({kind: 'point', center: [round(center[0]), round(center[1])], title: label || 'Point choisi', restore, where: `${nf1.format(center[0])}° N, ${nf1.format(center[1])}° E`});
}
/* Back: every loop opened from the explorer or from another loop leaves a step (and a browser history entry). */
const trail = [];
let goingBack = false;
function pushTrail(){
  if (goingBack) return;
  trail.push(S.view === 'place' && S.place ? {place: S.place, title: S.place.label} : S.view === 'loop' && S.loop?.res ? {st: loopState(S.loop), title: S.loop.title}
    : {menu: openMenuId === 'explore' ? 'explore' : lastMenu, tab: S.tab});
  history.pushState({n: trail.length}, '', location.href);
}
let lastMenu = null;
function backLabel(){
  const t = trail[trail.length - 1], txt = t?.st || t?.place ? t.title : 'Explorer';
  const tip = t?.st ? `Revenir à la boucle « ${t.title} »` : t?.place ? `Revenir à « ${t.title} »` : 'Revenir à la liste';
  for (const k of ['l', 'pl']){ $(`${k}-back-t`).textContent = txt; $(`${k}-back`).title = tip; }
}
function stepBack(){
  const t = trail.pop();
  goingBack = true;
  try {
    if (t?.st) openState(t.st);
    else if (t?.place) openPlace(t.place.center, t.place.label);
    else { setLoopTab('syn'); S.loop = null; showView('empty'); renderLists(); if (t?.tab) setTab(t.tab); if (openMenuId !== 'explore') openMenu('explore'); }
  } finally { goingBack = false; }
  backLabel();
}
for (const id of ['l-back', 'pl-back']) $(id).addEventListener('click', () => { if (trail.length) history.back(); else stepBack(); });
window.addEventListener('popstate', () => { if (trail.length) stepBack(); });
/* ---------- around a place (address, map point): the consumers and installations of the circle, and its loop ---------- */
let placeRun = 0;
function openPlace(center, label){
  pushTrail();
  map.closePopup();
  if (openMenuId === 'explore') openMenu(null);
  setLoopTab('syn'); S.loop = null;
  S.place = {center: [round(center[0]), round(center[1])], label: label || 'Point choisi'};
  showView('place'); backLabel();
  const r = S.loopKm * 500;
  drawVeil(circleRing(S.place.center, r), S.place.center);
  fitCircle(S.place.center, r);
  renderPlace();
  if (!label){
    const run = ++placeRun, pl = S.place;
    D.reverseAddress(pl.center).then(a => { if (run !== placeRun || S.place !== pl || !a) return;
      pl.label = a.d > 150 ? `Près de ${a.label}` : a.label; renderPlace(); setUrl(); }).catch(() => {});
  }
}
function renderPlace(){
  const pl = S.place; if (!pl) return;
  const r = S.loopKm * 500, [la, lo] = pl.center, dLat = r / 110574, dLon = r / (111320 * Math.cos(la * D2R));
  const near = (list, ok) => list.filter(x => Math.abs(x.lat - la) <= dLat && Math.abs(x.lon - lo) <= dLon && ok(x))
    .map(x => ({x, d: haversine(pl.center, [x.lat, x.lon])})).filter(o => o.d <= r).sort((a, b) => a.d - b.d);
  const cons = S.cons ? near(S.cons.list, () => true) : [], plants = S.plants ? near(S.plants.list, p => plantF.canopy || !p.canopy) : [];
  $('pl-title').textContent = pl.label;
  $('pl-where').textContent = `${nf1.format(pl.center[0])}° N, ${nf1.format(pl.center[1])}° E · cercle de ${S.loopKm} km de diamètre`;
  const mwh = cons.reduce((t, o) => t + o.x.mwh, 0), kw = plants.reduce((t, o) => t + o.x.kwp, 0);
  $('pl-sum').textContent = `Dans le cercle : ${nf0.format(cons.length)} consommateur${cons.length > 1 ? 's' : ''} (${fmtMwh(mwh)}/an) et ${nf0.format(plants.length)} installation${plants.length > 1 ? 's' : ''} de ${nf0.format(S.base.plants.min_kwp)} kWc et plus (${fmtKwp(kw)}). Partez du point, ou de l’un d’eux.`;
  $('pl-cn').textContent = cons.length > 30 ? `30 plus proches sur ${nf0.format(cons.length)}` : '';
  $('pl-pn').textContent = plants.length > 30 ? `30 plus proches sur ${nf0.format(plants.length)}` : '';
  pl.cons = cons.slice(0, 30); pl.plants = plants.slice(0, 30);
  $('pl-cons').innerHTML = pl.cons.length ? pl.cons.map(({x: s, d}, i) => `<li><button type="button" data-c="${i}"><i class="pd" style="background:${POT_INK[potOf(indOf(s))]}"></i>` +
    `<span class="n"><span>${esc(s.label)}</span><small>${esc(s.nafLabel)} · ${esc(fmtDist(Math.round(d)))}</small></span><b class="tnum">${esc(fmtMwh(s.mwh))}</b></button></li>`).join('')
    : `<li class="empty">${S.cons ? 'Aucun consommateur recensé dans le cercle.' : 'Chargement…'}</li>`;
  $('pl-plants').innerHTML = pl.plants.length ? pl.plants.map(({x: p, d}, i) => `<li><button type="button" data-p="${i}"><i class="pd sq" style="background:${POT_INK[absOf(acOf(p))]}"></i>` +
    `<span class="n"><span>${esc(p.label)}</span><small>${p.canopy ? 'ombrière · ' : ''}${p.year ? `vue dès ${p.year}, fin d’OA ≤ ${exitOf(p.year)}` : 'non datée'} · ${esc(fmtDist(Math.round(d)))}</small></span><b class="tnum">${esc(fmtKwp(p.kwp))}</b></button></li>`).join('')
    : `<li class="empty">${S.plants ? `Aucune installation de ${nf0.format(S.base.plants.min_kwp)} kWc et plus dans le cercle.` : 'Chargement…'}</li>`;
  setUrl();
}
$('pl-cons').addEventListener('click', e => { const b = e.target.closest('[data-c]'); if (b) openConsumer(S.place.cons[+b.dataset.c].x); });
$('pl-plants').addEventListener('click', e => { const b = e.target.closest('[data-p]'); if (b) openPlant(S.place.plants[+b.dataset.p].x); });
$('pl-loop').addEventListener('click', () => openPoint(S.place.center, S.place.label));
$('pl-close').addEventListener('click', () => { S.place = null; showView('empty'); });
$('e-place').addEventListener('click', () => { q.focus(); flash('Tapez une adresse, ou cliquez sur la carte.'); });

function openLoop(spec){
  pushTrail();
  S.loop = {...spec, diam: spec.restore?.diam || S.loopKm * 1000, prodMode: spec.kind === 'plant' ? 'plant' : 'all', alloc: S.P.acc.allocation,
    excluded: new Set(), yr: {lo: null, hi: null, u: true}, minKw: null, canopy: null, roofs: null, roofsR: 0, cn: 100, month: -1, run: 0};
  // default participants: everybody in the circle, or only the public-leaning ones when that is the current filter
  S.loop.defaultScope = consF.scope;
  Object.assign(S.loop, Object.fromEntries(Object.entries(spec.restore || {}).filter(([, v]) => v != null)));
  if (openMenuId === 'explore') openMenu(null);
  S.place = null;
  showView('loop'); backLabel();
  $('r-loop').classList.remove('folded'); $('l-collapse').setAttribute('aria-expanded', 'true');
  if (!editing) setLoopTab('syn');
  $('l-title').textContent = spec.title;
  $('l-where').textContent = [{consumer: 'Boucle autour d’un consommateur', plant: 'Boucle autour d’une installation', point: 'Boucle autour d’un point'}[spec.kind], spec.where].filter(Boolean).join(' · ');
  $('l-diam').value = dTo(S.loop.diam, DIAM_MIN, DIAM_MAX); $('l-diam-v').textContent = fmtDist(S.loop.diam);
  segSet('l-prodmode', S.loop.prodMode); $('l-prodmode').querySelector('[data-v="plant"]').disabled = spec.kind !== 'plant';
  segSet('l-alloc', S.loop.alloc);
  $('l-cself').hidden = spec.kind !== 'consumer';
  renderSite(spec.kind === 'consumer' ? spec.site : null);
  renderAccForm();
  fitCircle(S.loop.center, S.loop.diam / 2);
  renderLists();
  runLoop();
}
/* Panel: tabs, fold, close, keep. */
const LTABS = ['syn', 'cons', 'curves', 'eco', 'inst'];
let editing = false, adding = false;
function setLoopTab(t){
  for (const k of LTABS){ $(`lt-${k}`).setAttribute('aria-selected', String(k === t)); $(`lp-${k}`).hidden = k !== t; }
  if (t === 'curves') requestAnimationFrame(drawCharts);
  const ed = t === 'inst';
  if (ed !== editing){
    editing = ed; setAdding(false); map.closePopup();
    if (ed && baseNow !== 'photo'){ baseAuto = baseNow; setBase('photo', true); }
    else if (!ed && baseAuto){ setBase(baseAuto, true); baseAuto = null; }
    if (S.loop?.res) drawLoopMap();
  }
  if (ed) renderEdits();
}
for (const k of LTABS) $(`lt-${k}`).addEventListener('click', () => setLoopTab(k));
$('l-collapse').addEventListener('click', () => { const f = $('r-loop').classList.toggle('folded'); $('l-collapse').setAttribute('aria-expanded', String(!f)); $('l-collapse').setAttribute('aria-label', f ? 'Déplier le panneau' : 'Replier le panneau'); });
$('l-close').addEventListener('click', () => { setLoopTab('syn'); S.loop = null; showView('empty'); renderLists(); });
$('l-keep').addEventListener('click', () => keepLoop());
function setDiam(d){
  const lp = S.loop; if (!lp) return;
  lp.diam = d; $('l-diam').value = dTo(d, DIAM_MIN, DIAM_MAX); $('l-diam-v').textContent = fmtDist(d);
  drawLoopZone(); runLoop();
}
$('l-diam').addEventListener('input', e => { if (!S.loop) return; S.loop.diam = dFrom(+e.target.value, DIAM_MIN, DIAM_MAX); $('l-diam-v').textContent = fmtDist(S.loop.diam); drawLoopZone(); });
$('l-diam').addEventListener('change', () => { if (S.loop){ fitCircle(S.loop.center, S.loop.diam / 2); runLoop(); } });
segInit('l-prodmode', 'all', v => { if (S.loop){ S.loop.prodMode = v; computeLoop(); } });
segInit('l-size', 9, v => { if (S.loop){ S.loop.minKw = +v === S.P.pv.min_roof_kwp ? null : +v; computeLoop(); } });
$('l-canopy').addEventListener('change', e => { if (S.loop){ S.loop.canopy = e.target.checked === !!S.P.pv.include_canopies ? null : e.target.checked; computeLoop(); } });
/* Year filter row: inputs, 'non datées', reset, and the power-by-year bars of the circle. */
function yearInput(id, key){
  $(id).addEventListener('change', e => {
    const lp = S.loop; if (!lp || lp.prodMode === 'oa') return;
    const v = e.target.value.trim() === '' ? null : Math.round(+e.target.value);
    lp.yr[key] = v != null && isFinite(v) ? v : null;
    if (lp.yr.lo != null && lp.yr.hi != null && lp.yr.lo > lp.yr.hi) [lp.yr.lo, lp.yr.hi] = [lp.yr.hi, lp.yr.lo];
    computeLoop();
  });
}
yearInput('l-y0', 'lo'); yearInput('l-y1', 'hi');
$('l-yu').addEventListener('change', e => { if (S.loop && S.loop.prodMode !== 'oa'){ S.loop.yr.u = e.target.checked; computeLoop(); } });
$('l-yall').addEventListener('click', () => { if (S.loop && S.loop.prodMode !== 'oa'){ S.loop.yr = {lo: null, hi: null, u: true}; computeLoop(); } });
function yearBins(lp){
  const P = flatP(), kw = new Map(); let und = 0, tot = 0;
  for (const x of lp.yearBase || []){ const k = kwOf(x, P); tot += k; if (x.year == null) und += k; else kw.set(x.year, (kw.get(x.year) || 0) + k); }
  const ys = [...kw.keys()];
  return {y0: ys.length ? ys.reduce((a, b) => Math.min(a, b)) : null, y1: ys.length ? ys.reduce((a, b) => Math.max(a, b)) : null, kw, und, tot};
}
function renderYears(){
  const lp = S.loop, plant = lp.prodMode === 'plant', oa = lp.prodMode === 'oa';
  segSet('l-size', String(sizeMin(lp))); $('l-canopy').checked = canopyOn(lp);
  $('l-yrow').hidden = plant; if (plant) return;
  const b = lp.yb = yearBins(lp), r = yearRule(lp);
  for (const [id, v, ph] of [['l-y0', oa ? null : lp.yr.lo, b.y0], ['l-y1', oa ? oaCut() : lp.yr.hi, b.y1]]){
    const el = $(id); el.disabled = oa; el.value = v ?? ''; el.placeholder = ph ?? ''; el.min = 2000; el.max = S.base.year + 1;
  }
  $('l-yu').checked = r.u; $('l-yu').disabled = oa; $('l-yall').hidden = oa || !yearActive(lp);
  const kept = [...b.kw].reduce((t, [y, k]) => t + (y >= r.lo && y <= r.hi ? k : 0), 0) + (r.u ? b.und : 0);
  const pct = v => b.tot > 0 ? fmtPct(100 * v / b.tot) : '0';
  $('l-yhint').textContent = !b.tot ? 'Aucune installation dans le cercle.'
    : (oa ? `Sorties d’OA en ${S.P.oa.horizon_year} : toits vus au plus tard en ${oaCut()}, ${pct(kept)} % de la puissance du cercle. ` : yearActive(lp) ? `${pct(kept)} % de la puissance du cercle retenue. ` : '')
      + `Année de la première image aérienne où le toit apparaît : borne haute de sa mise en service. ${pct(b.und)} % de la puissance n’est pas datée${oa ? ' et reste écartée' : ''}.`;
  requestAnimationFrame(() => drawYears($('ch-years'), b, r));
}
new ResizeObserver(() => { if (S.view === 'loop' && S.loop?.yb && !$('lp-syn').hidden) drawYears($('ch-years'), S.loop.yb, yearRule(S.loop)); }).observe($('ch-years'));
segInit('l-alloc', 'dynamic', v => { if (S.loop){ S.loop.alloc = v; computeLoop(); } });
function drawLoopZone(){ const lp = S.loop; drawVeil(circleRing(lp.center, lp.diam / 2), lp.center); }

/* Consumers in the circle (from the precomputed list: every address above the consumption threshold). */
function loopConsumers(){
  const lp = S.loop, R = lp.diam / 2, [la, lo] = lp.center;
  const dLat = R / 110574, dLon = R / (111320 * Math.cos(la * D2R));
  const out = [];
  for (const s of S.cons.list){
    if (Math.abs(s.lat - la) > dLat || Math.abs(s.lon - lo) > dLon) continue;
    const d = haversine(lp.center, [s.lat, s.lon]);
    if (d <= R) out.push({s, d});
  }
  return out;
}
const inLoop = (lp, s) => !lp.excluded.has(s.id) && (lp.defaultScope !== 'pub' || s.pub || s.id === lp.site?.id || lp.included?.has(s.id));
/* Profile key of a consumer with the live load parameters (same rule as shapes.profile_key in the pipeline). */
function profKey(s){
  const ld = S.P.load, keys = S.prof.keys;
  if (s.naf === '36' && ld.synthetic_for_water && keys.includes('NAF3600')) return 'NAF3600';
  if (s.naf === '84' && ['townhall', 'public'].includes(s.catKey) && ld.synthetic_for_townhalls && keys.includes('NAF8411')) return 'NAF8411';
  const kva = s.mwh / Math.max(1, s.n) * 1000 / 8760 / ld.load_factor, e = ld.power_ranges_kva;
  const P = kva <= e[0] ? 'P1' : kva <= e[1] ? 'P2' : kva <= e[2] ? 'P4' : kva <= e[3] ? 'P5' : 'P6';
  const sec = s.naf === '37' ? 'I' : s.sec === 'I' ? 'I' : s.sec === 'G' ? 'G' : 'T';
  const k = `${sec}:${P}`;
  return keys.includes(k) ? k : `T:${P}`;
}

async function runLoop(){
  const lp = S.loop; if (!lp) return;
  const id = ++lp.run, R = lp.diam / 2;
  drawLoopZone();
  try {
    const pt = yearPt(lp.center);
    if (!(lp.roofs && lp.roofsR >= R)){
      setStatus('Toits de la boucle…', 'info', true);
      const rows = await D.roofsInCircle(lp.center, R, S.base, (a, b) => { if (id === lp.run) setStatus(`Orientation des toits… ${nf0.format(a)} sur ${nf0.format(b)}`, 'info', true); });
      if (id !== lp.run || S.loop !== lp) return;
      lp.roofs = rows; lp.roofsR = R;
    }
    setStatus(`Météo ${S.base.year} et courbes de charge…`, 'info', true);
    const [w] = await Promise.all([D.loadYearWeather(pt, S.base), D.loadProfiles().then(p => S.prof = p)]);
    if (id !== lp.run || S.loop !== lp) return;
    lp.pt = pt; lp.w = w;
    setStatus('');
    computeLoop();
  } catch (e){
    if (id !== lp.run) return;
    console.error(e); setStatus(errMsg(e), 'error');
  }
}

/* Year filter on the roofs: first_seen, the year of the first IGN image showing the installation (an upper bound of its
   commissioning). 'Sorties d'OA' keeps the dated roofs seen by horizon − contract length: their contract is over. */
const oaCut = () => S.P.oa.horizon_year - S.P.oa.contract_years;
/* Size rule: installations from minKw (default [pv].min_roof_kwp: the small ones are mostly households), canopies
   only when asked. null follows the hypotheses; a value set in the loop overrides them. */
const sizeMin = lp => lp.minKw ?? S.P.pv.min_roof_kwp;
const canopyOn = lp => lp.canopy ?? !!S.P.pv.include_canopies;
const sizeActive = lp => sizeMin(lp) !== S.base.pv.min_roof_kwp || canopyOn(lp) !== !!S.base.pv.include_canopies;
function sizeText(lp){ const m = sizeMin(lp); return `${m > 0 ? `de ${nf0.format(m)} kWc et plus` : 'de toutes tailles'}${canopyOn(lp) ? ', ombrières comprises' : ', hors ombrières'}`; }
function yearRule(lp){
  if (lp.prodMode === 'oa') return {lo: -Infinity, hi: oaCut(), u: false};
  const y = lp.yr || {};
  return {lo: y.lo ?? -Infinity, hi: y.hi ?? Infinity, u: y.u ?? true};
}
const yearOk = (x, r) => x.year == null ? r.u : x.year >= r.lo && x.year <= r.hi;
const yearActive = lp => lp.prodMode === 'oa' || !!lp.yr && (lp.yr.lo != null || lp.yr.hi != null || lp.yr.u === false);
function yearText(lp){
  if (lp.prodMode === 'plant') return '';
  if (lp.prodMode === 'oa') return `vus au plus tard en ${oaCut()}`;
  if (!yearActive(lp)) return '';
  const {lo, hi, u} = lp.yr;
  const span = lo != null && hi != null ? (lo === hi ? `vus pour la première fois en ${lo}` : `vus pour la première fois entre ${lo} et ${hi}`)
    : lo != null ? `vus pour la première fois en ${lo} ou après` : hi != null ? `vus au plus tard en ${hi}` : '';
  return [span, u === false ? 'non datés écartés' : span ? 'et non datés' : ''].filter(Boolean).join(', ');
}

function computeLoop(){
  const lp = S.loop; if (!lp?.w || !S.prof) return;
  const P = flatP(), R = lp.diam / 2;
  // production
  let roofs;
  lp.shown = D.applyEdits(lp.roofs.filter(x => x.d <= R), lp.center, R);
  // a roof the visitor corrected or added counts whatever its size
  const minK = sizeMin(lp), can = canopyOn(lp);
  lp.sized = lp.shown.filter(x => !x.gone && (x.edit || kwOf(x, P) >= minK && (can || !x.canopy)));
  if (lp.prodMode === 'plant' && lp.plant){
    // the chosen installation alone: its own detection (with its date and any correction) when found at its place
    const pl = lp.plant, own = lp.shown.find(x => !x.gone && Math.abs(x.lat - pl.lat) < 2e-5 && Math.abs(x.lon - pl.lon) < 2e-5);
    lp.yearBase = null;
    roofs = [own || {lat: pl.lat, lon: pl.lon, kwp: pl.kwp, tilt: pl.tilt, az: pl.az, year: pl.year, d: 0}];
  } else {
    lp.yearBase = lp.sized;
    const yr = yearRule(lp);
    roofs = lp.yearBase.filter(x => yearOk(x, yr));
  }
  const cells = buildCells(roofs, P, lp.pt);
  const G = yearGeometry(lp.pt, lp.w.t, P);
  const Y = cells.length ? simulateYear(cells, lp.w, G, P) : {mid: 0, lo: 0, hi: 0, hour: new Float64Array(lp.w.t.length), perCell: new Map()};
  const kwc = cells.reduce((t, c) => t + c.kwp, 0), cap = S.P.acc.max_power_kwc;
  const scale = S.P.acc.cap_production && kwc > cap ? cap / kwc : 1;
  const hour = scale === 1 ? Y.hour : Y.hour.map(v => v * scale);
  const prodHalf = halfHours(hour, G);
  if (prodHalf.length !== S.prof.n){ setStatus(`Météo (${lp.w.t.length} h) et courbes (${S.prof.n / 2} h) ne couvrent pas la même année.`, 'error'); return; }
  // consumption
  const all = loopConsumers();
  for (const c of all) c.s.profKey = profKey(c.s);
  const sel = all.filter(c => inLoop(lp, c.s)).map(c => c.s);
  const B = balance(prodHalf, sel, S.prof, lp.alloc);
  const kwcUsed = kwc * scale;
  const E = economics(B, kwcUsed, S.P.economics), EA = economicsAmortized(B, kwcUsed, S.P.economics, S.P.oa);
  lp.res = {roofs, used: new Set(roofs), cells, Y, kwc, scale, B, E, EA, all, sel, prodHalf};
  renderLoop();
  drawLoopMap();
  setUrl();
}

function renderLoop(){
  const lp = S.loop, {roofs, Y, kwc, scale, B, E, EA, all, sel} = lp.res;
  const r = lp.diam / 2;
  const plantHead = lp.kind === 'plant' && lp.prodMode === 'plant';
  $('l-ap').textContent = fmtPct(plantHead ? B.ac : B.ap);
  const yt = yearText(lp), nr = `${nf0.format(roofs.length)} installations solaires ${sizeText(lp)}`;
  const prodTxt = lp.prodMode === 'plant' ? 'l’installation choisie'
    : lp.prodMode === 'oa' ? `les <b>${nr}</b>, vues au plus tard en ${oaCut()}, donc sortis d’obligation d’achat en ${S.P.oa.horizon_year} (contrats de ${S.P.oa.contract_years} ans)`
    : `les <b>${nr}</b>${yt ? `, ${esc(yt)}` : ''}`;
  $('l-cap').innerHTML = plantHead
    ? `de la production de l’installation (${esc(fmtKwp(kwc * scale))}, ${esc(fmtKwh(B.SP))}/an) absorbée demi-heure par demi-heure par <b>${nf0.format(sel.length)} consommateur${sel.length > 1 ? 's' : ''}</b> dans un cercle de ${esc(fmtDist(lp.diam))} de diamètre (taux d’autoconsommation), météo ${S.base.year}. Elle couvre ${fmtPct(B.ap)} % de leurs besoins.`
    : `des besoins de <b>${nf0.format(sel.length)} consommateur${sel.length > 1 ? 's' : ''}</b> couverts demi-heure par demi-heure (taux d’autoproduction), avec ${prodTxt} dans un cercle de ${esc(fmtDist(lp.diam))} de diamètre, météo ${S.base.year}.`;
  if (lp.site){
    const L_ = S.loopKm, a = lp.site[`ap${L_}`], l = lp.site[`lp${L_}`];
    if (a != null) $('l-cap').insertAdjacentHTML('beforeend', `<span class="pre">Carte (boucle de ${L_} km, hypothèses du fichier) : ${fmtPct(a)} % pour le site seul, ${fmtPct(l)} % pour tous les consommateurs du cercle.</span>`);
  }
  $('k-use').textContent = fmtKwh(B.SU); $('k-ac').textContent = B.ac == null ? '' : `${fmtPct(B.ac)} % de la production (autoconsommation)`;
  $('k-need').textContent = fmtKwh(B.SC); $('k-ncons').textContent = `${nf0.format(sel.length)} sur ${nf0.format(all.length)} dans le cercle · pointe ${fmtKw(B.peakC)}`;
  $('k-prod').textContent = fmtKwh(B.SP); $('k-range').textContent = scale < 1 ? `ramenée au plafond (× ${nf2.format(scale)})` : `entre ${fmtKwh(Y.lo)} et ${fmtKwh(Y.hi)}`;
  $('k-kwc').textContent = fmtKwp(kwc * scale); $('k-roofs').textContent = scale < 1 ? `${fmtKwp(kwc)} ${lp.prodMode === 'oa' ? 'sortis d’OA' : 'retenus'} dans le cercle` : `${nf0.format(roofs.length)} installation${roofs.length > 1 ? 's' : ''} · pointe ${fmtKw(B.peakP)}`;
  $('k-sur').textContent = fmtKwh(B.surplus); $('k-sur2').textContent = B.SP > 0 ? `${fmtPct(100 * B.surplus / B.SP)} % de la production, injectés` : '';
  $('k-ceil').textContent = B.ceil == null ? '–' : `${fmtPct(B.ceil)} %`;
  renderYears();
  const warn = [];
  if (!S.P.acc.cap_production && kwc > S.P.acc.max_power_kwc) warn.push(`La puissance du cercle (${fmtKwp(kwc)}) dépasse le plafond d’une opération (${fmtKwp(S.P.acc.max_power_kwc)}) : c’est un gisement brut, pas une opération possible telle quelle.`);
  if (lp.diam > Math.max(...S.base.acc.loops_km) * 1000) warn.push(`Diamètre au-delà de la plus grande boucle autorisée par dérogation (${Math.max(...S.base.acc.loops_km)} km).`);
  if (!sel.length) warn.push('Aucun consommateur sélectionné.');
  $('l-warn').hidden = !warn.length; $('l-warn').textContent = warn.join(' ');
  const ch = changedParams();
  const ne = (lp.shown || []).filter(x => x.edit).length;
  $('l-changed').hidden = !ch.length && !ne;
  $('l-changed').textContent = [ch.length ? `Hypothèses modifiées (${ch.length}) : ${ch.map(c => `${c.label} ${c.v}`).join(' · ')}.` : '',
    ne ? `${ne} correction${ne > 1 ? 's' : ''} d’installations appliquée${ne > 1 ? 's' : ''} dans ce cercle (onglet Installations).` : ''].filter(Boolean).join(' ');
  $('l-ecount').textContent = ne || '';
  $('l-keep').classList.toggle('on', S.kept.some(x => x.key === loopKey(lp)));
  // charts
  $('l-month').innerHTML = `<button type="button" data-v="-1">Année</button>` + MONTHS.map((m, i) => `<button type="button" data-v="${i}">${m}</button>`).join('');
  segSet('l-month', lp.month);
  drawCharts();
  // consumers table
  renderConsTable();
  // economics
  const e = S.P.economics;
  $('l-ecotab').innerHTML = [
    ['h', 'Flux annuels'],
    ['Énergie partagée', `${fmtMwh(E.acc)}/an`], ['Surplus injecté', `${fmtMwh(E.sur)}/an`],
    ['Économie des consommateurs', `${fmtEur(E.consumerSaving)}/an`],
    ['Recettes des producteurs', `${fmtEur(E.producerRevenue)}/an`],
  ].map(([k, v]) => k === 'h' ? `<dt class="h">${esc(v)}</dt>` : `<dt>${esc(k)}</dt><dd class="tnum">${esc(v)}</dd>`).join('');
  const eur = v => v == null || !isFinite(v) ? '–' : fmtEur(v), yrs = v => v == null ? 'jamais' : v === 0 ? 'immédiat' : `${nf1.format(v)} ans`;
  const lc = v => v == null ? '–' : `${nf0.format(v)} €/MWh`;
  $('l-ecocmp').innerHTML = `<thead><tr><th></th><th class="r">Neuves</th><th class="r">Amorties</th></tr></thead><tbody>` + [
    ['Durée considérée', `${E.years} ans`, `${EA.years} ans`],
    ['Investissement', eur(E.capex), `${eur(EA.capex)}`],
    ['Charges par an (dont PMO)', eur(E.opex), eur(EA.opex)],
    ['Coût actualisé de l’énergie (LCOE)', lc(E.lcoe), lc(EA.lcoe)],
    ['Recettes des producteurs par an', eur(E.producerRevenue), eur(EA.producerRevenue)],
    ['Valeur actuelle nette', eur(E.npv), eur(EA.npv)],
    ['Temps de retour simple', yrs(E.payback), yrs(EA.payback)],
    ['Gain annuel face à la vente au marché seule', '–', eur(EA.gain)],
  ].map(([k, a, b], i) => `<tr${i === 7 ? ' class="sum"' : ''}><td>${esc(k)}</td><td class="r tnum">${esc(a)}</td><td class="r tnum">${esc(b)}</td></tr>`).join('') + '</tbody>';
  $('l-econote').textContent = `Prix de fourniture évité ${nf0.format(e.supply_price_eur_mwh)} €/MWh, kWh partagé ${nf0.format(e.acc_price_eur_mwh)} €/MWh, surplus ${nf0.format(e.surplus_price_eur_mwh)} €/MWh, tarif réseau ACC ${nf0.format(e.turpe_acc_eur_mwh)} €/MWh ; investissement ${nf0.format(e.capex_eur_kwc)} €/kWc, ${nf0.format(e.lifetime_years)} ans, ${nf1.format(e.discount_rate_pct)} %. Les toits détectés existent déjà et vendent souvent leur production : « installations neuves » est un scénario, pas leur situation. Amorties : remise en état ${nf0.format(S.P.oa.refurb_eur_kwc)} €/kWc, exploitation ${nf0.format(S.P.oa.opex_eur_kwc_year)} €/kWc/an, ${nf0.format(S.P.oa.remaining_years)} ans de vie restante ; sans l’opération, le producteur vendrait toute sa production au prix du surplus.`;
  $('l-note').textContent = `Production : PV modélisé heure par heure (réanalyse ERA5 ${S.base.year} au point de grille 0,5° du centre), coupée en demi-heures selon la hauteur du soleil. Consommation : total annuel Enedis de chaque adresse, réparti selon une courbe type (agrégats Enedis du secteur et de la plage de puissance, ou courbe sectorielle) : c’est une forme moyenne, pas la courbe réelle. Seules les adresses au-dessus de ${fmtMwh(S.base.min_mwh)}/an sont connues. Répartition ${lp.alloc === 'static' ? 'statique (parts fixes au prorata de la consommation annuelle)' : 'dynamique (au prorata de la consommation de chaque demi-heure, clé par défaut d’Enedis)'}.`;
}
function drawCharts(){
  const B = S.loop?.res?.B; if (!B) return;
  drawMonthly($('ch-month'), B.m); drawTypicalDay($('ch-day'), B.day, S.loop.month); drawHeat($('ch-heat'), B.day);
}
segInit('l-month', -1, v => { if (S.loop){ S.loop.month = +v; drawCharts(); } });
for (const id of ['ch-month', 'ch-day', 'ch-heat']) new ResizeObserver(() => { if (S.view === 'loop' && !$('lp-curves').hidden) drawCharts(); }).observe($(id));

function renderConsTable(){
  const lp = S.loop, {all, B} = lp.res;
  const rows = all.slice().sort((a, b) => (b.s.id === lp.site?.id) - (a.s.id === lp.site?.id) || b.s.mwh - a.s.mwh);
  $('l-ccount').textContent = `${nf0.format(lp.res.sel.length)}/${nf0.format(all.length)}`;
  const pp = B.perProf;
  $('l-ctable').innerHTML = `<thead><tr><th></th><th>Consommateur</th><th class="r">MWh/an</th><th class="r">Distance</th><th class="r" title="Part de ses besoins couverte sur l’année">Couvert</th></tr></thead><tbody>` +
    rows.slice(0, lp.cn).map(({s, d}) => {
      const on = inLoop(lp, s), cov = on && pp.has(s.profKey) ? 100 * pp.get(s.profKey) : null;
      return `<tr class="${on ? '' : 'off'}${s.id === lp.site?.id ? ' on' : ''}"><td><input type="checkbox" data-id="${s.id}"${on ? ' checked' : ''} aria-label="Inclure"></td>` +
        `<td class="nm" title="${esc(S.prof.labels[s.profKey] || '')}">${esc(s.label)}<small>${esc(s.pub ? (D.CAT_LABEL[s.catKey] || s.nafLabel) : s.nafLabel)} · ${esc(s.profKey)}${s.pv ? ` · PV sur site ${esc(fmtKwp(s.pv))}` : ''}</small></td>` +
        `<td class="tnum">${nf0.format(s.mwh)}</td><td class="tnum">${esc(fmtDist(d))}</td><td class="tnum">${cov == null ? '–' : fmtPct(cov) + ' %'}</td></tr>`;
    }).join('') + '</tbody>';
  const more = rows.length - lp.cn;
  $('l-cmore').hidden = more <= 0; if (more > 0) $('l-cmore').textContent = `Afficher plus (${nf0.format(more)} restants)`;
}
$('l-ctable').addEventListener('change', e => {
  const lp = S.loop, t = e.target; if (!lp || !t.dataset.id) return;
  const id = +t.dataset.id;
  lp.included ??= new Set();
  if (t.checked){ lp.excluded.delete(id); lp.included.add(id); } else { lp.excluded.add(id); lp.included.delete(id); }
  computeLoop();
});
$('l-cmore').addEventListener('click', () => { if (S.loop){ S.loop.cn += 200; renderConsTable(); } });
$('l-call').addEventListener('click', () => { const lp = S.loop; if (!lp) return; lp.excluded.clear(); lp.defaultScope = 'all'; lp.included = new Set(); computeLoop(); });
$('l-cpub').addEventListener('click', () => { const lp = S.loop; if (!lp) return; lp.excluded.clear(); lp.included = new Set(); lp.defaultScope = 'pub'; computeLoop(); });
$('l-cnone').addEventListener('click', () => { const lp = S.loop; if (!lp) return; lp.included = new Set(); lp.excluded = new Set(lp.res.all.map(c => c.s.id)); computeLoop(); });
$('l-cself').addEventListener('click', () => { const lp = S.loop; if (!lp?.site) return; lp.included = new Set(); lp.excluded = new Set(lp.res.all.map(c => c.s.id).filter(i => i !== lp.site.id)); computeLoop(); });

/* Map of the loop: roofs on the exposure ramp by their class's yearly yield; consumers of the circle (in = white
   ring, out = faded); the plant, if any. */
const MAX_DOTS = 30000;
function drawLoopMap(){
  const lp = S.loop, {roofs, Y, all} = lp.res;
  roofLayer.clearLayers(); loopLayer.clearLayers();
  const P = flatP();
  const ymax = Math.max(1e-6, ...Y.perCell.values());
  const list = roofs.length > MAX_DOTS ? roofs.slice().sort((a, b) => kwOf(b, P) - kwOf(a, P)).slice(0, MAX_DOTS) : roofs;
  const dense = editing ? 1 : list.length > 2000 ? 0.6 : list.length > 600 ? 0.8 : 1;
  const inUse = new Set(list);
  // in the Installations tab every detection of the circle is clickable, including the small ones and the removed ones
  const draw = editing && lp.shown ? lp.shown : lp.prodMode === 'plant' && lp.sized ? lp.sized : list;
  for (const x of draw){
    const k = kwOf(x, P), rad = dense * Math.min(9, 2.5 + Math.sqrt(k) / 2.6);
    let o;
    if (x.gone) o = {radius: rad, color: '#a61b1b', weight: 1.5, dashArray: '2 2', fillColor: '#fff', fillOpacity: 0.5};
    else if (!inUse.has(x)) o = {radius: rad, color: '#52606d', weight: 1, fillColor: '#e4e7eb', fillOpacity: 0.9};
    else {
      const v = Y.perCell.get(x.cell) || 0, st = Math.min(3, Math.floor(4 * v / ymax));
      o = {radius: rad, color: x.edit ? ZONE_INK : COL.prodEdge, weight: x.edit ? 2.5 : editing ? 1 : 0.6, fillColor: ROOF_INK[st], fillOpacity: 1};
    }
    // same canvas as the participants (drawn after, on top): a second canvas above would swallow the clicks
    const m = L.circleMarker([x.lat, x.lon], {renderer: loopRenderer, bubblingMouseEvents: false, ...o}).addTo(roofLayer);
    m.on('click', e => editing ? roofForm(x, e.latlng) : roofInfo(x, e.latlng));
  }
  for (const {s} of all){
    const on = inLoop(lp, s);
    L.circleMarker([s.lat, s.lon], {renderer: loopRenderer, radius: 4 + 1.8 * Math.log10(Math.max(1, s.mwh / 200)), color: on ? '#fff' : '#7b8794', weight: on ? 2.5 : 1.5,
      fillColor: on ? ZONE_INK : '#fff', fillOpacity: 1, bubblingMouseEvents: false})
      .bindTooltip(() => `<b>${esc(s.label)}</b><br>${esc(fmtMwh(s.mwh))}/an · ${on ? 'dans la boucle' : 'hors boucle'} (clic pour basculer)`, {direction: 'top'})
      .on('click', () => { lp.included ??= new Set(); if (inLoop(lp, s)){ lp.excluded.add(s.id); lp.included.delete(s.id); } else { lp.excluded.delete(s.id); lp.included.add(s.id); } computeLoop(); })
      .addTo(loopLayer);
  }
  if (lp.plant) new SquareMarker([lp.plant.lat, lp.plant.lon], {renderer: loopRenderer, radius: 8, color: '#fff', weight: 2.5, fillColor: COL.prodEdge, fillOpacity: 1, interactive: false}).addTo(loopLayer);
  $('legend').innerHTML = `<b>Boucle de ${esc(fmtDist(lp.diam))}</b><span><i class="pd" style="background:${ZONE_INK}"></i>Participant (clic : retirer)</span>` +
    `<span><i class="pd" style="background:#fff;border-color:#7b8794"></i>Hors boucle (clic : ajouter)</span><span><i class="pd" style="background:${ROOF_INK[2]};border-color:${COL.prodEdge}"></i>Toit solaire, du plus clair (moins productif) au plus foncé</span>` +
    (editing ? `<span><i class="pd" style="background:${ROOF_INK[2]};border-color:${ZONE_INK};border-width:2px"></i>Installation corrigée ou ajoutée</span>` +
      `<span><i class="pd" style="background:#fff;border:1.5px dashed #a61b1b"></i>Retirée (faux positif)</span><span><i class="pd" style="background:#e4e7eb;border-color:#52606d"></i>Hors calcul (sous le seuil de puissance)</span>` : '') +
    (roofs.length > MAX_DOTS ? `<span>${nf0.format(MAX_DOTS)} plus grands toits dessinés sur ${nf0.format(roofs.length)}</span>` : '');
  renderInstList();
  if (editing) renderEdits();
}

/* ---------- installations of the circle: info card, list ---------- */
const exitOf = y => y == null ? null : y + S.P.oa.contract_years;   // first_seen bounds commissioning: contract over by then
const roofKwh = x => { const lp = S.loop, v = lp?.res && x.cell && lp.res.used.has(x) ? lp.res.Y.perCell.get(x.cell) : null; return v == null ? null : kwOf(x, flatP()) * v; };
function roofFacts(x){
  const e = roofKwh(x), ex = exitOf(x.year);
  return [
    ['Puissance', fmtKwp(kwOf(x, flatP()))],
    ['Production', e == null ? 'hors calcul' : `${fmtKwh(e)}/an`],
    ['Orientation', x.tilt == null ? 'inconnue' : `${nf0.format(x.tilt)}°, ${azLabel(x.az ?? 180)}`],
    ['Première vue', x.added ? 'ajoutée à la main' : x.year ? String(x.year) : 'non datée'],
    ['Fin d’OA', ex == null ? '–' : `au plus tard en ${ex}`],
    ['Distance au centre', fmtDist(Math.round(x.d))],
  ];
}
function roofInfo(x, ll){
  const box = document.createElement('div'); box.className = 'rinfo';
  const lp = S.loop, used = lp.res.used.has(x), ex = exitOf(x.year);
  box.innerHTML = `<h3>${x.added ? 'Installation ajoutée' : 'Installation détectée'}${x.edit ? ' · corrigée' : ''}</h3>` +
    `<dl>${roofFacts(x).map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}</dl>` +
    `<p class="sub">${x.gone ? 'Retirée (faux positif).' : used ? (ex != null && ex <= S.P.oa.horizon_year ? `Sortie d’OA en ${S.P.oa.horizon_year} au plus tard. ` : '') + 'Comptée dans la boucle.' : (lp.prodMode === 'plant' ? 'Hors calcul : en mode « Installation choisie », seule celle-ci compte.' : 'Hors calcul (filtre de puissance ou d’année).')} Production avant plafond, météo ${S.base.year}.</p>` +
    `<div class="tools"><button class="btn sm" type="button" data-a="fix">Corriger</button></div>`;
  box.querySelector('[data-a=fix]').addEventListener('click', () => { setLoopTab('inst'); roofForm(x, ll); });
  L.popup({minWidth: 240, maxWidth: 300, autoPanPaddingTopLeft: [560, 70]}).setLatLng(ll).setContent(box).openOn(map);
}
const INSORT = {kw: (a, b) => kwOf(b, flatP()) - kwOf(a, flatP()), e: (a, b) => (roofKwh(b) ?? -1) - (roofKwh(a) ?? -1),
  y: (a, b) => (a.year ?? 1e4) - (b.year ?? 1e4) || kwOf(b, flatP()) - kwOf(a, flatP()), d: (a, b) => a.d - b.d};
let inSort = 'kw', inN = 50;
function renderInstList(){
  const lp = S.loop; if (!lp?.res) return;
  const P = flatP(), used = lp.res.used;
  const rows = (lp.sized || lp.res.roofs).slice().sort((a, b) => (used.has(b) - used.has(a)) || INSORT[inSort](a, b));
  const nu = rows.filter(x => used.has(x)).length;
  const hid = (lp.shown || []).filter(x => !x.gone).length - rows.length;
  $('in-count').textContent = `${nf0.format(nu)} installation${nu > 1 ? 's' : ''} comptée${nu > 1 ? 's' : ''}${rows.length > nu ? `, ${nf0.format(rows.length - nu)} hors calcul` : ''}${hid > 0 ? ` · ${nf0.format(hid)} plus petite${hid > 1 ? 's' : ''} ou ombrière${hid > 1 ? 's' : ''} masquée${hid > 1 ? 's' : ''}` : ''}`;
  // one click to bring every installation of the circle into the loop (same as Taille: Toutes + ombrières), or back
  const wide = sizeMin(lp) === 0 && canopyOn(lp), b = $('in-all');
  b.hidden = lp.prodMode === 'plant' || (!hid && !(wide && sizeActive(lp)));
  b.textContent = hid ? 'les compter aussi' : `revenir à ${nf0.format(S.P.pv.min_roof_kwp)} kWc et plus`;
  lp.inRows = rows;
  $('in-table').innerHTML = rows.length ? `<thead><tr><th>Première vue</th><th class="r">kWc</th><th class="r">MWh/an</th><th class="r" title="Fin du contrat d’obligation d’achat, au plus tard">Fin d’OA</th><th class="r">Distance</th></tr></thead><tbody>` +
    rows.slice(0, inN).map((x, i) => { const e = roofKwh(x);
      return `<tr class="click${used.has(x) ? '' : ' off'}" data-i="${i}"><td>${x.added ? 'ajoutée' : x.year ?? 'non datée'}${x.edit ? ' <small>corrigée</small>' : ''}</td><td class="r tnum">${nf1.format(kwOf(x, P))}</td><td class="r tnum">${e == null ? '–' : nf1.format(e / 1000)}</td><td class="r tnum">${exitOf(x.year) ?? '–'}</td><td class="r tnum">${esc(fmtDist(Math.round(x.d)))}</td></tr>`; }).join('') + '</tbody>'
    : '<tbody><tr><td class="empty">Aucune installation dans le cercle.</td></tr></tbody>';
  const more = rows.length - inN;
  $('in-more').hidden = more <= 0; if (more > 0) $('in-more').textContent = `Afficher plus (${nf0.format(more)} restantes)`;
}
$('in-all').addEventListener('click', () => {
  const lp = S.loop; if (!lp) return;
  const all = (lp.shown || []).some(x => !x.gone && !lp.sized.includes(x));
  if (all){ lp.minKw = S.P.pv.min_roof_kwp === 0 ? null : 0; lp.canopy = S.P.pv.include_canopies ? null : true; }
  else { lp.minKw = null; lp.canopy = null; }
  computeLoop();
});
$('in-sort').addEventListener('change', e => { inSort = e.target.value; inN = 50; renderInstList(); });
$('in-more').addEventListener('click', () => { inN += 100; renderInstList(); });
$('in-table').addEventListener('click', e => {
  const tr = e.target.closest('tr[data-i]'), x = tr && S.loop?.inRows?.[+tr.dataset.i]; if (!x) return;
  const ll = L.latLng(x.lat, x.lon);
  map.setView(ll, Math.max(map.getZoom(), 17));
  editing ? roofForm(x, ll) : roofInfo(x, ll);
});

/* ---------- corrections of installations (Installations tab) ---------- */
const EDIT_LABEL = {edit: 'Corrigée', delete: 'Retirée', add: 'Ajoutée'};
function setAdding(on){
  adding = on; $('ed-add').setAttribute('aria-pressed', String(on));
  document.body.classList.toggle('adding', on);
  $('ed-hint').textContent = on ? 'Cliquez sur la photo à l’emplacement des panneaux.' : map.getZoom() < 17 ? 'Zoomez (niveau 17 et plus) pour distinguer les panneaux.' : '';
}
$('ed-add').addEventListener('click', () => setAdding(!adding));
map.on('zoomend', () => { if (editing && !adding) setAdding(false); });
const numOrNull = v => { const t = String(v).trim().replace(',', '.'); if (!t) return null; const n = +t; return isFinite(n) ? n : NaN; };
/* Popup form for one installation: detected (x), corrected (x.edit) or new (x = null, at ll). */
function roofForm(x, ll){
  const isNew = !x, e = x?.edit, det = x && !x.added ? {kwp: e?.detected?.kwp ?? x.kwp, tilt: e?.detected?.tilt ?? x.tilt, az: e?.detected?.az ?? x.az} : null;
  const cur = isNew ? {} : x.gone ? det : {kwp: x.kwp, tilt: x.tilt, az: x.az};
  const v = n => n == null || !isFinite(n) ? '' : String(Math.round(n * 10) / 10).replace('.', ',');
  const box = document.createElement('form'); box.className = 'rform'; box.noValidate = true;
  box.innerHTML = `<h3>${isNew ? 'Nouvelle installation' : x.added ? 'Installation ajoutée' : 'Installation détectée'}${e ? ` · ${EDIT_LABEL[e.action].toLowerCase()}` : ''}</h3>` +
    (det ? `<p class="det">Détection : ${det.kwp == null ? '?' : esc(fmtKwp(det.kwp))} · inclinaison ${det.tilt == null ? 'inconnue' : v(det.tilt) + '°'} · azimut ${det.az == null ? 'inconnu' : v(det.az) + '°'} · ${x.year ? `vue dès ${x.year}` : 'non datée'}</p>` : '') +
    `<label>Puissance (kWc)<input name="kwp" inputmode="decimal" value="${v(cur.kwp)}" ${isNew ? 'required' : ''}></label>` +
    `<label>Inclinaison (°)<input name="tilt" inputmode="decimal" value="${v(cur.tilt)}" placeholder="défaut"></label>` +
    `<label>Azimut (° depuis le nord)<input name="az" inputmode="decimal" value="${v(cur.az)}" placeholder="défaut"></label>` +
    `<input class="txt" name="note" maxlength="300" value="${esc(e?.note || '')}" placeholder="Note (facultatif) : source, raison…" aria-label="Note">` +
    `<div class="row"><button class="btn sm primary" type="submit">Enregistrer</button>` +
    (!isNew && !x.added && !x.gone ? `<button class="btn sm warn" type="button" data-a="delete">Faux positif</button>` : '') +
    (x?.added ? `<button class="btn sm warn" type="button" data-a="undo">Supprimer</button>` : e ? `<button class="btn sm" type="button" data-a="undo">Rétablir la détection</button>` : '') +
    `</div><p class="msg" role="status"></p>`;
  const msg = box.querySelector('.msg'), pop = L.popup({minWidth: 260, maxWidth: 320, autoPanPaddingTopLeft: [560, 70]}).setLatLng(ll).setContent(box).openOn(map);
  setTimeout(() => box.querySelector('input[name=kwp]').focus(), 50);
  const key = isNew ? `new:${crypto.randomUUID()}` : x.key;
  const send = async edit => {
    box.querySelectorAll('button').forEach(b => b.disabled = true);
    try {
      const stored = await D.editWrite(key, edit);
      map.closePopup(pop); computeLoop();
      flash(stored ? (edit ? 'Correction enregistrée.' : 'Correction retirée.') : 'Correction gardée dans ce navigateur (base non configurée).');
    } catch (err){
      console.warn(err); map.closePopup(pop); computeLoop();
      flash('Correction gardée dans ce navigateur ; envoi à la base impossible pour l’instant, nouvel essai au prochain chargement.');
    }
  };
  box.addEventListener('submit', ev => {
    ev.preventDefault();
    const f = new FormData(box), kwp = numOrNull(f.get('kwp')), tilt = numOrNull(f.get('tilt')), az = numOrNull(f.get('az'));
    const bad = [kwp != null && !(kwp > 0 && kwp <= 100000) || isNew && kwp == null ? 'puissance > 0' : '', tilt != null && !(tilt >= 0 && tilt <= 90) ? 'inclinaison entre 0 et 90°' : '', az != null && !(az >= 0 && az < 360) ? 'azimut entre 0 et 359°' : ''].filter(Boolean);
    if (bad.length){ msg.textContent = `À vérifier : ${bad.join(', ')}.`; return; }
    const note = String(f.get('note') || '').trim();
    if (isNew || x.added) return send({action: 'add', lat: round(isNew ? ll.lat : x.lat, 6), lon: round(isNew ? ll.lng : x.lon, 6), kwp, tilt, az, note});
    // the detected values as typed back count as no change
    const same = (a, b) => a == null ? true : b != null && Math.abs(a - b) < 0.05;
    const nk = same(kwp, det.kwp) ? null : kwp, nt = same(tilt, det.tilt) ? null : tilt, na = same(az, det.az) ? null : az;
    if (nk == null && nt == null && na == null && !note){ if (e) send(null); else map.closePopup(pop); return; }
    send({action: 'edit', lat: x.lat, lon: x.lon, kwp: nk, tilt: nt, az: na, detected: det, note});
  });
  box.addEventListener('click', ev => {
    const a = ev.target.closest('[data-a]')?.dataset.a; if (!a) return;
    if (a === 'delete') send({action: 'delete', lat: x.lat, lon: x.lon, detected: det, note: String(new FormData(box).get('note') || '').trim()});
    else send(null);
  });
}
function renderEdits(){
  const lp = S.loop, list = (lp?.shown || []).filter(x => x.edit);
  const n = a => list.filter(x => x.edit.action === a).length;
  $('ed-n-edit').textContent = n('edit'); $('ed-n-del').textContent = n('delete'); $('ed-n-add').textContent = n('add');
  const t = $('ed-table'); t.hidden = !list.length;
  t.innerHTML = list.length ? `<thead><tr><th>Installation</th><th class="r">kWc</th><th class="r">Incl.</th><th class="r">Azimut</th><th class="r">Distance</th><th></th></tr></thead><tbody>` +
    list.sort((a, b) => a.d - b.d).map(x => { const i = lp.shown.indexOf(x), f = v => v == null || !isFinite(v) ? '–' : nf1.format(v);
      return `<tr class="click" data-i="${i}"><td>${EDIT_LABEL[x.edit.action]}${x.edit.pending ? ' <small>(non envoyée)</small>' : ''}${x.edit.note ? `<small>${esc(x.edit.note)}</small>` : ''}</td><td class="r tnum">${f(x.kwp)}</td><td class="r tnum">${f(x.tilt)}</td><td class="r tnum">${f(x.az)}</td><td class="r tnum">${esc(fmtDist(x.d))}</td>` +
        `<td><button class="ibtn" type="button" data-undo="${i}" aria-label="Annuler cette correction"><svg class="i" viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg></button></td></tr>`; }).join('') + '</tbody>' : '';
  const all = D.EDITS.size, pend = [...D.EDITS.values()].filter(e => e.pending).length;
  $('ed-sync').textContent = !D.editsOn() ? 'Base non configurée : corrections gardées dans ce navigateur seulement.'
    : !all ? 'Aucune correction pour l’instant.' : `${nf0.format(all)} correction${all > 1 ? 's' : ''} au total dans vos boucles${pend ? `, dont ${pend} pas encore envoyée${pend > 1 ? 's' : ''} à la base` : `, enregistrée${all > 1 ? 's' : ''} en base`}.` ;
  $('l-ecount').textContent = list.length || '';
  if (!adding) setAdding(false);
}
$('ed-table').addEventListener('click', async e => {
  const lp = S.loop; if (!lp?.shown) return;
  const u = e.target.closest('[data-undo]');
  if (u){ const x = lp.shown[+u.dataset.undo]; try { await D.editWrite(x.key, null); } catch (err){ console.warn(err); } computeLoop(); return; }
  const tr = e.target.closest('tr[data-i]'); if (!tr) return;
  const x = lp.shown[+tr.dataset.i];
  map.setView([x.lat, x.lon], Math.max(map.getZoom(), 18)); roofForm(x, L.latLng(x.lat, x.lon));
});

/* ACC reports (visitor reports of existing operations), for a consumer's loop. */
let accPick = null;
function renderAccForm(){
  const s = S.loop?.site;
  $('l-accf').hidden = !(s && D.ACC.ok);
  if (!s || !D.ACC.ok) return;
  const r = D.ACC.map.get(D.siteRef(s)), mine = D.accMine(s);
  $('l-accstate').textContent = r && r.active + r.project ? `Signalé par des visiteurs : ${[r.active && `${r.active} « en service »`, r.project && `${r.project} « en projet »`].filter(Boolean).join(', ')}.` : 'Aucun signalement. Si ce site est déjà dans une opération, signalez-le (anonyme : seuls le nombre et le type sont publics).';
  accPick = mine?.status || null; $('accf-note').value = mine?.note || '';
  $('accf-seg').querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.s === accPick)));
  $('accf-send').disabled = !accPick; $('accf-undo').hidden = !mine; $('accf-msg').textContent = '';
}
$('accf-seg').addEventListener('click', e => { const b = e.target.closest('button[data-s]'); if (!b) return; accPick = b.dataset.s; $('accf-send').disabled = false; $('accf-seg').querySelectorAll('button').forEach(x => x.setAttribute('aria-pressed', String(x === b))); });
async function accSend(del){
  const s = S.loop?.site; if (!s) return;
  $('accf-send').disabled = true; $('accf-msg').textContent = 'Envoi…';
  try { await D.accWrite(s, accPick, $('accf-note').value.trim(), del); renderAccForm(); $('accf-msg').textContent = del ? 'Signalement retiré.' : 'Merci, c’est enregistré.'; renderConsList(); }
  catch (e){ console.error(e); $('accf-msg').textContent = 'Envoi impossible pour le moment.'; $('accf-send').disabled = !accPick; }
}
$('accf-send').addEventListener('click', () => accSend(false));
$('accf-undo').addEventListener('click', () => accSend(true));

/* ---------- map click: a loop centred here ---------- */
map.on('click', e => {
  if (openMenuId){ openMenu(null); return; }
  if (adding){ setAdding(false); roofForm(null, e.latlng); return; }
  if (editing) return;
  const ll = [e.latlng.lat, e.latlng.lng];
  if (!inFrance(ll)) return;
  openPlace(ll);
});

/* ---------- search: communes, addresses (APIs), consumers (local) ---------- */
const q = $('q'), sugg = $('sugg');
let items = [], sel = -1, sAbort = null, sDeb = null;
function renderSugg(){
  sugg.innerHTML = items.map((it, i) => `<li role="option" id="opt-${i}" aria-selected="${i === sel}"><span>${esc(it.label)}</span><span class="tag">${esc(it.tag)}</span></li>`).join('');
  sugg.hidden = !items.length; q.setAttribute('aria-expanded', String(!!items.length));
}
function searchLocal(text){
  if (!S.cons) return [];
  const ws = words(text); if (!ws.length) return [];
  return S.cons.list.filter(s => ws.every(w => s.search.includes(w))).sort((a, b) => b.mwh - a.mwh).slice(0, 5)
    .map(s => ({label: `${s.label} · ${s.commune}`, cons: s, tag: 'Consommateur'}));
}
async function search(text){
  sAbort?.abort(); sAbort = new AbortController(); const signal = sAbort.signal;
  const [c, a] = await Promise.allSettled([D.searchCommunes(text, signal), /^\d{5}$/.test(text) ? Promise.resolve([]) : D.searchAddress(text, signal)]);
  if (signal.aborted) throw new DOMException('aborted', 'AbortError');
  return [...(c.value || []).slice(0, 3), ...searchLocal(text), ...(a.value || []).slice(0, 3)];
}
function choose(i){
  const it = items[i]; if (!it) return;
  q.value = it.cons ? it.cons.label : it.name || it.label; items = []; renderSugg(); q.blur();
  if (it.cons){ openConsumer(it.cons); return; }
  if (it.code){ D.communeFeature(it.code).then(f => map.fitBounds(L.geoJSON(f).getBounds(), {padding: [20, 20]})).catch(() => it.center && map.setView(it.center, 13)); return; }
  openPlace(it.center, it.label);
}
q.addEventListener('input', () => {
  clearTimeout(sDeb); const text = q.value.trim();
  if (text.length < 2){ items = []; renderSugg(); return; }
  sDeb = setTimeout(async () => { try { items = await search(text); sel = -1; renderSugg(); } catch (e){ if (e.name !== 'AbortError'){ items = []; renderSugg(); } } }, 220);
});
q.addEventListener('keydown', e => {
  if (e.key === 'ArrowDown' && items.length){ e.preventDefault(); sel = (sel + 1) % items.length; renderSugg(); }
  else if (e.key === 'ArrowUp' && items.length){ e.preventDefault(); sel = (sel - 1 + items.length) % items.length; renderSugg(); }
  else if (e.key === 'Enter'){ e.preventDefault(); if (items.length) choose(sel >= 0 ? sel : 0); }
  else if (e.key === 'Escape'){ items = []; renderSugg(); }
});
sugg.addEventListener('pointerdown', e => { const li = e.target.closest('li'); if (li){ e.preventDefault(); choose(+li.id.slice(4)); } });
q.addEventListener('blur', () => setTimeout(() => { items = []; renderSugg(); }, 150));

/* ---------- about, URL ---------- */
$('btn-about').addEventListener('click', () => $('about').showModal());
$('about-close').addEventListener('click', () => $('about').close());
function setUrl(){
  const h = S.view === 'loop' && S.loop ? loopHash(S.loop) : S.view === 'place' && S.place ? `pl=${S.place.center.join(',')}` : '';
  history.replaceState(null, '', `${location.pathname}${h ? '#' + h : ''}`);
}

/* ---------- kept loops ---------- */
const KKEY = 'pv2mix.kept';
try { S.kept = JSON.parse(localStorage.getItem(KKEY) || '[]'); } catch { S.kept = []; }
const saveKept = () => { try { localStorage.setItem(KKEY, JSON.stringify(S.kept)); } catch {} };
const loopRef = lp => lp.site ? {c: lp.site.id} : lp.plant ? {p: lp.plant.id} : {pt: lp.center};
const loopState = lp => ({...loopRef(lp), d: lp.diam, m: lp.prodMode, k: lp.alloc, s: lp.defaultScope, x: [...lp.excluded], i: [...(lp.included || [])],
  ...(lp.prodMode !== 'oa' && lp.prodMode !== 'plant' && yearActive(lp) ? {y: [lp.yr.lo, lp.yr.hi, lp.yr.u === false ? 0 : 1]} : {}),
  ...(lp.minKw != null ? {z: lp.minKw} : {}), ...(lp.canopy != null ? {o: lp.canopy ? 1 : 0} : {})});
const loopKey = lp => JSON.stringify(loopState(lp)) + JSON.stringify(S.P);
const restoreOf = st => ({diam: st.d, prodMode: st.m, alloc: st.k, defaultScope: st.s, excluded: new Set(st.x || []), included: new Set(st.i || []),
  yr: st.y ? {lo: st.y[0] ?? null, hi: st.y[1] ?? null, u: st.y[2] !== 0} : undefined,
  minKw: st.z ?? undefined, canopy: st.o == null ? undefined : !!st.o});
function keptKpis(lp){
  const {B, E, kwc, scale, sel, all} = lp.res;
  return {ap: B.ap, ac: B.ac, SU: B.SU, SC: B.SC, SP: B.SP, sur: B.surplus, kwc: kwc * scale, n: sel.length, nAll: all.length,
    save: E.consumerSaving, rev: E.producerRevenue, lcoe: E.lcoe, lcoeA: lp.res.EA.lcoe, gainA: lp.res.EA.gain, mode: lp.prodMode, edits: (lp.shown || []).filter(x => x.edit).length};
}
function keptBadge(){ $('kept-n').hidden = !S.kept.length; $('kept-n').textContent = S.kept.length; }
let flashT = null;
function flash(msg){ setStatus(msg); clearTimeout(flashT); flashT = setTimeout(() => { if ($('status').textContent === msg) setStatus(''); }, 2200); }
function keepLoop(){
  const lp = S.loop; if (!lp?.res) return;
  const key = loopKey(lp), i = S.kept.findIndex(x => x.key === key);
  if (i >= 0) S.kept.splice(i, 1);
  else S.kept.push({key, title: lp.title, kind: lp.kind, commune: lp.site?.commune || S.cons?.meta.communes[lp.plant?.insee] || '',
    state: loopState(lp), P: clone(S.P), changed: (lp.prodMode !== 'plant' && sizeActive(lp) ? [`Installations ${sizeText(lp)}`] : []).concat(yearText(lp) ? [`Toits ${yearText(lp)}${lp.prodMode === 'oa' ? ' (sorties d’OA)' : ''}`] : []).concat(changedParams().map(c => `${c.label} ${c.v}`)).concat(keptKpis(lp).edits ? [`${keptKpis(lp).edits} correction(s) d’installations`] : []), k: keptKpis(lp)});
  saveKept(); keptBadge(); $('l-keep').classList.toggle('on', i < 0);
  flash(i < 0 ? `Boucle gardée (${S.kept.length}).` : 'Boucle retirée des boucles gardées.');
  if (openMenuId === 'kept') renderKept();
}
const KIND = {consumer: 'Consommateur', plant: 'Installation', point: 'Point'};
function renderKept(){
  const t = $('kept-table');
  $('kept-empty').hidden = !!S.kept.length; t.hidden = !S.kept.length; $('kept-csv').disabled = $('kept-clear').disabled = !S.kept.length;
  if (!S.kept.length){ t.innerHTML = ''; return; }
  t.innerHTML = `<thead><tr><th>Boucle</th><th class="r">Diamètre</th><th class="r">Particip.</th><th class="r">Puissance</th><th class="r">Autoproduction</th><th class="r">Autoconso.</th><th class="r">Partagé</th><th class="r">Surplus</th><th class="r">Économie conso.</th><th>Hypothèses</th><th></th></tr></thead><tbody>` +
    S.kept.map((x, i) => `<tr class="click" data-i="${i}"><td class="nm">${esc(x.title)}<small>${esc(KIND[x.kind])}${x.commune ? ' · ' + esc(x.commune) : ''}</small></td>` +
      `<td class="tnum">${esc(fmtDist(x.state.d))}</td><td class="tnum">${nf0.format(x.k.n)}</td><td class="tnum">${esc(fmtKwp(x.k.kwc))}</td>` +
      `<td class="tnum"><b>${x.k.ap == null ? '–' : fmtPct(x.k.ap) + ' %'}</b></td><td class="tnum">${x.k.ac == null ? '–' : fmtPct(x.k.ac) + ' %'}</td>` +
      `<td class="tnum">${esc(fmtKwh(x.k.SU))}</td><td class="tnum">${esc(fmtKwh(x.k.sur))}</td><td class="tnum">${esc(fmtEur(x.k.save))}</td>` +
      `<td title="${esc(x.changed.join(' · '))}">${x.changed.length ? `${x.changed.length} modifiée${x.changed.length > 1 ? 's' : ''}` : 'fichier'}</td>` +
      `<td><button class="ibtn" type="button" data-del="${i}" aria-label="Retirer"><svg class="i" viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg></button></td></tr>`).join('') + '</tbody>';
}
$('kept-table').addEventListener('click', e => {
  const del = e.target.closest('[data-del]');
  if (del){ S.kept.splice(+del.dataset.del, 1); saveKept(); keptBadge(); renderKept(); if (S.loop?.res) $('l-keep').classList.toggle('on', S.kept.some(x => x.key === loopKey(S.loop))); return; }
  const tr = e.target.closest('tr[data-i]'); if (!tr) return;
  const x = S.kept[+tr.dataset.i];
  S.P = clone(S.base); for (const sec in x.P) Object.assign(S.P[sec], x.P[sec]);
  syncParams(); saveParams(); restyleCons(); restylePlants();
  openMenu(null); openState(x.state);
  if (x.changed.length) flash('Hypothèses de cette boucle rétablies.');
});
$('kept-clear').addEventListener('click', () => { S.kept = []; saveKept(); keptBadge(); renderKept(); $('l-keep').classList.remove('on'); });
$('kept-csv').addEventListener('click', () => download('acc_boucles_gardees.csv', toCsv(
  ['boucle', 'type', 'commune', 'centre', 'diametre_m', 'participants', 'consommateurs_cercle', 'puissance_kwc', 'autoproduction_pct', 'autoconsommation_pct',
    'production_kwh', 'consommation_kwh', 'partage_kwh', 'surplus_kwh', 'economie_consommateurs_eur', 'recettes_producteurs_eur', 'lcoe_eur_mwh', 'lcoe_amorties_eur_mwh', 'gain_amorties_vs_marche_eur', 'cle', 'production', 'hypotheses_modifiees'],
  S.kept.map(x => [x.title, KIND[x.kind], x.commune, x.state.c != null ? `consommateur ${x.state.c}` : x.state.p != null ? `installation ${x.state.p}` : x.state.pt.join(' '),
    x.state.d, x.k.n, x.k.nAll, r1(x.k.kwc), r1(x.k.ap), r1(x.k.ac), r0(x.k.SP), r0(x.k.SC), r0(x.k.SU), r0(x.k.sur), r0(x.k.save), r0(x.k.rev), r1(x.k.lcoe), r1(x.k.lcoeA), r0(x.k.gainA), x.state.k, x.state.m, x.changed.join(' | ')]))));
function openState(st, restoreOnly){
  const r = restoreOf(st);
  if (st.c != null){ const c = S.cons?.byId.get(+st.c); if (c) return openConsumer(c, r); }
  else if (st.p != null){ const p = S.plants?.byId.get(String(st.p)); if (p) return openPlant(p, r); }
  else if (st.pt) return openPoint(st.pt, null, r);
  else if (st.pl) return openPlace(st.pl);
  flash('Cette boucle n’est plus dans les données chargées.');
}

/* ---------- export (CSV) and share ---------- */
const r0 = v => v == null || !isFinite(v) ? '' : Math.round(v);
const r1 = v => v == null || !isFinite(v) ? '' : Math.round(v * 10) / 10;
const r3 = v => v == null || !isFinite(v) ? '' : Math.round(v * 1000) / 1000;
const cell = v => { const t = v == null ? '' : String(v); return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
const toCsv = (head, rows) => '﻿' + [head, ...rows].map(r => r.map(cell).join(',')).join('\n') + '\n';
function download(name, text){
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], {type: 'text/csv;charset=utf-8'})); a.download = name;
  document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
const slug = t => t.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 40);
function renderExport(){
  const ok = !!S.loop?.res;
  $('x-list').querySelectorAll('button').forEach(b => b.disabled = !ok); $('x-share').disabled = !ok;
  $('x-empty').hidden = ok; $('x-msg').textContent = '';
}
const parisStamp = u => { const d = new Date((u + (u >= S.prof.dst[0] && u < S.prof.dst[1] ? 7200 : 3600)) * 1000); return d.toISOString().slice(0, 16).replace('T', ' '); };
$('x-list').addEventListener('click', e => {
  const b = e.target.closest('[data-x]'), lp = S.loop; if (!b || !lp?.res) return;
  const {B, E, kwc, scale, sel, all, roofs, prodHalf} = lp.res, base = `acc_${slug(lp.title)}_${fmtDistSlug(lp.diam)}`;
  const kind = b.dataset.x;
  if (kind === 'summary') download(`${base}_indicateurs.csv`, toCsv(
    ['boucle', 'type', 'lat', 'lon', 'diametre_m', 'annee_meteo', 'production', 'cle', 'participants', 'consommateurs_cercle', 'installations', 'puissance_kwc', 'reduction_plafond',
      'production_kwh', 'consommation_kwh', 'partage_kwh', 'surplus_kwh', 'autoproduction_pct', 'autoconsommation_pct', 'plafond_annuel_pct', 'pointe_production_kw', 'pointe_consommation_kw',
      'economie_consommateurs_eur', 'recettes_producteurs_eur', 'investissement_eur', 'charges_eur_an', 'lcoe_eur_mwh', 'van_producteurs_eur', 'retour_ans', 'taille_min_kwc', 'ombrieres', 'filtre_annees', 'investissement_amorties_eur', 'charges_amorties_eur_an', 'lcoe_amorties_eur_mwh', 'van_amorties_eur', 'gain_amorties_vs_marche_eur', 'hypotheses_modifiees', 'corrections_installations'],
    [[lp.title, KIND[lp.kind], lp.center[0], lp.center[1], lp.diam, S.base.year, lp.prodMode, lp.alloc, sel.length, all.length, roofs.length, r1(kwc * scale), r3(scale),
      r0(B.SP), r0(B.SC), r0(B.SU), r0(B.surplus), r1(B.ap), r1(B.ac), r1(B.ceil), r1(B.peakP), r1(B.peakC),
      r0(E.consumerSaving), r0(E.producerRevenue), r0(E.capex), r0(E.opex), r1(E.lcoe), r0(E.npv), r1(E.payback), lp.prodMode === 'plant' ? '' : sizeMin(lp), lp.prodMode === 'plant' ? '' : canopyOn(lp) ? 1 : 0, yearText(lp), r0(lp.res.EA.capex), r0(lp.res.EA.opex), r1(lp.res.EA.lcoe), r0(lp.res.EA.npv), r0(lp.res.EA.gain), changedParams().map(c => `${c.label} ${c.v}`).join(' | '), (lp.shown || []).filter(x => x.edit).length]]));
  else if (kind === 'participants') download(`${base}_participants.csv`, toCsv(
    ['id', 'nom', 'adresse', 'insee', 'commune', 'naf', 'naf_libelle', 'secteur', 'public', 'mwh_an', 'compteurs', 'distance_m', 'inclus', 'courbe', 'couverture_pct', 'lat', 'lon'],
    all.slice().sort((a, b) => a.d - b.d).map(({s, d}) => { const on = inLoop(lp, s), cov = on && B.perProf.has(s.profKey) ? 100 * B.perProf.get(s.profKey) : null;
      return [s.id, s.label, s.addr, s.insee, s.commune, s.naf, s.nafLabel, s.sec, s.pub ? 1 : 0, r1(s.mwh), s.n, r0(d), on ? 1 : 0, s.profKey, r1(cov), s.lat, s.lon]; })));
  else if (kind === 'monthly') download(`${base}_mensuel.csv`, toCsv(['mois', 'production_kwh', 'partage_kwh', 'consommation_kwh', 'autoproduction_pct'],
    B.m.prod.map((v, i) => [i + 1, r0(v), r0(B.m.use[i]), r0(B.m.need[i]), r1(B.m.need[i] > 0 ? 100 * B.m.use[i] / B.m.need[i] : null)])));
  else if (kind === 'half') download(`${base}_demi_heure.csv`, toCsv(['debut_utc', 'debut_paris', 'production_kwh', 'consommation_kwh', 'partage_kwh'],
    Array.from(prodHalf, (v, i) => { const u = S.prof.t0 + i * 1800; return [new Date(u * 1000).toISOString().slice(0, 16).replace('T', ' '), parisStamp(u), r3(v), r3(B.C[i]), r3(B.used[i])]; })));
  else if (kind === 'params'){
    const rows = [];
    for (const [title, list] of SCHEMA) for (const [sec, k, label, kindP, o] of list) rows.push([title, `${sec}.${k}`, label, S.P[sec][k], S.base[sec][k], JSON.stringify(S.P[sec][k]) !== JSON.stringify(S.base[sec][k]) ? 1 : 0]);
    rows.push(['Boucle', 'loop.diameter_m', 'Diamètre', lp.diam, S.loopKm * 1000, 0], ['Boucle', 'loop.production', 'Production', lp.prodMode, '', 0], ['Boucle', 'loop.min_kwp', 'Taille minimale (kWc)', sizeMin(lp), S.base.pv.min_roof_kwp, lp.minKw != null ? 1 : 0], ['Boucle', 'loop.canopies', 'Ombrières comptées', canopyOn(lp) ? 1 : 0, S.base.pv.include_canopies ? 1 : 0, lp.canopy != null ? 1 : 0], ['Boucle', 'loop.years', 'Années de première vue', yearText(lp) || 'toutes', 'toutes', yearActive(lp) ? 1 : 0], ['Boucle', 'loop.allocation', 'Clé de répartition', lp.alloc, S.base.acc.allocation, 0],
      ['Données', 'scope.year', 'Année (consommation et météo)', S.base.year, S.base.year, 0], ['Données', 'scope.min_mwh', 'Seuil de consommation (MWh/an)', S.base.min_mwh, S.base.min_mwh, 0]);
    download(`${base}_hypotheses.csv`, toCsv(['groupe', 'cle', 'libelle', 'valeur', 'valeur_fichier', 'modifie'], rows));
  }
});
const fmtDistSlug = d => d >= 1000 ? `${r1(d / 1000)}km`.replace('.', '_') : `${d}m`;
$('x-share').addEventListener('click', async () => {
  setUrl();
  const ne = (S.loop.shown || []).filter(x => x.edit).length, tail = ne ? ' Vos corrections d’installations restent personnelles : elles ne passent pas dans le lien.' : '';
  try { await navigator.clipboard.writeText(location.href); $('x-msg').textContent = 'Lien copié.' + tail; }
  catch { $('x-msg').textContent = location.href; }
});
/* The URL carries the open loop and the parameters that differ from the file. */
function loopHash(lp){
  const st = loopState(lp), h = new URLSearchParams();
  if (st.c != null) h.set('c', st.c); else if (st.p != null) h.set('p', st.p); else h.set('pt', st.pt.join(','));
  h.set('d', st.d); h.set('m', st.m); h.set('k', st.k); if (st.s === 'pub') h.set('s', 'pub');
  if (st.x.length) h.set('x', st.x.join('.')); if (st.i.length) h.set('i', st.i.join('.'));
  if (st.y) h.set('y', st.y.map(v => v ?? '').join('.'));
  if (st.z != null) h.set('z', st.z); if (st.o != null) h.set('o', st.o);
  const diff = {};
  for (const c of changedParams()) (diff[c.sec] ??= {})[c.k] = S.P[c.sec][c.k];
  if (Object.keys(diff).length) h.set('h', JSON.stringify(diff));
  return h.toString();
}
function parseHash(){
  const h = new URLSearchParams(location.hash.slice(1)), q = new URLSearchParams(location.search);
  const st = {d: +h.get('d') || null, m: h.get('m') || undefined, k: h.get('k') || undefined, s: h.get('s') || 'all',
    x: (h.get('x') || '').split('.').filter(Boolean).map(Number), i: (h.get('i') || '').split('.').filter(Boolean).map(Number),
    y: h.get('y') ? h.get('y').split('.').map(v => v === '' ? null : +v) : undefined,
    z: h.get('z') != null ? +h.get('z') : undefined, o: h.get('o') != null ? +h.get('o') : undefined};
  if (st.m === 'big'){ st.m = 'all'; st.z ??= 100; }   // former 'Grandes installations' mode
  if (h.get('c') || q.get('c')) st.c = +(h.get('c') || q.get('c'));
  else if (h.get('p') || q.get('p')) st.p = h.get('p') || q.get('p');
  else if (h.get('pt')) st.pt = h.get('pt').split(',').map(Number);
  else if (h.get('pl')) st.pl = h.get('pl').split(',').map(Number);
  else return null;
  if (h.get('h')){ try { const diff = JSON.parse(h.get('h')); for (const sec in diff) if (S.P[sec]) Object.assign(S.P[sec], diff[sec]); } catch {} }
  return st;
}

/* ---------- first-visit tour ---------- */
const TOUR_KEY = 'pv2mix.tour', tourSteps = [...document.querySelectorAll('#tour section')];
let tourAt = 0;
function tourGo(i){
  tourAt = i;
  tourSteps.forEach((s, k) => s.hidden = k !== i);
  $('tour-n').textContent = `${i + 1} / ${tourSteps.length}`;
  $('tour-prev').hidden = i === 0;
  $('tour-next').textContent = i === tourSteps.length - 1 ? 'Terminé' : 'Suivant';
}
function openTour(){ tourGo(0); $('tour').showModal(); $('tour-next').focus(); }
$('tour').addEventListener('close', () => { try { localStorage.setItem(TOUR_KEY, '1'); } catch {} });
$('tour-open').addEventListener('click', openTour);
$('tour-skip').addEventListener('click', () => $('tour').close());
$('tour-prev').addEventListener('click', () => tourGo(tourAt - 1));
$('tour-next').addEventListener('click', () => tourAt === tourSteps.length - 1 ? $('tour').close() : tourGo(tourAt + 1));
$('tour-pv').addEventListener('click', () => {
  $('tour').close();
  setTab('cons'); if (openMenuId !== 'explore') openMenu('explore');
  $('c-pv').querySelector('[data-v="9"]').click();
});
const tourSeen = () => { try { return !!localStorage.getItem(TOUR_KEY); } catch { return true; } };

/* ---------- boot ---------- */
(async function boot(){
  setStatus('Chargement des données…', 'info', true);
  try { S.base = await D.loadParams(); }
  catch (e){ console.error(e); setStatus(errMsg({kind: 'data'}), 'error'); $('stats').innerHTML = ''; return; }
  S.base.plants.ac_high ??= 80; S.base.plants.ac_medium ??= 50;
  S.base.oa ??= {...OA_DEFAULT};                  // params.json written before the [oa] section existed
  S.P = clone(S.base); restoreParams();
  const shared = parseHash();          // a shared link overrides the stored parameters with its own
  S.loopKm = S.base.acc.loops_km[0];
  buildParams(); buildLoopSeg(); buildConsFilters(); buildPlantFilters(); keptBadge();
  $('w-year').textContent = S.base.year;
  const c = S.base.counts;
  $('stats').innerHTML = [['Consommateurs', nf0.format(c.consumers)], ['dont publics', nf0.format(c.public)], [`Installations ≥ ${nf0.format(S.base.plants.min_kwp)} kWc`, nf0.format(c.plants)]]
    .map(([k, v]) => `<div><dt>${esc(k)}</dt><dd class="tnum">${v}</dd></div>`).join('') +
    `<div class="wide"><dt>Données</dt><dd>Consommation et météo ${S.base.year}, adresses au-delà de ${fmtMwh(S.base.min_mwh)}/an${S.base.departments?.length ? `, départements ${S.base.departments.join(', ')}` : ''} · calcul du ${esc(S.base.generated)}</dd></div>`;
  setTab('cons'); renderLists();
  D.loadProfiles().then(p => S.prof = p).catch(e => console.error(e));
  try {
    S.cons = await D.loadConsumers(); $('c-pv-row').hidden = !S.cons.meta.cols.includes('pv'); if (!shared && !tourSeen()) openTour(); makeConsMarkers(); applyConsFilter();
    setStatus('');
  } catch (e){ console.error(e); setStatus(errMsg({kind: 'data'}), 'error'); }
  D.loadPlants().then(p => { S.plants = p; makePlantMarkers(); applyPlantFilter(); if (S.view === 'place') renderPlace(); }).catch(e => console.error(e));
  D.loadAcc().then(ok => { if (ok) renderConsList(); });
  D.editsSync().then(ok => { if (ok && S.loop?.w) computeLoop(); }).catch(e => console.warn('roof edits sync', e));
  if (shared){
    if (shared.p != null) D.loadPlants().then(p => { S.plants = p; openState(shared); });
    else openState(shared);
  }
})();
