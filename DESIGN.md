---
name: Studio Ops
description: A neutral working surface for running an autonomous AI company. White panels on a cool grey canvas, charcoal text, one cobalt accent.
colors:
  cobalt: "#2456d6"
  cobalt-hover: "#1b46b6"
  accent-ink: "#ffffff"
  cobalt-wash: "#e8eefc"
  cobalt-text: "#1f4bc0"
  focus: "#3b6ef0"
  canvas: "#f4f5f7"
  surface: "#ffffff"
  sunken: "#eef0f3"
  rail: "#fafbfc"
  ink: "#15171c"
  ink-secondary: "#434a56"
  ink-tertiary: "#5f6877"
  hairline: "#e5e7eb"
  hairline-strong: "#d2d6dd"
  good: "#18794a"
  good-bg: "#e3f4ea"
  warn: "#96560a"
  warn-bg: "#fcefd4"
  bad: "#b9342a"
  bad-bg: "#fde8e5"
  neutral-state: "#5f6877"
  neutral-state-bg: "#eef0f3"
  night-canvas: "#0f1114"
  night-surface: "#16181d"
  night-raised: "#1d2026"
  night-ink: "#e8eaee"
  night-ink-secondary: "#b3b8c2"
  night-ink-tertiary: "#8c93a0"
  night-hairline: "#25282f"
  night-cobalt: "#7ea3ff"
  night-cobalt-ink: "#0b1430"
  dept-executive: "#3b5b8c"
  dept-engineering: "#2456d6"
  dept-reliability: "#b7791f"
  dept-security: "#b4423a"
  dept-support: "#0e8a9a"
  dept-complaints: "#c2603f"
  dept-finance: "#2f855a"
  dept-compliance: "#5b6478"
  dept-growth: "#d9772b"
  dept-sales: "#a3841c"
  dept-product: "#7a5ac8"
  dept-knowledge: "#8a6a4a"
typography:
  page-title:
    fontFamily: "Geist, ui-sans-serif, -apple-system, 'Segoe UI', sans-serif"
    fontSize: "1.375rem"
    fontWeight: 600
    lineHeight: 1.25
    letterSpacing: "-0.02em"
  figure:
    fontFamily: "Geist, ui-sans-serif, -apple-system, 'Segoe UI', sans-serif"
    fontSize: "1.625rem"
    fontWeight: 600
    letterSpacing: "-0.02em"
  record-title:
    fontFamily: "Geist, ui-sans-serif, -apple-system, 'Segoe UI', sans-serif"
    fontSize: "1.125rem"
    fontWeight: 600
  section:
    fontFamily: "Geist, ui-sans-serif, -apple-system, 'Segoe UI', sans-serif"
    fontSize: "0.9375rem"
    fontWeight: 600
  body:
    fontFamily: "Geist, ui-sans-serif, -apple-system, 'Segoe UI', sans-serif"
    fontSize: "0.875rem"
    fontWeight: 400
    lineHeight: 1.5
    fontFeature: "'ss01', 'cv11'"
  row:
    fontFamily: "Geist, ui-sans-serif, -apple-system, 'Segoe UI', sans-serif"
    fontSize: "0.8125rem"
    fontWeight: 400
  label:
    fontFamily: "Geist, ui-sans-serif, -apple-system, 'Segoe UI', sans-serif"
    fontSize: "0.75rem"
    fontWeight: 500
  micro:
    fontFamily: "Geist, ui-sans-serif, -apple-system, 'Segoe UI', sans-serif"
    fontSize: "11px"
    fontWeight: 500
  mono:
    fontFamily: "'Geist Mono', ui-monospace, 'SF Mono', Menlo, monospace"
    fontSize: "0.9em"
    fontWeight: 400
rounded:
  xs: "4px"
  sm: "6px"
  md: "8px"
  lg: "12px"
  pill: "999px"
spacing:
  s1: "4px"
  s2: "8px"
  s3: "12px"
  s4: "16px"
  s5: "24px"
  s6: "32px"
  s7: "48px"
components:
  button:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    typography: "{typography.row}"
    rounded: "{rounded.md}"
    padding: "0 12px"
    height: "32px"
  button-primary:
    backgroundColor: "{colors.cobalt}"
    textColor: "{colors.accent-ink}"
  button-primary-hover:
    backgroundColor: "{colors.cobalt-hover}"
  button-danger:
    textColor: "{colors.bad}"
  input:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    rounded: "{rounded.md}"
    height: "32px"
  panel:
    backgroundColor: "{colors.surface}"
    rounded: "{rounded.lg}"
    padding: "16px 24px 24px"
  nav-item:
    textColor: "{colors.ink-secondary}"
    rounded: "{rounded.md}"
    height: "34px"
  nav-item-active:
    backgroundColor: "{colors.sunken}"
    textColor: "{colors.ink}"
  pill:
    backgroundColor: "{colors.neutral-state-bg}"
    textColor: "{colors.neutral-state}"
    typography: "{typography.label}"
    rounded: "{rounded.pill}"
    height: "22px"
  room:
    backgroundColor: "{colors.surface}"
    rounded: "{rounded.lg}"
    padding: "12px 16px"
  seat:
    rounded: "9px"
    size: "36px"
