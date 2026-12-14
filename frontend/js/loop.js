/* A collective self-consumption loop, over the year, at the half-hour step Enedis uses to share an ACC operation:
   production P(t) of the chosen roofs or plant, consumption C(t) = Σ consumers (yearly total × unit load shape),
   and the sharing key.
     dynamic (Enedis default): each consumer gets P·c_i/C, capped at its need  → used_i(t) = c_i(t)·min(1, P/C)
     static: fixed shares s_i = E_i/ΣE (yearly energy)                         → used_i(t) = min(c_i(t), s_i·P(t))
   Everything per load profile: consumers sharing a profile have proportional curves, so per-consumer results only
   need one pass per profile. */

/* prodHalf: kWh per half-hour (Float64Array). cons: [{mwh, profKey}]. prof: loadProfiles(). */
export function balance(prodHalf, cons, prof, allocation = 'dynamic'){
  const n = prof.n, E = new Map();
  for (const c of cons) E.set(c.profKey, (E.get(c.profKey) || 0) + c.mwh * 1000);
  const keys = [...E.keys()], totE = keys.reduce((s, k) => s + E.get(k), 0);
  const C = new Float64Array(n);
  for (const k of keys){ const u = prof.unit[k], e = E.get(k); for (let i = 0; i < n; i++) C[i] += e * u[i]; }
  const used = new Float64Array(n), perProf = new Map(keys.map(k => [k, 0]));
  if (allocation === 'static'){
    for (const k of keys){
      const u = prof.unit[k]; let b = 0;
      for (let i = 0; i < n; i++){ const x = Math.min(u[i], totE > 0 ? prodHalf[i] / totE : 0); b += x; used[i] += E.get(k) * x; }
      perProf.set(k, b);                        // share of its yearly need a consumer of this profile gets
    }
  } else {
    const r = new Float64Array(n);
    for (let i = 0; i < n; i++){ r[i] = C[i] > 0 ? Math.min(1, prodHalf[i] / C[i]) : 0; used[i] = C[i] * r[i]; }
    for (const k of keys){ const u = prof.unit[k]; let a = 0; for (let i = 0; i < n; i++) a += u[i] * r[i]; perProf.set(k, a); }
  }
  let SP = 0, SC = 0, SU = 0, pk = 0, ck = 0;
  const m = {prod: new Array(12).fill(0), use: new Array(12).fill(0), need: new Array(12).fill(0)};
  // typical day per month: Σ over the month's days of each half-hour slot (kWh), and the day count
  const day = {prod: [], use: [], need: [], days: new Array(12).fill(0)};
  for (let mo = 0; mo < 12; mo++){ day.prod.push(new Float64Array(48)); day.use.push(new Float64Array(48)); day.need.push(new Float64Array(48)); }
  for (let i = 0; i < n; i++){
    const p = prodHalf[i], c = C[i], u = used[i], mo = prof.month[i], s = prof.idx[i] % 48;
    SP += p; SC += c; SU += u; if (p > pk) pk = p; if (c > ck) ck = c;
    m.prod[mo] += p; m.use[mo] += u; m.need[mo] += c;
    day.prod[mo][s] += p; day.use[mo][s] += u; day.need[mo][s] += c;
    if (s === 0) day.days[mo]++;
  }
  return {
    SP, SC, SU, surplus: SP - SU,
    ap: SC > 0 ? 100 * SU / SC : null,          // self-sufficiency (taux d'autoproduction)
    ac: SP > 0 ? 100 * SU / SP : null,          // self-consumption (taux d'autoconsommation)
    ceil: SC > 0 ? 100 * SP / SC : null,        // yearly output / consumption, hours ignored
    peakP: 2 * pk, peakC: 2 * ck,               // kW (kWh per half-hour × 2)
    perProf, m, day,
    C, used,                                     // kWh per half-hour: consumption, shared
  };
}

/* Yearly value and, for a new build, cost of the energy. All prices €/MWh, see params.economics (config.toml). */
export function economics(B, kwc, e){
  const acc = B.SU / 1000, sur = B.surplus / 1000;                          // MWh
  const consumerSaving = acc * (e.supply_price_eur_mwh - e.acc_price_eur_mwh - e.turpe_acc_eur_mwh);
  const producerRevenue = acc * e.acc_price_eur_mwh + sur * e.surplus_price_eur_mwh;
  const capex = kwc * e.capex_eur_kwc, opex = capex * e.opex_pct_capex / 100 + e.pmo_cost_eur_year;
  const r = e.discount_rate_pct / 100, deg = e.degradation_pct_year / 100, N = e.lifetime_years;
  let dE = 0, dC = capex, npv = -capex;
  for (let t = 1; t <= N; t++){
    const f = (1 - deg) ** (t - 1), disc = (1 + r) ** t;
    dE += (B.SP / 1000) * f / disc; dC += opex / disc;
    npv += (producerRevenue * f - opex) / disc;
  }
  const net = producerRevenue - opex;
  return {acc, sur, consumerSaving, producerRevenue, capex, opex, lcoe: dE > 0 ? dC / dE : null, npv, payback: net > 0 ? capex / net : null,
    years: N, marketRevenue: (B.SP / 1000) * e.surplus_price_eur_mwh};
}

/* The same loop fed by installations already paid for, leaving their feed-in contract (OA): no investment but a
   one-off overhaul (o.refurb_eur_kwc), yearly running cost o.opex_eur_kwc_year per kWc plus the PMO, over the remaining
   life o.remaining_years. Producers' alternative without the operation: selling everything at the surplus price;
   gain = ACC revenue − that market revenue − the PMO cost. */
export function economicsAmortized(B, kwc, e, o){
  const acc = B.SU / 1000, sur = B.surplus / 1000;
  const producerRevenue = acc * e.acc_price_eur_mwh + sur * e.surplus_price_eur_mwh;
  const marketRevenue = (B.SP / 1000) * e.surplus_price_eur_mwh;
  const capex = kwc * o.refurb_eur_kwc, opex = kwc * o.opex_eur_kwc_year + e.pmo_cost_eur_year;
  const r = e.discount_rate_pct / 100, deg = e.degradation_pct_year / 100, N = o.remaining_years;
  let dE = 0, dC = capex, npv = -capex, npvMarket = -capex;
  for (let t = 1; t <= N; t++){
    const f = (1 - deg) ** (t - 1), disc = (1 + r) ** t;
    dE += (B.SP / 1000) * f / disc; dC += opex / disc;
    npv += (producerRevenue * f - opex) / disc;
    npvMarket += (marketRevenue * f - (opex - e.pmo_cost_eur_year)) / disc;
  }
  const net = producerRevenue - opex;
  return {producerRevenue, marketRevenue, capex, opex, lcoe: dE > 0 ? dC / dE : null, npv, payback: capex <= 0 ? 0 : net > 0 ? capex / net : null,
    years: N, gain: producerRevenue - marketRevenue - e.pmo_cost_eur_year, npvGain: npv - npvMarket};
}
