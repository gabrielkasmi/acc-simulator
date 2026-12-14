---
name: Simulateur d’ACC
description: A sober light map tool for estimating collective self-consumption (ACC) loops around rooftop solar.
colors:
  bg: "#f3f4f6"
  surface: "#ffffff"
  raised: "#f9fafb"
  line: "#e4e7eb"
  line-strong: "#cbd2d9"
  ink: "#1f2933"
  ink-muted: "#52606d"
  ink-faint: "#66717d"
  accent: "#2563eb"
  accent-hover: "#1d4fd8"
  accent-soft: "#eaf1fe"
  accent-ink: "#1a46b8"
  prod: "#f7b44c"
  prod-edge: "#d98a0b"
  prod-ink: "#9a5b00"
  warn-bg: "#fff7e6"
  warn-ink: "#8a4b00"
  err-bg: "#fdecec"
  err-ink: "#a61b1b"
  blues-1: "#dbe7fe"
  blues-2: "#b5cefc"
  blues-4: "#4a7fee"
  blues-6: "#1a46b8"
  blues-7: "#13338a"
  selection: "#c9dafd"
  map-loading: "#eceae6"
typography:
  hero-figure:
    fontFamily: "system-ui, -apple-system, BlinkMacSystemFont, Segoe UI, Roboto, Helvetica Neue, Arial, sans-serif"
    fontSize: "44px"
    fontWeight: 700
    lineHeight: 1
  brand:
    fontFamily: "system-ui, -apple-system, BlinkMacSystemFont, Segoe UI, Roboto, Helvetica Neue, Arial, sans-serif"
    fontSize: "17px"
    fontWeight: 700
    lineHeight: 1.2
  hero-unit:
    fontFamily: "system-ui, -apple-system, BlinkMacSystemFont, Segoe UI, Roboto, Helvetica Neue, Arial, sans-serif"
    fontSize: "22px"
    fontWeight: 650
    lineHeight: 1
  title:
    fontFamily: "system-ui, -apple-system, BlinkMacSystemFont, Segoe UI, Roboto, Helvetica Neue, Arial, sans-serif"
    fontSize: "16px"
    fontWeight: 700
    lineHeight: 1.3
  kpi:
    fontFamily: "system-ui, -apple-system, BlinkMacSystemFont, Segoe UI, Roboto, Helvetica Neue, Arial, sans-serif"
    fontSize: "18px"
    fontWeight: 700
    lineHeight: 1.2
  body:
    fontFamily: "system-ui, -apple-system, BlinkMacSystemFont, Segoe UI, Roboto, Helvetica Neue, Arial, sans-serif"
    fontSize: "14px"
    fontWeight: 400
    lineHeight: 1.45
  ui:
    fontFamily: "system-ui, -apple-system, BlinkMacSystemFont, Segoe UI, Roboto, Helvetica Neue, Arial, sans-serif"
    fontSize: "13px"
    fontWeight: 600
    lineHeight: 1.4
  note:
    fontFamily: "system-ui, -apple-system, BlinkMacSystemFont, Segoe UI, Roboto, Helvetica Neue, Arial, sans-serif"
    fontSize: "12.5px"
    fontWeight: 400
    lineHeight: 1.5
  small:
    fontFamily: "system-ui, -apple-system, BlinkMacSystemFont, Segoe UI, Roboto, Helvetica Neue, Arial, sans-serif"
    fontSize: "12px"
    fontWeight: 400
    lineHeight: 1.4
  code:
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace"
    fontSize: "12px"
    fontWeight: 400
rounded:
  swatch: "2px"
  xs: "4px"
  sm: "6px"
  md: "8px"
  lg: "12px"
  pill: "99px"
spacing:
  xs: "4px"
  sm: "8px"
  md: "12px"
  lg: "18px"
  bar: "56px"
