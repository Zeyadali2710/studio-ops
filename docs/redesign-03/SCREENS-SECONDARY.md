# Screens: secondary tabs, Command Centre tabs, Settings, Audit History

Source of truth for tab names and slugs: `src/nav.ts` `DEPT_TABS`; implementations in `src/depts/<id>.ts` (dispatched from `src/dashboard.ts` `department()`), and `src/dashboard.ts` (`attention`, `workforce`, `settings`, `audit`). Written from code, not from a run. Status: `live`, `partial` (some panel says Awaiting backend), `awaiting backend` (renders the generic awaiting-backend panel).

## Rules that apply to every tab below

- Layout: tab content sits in `.ws-content` beside the advisor panel; at <=1100px side columns stack. Tables are in `.tablewrap`; every chart-like view has a table or list alternative.
- Permissions: `/departments/*` is founder-only. Cases flagged `sensitivity='restricted'` show masked titles ("Restricted ... case") and no customer text to non-founders; privacy and security investigation tabs never print customer text. Mutations are founder-only, CSRF-checked and audited (`act()` in `server.ts`).
- States: empty = `emptyState`; Awaiting backend = grey pill + sentence naming the missing record; no per-panel loading, error, stale or restricted-state components exist yet (G-STATE-1). A failed query fails the whole page.
- Drill-down: `a[data-inspect]` links open the drawer (`/work/:id` gets five tabs); `/decisions#id` and `/agents/:id` are page links.
- Advisor tab (every department): `?tab=advisor` shows the generic department overview body (state KPIs, current work, next scheduled, objectives, blockers, charter; Engineering also the Gantt) with the department advisor conversation docked. It is not a separate screen; the conversation panel is present on every tab. Status `live` for all 12; there is no dedicated Advisor layout yet (G-ADV-1).
- Unmatched legacy tabs `queue`, `team`, `setup`, `chat` remain routable but are not in the bar (queue with retry/cancel, team roster, schedules + permissions + event subscriptions).
- A tab whose module returns `null` falls back to `workspaceAwaiting()`: pill, sentence, and links to the real legacy screen (`REAL_SCREENS` in `dashboard.ts`).

## Executive

| Tab | Content as built | Controls | Gaps and states | Status |
|---|---|---|---|---|
| Objectives | Dense table: objective + detail, owner dept, status, approved by, created; newest first, 200 max | none; no objective record page | "Progress, targets and key results" Awaiting backend; empty "No objectives recorded." | partial |
| Company Plan | Undated roadmap swimlane (same renderer as Overview) minus dropped | none | Dated items, editing, dependencies Awaiting backend | partial |
| Briefings | Table of cases `department='executive'` (record, kind, status, date), 50 max, drawer links | drawer drill | Generated briefings not stored (GAP-EXEC-2) | partial |
| Decisions | "Waiting for you" list (impact, expiry, link to `/decisions#id`) and History table (outcome, decided by, when, note) | link to approve or reject (acts on `/decisions`) | empty states for both | live |
| Advisor | see rules | conversation | | live |

## Engineering

| Tab | Content as built | Controls | Gaps and states | Status |
|---|---|---|---|---|
| Roadmap | Gantt, Milestones (Awaiting backend), Ordered backlog table (priority, item, type, status, opened; open cases of kind engineering or eng_proposal, 40) | Gantt move (demo only) | dates not planned (GAP-ENG-1) | partial |
| Work Board | Four columns Queued / In progress / Blocked or waiting / Done from latest 200 engineering work orders (12 cards per column) | filter chips by agent (`?agent=`); not draggable (stated) | empty column "None" | live |
| Reviews | Approvals table (merge, production_release decisions), Review and test runs (reviewer roles eng.reviewer, eng.qa, eng.security_reviewer), Reviewers roster rail | drawer/decision links | Diffs, comments, PR links Awaiting backend (GAP-ENG-2) | partial |
| Releases | KPI of latest per target+environment, release history table (status, target, compatibility, commit, record id) | chips by environment (`?env=`); link to `/releases` | Build health Awaiting backend (GAP-ENG-2) | partial |
| Runs | Agent runs table (task, agent, attempt, outcome, model, started), 100 max | chips by outcome (`?outcome=` succeeded, failed, retry, invalid_output) | none | live |
| Advisor | | | | live |

