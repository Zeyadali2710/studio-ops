# Studio Ops 2.0 — traceable requirements (redesign-03)

Precedence: (1) founder's explicit prompt, (2) the Studio Ops 2.0 brief, (3) the four reference screenshots (layout and component language), (4) existing working behaviour and permissions, (5) earlier directions. `docs/REDESIGN-02-PLAN.md` is superseded where it conflicts (no global Work / Conversations / Insights / Team destinations).

Status: `todo` · `spec` (written) · `built` (rendered and used in a browser) · `demo` (works on the labelled demo adapter) · `live` (real data) · `ext` (needs an external account or decision).

## A. Direction and method
| ID | Requirement | Status |
|---|---|---|
| A1 | Premium dark theme; light-reference composition, proportions, rounded pill nav, component shapes. No browser chrome or slide copy. Studio Ops content only | spec |
| A2 | Token system derived before pages (canvas, surfaces, overlays, borders, text, focus, accent, semantic, chart series, spacing, type, radii, shadows, motion) | todo (`DESIGN-SYSTEM.md`) |
| A3 | Use Impeccable and Taste skills | ext: not installed in this environment (RESUME.md). `design-skills:*` skills substitute and are named where used |
| A4 | Architecture chosen deliberately; sessions, permissions, URLs preserved | spec (`ARCHITECTURE.md`) |
| A5 | Codex for independent inventory, spec review, bounded work, auth/data review, final regression review | todo |
| A6 | Open and use the rendered product; typecheck/screenshots are not completion | todo (blocked locally, G-ENV-1) |

## B. Two passes
| ID | Requirement | Status |
|---|---|---|
| B1 | Pass A: every screen navigable, every control meaningful in real or labelled demo environment; typed contracts; isolated demo adapter; simulated success never shown as live | todo |
| B2 | Pass B: real services, persistence, integrations, telemetry, authorised actions behind the same contracts | todo |
| B3 | Backend-gap register linked to UI capability, contract and acceptance test | spec (`GAP-REGISTER.md`) |
| B4 | Final delivery states the operational state of every capability | todo |

## C. Documents (docs/redesign-03/)
| ID | Document | Status |
|---|---|---|
| C1 | Hierarchical sitemap (`SITEMAP.md`, generated from `src/nav.ts`) | built |
| C2 | Tokens and shared components | todo |
| C3 | High-fidelity layout for 12 department Overviews | todo |
| C4 | Layout spec for every secondary screen | todo |
| C5 | Context drawer and agent conversation | todo |
| C6 | Approvals and decision flows | todo |
| C7 | Workforce flows | todo |
| C8 | Frontend contracts | todo |
| C9 | Existing-feature preservation matrix (`PRESERVATION.md`) | spec |
| C10 | Acceptance checklist (section F) | spec |

## D. Navigation
| ID | Requirement | Status |
|---|---|---|
| D1 | Left sidebar, three labelled groups: Command Centre (Headquarters, Needs Your Attention, AI Workforce) · Departments (12) · System (Settings, Audit History) | built (`src/nav.ts`, `ui.ts`) |
| D2 | Each department has its own destination and rounded segmented secondary tabs | built (tab bar); per-tab screens todo |
| D3 | Dept tasks, conversations, documents, reports, settings live in the department | todo |
| D4 | Existing deep links preserved | built (legacy routes untouched; `PRESERVATION.md`) |
| D5 | Sidebar copes with 12 depts: grouping, scrolling, compact state, accessible names, active indicator | built |
| D6 | Top bar: location, environment, search, account | partial |
| D7 | Attention queue discoverable from every page; notifications link to the exact record | partial |

## E. Screens
Command Centre: E1 Headquarters (Office / Organisation / Live Handoffs; "Live" only when connected and fresh) · E2 Needs Your Attention (Approvals, Blocked Work, Incidents, Decisions) · E3 AI Workforce (Organisation, Employees, Live Activity, Capacity, Models & Permissions).
Departments, exact tabs in `src/nav.ts`: E4 Executive 6 · E5 Engineering 7 · E6 Reliability 7 · E7 Security 7 · E8 Customer Experience 6 · E9 Complaints 6 · E10 Finance 8 · E11 Legal & Compliance 7 · E12 Marketing 7 · E13 Sales & Partnerships 7 · E14 Product & Design 7 · E15 Knowledge & Quality 7.
System: E16 Settings · E17 Audit History.
Cross-cutting: E18 universal drawer (Summary, Conversation, Activity, Evidence, Technical Details; wide mode; full page; carries chart selection) · E19 cross-department links with permission-safe traversal · E20 charts, Gantt, waterfall, service map from typed data, accessible and keyboard operable · E21 state matrix (loading, empty, partial, error, disconnected, stale, restricted, demo, awaiting backend, no access, all distinct) · E22 responsive (wide 9/3, medium rail→drawer, mobile sequential).
Per-screen status lives in `SITEMAP.md`.

## F. Acceptance
F1 all destinations reachable · F2 every existing feature has a destination · F3 overviews use visibly distinct workflows · F4 every important record opens the drawer and an agent · F5 controls work in the declared environment · F6 demo vs operational unambiguous · F7 ticket → engineering → review → release → outcome · F8 finance exception investigated with evidence and assigned · F9 approval shows proposal → authorisation → execution · F10 workforce status reflects real availability · F11 live updates preserve drafts, focus, filters, selection · F12 permissions hold across pages, drawers, search, live · F13 refresh and deep links restore location · F14 mobile, keyboard, reduced motion · F15 failed integrations show actionable states · F16 typecheck, lint, build, test, acceptance pass.

## G. Integrity
Preserve auth, authorisation, CSRF, escaping, audit, action semantics, background execution. No silent fixture fallback in production. Reviewed migrations. No test weakening. Money in minor units; forecasts reproducible, assumptions versioned.
