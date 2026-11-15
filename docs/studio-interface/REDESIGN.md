# Studio Ops dashboard redesign (OPS-UI-01)

Started 15 Nov 2026. Scope: frontend and interaction only. Business behaviour, role access, sessions, CSRF, audit and action semantics stay as they are.

## 1. Baseline audit (local `studio_ops_design` DB: demo fixtures plus synthetic states, captured at 1440 and 390)

Every page is one column of white panels with a table inside. That causes these problems:

| # | Problem | Evidence |
|---|---|---|
| A1 | No hierarchy. Nine KPI tiles of equal weight, then six equally weighted panels, so the one thing needing the founder (2 decisions) looks the same as "Failed (24h): 0". | `/overview` |
| A2 | Raw technical labels in primary views: `cases.kind=incident`, `runs.cost_cents`, `eng.implement`, `policy_exception`, role ids like `exec.ceo_advisor`, JSON limits. | `/overview`, `/departments/*`, `/settings` |
| A3 | Repetition. The departments table repeats "Idle: queue empty" 8 times, and twelve near-identical dependency rows fill two panels on `/engineering`. | `/overview`, `/engineering` |
| A4 | Fifteen flat nav items with no grouping. On mobile the nav becomes a three-line wrap of links above the content. | all, `*-390` |
| A5 | Actions are hard to find and unscoped. "Pause department" floats between paragraphs. Reject buttons sit beside bare `reason` inputs. Pause and approve run without confirmation. | `/departments/:id`, `/engineering`, `/decisions` |
| A6 | Chat is a panel squeezed beside an empty Queue panel. No sending, failed or retry state. A full-page post loses scroll position. The live reload can fire while the founder is reading. | `/departments/executive` |
| A7 | Live updates reload the whole page 4 s after any audit event, unless a form has focus. This loses scroll position, open `<details>`, filters typed but not submitted, and selection. | `ui.ts LIVE_JS` |
| A8 | Mobile tables become label:value stacks four screens long (overview is about 5,000 px tall). | `overview-390` |
| A9 | No agent identity. Employees are rows of role ids, and nothing shows who is working right now. | `/agents` |
| A10 | Bug: a schedule with no `next_run_at` renders as "Next scheduled … 01/01/1970". | `/overview` departments "Why" |
| A11 | Status is shown only as colour badges (`waiting files`, `pr open`, `needs your approval`) with inconsistent tones. | `/engineering` |
| A12 | No dark-mode toggle, though the CSS half-supports one. No focus styling beyond the outline. No skip link. | all |

## 2. Feature-preservation checklist

Every route, action, filter, export and role rule below keeps its URL and contract. The "Lives in" column says where it sits in the redesign.