components:
  button:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    rounded: "{rounded.md}"
    height: "32px"
    padding: "0 12px"
  button-primary:
    backgroundColor: "{colors.accent}"
    textColor: "{colors.surface}"
    rounded: "{rounded.md}"
    height: "32px"
    padding: "0 12px"
  button-primary-hover:
    backgroundColor: "{colors.accent-hover}"
  button-on:
    backgroundColor: "{colors.accent-soft}"
    textColor: "{colors.accent-ink}"
  menu-button:
    backgroundColor: "transparent"
    textColor: "{colors.ink}"
    rounded: "{rounded.md}"
    height: "36px"
  menu-button-open:
    backgroundColor: "{colors.accent-soft}"
    textColor: "{colors.accent-ink}"
  segmented:
    backgroundColor: "{colors.bg}"
    textColor: "{colors.ink-muted}"
    rounded: "{rounded.md}"
    padding: "3px"
  segmented-selected:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    rounded: "{rounded.sm}"
  input:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    rounded: "{rounded.md}"
    height: "34px"
    padding: "0 10px"
  panel:
    backgroundColor: "{colors.surface}"
    rounded: "{rounded.lg}"
    width: "520px"
  menu:
    backgroundColor: "{colors.surface}"
    rounded: "{rounded.lg}"
---

# Design System: Simulateur d’ACC

## Overview

The Simulateur d’ACC is a desktop research tool (≥ 1280 px) for a doctoral student in economics working on collective self-consumption. The map owns the screen. Everything else floats above it: a 56 px top bar with search, loop size and four drop-down menus (Explorer, Hypothèses, Boucles gardées, Exporter), one floating, foldable loop panel on the left, a map legend bottom right, and a Plan / Photo IGN switch top right. There is no fixed side column.

The look is the category canon of map analysis tools (Electricity Maps, Felt, Datawrapper): a light grey ground, white surfaces with soft shadows, ink text, a single blue accent and an amber reserved for solar production. Density serves research: tables, tabular figures and explicit hypotheses, never decoration. Every figure is an estimate; the copy says so.

Key characteristics:
- Map-first: overlays float with 12 px insets, so the map stays readable around them.
- One accent (blue) for interaction, selection and "shared energy"; amber only for production.
- System sans throughout, tabular numerals on every number.
- French only, plain wording, units always given.

## Colors

### Primary
- **Accent blue** (`#2563eb`): primary buttons, selection, focus ring, loop circle, participating consumers, "shared" series. Hover `#1d4fd8`; soft fill `#eaf1fe` with text `#1a46b8` for selected or open states.

### Secondary
- **Production amber** (`#f7b44c`, edge `#d98a0b`, text `#9a5b00`): solar production in charts, roofs and plants on the map. Roofs on the map step through a light-to-dark amber scale by yearly yield.

### Neutral
- Ground `#f3f4f6`, surface `#ffffff`, raised `#f9fafb`, lines `#e4e7eb` / `#cbd2d9`.
- Ink `#1f2933` (also the "consumption" series), muted `#52606d`, faint `#66717d`.

### Data ramp
- **Blues** (`#f5f8ff` → `#13338a`, 8 steps in `js/charts.js`): potential classes of consumers and plants (strong `#1a46b8`, medium `#4a7fee`, low `#b5cefc`, not computed `#cbd2d9`) and the coverage heat map.

### Named Rules
**The Two Signals Rule.** Blue means the loop and what it shares; amber means solar production. No other hue carries meaning, except warning amber-brown and error red for messages and removed installations.

## Typography

**Font:** the system sans stack (`system-ui`, then `-apple-system`, `Segoe UI`, `Roboto`, `Helvetica Neue`, `Arial`); `ui-monospace` only for file names and code in the About dialog.

### Hierarchy
- **Hero figure** (700, 44 px, line-height 1): the loop's headline rate, one per panel.
- **Brand** (700, 17 px): wordmark and About dialog title.
- **Title** (700, 16 px): loop title, menu titles, welcome figures.
- **Hero unit** (650, 22 px): the % sign beside the hero figure.
- **KPI** (700, 18 px): values in the KPI grid.
- **Body** (400, 14 px / 1.45): default.
- **UI** (600, 13 px): buttons, tabs, menu items, form labels.
- **Note** (400, 12.5 px / 1.5): explanations, captions, method notes.
- **Small** (400, 12 px): secondary lines in lists and tables.

