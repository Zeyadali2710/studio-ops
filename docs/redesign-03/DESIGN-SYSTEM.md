# Design system (redesign-03)

Tokens live in `public/app.css` (`:root` and the dark sets); this file records the decisions. Dark is the default theme (`public/theme.js`); light and system remain selectable. Everything reads tokens, so a theme is a token set, not a second stylesheet.

## Reference extraction (the four screenshots, measured from the images, approximate)
- Shell: icon rail ~45px on a 1200px frame (~4%), floating top pill-nav (~34px high, fully rounded), header card ~100px with title ~30px, filter chips ~26px high.
- Dominant canvas ~68% width, inspector ~28%, gap ~16px; panels radius ~16px; chips and tabs fully rounded.
- Agent nodes: rounded rectangles ~110x32px with icon, name and a one-line metric; dashed outline = degraded, solid red = failing.
- Fonts cannot be identified from raster images; Geist is kept (already self-hosted).
- Studio Ops mapping: the rail becomes the three-group sidebar (232px, 60px compact), the pill nav becomes the department segmented tabs, the inspector becomes the universal drawer.

## Tokens (dark)
| Role | Token | Value |
|---|---|---|
| Canvas | `--bg` | `#0f1114` |
| Panel | `--surface` | `#16181d` |
| Raised / drawer | `--raised` | `#1d2026` |
| Sunken / wells | `--sunken` | `#0b0c0f` |
| Border | `--line` / `--line-2` | `#25282f` / `#363a44` |
| Text | `--ink` / `--ink-2` / `--ink-3` | `#e8eaee` / `#b3b8c2` / `#8c93a0` |
| Accent (interaction) | `--accent`, `--accent-soft` | `#7ea3ff`, `#1a2545` |
| Semantic | `--good --warn --bad --work` (+ `-bg`) | green `#7fd6a2`, amber `#f0c267`, red `#ff9e94`, blue `#9db9ff` |
| Focus | `--focus` | `#7ea3ff`, 2px outline, 2px offset |
| Spacing | `--s1..s7` | 4, 8, 12, 16, 24, 32, 48 |
| Radii | `--r-sm/md/lg/pill` | 6, 8, 16, 999 |
| Type | `--fs-xs..fig` | 12, 13, 14, 15, 18, 28, 36 (Geist, tabular numerals for figures) |
| Motion | `--t-fast`, `--t-panel`, `--ease` | 140ms, 220ms, ease-out-expo; all disabled under `prefers-reduced-motion` |
| Chart series | department hues `DEPT_HUE` | identity only; status uses semantic tokens |

## Components (existing, reused)
Buttons, segmented `.tabs` (rounded, accent when current), `.pill` status with glyph (never colour alone), `.tile` metric, `.panel`, `.tablewrap`, `.callout`, `.empty`, drawer (`#inspector`), confirm dialog, command menu, toasts.
New this pass: grouped sidebar (`.nav-group`), `Awaiting backend` and `Demonstration data` state pills, delivery timeline (`.gantt*`).

## State vocabulary
`ready, loading, empty, clear, partial, stale, disconnected, restricted, not_connected, error, awaiting_backend, demo`. Live indicator: `Live` only when the stream is connected and at least one worker has a heartbeat within 2 minutes; otherwise `Connecting`, `Connected · no workers running`, `Reconnecting`, or `Offline`.

## Rules
Zero is a measured value only. Demo data is always badged. Colour reports state or department identity, never decoration. Every chart or timeline has a text/list alternative and keyboard operation.