| Capability | Today | Lives in |
|---|---|---|
| Login with user, password and TOTP, `next` redirect, identical failure message | `/login` | `/login`, redesigned card |
| Sign out (any role, CSRF) | sidebar form | account menu, bottom of the sidebar |
| Role page access (founder all; accountant overview, finance and audit; legal overview, compliance and knowledge; viewer overview) | `auth.ts ACCESS` | unchanged. Nav, ⌘K and inspector links are filtered with `canOpen` |
| Pending decision count badge | nav | nav "Decisions" badge and the HQ attention list |
| Live activity stream (SSE, redacted, `Last-Event-ID`) | header text | header live indicator (live, reconnecting, stale), HQ activity feed and targeted region refresh |
| Overview KPIs: incidents, decisions, overdue, running/queued, waiting, failed 24h, spend today/month, cash (founder and accountant only) | `/overview` | HQ status strip. Cash keeps its role gate and "placeholder inputs" label |
| Supervisor freshness notice | `/overview` | HQ status strip "Data fresh / stale since …"; office shows last-known state |
| Department states with explanations (working, waiting, paused, unavailable, idle, queued) | `/overview`, `/departments` | office rooms and directory. Reason shown on the room and in the inspector |
| Service health (4 integrations) | `/overview` | HQ attention ("Resend failing → Rotate key"), Settings integrations |
| Open incidents, overdue cases | `/overview` | HQ attention list |
| Latest changes (audit) | `/overview` | HQ activity feed |
| Departments list: lead, owner, heartbeat, backlog, budget | `/departments` | `/departments`, cards per department plus a table toggle |
| Department detail: state, KPIs, charter, pause/resume, advisor chat, command confirm, queue retry/cancel, schedules, blockers, permissions, employees, event subscriptions, objectives | `/departments/:id` | department workspace with tabs Overview / Chat / Queue / Team / Setup; same forms and routes |
| Advisor chat post `/departments/:id/chat`, confirm `/chat/:id/confirm` | dept page | workspace Chat tab plus HQ "Talk to" entry. Enhanced: draft kept, sending/failed/retry, no double send, scroll anchoring. Confirm preview kept |
| Work: filters (department, severity, status, owner, source, open) and list of 200 | `/work` | `/work` with a filter bar (same GET params), compact list, restricted titles masked |
| Case detail: badges, next action, assign, reject proposal, link case, cost/work orders/parent/opened, chronology, evidence (restricted gate), artifacts, work orders, runs, policy decisions, decisions, handoffs, releases, messages | `/work/:id` | full page and inspector drawer (same HTML partial). Summary header, timeline, evidence section, raw JSON behind "Source record" |
| Employees: worker processes, provider health, role registry, routing, 30-day performance, pause/resume role | `/agents` | `/agents` team directory (avatars), agent inspector `/agents/:id` (new read-only route), worker and provider panels kept |
| Engineering: planner heartbeat, concurrency, active tasks, proposals, providers, run planner, active workers, next eligible, incoming requests with approve/reject/approve-all, proposals approve/reject, reviews, outcomes, deployments | `/engineering` | `/engineering` sections Now / Needs you / Pipeline / Reviews & releases; same forms |
| Releases list with rollback eligibility | `/releases` | `/releases` |
| Incidents and response actions | `/incidents` | `/incidents` |
| Support inbox (SLA deadline, overdue, restricted masking), reply previews, complaints, manual intake (founder) | `/support` | `/support` |
| Finance: materiality form (founder, accountant), reconciliation, exceptions, 13-week and 12-month tables, assumptions, valuation, expenses, imports, close, bank CSV import | `/finance` | `/finance` with a 13-week cash chart (bars from `closingCents`, reserve line) above the same tables; units, period, as-of and assumption version on every block |
| Compliance: obligations, source changes, policy versions, professional decisions | `/compliance` | `/compliance` |
| Growth: suppressed count, spend, campaigns, content calendar, funnel, leads | `/growth` | `/growth` |
| Knowledge with freshness | `/knowledge` | `/knowledge` |
| Decisions: pending with impact, exact action and evidence, approve (note) / reject (reason required), proposed policies approve + simulate, history | `/decisions` | `/decisions` cards: summary, impact, scoped Approve/Reject with confirm, evidence expandable, linked case opens in inspector |
| Policy simulation | `/policies/:id/simulate` | same route, readable result |
| Audit search (actor, action, result), CSV export with formula escaping | `/audit`, `/audit.csv` | same, plus a sticky filter bar |
| Settings: global pause/resume, budget, concurrency, materiality, budgets table, integrations pause/resume, routing, policies, schedules, identities | `/settings` | `/settings` sections Emergency / Budgets / Integrations / Routing / Policies / Schedules / People; same forms |
| Artifact download (audited, role gated) | `/artifacts/:id` | unchanged |
| Demo fixture labels, stale indicators, "not configured" states, placeholder finance inputs | various | kept, with one consistent `Demo` chip and `Stale`/`Not set up` states |
| Webhooks, health, ready | API | unchanged |

## 3. Information architecture

Shell: a left rail of grouped navigation; a top bar with breadcrumb, page actions, live status, ⌘K and theme. On mobile the rail becomes a drawer behind a menu button, and the ⌘K button stays visible.

- **Company**: Headquarters (`/overview`), Decisions, Work, Departments, Team (`/agents`)
- **Operations**: Engineering, Releases, Incidents, Support
- **Business**: Finance, Growth & sales, Compliance
- **Records**: Knowledge, Audit, Settings

Inspector pattern: links marked `data-inspect` open the target page's main content in a right-hand drawer. The server returns only the page body for `X-Partial: 1` requests, after the same auth check (a denied partial is an empty 404).
- The drawer is a modal dialog: the page behind it is inert. It has "Open full page", Esc and focus return.
- It is history-backed (`?inspect=`): Back closes it, a link reopens it, and switching records replaces the entry.
- Without JavaScript the link is a plain link to the full page.

Command menu (⌘K or Ctrl+K, plus a visible button): navigation (role-filtered), departments, agents, "Talk to <department> advisor", decisions, and case search via `GET /search.json` (new, read-only, role-filtered, founder sees restricted titles). Actions in the menu navigate to the scoped control. They never execute a pause, approval or deploy directly.

Live updates: on an `activity` event (debounced 1.5 s), fetch the current URL as a partial and swap only `[data-region]` blocks. A region containing focus, an open `<details>`, a dirty input or the chat composer is skipped and marked "updates available". Header states: Live, Reconnecting, Stale (no event or ping for 30 s).

Confirmation: forms with `data-confirm` open a `<dialog>` naming the scope ("Pause Marketing? It stops claiming new work…"). Advisor command confirmations keep their existing signed preview and get no second dialog.

After a founder action a one-shot `ops_flash` cookie (a fixed key, HttpOnly, 60 s, cleared on the next page) shows a toast from a fixed message table. It is never in the URL, so it can't be bookmarked or replayed. Redirects keep the page's query (for example `?tab=queue`).

## 4. Visual directions (same data)

**A. Illustrated office.** An isometric pixel office (cf. pixeloffice.org), with agents walking between rooms and desks in perspective.
- Density: low; 50 agents need pan and zoom.
- Accessibility: canvas, so it needs a full parallel DOM.
- Cost: high. Sprites, an asset pipeline and a canvas hit-testing layer.
- Quality: charming but costume-like on a working screen. Motion tempts "walking" with no event behind it.

**B. Department floor plan (chosen).** A top-down floor plan of twelve rooms laid out as a CSS grid and sized by headcount. Each agent is a desk tile: a stable pixel-portrait avatar, name, role and an explicit status plate (word plus shape, not only colour). Working desks show a lit monitor and a live task line. Waiting and blocked desks show a speech-bubble marker with the reason in the tooltip and inspector.
- Density: 50 agents in one viewport at 1440.
- Accessibility: semantic buttons in a list, keyboard arrows between desks.
- Cost: moderate (SVG and CSS).
- Quality: calm, precise, still alive.

Licences: pixel-office is MIT, but its office tileset is a paid third-party asset, so no external art is reused. Avatars are generated SVG from the role id, and office furniture is CSS.

Patterns taken from the references:
- Linear: a dimmer sidebar so content leads; structure felt rather than seen (fewer, softer separators); warm grey neutrals; consistent header actions; a safe triangle for nested menus (not needed here, since the menus have no submenus).
- Pixel office: idle and working states visible at a glance; a permission-needed marker (amber bubble) and a done marker; hover shows the current tool.

## 5. Tokens (see `public/app.css :root`)