---

# Design System: Studio Ops

## Overview

**North star: a working surface that answers before it lists.**

Studio Ops is the founder's control plane for a company of AI agents. Each page opens with one sentence on the current situation, then the work or exceptions to act on, then records on demand through tabs, disclosures and the inspector. The surface is neutral: white panels on a cool grey canvas, charcoal text, hairline borders and one cobalt accent. Colour only reports state (four semantic tones) or identity (twelve department hues).

The signature is the office on Headquarters: departments are rooms on a dotted floor, agents are portraits at seats, and each seat carries a recorded state mark. It replaces the earlier warm stone and forest-teal floor plan (OPS-UI-01) following the founder's second brief and its references (Novera for the operational language, Meridian for the office).

**Key characteristics**
- Six destinations in a compact, collapsible rail; related pages are tabs in the top bar.
- A page header with one generated sentence and the primary action in a fixed position.
- Figures in flat hairline-divided strips, never a wall of cards.
- Ids, hashes, tool names and payloads live in disclosures with copy controls.
- Charts are drawn from records, with a zero baseline, units, source and period stated.

## Colors

### Accent
- **Cobalt** (cobalt): primary buttons, the current-tab underline, the active rail icon, meters, the chart line, the founder's chat bubbles, the "working" state. Hover deepens to cobalt-hover.
- **Cobalt Wash** (cobalt-wash): selection, the current conversation, command-menu highlight, the `:target` ring, the arrival flash.
- **Cobalt Text** (cobalt-text): links. Darker than the accent so 13 px text passes AA on white and on the canvas.

### Status tones
Four tones, each a text colour and a soft fill: **good**, **warn**, **bad**, and **info/work** (cobalt). Queued, idle, paused, unavailable and muted share one neutral pair; they differ by shape, not hue. Dark theme has its own pairs in the stylesheet.

### Department hues
Twelve hues identify departments in three places only: avatar clothing and tile tint, the 8 px department dot, and chart series for per-department comparisons. Engineering shares the accent hue on purpose (it is the largest department and the most charted).

### Neutrals
Canvas (page), Surface (panels, rooms, controls), Sunken (segmented troughs, code, meter tracks, board columns, the active rail item), Rail. Ink, Ink Secondary and Ink Tertiary carry primary text, supporting text and labels. Hairline divides; Hairline Strong outlines controls.

### Rules
- **One accent.** Cobalt is the only accent. Tones report state; hues identify departments. Neither is used for emphasis.
- **Colour plus shape.** Every state has a second signal: pill glyphs, a stroke icon, or the seat mark shape (dot working, ring queued, half waiting, diamond blocked, bars paused, slash unavailable). Last-known state adds a hatch.
- **No hue behind text.** Department hues never sit behind text at full strength.

## Typography

One family, Geist, with Geist Mono for things a person copies (ids, tool names, code, payloads).

