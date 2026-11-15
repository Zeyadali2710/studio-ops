---
version: 1
slug: "src-office-ts"
primary_target: "src/office.ts"
related_targets: ["src/ui.ts","src/dashboard.ts","public/app.css"]
---

Scope: the whole Studio Ops dashboard; the headquarters (/overview) is the lead surface. Mode: Operate. Code-led (Operate surface, no image generation).
Audience and job: the founder checks health, sees who is working, acts on what needs them, and talks to department advisors. Constraints: server-rendered with progressive enhancement; route, role and CSRF contracts are fixed; CSP allows no inline script.
Direction: B, the department floor plan, chosen over A (an illustrated isometric office). B wins on density (50 agents in one viewport), accessibility (semantic links, not canvas) and cost.
Memorable moment: a desk lights its monitor while its agent holds a lease, and the room you are watching pings when that agent's audit event arrives.

## Direction contract
THESIS: The company as a floor plan you can read in one glance: rooms are departments and desks are agents, each carrying a recorded state. This refuses the category default of a KPI-tile wall followed by a stack of tables.
OWN-WORLD:
- Warm stone ground (#f3f1ec) on a faint 24 px floor grid, used only on the office.
- Deep ink text; forest-teal accent (#1e5c4c).
- Rooms are tinted by their department hue (navy, teal, ochre, oxblood, blue, terracotta, olive, slate, orange, mustard, cyan, umber), with a 3 px inset top edge.
- Agents are 12×12 pixel portraits generated from the role id, wearing their department's colour.
- Pills carry a glyph per tone.
- Type is Geist, with Geist Mono for ids; shadows are soft and offset.
STORY: The founder sees company health in the stat strip, then the attention list (decisions, blocked agents, failing integrations, overdue cases), then the office. Any desk or case opens in an inspector drawer without losing their place. From any room they can talk to its advisor.
FIRST VIEWPORT: At 1440 wide:
- Left: the grouped rail.
- Top: a breadcrumb bar with live status, the ⌘K search and the theme control.
- Under the H1: a six-figure stat strip (company health, working agents, decisions, incidents, AI spend, cash where the role allows).
- Below, two columns. Left, the office panel with the Office/Directory and filter segmented controls above a 3-column floor of rooms; Engineering spans two columns. Right, a 340 px column with the attention list and the activity feed.
- The primary actions sit on attention rows: Review, Investigate, Fix.
FORM: Department floor plan (direction B, ranked first of the two prepared directions). Signature interaction: desks are the entry point; clicking one opens the agent inspector (history-backed), and arrow keys move desk to desk. Motion grammar: 140 ms controls, 220 ms panels, a monitor glow only while a lease is held, a one-shot ping on the agent's real audit event; everything stops under reduced motion and in hidden tabs. seed: none (brief-pinned direction: the founder named the world and delegated only the choice between two prepared directions, so the roll was not run)
FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance
