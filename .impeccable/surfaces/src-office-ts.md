---
version: 1
slug: "src-office-ts"
primary_target: "src/office.ts"
related_targets: ["src/ui.ts","src/dashboard.ts","public/app.css"]
---

Scope: the whole Studio Ops dashboard; the headquarters (/overview) is the lead surface. Mode: Operate. Code-led (Operate surface, no image generation).
Audience and job: the founder checks health, sees who is working, acts on what needs them, and talks to department advisors. Constraints: server-rendered with progressive enhancement; route, role and CSRF contracts are fixed; CSP allows no inline script.
Direction: OPS-UI-02, pinned by the founder's second brief and its six references (docs/design-references/). It replaces OPS-UI-01's warm floor plan.
Memorable moment: a seat's state mark breathes while its agent holds a lease, and pings when that agent's audit event arrives.

## Direction contract
THESIS: Every page answers before it lists: one sentence on the situation, then what to act on, then records on demand. This refuses the previous build's habit, and the category default, of a KPI wall followed by every available table.
OWN-WORLD:
- Cool grey canvas (#f4f5f7), white panels, charcoal ink, hairline borders, one cobalt accent (#2456d6).
- Four semantic tones; twelve department hues used only for avatars, dots and chart series.
- Geist with tabular figures; Geist Mono for identifiers.
- Flat panels; soft cool shadows only on rooms, cards and overlays.
- Vector portraits generated from the role id, clothed in the department hue.
STORY: The founder reads the sentence under the title, takes the first action in "Needs you", or finds an agent in the office and opens its inspector, from which the department advisor is one click away. Deeper pages follow the same order: sentence, figures, work, records.
FIRST VIEWPORT: At 1440 wide: a 224 px rail with six destinations and a "Needs you" group; a top bar with section tabs, live status and the attention button; the page title and sentence; a five-figure strip; then the office (three columns of rooms on a dotted floor) beside a 360 px column with the attention list and recent activity.
FORM: Department rooms as lifted plates on a floor, agents as seats (signature move, after Meridian). Signature interaction: a seat opens the agent inspector (history-backed); arrow keys move seat to seat. Motion grammar: 140 ms controls, 220 ms panels, a 2 px lift on linked seats and cards, one loop tied to a held lease; everything stops under reduced motion and in hidden tabs. seed: none (brief-pinned direction: the founder supplied the palette, type, navigation model and ranked references, so the roll was not run)
FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance
