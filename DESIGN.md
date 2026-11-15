---
name: Studio Ops
description: The headquarters of an autonomous AI company, drawn as a floor plan you can read in one glance.
colors:
  forest-teal: "#1e5c4c"
  forest-teal-deep: "#174c3e"
  accent-ink: "#ffffff"
  teal-wash: "#dcebe4"
  teal-text: "#1b5646"
  focus-teal: "#2d7a66"
  stone-ground: "#f3f1ec"
  paper-surface: "#fbfaf7"
  raised-white: "#ffffff"
  sunken-stone: "#ebe8e1"
  rail-stone: "#eeebe5"
  floor-stone: "#efece5"
  deep-ink: "#1a1c19"
  ink-secondary: "#4a4c46"
  ink-tertiary: "#63645e"
  hairline: "#e2ded5"
  hairline-strong: "#d2cdc2"
  good: "#2a6a3a"
  good-bg: "#e0eee1"
  info: "#22507a"
  info-bg: "#e0eaf4"
  warn: "#865600"
  warn-bg: "#f6e9c9"
  bad: "#a12a22"
  bad-bg: "#f7dfdb"
  work: "#0e6b62"
  work-bg: "#d6ede8"
  queue: "#46536a"
  queue-bg: "#e3e7ee"
  paused: "#5a534a"
  paused-bg: "#e7e2da"
  off: "#5f5b55"
  off-bg: "#e9e6e0"
  idle: "#6a5d45"
  idle-bg: "#eee7d9"
  muted: "#5d5e58"
  muted-bg: "#ebe8e2"
  night-ground: "#121311"
  night-surface: "#191a18"
  night-raised: "#1f211e"
  night-ink: "#ecebe5"
  night-hairline: "#2a2c28"
  night-teal: "#6cc0a7"
  night-teal-ink: "#0b1d17"
  dept-executive: "#34506a"
  dept-engineering: "#1f6f5c"
  dept-reliability: "#9a6421"
  dept-security: "#8a3530"
  dept-support: "#2d6f95"
  dept-complaints: "#a4523d"
  dept-finance: "#55702f"
  dept-compliance: "#5d6170"
  dept-growth: "#b8672b"
  dept-sales: "#94701d"
  dept-product: "#2b7f7c"
  dept-knowledge: "#725e45"
typography:
  headline:
    fontFamily: "Geist, ui-sans-serif, -apple-system, 'Segoe UI', sans-serif"
    fontSize: "1.5rem"
    fontWeight: 620
    lineHeight: 1.2
    letterSpacing: "-0.01em"
  title:
    fontFamily: "Geist, ui-sans-serif, -apple-system, 'Segoe UI', sans-serif"
    fontSize: "1.25rem"
    fontWeight: 600
    lineHeight: 1.3
    letterSpacing: "-0.01em"
  title-sm:
    fontFamily: "Geist, ui-sans-serif, -apple-system, 'Segoe UI', sans-serif"
    fontSize: "1rem"
    fontWeight: 600
    letterSpacing: "-0.01em"
  heading:
    fontFamily: "Geist, ui-sans-serif, -apple-system, 'Segoe UI', sans-serif"
    fontSize: "0.875rem"
    fontWeight: 600
    letterSpacing: "-0.01em"
  body:
    fontFamily: "Geist, ui-sans-serif, -apple-system, 'Segoe UI', sans-serif"
    fontSize: "0.875rem"
    fontWeight: 400
    lineHeight: 1.5
    fontFeature: "'ss01', 'cv11'"
  body-sm:
    fontFamily: "Geist, ui-sans-serif, -apple-system, 'Segoe UI', sans-serif"
    fontSize: "0.8125rem"
    fontWeight: 400
  label:
    fontFamily: "Geist, ui-sans-serif, -apple-system, 'Segoe UI', sans-serif"
    fontSize: "0.75rem"
    fontWeight: 500
  mono:
    fontFamily: "'Geist Mono', ui-monospace, 'SF Mono', Menlo, monospace"
    fontSize: "0.92em"
    fontWeight: 400
rounded:
  sm: "6px"
  md: "10px"
  lg: "14px"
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
    backgroundColor: "{colors.raised-white}"
    textColor: "{colors.deep-ink}"
    typography: "{typography.body-sm}"
    rounded: "{rounded.sm}"
    padding: "0 12px"
    height: "32px"
  button-hover:
    backgroundColor: "{colors.paper-surface}"
  button-primary:
    backgroundColor: "{colors.forest-teal}"
    textColor: "{colors.accent-ink}"
    rounded: "{rounded.sm}"
    padding: "0 12px"
    height: "32px"
  button-primary-hover:
    backgroundColor: "{colors.forest-teal-deep}"
  button-danger:
    textColor: "{colors.bad}"
  button-danger-hover:
    backgroundColor: "{colors.bad-bg}"
  button-ghost:
    textColor: "{colors.ink-secondary}"
  button-sm:
    typography: "{typography.label}"
    padding: "0 10px"
    height: "28px"
  input:
    backgroundColor: "{colors.raised-white}"
    textColor: "{colors.deep-ink}"
    typography: "{typography.body}"
    rounded: "{rounded.sm}"
    padding: "0 10px"
    height: "32px"
  panel:
    backgroundColor: "{colors.paper-surface}"
    rounded: "{rounded.lg}"
    padding: "{spacing.s4}"
  nav-item:
    textColor: "{colors.ink-secondary}"
    rounded: "{rounded.sm}"
    padding: "6px 8px"
  nav-item-active:
    backgroundColor: "{colors.raised-white}"
    textColor: "{colors.deep-ink}"
  seg-btn:
    textColor: "{colors.ink-tertiary}"
    rounded: "8px"
    padding: "0 10px"
    height: "28px"
  seg-btn-active:
    backgroundColor: "{colors.raised-white}"
    textColor: "{colors.deep-ink}"
  pill:
    backgroundColor: "{colors.muted-bg}"
    textColor: "{colors.muted}"
    typography: "{typography.label}"
    rounded: "{rounded.pill}"
    padding: "0 8px"
    height: "22px"
  pill-working:
    backgroundColor: "{colors.work-bg}"
    textColor: "{colors.work}"
  pill-blocked:
    backgroundColor: "{colors.bad-bg}"
    textColor: "{colors.bad}"
  pill-waiting:
    backgroundColor: "{colors.warn-bg}"
    textColor: "{colors.warn}"
  room:
    backgroundColor: "{colors.paper-surface}"
    rounded: "{rounded.md}"
    padding: "{spacing.s3}"
  desk:
    backgroundColor: "{colors.paper-surface}"
    textColor: "{colors.deep-ink}"
    rounded: "{rounded.md}"
    padding: "7px 10px 7px 7px"
  avatar:
    rounded: "6px"
    size: "32px"
---

# Design System: Studio Ops

## Overview

**Creative North Star: "The Readable Floor Plan"**

Studio Ops is a calm headquarters seen from above. The company is drawn as an office floor: departments are rooms, agents are desks, and every desk carries a recorded state. Warm stone ground, deep ink and a single restrained forest-teal accent keep the room quiet so that state, not decoration, is what the eye finds. Density is high (fifty agents in one viewport) but ordered: a stat strip, an attention list, then the floor.

The surface is precise and warm rather than technical. Paper-toned panels sit on stone with hairline borders; shadows are soft and ambient and appear mostly on things that float or are selected. Twelve department hues are the only saturated colour in quantity, and they are always mixed down into tints, edges and pixel shirts, never used as fills behind text. Motion is grammar, not ornament: controls answer in 140 ms, panels in 220 ms, and the only loop in the product is a desk monitor that glows while its agent actually holds a lease.

Light and dark are two token sets over one stylesheet. Dark keeps the same structure on near-black stone, lifts the teal to a mint, and raises the room tint and edge brightness so the floor still reads.

**Key Characteristics:**
- Warm stone ground with paper panels and hairline borders; one teal accent.
- Departments are rooms tinted by their hue with a 3 px inset top edge.
- Agents are 12×12 pixel portraits generated from the role id, wearing the department colour.
- Every state pairs a tone colour with a shape or stroke icon; colour never works alone.
- Geist for everything, Geist Mono for ids and record references; tabular numbers wherever figures align.
- Motion only answers input or a real recorded event, and stops under reduced motion and in hidden tabs.

## Colors

A warm neutral room with one forest-teal voice and a twelve-hue department palette held at low strength.

### Primary
- **Forest Teal** (forest-teal): primary buttons, active-nav icon, tab underline, meters, funnel and chart bars, timeline dots, the brand mark. Hover deepens to Forest Teal Deep.
- **Teal Wash** (teal-wash): selection, pressed icon buttons, the founder's own chat bubbles, highlighted command-menu option, new-item arrival flash, `:target` decision ring.
- **Teal Text** (teal-text): links and link-like actions ("Talk to the advisor", panel action links). Darker than the accent so 14 px text passes AA on stone and paper.
- **Focus Teal** (focus-teal): the 2 px focus outline and the 3 px input focus halo (22% mix).

### Secondary: Department Hues
- **Twelve department hues** (dept-executive through dept-knowledge): navy, deep teal, ochre, oxblood, blue, terracotta, olive, slate, orange, mustard, cyan-teal and umber. Each hue does three jobs: an 8% room tint (17% in dark), a 3 px inset top edge on the room and department card, and the shirt on that department's pixel avatars. The same map drives all three, so a colour always means the same team.

### Status Tones
Each tone is a text colour plus a soft fill: **good**, **info**, **warn**, **bad** for outcomes; **work**, **queue**, **paused**, **off**, **idle**, **muted** for agent and record state. Tones are applied through a local `--tone` / `--tone-bg` pair, so a pill, a desk border, an attention icon and a stat value all read from the same tone class.

### Neutral
- **Stone Ground** (stone-ground): the page background.
- **Paper Surface** (paper-surface): panels, stat strip, filters, drawer, dialogs, desks.
- **Raised White** (raised-white): buttons, inputs, the active nav item, the selected segment, chat bubbles.
- **Sunken Stone** (sunken-stone): segmented-control trough, code, meters, count badges, feed glyphs.
- **Rail Stone** (rail-stone): the left navigation rail.
- **Floor Stone** (floor-stone): the office floor (with its 24 px grid) and the sign-in page.
- **Deep Ink / Ink Secondary / Ink Tertiary** (deep-ink, ink-secondary, ink-tertiary): primary text, supporting text, labels and metadata.
- **Hairline / Hairline Strong** (hairline, hairline-strong): panel and divider borders; control borders and dashed outlines.
- **Night set** (night-ground, night-surface, night-raised, night-ink, night-hairline, night-teal, night-teal-ink): the dark theme's equivalents. Every status tone also has a dark pair (light text on a deep fill) in the stylesheet.

### Named Rules
**The One Voice Rule.** Forest teal is the only accent. Status tones report state and department hues identify teams; neither is used for emphasis or decoration.

**The Tint, Never Fill Rule.** Department hues appear only mixed into a surface (8% light, 17% dark), as a 3 px edge, as a 10 px swatch, or as an avatar shirt. Text never sits on a full-strength hue.

**The Colour Plus Shape Rule.** Every tone carries a second signal: a filled dot (good, info, work), a half-filled ring (warn), a diamond (bad), an open ring (queue, idle, muted, off), twin bars (paused), or a stroke icon. Stale state adds a diagonal hatch.

## Typography

**Display Font:** none; the system has no display face.
**Body Font:** Geist (with ui-sans-serif, -apple-system, Segoe UI)
**Label/Mono Font:** Geist Mono (with ui-monospace, SF Mono, Menlo)

**Character:** One neo-grotesk at small, exact sizes, tightened slightly at headings and set with stylistic sets ss01 and cv11. The mono is reserved for things a person might copy: ids, record references, code and payloads.

### Hierarchy
- **Headline** (620, 1.5rem, 1.2): the page H1 only; drops to 1.25rem under 640 px and in the inspector drawer.
- **Title** (600, 1.25rem, 1.3, tabular): stat-strip figures, calendar day numbers.
- **Title Small** (600, 1rem): department card names, decision titles, dialog titles.
- **Heading** (600, 0.875rem): panel and room headings. Panels are labelled by weight, not size.
- **Body** (400, 0.875rem, 1.5): default text; long-form lines capped at 60 to 100ch depending on context.
- **Body Small** (400, 0.8125rem): rows in lists, feed items, desk names (550), breadcrumbs, buttons (500).
- **Label** (500, 0.75rem, sentence case): stat labels, field labels, nav group labels, table headers, pills, metadata lines. Always ink-tertiary, never uppercase.
- **Mono** (0.92em of context; 11px 500 for inline record refs): ids, `code`, payloads, keyboard hints.