## Reliability

| Tab | Content as built | Controls | Gaps and states | Status |
|---|---|---|---|---|
| Services | Cards per service (name, state pill, group, source, detail, latest release for that target) | chips `?state=` healthy/degraded/unavailable/unknown | no probes for customer-facing services (GAP-REL-1) | partial |
| Incidents | Search form (title ILIKE), open-only chip, open incidents with expandable timeline, archive table with recovery evidence | `?q=`, `?status=open`; drawer drill | empty states | live |
| Performance | KPIs (coverage, latency Awaiting), Latency/errors/volume panel Awaiting backend, AI worker runs last 7 days by outcome, Signals by service | none | metrics source missing (GAP-REL-1); worker runs are labelled "not product performance" | partial |
| Backups & Recovery | Intended: restore drills (evidence disclosure), recovery schedules, backup inventory Awaiting backend. CODE DEFECT: module tests `slug === 'backups-recovery'` but nav slug is `backups-and-recovery`, so the tab currently renders the generic awaiting-backend panel | none | GAP-REL-3 and defect G-BUG-1 | awaiting backend (module unreachable) |
| Runbooks | Approved knowledge whose slug or title matches "runbook" (title, version, last checked) or an empty Awaiting-backend note; automated recovery actions table from audit | none | no runbook entity (GAP-REL-4) | partial |
| Advisor | | | | live |

## Security

| Tab | Content as built | Controls | Gaps and states | Status |
|---|---|---|---|---|
| Findings | Unresolved / resolved switch (`?status=`); finding table with severity pill and ranking | state tabs; drawer drill | area/system column missing (GAP-SEC-4) | partial |
| Investigations | Cases of security kinds with event counts and last event; restricted ones titled generically | drawer drill | founder-only content | partial |
| Access | Human identities (role, active sessions, created); agent privileges (tier, tools granted, state) | none | no access-review records (GAP-SEC-3) | partial |
| Dependencies | Empty state + Awaiting backend (no dependency or vulnerability data) | none | GAP-SEC-2 | awaiting backend |
| Policies | Agent policies table (name+version, status, autonomy, departments, approved by, expiry, rationale) | links to policy simulation (`/policies/:id/simulate`) | empty state | live |
| Advisor | | | | live |

## Customer Experience (support)

| Tab | Content as built | Controls | Gaps and states | Status |
|---|---|---|---|---|
| Inbox | Full help desk (list, thread with customer messages and agent replies, linked work and decisions callouts, context), Replies waiting to send (support.reply work orders), "Open a case by hand" intake form | `?c=` selection; intake POST `/support/intake` (founder, CSRF, audited) | customer text founder-only | live |
| Tickets | Table: ticket, lifecycle (status+severity), owner, commitment (due, overdue pill, closed), engineering-release-outcome trail via handoffs and releases | drawer drill | outcome shown only if `data.outcome` and founder | live |
| Service Quality | Measures table (replied within target, median first response, median resolution, closed before deadline, overdue now) with definition and denominator; "Not measured" list | none | CSAT, per-priority SLA, reopen rate Awaiting backend (GAP-CX-1) | partial |
| Help Content | Approved articles and templates (title, type, approved by, last checked, "Review due" pill) | link to `/knowledge` | Article performance Awaiting backend | partial |
| Advisor | | | | live |

## Complaints

| Tab | Content as built | Controls | Gaps and states | Status |
|---|---|---|---|---|
| Active Cases | List and detail (`?c=`): chronology incl. originating support events, evidence (transaction references), communications to the customer (actions) | selection; founder sees evidence | erased cases say so | live |
| Resolutions | Table with requested remedy, stage and remedy decision links (refund decisions) | `/decisions#id` | "None needed" when no decision | live |
| Disputes | Transaction facts requested from Finance (handoffs `kind='transaction_facts'`) with status and deadline | links | Card disputes and chargebacks Awaiting backend (GAP-CMP-1) | partial |
| Trends | Complaints by week (8 weeks), recurring cause and remedy, corrective work (linked engineering cases) | drawer drill | no category field | partial |
| Advisor | | | | live |

## Finance (all but Cash Flow embed the legacy `finance()` renderer with `?embedded`)

| Tab | Content as built | Controls | Gaps and states | Status |
|---|---|---|---|---|
| Cash Flow | Warn callout (forecast is not a bank balance), cash chart, 13-week table (opening, receipts, payments, net, closing) | series/period controls | no actual balance (GAP-FIN-1) | partial |
| Forecasts | Legacy forecast view + Awaiting-backend note for Base/Conservative/Optimistic scenarios | assumptions form (POST `/finance/assumptions`, founder) | named scenarios (GAP-FIN-4) | partial |
| Reconciliation | Legacy reconciliation (matched and unmatched from provider ids, exceptions) + note | bank CSV import (POST `/finance/import`), Stripe sync (POST `/finance/stripe/sync`), materiality | evidence and assignment not recorded (GAP-FIN-5) | partial |
| Expenses | Legacy expenses view | existing forms | no scheduled expenses (GAP-FIN-3) | live |
| Valuation | Legacy valuation + note | none | scenario history and sensitivity (GAP-FIN-6) | partial |
| Reports | Legacy month-close packages + note | none | exports (CSV/PDF) not built (GAP-FIN-7) | partial |
| Advisor | | | | live |

## Legal & Compliance

| Tab | Content as built | Controls | Gaps and states | Status |
|---|---|---|---|---|
| Obligations | Register table (title anchor, jurisdiction, owner, applicability, evidence, dates) | anchors `#ob-<id>` | applicability decisions via `/decisions` | live |
| Policies | Policies by slug with status, version, effective date, approver; diff of lines added/removed vs previous version in a disclosure | none | | live |
| Reviews | Callout (AI prepares, only a named human confirms), professional decisions table, applicability to decide, sources changed since last review | `/decisions#id` | | live |
| Privacy Cases | Restricted, founder-only table of privacy cases (generic titles), severity, status, due, erased flag | drawer drill | customer text never printed | live |
| Documents | Title search (`?q=`, 80 chars), versions table with classification and access | search | per-document access grants Awaiting backend | partial |
| Advisor | | | | live |

## Marketing (growth)

| Tab | Content as built | Controls | Gaps and states | Status |
|---|---|---|---|---|
| Calendar | Week/month grid, list alternative | `?view=week|month`, `?o=` offset, `?campaign=` | empty state "No content is scheduled" | live |
| Campaigns | Table (name, status, channel, audience, outcomes published/failed) | none | Audience definition Awaiting backend (GAP-MKT-1) | partial |
| Content Studio | Drafts and review state with previews | none | Assets Awaiting backend (GAP-MKT-1) | partial |
| Channels | Channel connections (status, paused), email reach by consent | link to Settings integrations | | live |
| Analytics | Posts published, per-week bars, salon leads by recorded source, Limitations list | none | Reach, impressions, attribution Awaiting backend | partial |
| Advisor | | | | live |

## Sales & Partnerships

| Tab | Content as built | Controls | Gaps and states | Status |
|---|---|---|---|---|
| Pipeline | Stage board (one column per stage, anchored `#stage-<stage>`), funnel | stage anchors | Movements Awaiting backend (stage history, GAP-SAL-1) | partial |
| Leads | Table: salon, stage, source, fit, contact state (consent pill), owner | none | | live |
| Accounts | Salon relationships (stage, owner, source, last touch) | none | History Awaiting backend (GAP-SAL-1) | partial |
| Outreach | Consent counts (express/inferred/none), suppression list, messages, follow-ups | none | | live |
| Onboarding | Per-salon progress by pipeline stage only | none | Checklist and blockers Awaiting backend | partial |
| Advisor | | | | live |

## Product & Design

| Tab | Content as built | Controls | Gaps and states | Status |
|---|---|---|---|---|
| Feedback | Triage by source (a table per source), case, kind, area, status | drawer drill | | live |
| Opportunities | Card per topic: report counts, shipped releases, linked engineering; Effort and Revenue impact Awaiting backend | drawer drill | GAP-PRD-1 | partial |
| Roadmap | Commitments (objectives) table, Engineering work in flight | drawer drill | Objectives not linked to engineering cases (progress not computed) | partial |
| Experiments | Awaiting backend (hypothesis, metrics, sample size, result) | none | GAP-PRD-1 | awaiting backend |
| Design Library | Table of stored artifacts (kind, classification, size, stored) | none | no design-asset or review tables | partial |
| Advisor | | | | live |

