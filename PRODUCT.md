# Product

<!-- impeccable:product-schema 1 -->

## Platform

web (desktop only, ≥ 1200 px)

## Users

Primary: a PhD student in economics working on collective self-consumption (autoconsommation collective, ACC) in
France. She knows the regulatory frame and the vocabulary (autoproduction, autoconsommation, clé de répartition,
PMO, TURPE), explores territories to find and characterise candidate loops, varies hypotheses to test robustness,
and takes results out of the tool into her own analysis (R, Python, Stata) and writing.

## Product Purpose

Estimate, for any place in France, how much of the electricity demand of a set of consumers could be covered half-hour
by half-hour by nearby photovoltaic production within an ACC loop, and what that means economically. Production is
always estimated for a past, realised year (ERA5 reanalysis, `[scope].year`, 2025 by default), never forecast.
Success: she can locate promising loops, understand why they are promising, test the hypotheses, compare loops, and
export everything with the parameters that produced it.

## Positioning

Crosses two national open datasets at the address level: every Enedis business consumer above a threshold (annual
consumption, typical load shapes) and every rooftop/ground PV installation detected by OpenPVMapper (capacity,
tilt, azimuth), with a transparent, parameterised half-hourly model, live in the browser.

## Operating Context

- Two entry points: by consumption (a consumer, then the roofs and other consumers of its loop) and by production
  (a large detected installation, then the consumers that absorb its output). A click on the map opens a loop on any point.
- Loops of 2, 10 or 20 km (regulatory diameters) or any diameter; participants chosen one by one or by filter (public only).
- About thirty simulation parameters (PV model, uncertainty envelope, ACC rules, load, economics), editable live,
  defaults from `config.toml`.
- Desktop sessions, long and exploratory; results go into spreadsheets and statistical software.

## Capabilities and Constraints

- Static front end, ES modules, no build; Leaflet map; all data local (`frontend/data/`, produced by the pipeline),
  no weather API call from the browser.
- Required: CSV export of a loop (indicators, monthly and half-hourly series, participants, parameters used);
  comparison of several kept loops in a table; shareable URL that reopens the same loop with the same parameters.
- Map takes the whole screen; analysis opens in a floating, collapsible panel with tabs; parameters live in a
  dedicated "Hypothèses" menu in the top bar. No fixed right-hand column.
- French UI only.
- Precomputed potentials (map colours, list ranking) use the file parameters; the open analysis uses live parameters.

## Evidence on Hand

Real data only: Enedis 2025 consumption, OpenPVMapper detections, ERA5 2025. No testimonials, case studies or
validated operations; the tool must not imply measured results.

## Product Principles

1. Every number traceable: which data, which parameters, which assumptions produced it.
2. Estimate, not measurement: past production is modelled; load shapes are averages; say so where it matters.
3. Research-grade density: show the figures she needs without pedagogy getting in the way, details on demand.
4. Nothing locked in the screen: what she sees she can export, keep, compare and share.