### Named Rules
**The Sentence-Case Label Rule.** Group and field labels are 12 px, weight 500, ink-tertiary, in sentence case with no tracking. Structure comes from weight and position, not from shouted labels.

**The Tabular Figures Rule.** Any number that changes or aligns (stats, money, counts, times, tables, chart axes) uses tabular numerals.

## Layout

A fixed 232 px rail plus a fluid main column capped at 1440 px, with a 52 px sticky top bar (breadcrumbs, live status, search, theme control) on a translucent blurred stone. Spacing is a 4 px base scale (4, 8, 12, 16, 24, 32, 48); panels pad 16 px, sibling panels gap 16 px, rows inside lists separate with 12 px and a hairline.

The headquarters is a two-column grid: the office panel on the left and a sticky 340 px side column (attention, services, activity). The office floor is an auto-fill grid of rooms at a 236 px minimum with dense packing; rooms with more than six agents span two columns. Busy agents get full desks; idle agents collapse into 32 px seats under an "N idle" line, still full links with accessible names. Focusing a room hides the others and widens its desks. Department workspaces pair a content column with a sticky 340 to 420 px chat column; settings use a 180 px sticky table of contents.

Responsive: at 1180 px the side columns fold under the main content (attention moves first) and chat becomes a tab. At 900 px the rail becomes an off-canvas drawer behind a menu button and search collapses to an icon. At 640 px the stat strip becomes a two-column grid, tables become stacked label/value records, page actions go full width, the inspector drawer goes full screen, and touch targets grow to 36 px.

## Elevation & Depth

Mostly flat, with tonal layering doing the structural work: stone ground, paper panels, white controls, sunken troughs. Shadows are soft, warm-tinted (brown-black at low alpha) and offset downward with a wide blur; they mark selection and floating layers, not ordinary containers.

### Shadow Vocabulary
- **Lift** (`box-shadow: 0 1px 2px rgb(40 34 20 / .06), 0 2px 8px rgb(40 34 20 / .04)`): the active nav item, the selected segment, a hovered desk.
- **Float** (`box-shadow: 0 12px 32px -8px rgb(40 34 20 / .18), 0 4px 12px -4px rgb(40 34 20 / .08)`): the inspector drawer, dialogs, the command menu, toasts, the mobile rail, the sign-in card.
- **Room Edge** (`box-shadow: inset 0 3px 0 <department hue at 70%>`): the department top edge on rooms (55% on department cards). Depth here is an inset stripe, not elevation.
- **Live Halo** (`box-shadow: 0 0 0 3px <work at 22%>`): the live dot; a 2 px work-bg ring around the lit monitor.

In dark mode Lift becomes a single `0 1px 2px rgb(0 0 0 / .4)` and Float deepens to `0 16px 40px -8px rgb(0 0 0 / .6), 0 4px 12px rgb(0 0 0 / .3)`.

### Named Rules
**The Flat-At-Rest Rule.** Panels, rooms and cards carry no drop shadow. Lift appears on selection and hover; Float only on layers above the page.

## Shapes

Gently rounded, nested by size: 6 px for controls, nav items and avatars; 10 px for rooms, desks, callouts and the segmented trough; 14 px for panels, cards, dialogs and the stat strip; full pills for status, counts and the live indicator. Chat bubbles keep one 4 px corner pointing at the speaker. Borders are 1 px hairlines; dashed outlines mark synthetic or system content (Demo chips, system messages). Pixel avatars render on a 12-unit grid with crisp edges inside a 6 px rounded tile (12 px in the agent hero). The office floor carries a faint 24 px grid; unavailable desks and stale pills carry a 135° hatch.

## Components

### Buttons
Quiet, exact controls that press down 1 px.
- **Shape:** gently rounded (6px), 32 px tall, 12 px side padding, label weight 500 at 13 px.
- **Default:** raised white with a strong hairline border and a near-invisible 1 px ground shadow; hover shifts the border to ink-tertiary and the fill to paper.
- **Primary:** forest teal with white text, deepening on hover. One per decision or form.
- **Danger:** bad-tone text; hover adds the bad border and soft fill.
- **Ghost:** transparent, ink-secondary, a 6% ink wash on hover.
- **Small:** 28 px, 12 px label. Busy buttons show a 12 px spinner; disabled drop to 55% opacity.
- **Icon button:** 32 px square, transparent, ink-tertiary; pressed state uses Teal Wash.