## Knowledge & Quality

| Tab | Content as built | Controls | Gaps and states | Status |
|---|---|---|---|---|
| Knowledge Library | Search form, article list (`?slug=`, `?q=`), selected article body with version history and staleness | search, selection | | live |
| Evaluations | KPIs, datasets and outcomes by category, per-case results (expected vs got), last stored scorecard | none | runs on the fly against `test/eval/cases.json` | live |
| Quality Trends | Agent run success per week (bars), recurring knowledge issues | none | accuracy-over-time Awaiting backend (GAP-KNO-1) | partial |
| Documentation | Ownership and freshness table (document, department, owner, last checked) | links to Library | department derived, not stored (GAP-KNO-1) | partial |
| Change Review | Proposed policy changes (with approve path), knowledge drafts, pending policy approvals | `/decisions#id`, policy simulate | evaluation per proposal not linked | partial |
| Advisor | | | | live |

## Command Centre tabs

### Needs Your Attention (`/attention`, tabs `?tab=approvals|blocked-work|incidents|decisions`)

| Tab | Content | Controls | Status |
|---|---|---|---|
| Approvals (default) | The `decisionsPage()` component: pending decisions with impact, linked case, "Exact action and evidence" disclosure, Approve (optional note) and Reject (note required) forms with confirm dialogs, proposed standing policies (Simulate, Approve policy), History | founder-only POST `/decisions/:id/approve|reject`, `/policies/:id/activate`; non-founders see read-only | live |
| Blocked Work | `work()` filtered `status=blocked` | assign, link, close, erase on the case | live |
| Incidents | `incidents()` list | drawer drill | live |
| Decisions | Decision history (outcome, decided by, when, note), 100 rows | none | live |

No per-item notification feed (G-NAV-1). Sidebar badge counts decisions, incidents, blocked, failing.

### AI Workforce (`/workforce`, `?tab=organisation|employees|live-activity|capacity|models-and-permissions`)

| Tab | Content | Status |
|---|---|---|
| Organisation (default) | `departments()` view of all departments | live |
| Employees | `/agents` roster (agent cards) | live |
| Live Activity | `officeView()` floor, "Working only while a work order is leased" | live |
| Capacity | `/agents?tab=infra`: worker processes, model providers | live |
| Models & Permissions | `/settings?tab=routing`: model routing by tier (read) | partial: no write endpoints for routing or permissions (G-WF-1) |

See WORKFORCE-FLOWS.md for the target flows.

### Headquarters (`/overview`)

KPI strip (Needs you, Working now, AI spend this month with 14-day bars, Opening cash week 1 for founder/accountant), attention list (max 6, ordered: stale status, incidents, blocked agents, failing integrations, decisions, overdue cases, paused departments), floor with views Office (default), Organisation, Live handoffs, Departments, Agents; activity feed. Role-aware (accountant sees cash, viewer less). Status: live; the top-bar Live dot is truthful (workers heartbeat within 2 minutes).

## System

### Settings (`/settings`, `?tab=controls|integrations|routing|policies|schedules|people`; no tab = overview cards)

| Tab | Content | Mutations | Status |
|---|---|---|---|
| Overview | Setting cards with live state | none | live |
| Controls and budgets | Emergency stop (global pause, POST `/pause/global/:state`), monthly AI budget (POST `/settings/budget`), per-department budgets, concurrency (POST `/settings/concurrency`, 1-4), Finance materiality | founder, CSRF, audited | live |
| Integrations | Grouped integrations with state, last success, pause/resume/test (POST `/integrations/:id/:op`) | founder | live |
| Model routing | Tier to model order table | read-only | live |
| Policies | Policy table with simulation link | activation on `/decisions` | live |
| Schedules | Schedules (cadence, next run Sydney time, enabled) | none | live |
| People | Users and roles; accounts added via CLI (`user:add`) | none | live |

### Audit History (`/audit`, `/audit.csv`)

Filters actor, action, result (ILIKE, last 300), Export CSV honouring filters, columns when, actor, action, result, policy, resource, case link, evidence digest. Append-only. Status: live. Permission: founder and accountant (`ACCESS`); other roles cannot open. Gap: no date-range filter, no pagination beyond 300 (G-AUD-1).