- **Page title** 28/600, tight tracking: the `h1` only; 18 px under 640 px and in the inspector.
- **Figure** 36/600, tabular: stat-card values (28 px inside the department page's narrower column).
- **Record title** 18/600: decision titles, dialog titles.
- **Card title** 14/500, ink-secondary: panel and stat-card headings, sitting above a hairline.
- **Body** 14/400, **Row** 13/400: text and list rows. Prose caps at 80 to 90ch.
- **Label** 12/500 sentence case, ink-tertiary: field labels, tile labels, table headers, metadata. **Micro** 11/500: counts and compact pills only.
- Any number that changes or aligns uses tabular numerals. Headline money is whole dollars; tables keep cents.

## Layout

A 224 px rail (60 px collapsed, remembered per browser) and a fluid main column capped at 1360 px; the Work board runs full width. A 52 px sticky top bar holds the section name, its tabs, live status, the attention button and the theme control. The rail lists six destinations, plus a "Needs you" group that appears only while decisions or incidents are open.

Page anatomy, top to bottom: optional breadcrumb for records, title, situation sentence, primary action at the right; then in-page tabs where a page has views; then a row of separate stat cards; then the working area, usually a main column with a 360 px side column.

Spacing is a 4 px scale (4, 8, 12, 16, 24, 32, 48). Cards pad 20 px and sit 16 px apart; list rows separate with 12 px and a hairline.

Responsive: at 1180 px side columns fold under the main column (attention moves first), the department chat becomes a tab and the pipeline wraps to three per row. At 900 px the rail becomes an off-canvas drawer, section tabs drop to a scrolling second row with a fade at the edge, and Conversations becomes list then thread. At 640 px figures go two-up, tables become stacked label and value records, page actions go full width, the inspector fills the screen and targets grow to 36 to 40 px.

## Elevation

Cards (panels and stat cards) carry a hairline and the **Lift** shadow so they read as raised from the canvas. **Lift** (`0 1px 2px rgb(16 24 40 / .06), 0 1px 3px rgb(16 24 40 / .05)`) also marks rooms on the office floor, board cards, the search field and the selected segment or section tab. **Float** (`0 16px 40px -12px rgb(16 24 40 / .22), 0 4px 12px -4px rgb(16 24 40 / .08)`) is for the inspector, dialogs, the command menu, toasts, the mobile rail and a hovered seat or card.

## Shapes

4 px for code and focus rings, 6 px for small controls and tags, 8 px for buttons, inputs and rail items, 16 px for cards, panels, rooms and dialogs, full pills for status and counts. Avatars are rounded squares (25%). Chat bubbles keep one 4 px corner toward the speaker. The office floor is a 16 px dot grid; the sign-in page uses the same ground.

## Components

- **Buttons:** 32 px, 8 px radius, 13/500. Default is white with a strong hairline; primary is cobalt, one per decision or form; danger is bad-tone text; ghost is transparent. Everything presses down 1 px. Busy shows a spinner; disabled drops to 55%.
- **Stat cards (`.tiles`, `kpi()`):** separate rounded cards in an auto-fit grid, 16 px apart. Each is a muted title, a hairline, a 36 px value and a plain-words line naming period and source. An optional change pill (`delta`) appears only where a real prior period exists (AI spend and cases opened, each against the previous 7 days); cost going up is red. A figure that moves over time may carry a mini bar series; it renders only with two or more non-zero periods.
- **Tabs:** section tabs in the top bar are pills (the current one lifted white); in-page tabs are text with a 2 px cobalt underline. Both are links, so history and no-JavaScript use work.
- **Segmented control:** a sunken trough with a lifted current segment, for view switches (List or Board) and filters with few values.
- **Tables:** header row in label style, rows about 44 px with a hover tint. Work is a table of priority, title with department, owner avatar, status and age; Headquarters' Departments table has status, team avatar stack, active, queue and spend. Under 720 px tables become stacked records, except the Departments table, which keeps columns and drops Team and Queue.
- **Agent card:** avatar, full wrapping name, state pill, department and one reason line; active agents sit in a grid, idle agents collapse into one disclosure.
- **Settings card:** icon chip, title, one-line live state and a Manage link; Emergency stop is a full-width danger-tinted card.
- **Room and seat (secondary view, Office toggle):** a room is a white lifted plate with the department dot, name and state pill; its agents sit as 36 px portraits with a state mark; up to three lines name the agents who are blocked, waiting, working or queued and what on; the footer always holds "Ask the advisor". Paused and unavailable rooms state the reason once. A working seat's mark breathes (2.4 s) only while a lease is held, and pings once when that agent's audit event arrives.
- **Attention list:** tinted sub-cards each with a tone icon, title, two-line reason and one action; most urgent first, the first action primary.
- **Pipeline bar:** one stacked proportional bar of real stage counts with a linked legend, in one hue and its tints; text alternative lists the counts; hidden when every count is 0.
- **Linked-work chain:** the cases a record came from and led to, with outcomes, as a row of linked nodes.
- **Charts:** inline SVG from records. The cash forecast is a single line over a zero baseline with a dashed, labelled reserve line and a "Forecast on placeholder inputs" marker; comparisons are horizontal bars with exact values. Each has a text alternative and a table one click away.
- **Inspector:** a 560 px drawer over a scrim, history-backed, with "Open full page"; closing returns focus to the opener.
- **Command menu:** search plus grouped destinations, including each Settings category; it only navigates.

## Motion

140 ms for controls, 220 ms for panels, on `cubic-bezier(.16, 1, .3, 1)`. Hover lifts a linked seat or card 2 px; buttons and rail items press 1 px. The only loop is the working seat mark. All animation stops under reduced motion, in a hidden tab, and while the office is off screen.

## Do and don't

- **Do** start every page with a sentence generated from records, and say "unknown" when the cause is not recorded.
- **Do** keep ids, hashes, tool names and payloads in disclosures with a copy control.
- **Do** label forecasts as forecasts and name the period, unit and source of every figure and chart.
- **Do** define new colours as light and dark token pairs.
- **Don't** add a second accent, gradient fills, or shadows heavier than Lift on cards.
- **Don't** show a trend, score or percentage that is not computed from recorded data.
- **Don't** fake a comparison: if there is no prior period, show no change pill.
- **Don't** use uppercase tracked labels or eyebrows above headings.