### Status Pills
- **Style:** 22 px pill, 12 px weight 500, tone text on tone fill, leading shape glyph or 12 px stroke icon.
- **State:** agent states (Working, Queued, Waiting, Blocked, Paused, Unavailable, Idle) map to fixed tones and icons; stale data appends "(last known)" and a hatched fill.

### Cards / Containers
- **Corner Style:** 14px panels and cards; 10px rooms and desks.
- **Background:** paper on stone; rooms mix their hue into paper.
- **Shadow Strategy:** flat at rest (see Elevation).
- **Border:** 1 px hairline; rooms mix the hue into the hairline.
- **Internal Padding:** 16 px panels, 12 px rooms, 24 px sides on decisions.
- **Stat strip:** one panel of figures separated by inset 1 px dividers; each figure has a label, a value and a plain-words meta line naming its window and source.

### Inputs / Fields
- **Style:** raised white, strong hairline, 6 px radius, 32 px tall, 14 px text; labels above at 12 px.
- **Focus:** border turns Focus Teal with a 3 px teal halo; no outline.
- **Error / Disabled:** `:user-invalid` turns the border bad.

### Navigation
- **Rail:** grouped links (Company, Operations, Business, Records) under sentence-case labels, 16 px stroke icons, 6 px radius rows. Hover adds a 5% ink wash; the current page becomes a raised white tile with Lift and a teal icon. Warn-tone count badges sit at the row end.
- **Top bar:** breadcrumbs with slash separators, the live indicator pill, the ⌘K search button, the theme control.
- **Tabs:** text tabs with a 2 px teal underline on the current tab. **Segmented controls:** a sunken trough holding raised, Lift-shadowed active segments.
- **Mobile:** the rail slides in from the left at 272 px with Float.

### Office Room and Desk (signature)
A room is a department: hue-tinted paper, hue hairline, 3 px inset top edge, a swatch, a heading link, a focus button, a state pill with a one-line reason, the desks, and a footer with "Talk to the advisor" and queue and spend meta. A desk is an agent: 32 px pixel portrait, title at 13 px 550, a state-and-reason line at 12 px. Working, waiting and blocked desks tint their border with the tone; paused and unavailable avatars desaturate; unavailable desks are hatched. A small monitor in the corner glows (2.6 s ease-in-out) only while a lease is held; a speech-shaped bubble marks an agent with something pending; a one-shot accent ping fires when that agent's audit event arrives. Desks are links that open the inspector drawer, and arrow keys move between them.

### Attention Row
A 28 px tone-tinted icon tile, a 550-weight title, a three-line reason, and one small action button (Review, Open, Investigate, Fix). FYI rows are slightly dimmed.

### Inspector Drawer and Command Menu
The drawer slides from the right (min of 620 px and the viewport) over a 28% scrim in 220 ms, keeps a header with "Open full page" and close, and is history-backed. The command menu is a 620 px dialog with a 52 px search field, grouped options highlighted in Teal Wash, and a keyboard-hint footer; it only navigates.

## Do's and Don'ts

### Do:
- **Do** use the 140 ms control / 220 ms panel timings on `cubic-bezier(.16, 1, .3, 1)`, and stop all animation under reduced motion.
- **Do** tie every looping or attention motion to a real record: the monitor glow to a held lease, the ping to an audit event, the arrival flash to a new feed item.
- **Do** pair every tone with a shape or icon, and hatch anything shown as last-known.
- **Do** derive department colour from the single department hue map, so room tint, edge, swatch and avatar shirt always agree.
- **Do** keep primary views in human labels and put ids in Geist Mono with a copy button.
- **Do** define new colours as light and dark token pairs; components read tokens, never literals.

### Don't:
- **Don't** add a second accent, or use a department hue or status tone for emphasis.
- **Don't** put text on a full-strength department hue or fill a room with it.
- **Don't** give panels, rooms or cards a resting drop shadow; Lift is for selection and hover, Float for overlays.
- **Don't** add uppercase tracked labels above headings; labels are 12 px sentence case.
- **Don't** animate anything that is not answering input or a recorded event, and never loop motion in a hidden tab.
- **Don't** replace the generated pixel portraits with photos, initials or stock avatars; agents have titles, not names.