### Named Rules
**The Tabular Rule.** Every number uses `font-variant-numeric: tabular-nums` and French formatting (thin spaces, decimal comma, explicit units).

## Layout

- Top bar 56 px, full width; the stage below is the map, full bleed.
- Overlays sit 12 px from the stage edges. Loop panel: 520 px wide on the left, full height minus insets, scrolling inside its body; the header (title, hero figure, tabs) stays put.
- Menus drop from the top bar: Explorer on the left (it takes the loop panel's place while open); Hypothèses, Boucles gardées and Exporter on the right; Boucles gardées is extra wide (up to 1040 px, narrowed beside an open loop).
- One menu is open at a time; Escape or a map click closes it.
- When a loop opens, the map fits the circle in the space right of the panel.
- Internal rhythm: 4 / 8 / 12 / 18 px; panes pad 14–18 px.

## Elevation & Depth

Two shadow levels, both soft and ink-tinted, no borders on floating surfaces:
- `--shadow` (`0 1px 2px rgba(31,41,51,.06), 0 8px 24px rgba(31,41,51,.12)`): card, panel, legend, basemap switch, status pill.
- `--shadow-lg` (`0 2px 4px rgba(31,41,51,.06), 0 16px 40px rgba(31,41,51,.16)`): drop-down menus and the About dialog.
- Selected segment: `0 1px 2px rgba(31,41,51,.14)`. Focus: 2 px accent outline, or a 3 px accent-soft ring on inputs.

## Shapes

8 px radius for controls and inputs, 12 px for panels, menus and cards, 6 px for segments and small inputs, a pill for the status message and counters, circles for map markers. Plants are drawn as squares on the map, consumers and roofs as circles.

## Components

### Buttons
- **Default** (`.btn`): white, 1 px `#cbd2d9` border, 32 px high, 600 / 13 px; the border darkens on hover.
- **Primary**: accent fill, white text. **Ghost**: no border, muted text. **On / pressed**: accent-soft fill, accent border, accent-ink text (Garder, Ajouter une installation).
- **Icon button** (`.ibtn`): 34 px square, transparent, grey hover.

### Menu buttons (top bar)
Icon plus label, transparent; the open menu is accent-soft with accent-ink text and `aria-expanded="true"`. A small accent badge counts modified hypotheses or kept loops.

### Segmented controls
Grey track (`#f3f4f6`), 3 px padding; the selected option is white with the small shadow. Used for loop size, perimeter, production mode, allocation key, month and basemap.

### Tabs
Text tabs in the loop panel and Explorer; the selected tab takes the accent-soft fill and accent-ink text, with an optional small count after the label.

### Inputs / Fields
34 px, 8 px radius, `#cbd2d9` border; focus turns the border accent with a 3 px accent-soft ring. In Hypothèses, a modified value gets an accent border and accent-soft fill, and its label turns accent-ink and bold.

### Loop panel (signature)
White, 12 px radius: header (title, location line, Garder, fold, close), hero figure with a plain-language caption, tabs (Synthèse, Participants, Courbes, Économie, Installations), then a scrolling body. Folded, only the header remains.

### KPI grid
Two- or three-column grid with hairline separators: label with a series key (blue square, ink line or amber square), value in KPI type, one small explanatory line.

### Tables
`table.grid`: 13 px tabular figures, numbers right-aligned, hairline rows, clickable rows with a hover tint, secondary text as a small second line.

### Map legend
White card bottom right, bold title, a muted subtitle, then dot keys matching the map exactly.

## Do's and Don'ts

### Do:
- **Do** keep every overlay floating over the map; collapse or close rather than adding a column.
- **Do** state units, the weather year and the hypothesis in force next to every figure, and flag modified hypotheses.
- **Do** keep blue for loop and sharing, amber for production, ink for consumption, in charts and on the map alike.
- **Do** use the standard controls (segmented, checkbox, select, number input) and native dialogs.

### Don't:
- **Don't** add a fixed right-hand column or a second permanent panel: the user asked for menus.
- **Don't** put an eyebrow or kicker above headings, or decorative colour without meaning.
- **Don't** use type below 12 px for reading text, or text contrast below 4.5:1.
- **Don't** present an estimate as a measurement.