- Type: Geist (UI) and Geist Mono (ids, numbers in code). Self-hosted, OFL. Scale 12/13/14/16/20/24 rem-fixed.
- Colour: warm neutral ground, deep ink, forest-teal accent, status tones (working teal, queued slate, waiting amber, blocked red, paused plum-grey, unavailable grey hatch, idle sand). Designed light and dark palettes; preference persisted in `localStorage` (`ops-theme`).
- Spacing: a 4 px base (4, 8, 12, 16, 24, 32, 48). Radii 6 / 10 / 14. Elevation: two soft shadows, for floating layers only.
- Motion: 140 ms for small interactions, 220 ms for panels, ease-out-expo; `prefers-reduced-motion` removes it, and decorative loops pause in hidden tabs.

## 6. Data gaps (honest states, no backend change)

- No per-agent worker binding: workers are per kind (department or coding). An agent is "working" only when a work order with its role is leased. Otherwise its state derives from its queue, its department's pause and worker availability.
- No direct chat with an individual worker: the inspector offers "Ask the <department> advisor" and shows the agent's recent activity.
- No per-agent model history beyond runs: the inspector shows the routing tier's candidates and the last run's provider and model.

## 7. Reviews and how each finding was resolved

**Codex pass 1 (plan):**
- **Audit CSV:** it ignored the result filter. Fixed, and blank page filters now mean "any".
- **Inspector history:** now history-backed.
- **`?done=` toast:** replaced by the flash cookie.
- **`/search.json`:** gated by `canOpen('/work')`, which a test covers.
- **SSE:** the stream sends all roles the same redacted fields as before. Unchanged here; it is pre-existing and server-side.
- **Advisor commands:** no double confirmation on the chat command.
- **Agent state:** derived only from leased work orders by role, naming the worker process.

**Codex pass 2 (implementation):**
- **Restricted text leaked to non-founders:** work-order mission, wait reason and error text, plus restricted incident titles, reached non-founder roles on HQ. Now masked.
- **Redirect:** it dropped the query. Fixed.
- **Drawer switching:** going from record A to B, then Close, reopened A. Fixed.
- **Drawer modality:** it was not modal. Now `role=dialog`, `aria-modal`, with an inert background.
- **Headquarters:** it lost service health, monthly spend and the failed count. A Services panel, room spend and the 24 h failed count are back.
- **Contrast:** three light pill tones fell below 4.5:1. Darkened, and every token pair now computes ≥ 4.5:1 in both themes.

**Impeccable finish review:** idle desks buried the busy ones (now compact seats), drawer overflow, "(s)" plurals and a 7-vs-8 attention count, unnamed activity targets, nested cards in the attention list, indistinct dark-mode room hues, and the mobile segment label wrapping. All fixed. It also flagged the missing seed reference; that is recorded as brief-pinned, not rolled.

**Impeccable detector:**
- **Geist:** kept, because the founder pinned it.
- **Typing dots:** the keyframe was renamed (a smooth bob, not bounce easing).
- **Grid background:** removed from login; kept on the office floor, which is a floor plan.

## 8. Verification

- **Typecheck and lint (`tsc --noUnusedLocals --noUnusedParameters`):** clean.
- **Unit tests:** 43/43, including 5 new redesign tests:
  - partial and agent role gates;
  - search gating and the role-filtered command list;
  - no inline script, the asset allow-list and traversal;
  - the one-shot flash and forged keys;
  - the CSV result filter;
  - no 1970.
- **Acceptance:** 25/25.
- **Browser journeys:** 46/46 checks against a local fixture database, at 1440 and 390, with Chrome headless. They cover the eight priority journeys, the command menu, keyboard (skip link, desk arrows), persisted theme and view, the mobile drawer, and no horizontal scroll on six pages.

## 9. Remaining limitations (backend, honest states shown)

- **Names:** agents have titles, not personal names. Adding names needs an `org.ts` field.
- **Worker binding:** workers bind to a kind, not a role, so idle agents show "idle", and "unavailable" only when no worker of their kind is alive.
- **Direct chat:** there is no direct chat with an agent. The inspector routes you to the department advisor.
- **Stale detection:** relies on the supervisor heartbeat (2 min) and on SSE pings. The office then shows "last known" with the timestamp.
